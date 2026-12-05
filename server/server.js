// Transmit (antigo Transmitada) — servidor
// - Login com senha do grupo (desafio HMAC, a senha nunca trafega)
// - Lista de quem está ao vivo (presença em tempo real)
// - SFU mediasoup: quem transmite envia 1 vez, o servidor replica para cada espectador.
//   Todos conectam PARA o servidor, então funciona mesmo atrás de CGNAT.
"use strict";
const fs = require("fs");
const path = require("path");
const http = require("http");
const crypto = require("crypto");
const os = require("os");
const { WebSocketServer } = require("ws");
const mediasoup = require("mediasoup");

// ---------------------------------------------------------------- config
const CONFIG_FILE = process.env.TRANSMITADA_CONFIG || path.join(__dirname, "config.json");
function loadConfig() {
  if (!fs.existsSync(path.dirname(CONFIG_FILE))) fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
  let cfg = {};
  if (fs.existsSync(CONFIG_FILE)) cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
  let changed = false;
  const def = (k, v) => { if (cfg[k] === undefined) { cfg[k] = v; changed = true; } };
  def("password", crypto.randomBytes(9).toString("base64url"));
  def("port", 7000);            // WebSocket (sinalização) — TCP
  def("rtcPort", 40000);        // mídia — UDP e TCP
  def("publicIp", "");          // IP público da VPS (vazio = detectar / 127.0.0.1 em teste local)
  def("maxBitrateMbps", 50);    // limite de entrada por transmissão
  if (changed) fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2));
  // variáveis de ambiente têm prioridade
  if (process.env.PASSWORD) cfg.password = process.env.PASSWORD;
  if (process.env.PORT) cfg.port = +process.env.PORT;
  if (process.env.RTC_PORT) cfg.rtcPort = +process.env.RTC_PORT;
  if (process.env.PUBLIC_IP) cfg.publicIp = process.env.PUBLIC_IP;
  if (process.env.LAN_IP) cfg.lanIp = process.env.LAN_IP;
  if (process.env.IPV6) cfg.ipv6 = process.env.IPV6;
  if (process.env.OWNER_LOCAL) cfg.ownerLocal = true;   // quem conecta pelo próprio PC é o dono (testes; o app hospedado já liga)
  return cfg;
}
let cfg = {};
let log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const MEDIA_CODECS = [
  { kind: "audio", mimeType: "audio/opus", clockRate: 48000, channels: 2 },
  { kind: "video", mimeType: "video/H264", clockRate: 90000,
    parameters: { "packetization-mode": 1, "profile-level-id": "640034", "level-asymmetry-allowed": 1, "x-google-start-bitrate": 6000 } },
  { kind: "video", mimeType: "video/H264", clockRate: 90000,
    parameters: { "packetization-mode": 1, "profile-level-id": "42e034", "level-asymmetry-allowed": 1, "x-google-start-bitrate": 6000 } },
  { kind: "video", mimeType: "video/VP9", clockRate: 90000, parameters: { "profile-id": 0, "x-google-start-bitrate": 6000 } },
  { kind: "video", mimeType: "video/AV1", clockRate: 90000 },
  { kind: "video", mimeType: "video/VP8", clockRate: 90000, parameters: { "x-google-start-bitrate": 6000 } },
];

// ---------------------------------------------------------------- estado
let worker, webRtcServer;
const clients = new Map();   // ws -> Client
const lives = new Map();     // liveId -> Live

/** @typedef {{id:string, nick:string, avatar?:string|null, ws:any, authed:boolean, nonce:string, transports:Map, liveId?:string, watching:Set<string>}} Client */

async function startMediasoup() {
  const workerOpts = { logLevel: "warn" };
  if (cfg.workerBin) process.env.MEDIASOUP_WORKER_BIN = cfg.workerBin;
  worker = await mediasoup.createWorker(workerOpts);
  worker.on("died", () => { console.error("mediasoup worker morreu"); if (require.main === module) process.exit(1); });
  const announced = cfg.publicIp || firstLocalIp();
  const listenInfos = [
    { protocol: "udp", ip: "0.0.0.0", announcedAddress: announced, port: cfg.rtcPort },
    { protocol: "tcp", ip: "0.0.0.0", announcedAddress: announced, port: cfg.rtcPort },
  ];
  // Servidor em casa: anuncia também o IP da rede local (porta rtcPort+1), para quem está
  // na mesma rede (inclusive o próprio PC) não depender do "loopback" do roteador.
  if (cfg.lanIp && cfg.lanIp !== announced) {
    listenInfos.push({ protocol: "udp", ip: "0.0.0.0", announcedAddress: cfg.lanIp, port: cfg.rtcPort + 1 });
    listenInfos.push({ protocol: "tcp", ip: "0.0.0.0", announcedAddress: cfg.lanIp, port: cfg.rtcPort + 1 });
  }
  // IPv6 público (porta rtcPort+2): quem tem CGNAT no IPv4 ainda pode receber conexões por ele
  if (cfg.ipv6) {
    listenInfos.push({ protocol: "udp", ip: "::", announcedAddress: cfg.ipv6, port: cfg.rtcPort + 2 });
    listenInfos.push({ protocol: "tcp", ip: "::", announcedAddress: cfg.ipv6, port: cfg.rtcPort + 2 });
  }
  webRtcServer = await worker.createWebRtcServer({ listenInfos });
}
function firstLocalIp() {
  for (const list of Object.values(os.networkInterfaces()))
    for (const i of list || []) if (i.family === "IPv4" && !i.internal) return i.address;
  return "127.0.0.1";
}

// ---------------------------------------------------------------- helpers
function send(ws, obj) { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); }
function notify(ws, name, data) { send(ws, { notify: name, data }); }
function broadcast(name, data, except) {
  for (const [ws, c] of clients) if (c.authed && ws !== except) notify(ws, name, data);
}
function liveSummary(l) {
  return { id: l.id, nick: l.owner.nick, title: l.title, startedAt: l.startedAt, viewers: l.viewers.size,
           width: l.info.width, height: l.info.height, fps: l.info.fps, codec: l.info.codec, hasThumb: !!l.thumb };
}
function livesList() { return [...lives.values()].map(liveSummary); }
// Ícone de cada pessoa: imagem pequena (96 px) em data URL, escolhida no app
const MAX_AVATAR = 24000;
function cleanAvatar(a) {
  a = String(a || "");
  return a.length <= MAX_AVATAR && /^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(a) ? a : null;
}
// Espaços das faixas: vídeo ("video" nas versões antigas, v0..v3), "audio" (o som todo junto) e, desde o app 1.3.12,
// "a:<n>" = o som de um app só (quem assiste ajusta o volume de cada app). Apps antigos só recebem o "audio".
const isVideoSlot = k => k === "video" || /^v\d$/.test(k);
const isAppSlot = k => /^a:\d{1,2}$/.test(String(k));
const MAX_APP_AUDIO = 12;
const cleanIcon = a => { a = String(a || ""); return a.length <= 16000 && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(a) ? a : null; };
function usersList() { return [...clients.values()].filter(c => c.authed).map(c => ({ id: c.id, nick: c.nick, avatar: c.avatar || null, owner: !!c.owner, live: !!c.liveId,
  watching: [...c.watching][0] || null, watchingAll: [...c.watching] })); }
function pushPresence() { broadcast("lives", livesList()); broadcast("users", usersList()); }

async function createTransport(client, router) {
  const t = await router.createWebRtcTransport({
    webRtcServer, enableUdp: true, enableTcp: true, preferUdp: true,
    initialAvailableOutgoingBitrate: 8_000_000,
  });
  client.transports.set(t.id, t);
  t.on("routerclose", () => client.transports.delete(t.id));
  return {
    id: t.id, iceParameters: t.iceParameters, iceCandidates: t.iceCandidates,
    dtlsParameters: t.dtlsParameters, sctpParameters: t.sctpParameters,
  };
}

function endLive(liveId, reason) {
  const l = lives.get(liveId); if (!l) return;
  lives.delete(liveId);
  for (const v of l.viewers.values()) { v.client.watching.delete(liveId); notify(v.client.ws, "liveEnded", { liveId, reason }); }
  l.router.close();
  l.owner.liveId = undefined;
  log(`ao vivo encerrado: ${l.owner.nick} (${reason})`);
  pushPresence();
}

// Lista da "sala" (quem transmite + quem assiste) para todos que estão nela. Quem transmite
// também recebe o formato antigo "viewers".
function pushRoom(l) {
  const viewers = [...l.viewers.values()].map(v => ({ id: v.client.id, nick: v.client.nick, pad: l.pads.has(v.client.id) ? l.pads.get(v.client.id) : null, input: l.inputs.has(v.client.id) }));
  notify(l.owner.ws, "viewers", viewers);
  const room = { liveId: l.id, owner: { id: l.owner.id, nick: l.owner.nick }, viewers };
  for (const v of l.viewers.values()) notify(v.client.ws, "room", room);
}

// Sai de uma transmissão (liveId) ou de todas (sem liveId). Quem assiste pode estar em várias ao mesmo tempo.
function leaveWatch(client, liveId) {
  for (const id of liveId ? [liveId] : [...client.watching]) {
    const l = lives.get(id);
    if (l) {
      const v = l.viewers.get(client.id);
      if (v) { v.consumers.forEach(c => c.close()); v.transport && v.transport.close(); l.viewers.delete(client.id); l.pads.delete(client.id); l.inputs.delete(client.id); }
      pushRoom(l);
    }
    client.watching.delete(id);
  }
  pushPresence();
}
// Transmissão em que o pedido age: a indicada (app 1.1.2+) ou a única assistida (versões antigas)
function viewerOf(c, liveId) {
  const l = lives.get(liveId || [...c.watching][0]);
  return l && c.watching.has(l.id) ? { l, v: l.viewers.get(c.id) } : {};
}
const MAX_WATCH = 4;

// Uma mesma instância do app conectada mais de uma vez (reconexões em paralelo das versões até 1.1.0)
// aparecia repetida na lista de online. A conexão nova substitui as antigas: pelo id da instância (1.1.1+)
// ou, nas versões antigas, pelo mesmo apelido vindo do mesmo IP sem estar transmitindo nem assistindo.
function dropDuplicates(c) {
  for (const o of clients.values()) {
    if (o === c || !o.authed) continue;
    const same = c.cid ? o.cid === c.cid
      : !o.cid && o.nick === c.nick && o.ip === c.ip && !o.liveId && !o.watching.size;
    if (!same) continue;
    log(`conexão repetida de ${o.nick} substituída`);
    o.authed = false;   // sai da lista na hora, sem esperar o fechamento
    try { o.ws.close(4000, "substituida"); } catch {}
  }
}

// Tirar da sala: só o dono (quem hospeda o servidor no próprio PC, conectado pelo próprio PC). Sem bloqueio:
// quem foi tirado pode entrar de novo quando quiser (a pedido do usuário). O app 1.3.4+ não reconecta sozinho.
const isLoopback = ip => /^(::1|127\.|::ffff:127\.)/.test(ip || "");

// ---------------------------------------------------------------- métodos
function checkProof(c, proof) {
  const expected = crypto.createHmac("sha256", cfg.password).update(c.nonce).digest();
  const got = Buffer.from(String(proof || ""), "hex");
  if (got.length !== expected.length || !crypto.timingSafeEqual(got, expected)) throw new Error("Senha incorreta");
}
// incremental: true → só cria o que falta e devolve a lista de espaços ativos (o app novo);
// sem ele, recria tudo (comportamento das versões antigas).
// appAudio: true (app 1.3.12+) → recebe o som de cada app separado em vez do "audio", quando quem transmite manda
// separado; os apps antigos continuam recebendo só o "audio" (tudo junto).
async function consumeNow(c, { rtpCapabilities, incremental, liveId, appAudio }) {
  const { l, v } = viewerOf(c, liveId); if (!l || !v) throw new Error("Essa transmissão já acabou");
  const split = !!appAudio && !!l.info.appAudio;
  const wanted = slot => (isAppSlot(slot) ? split : slot === "audio" ? !split : true);
  const out = [];
  for (const [slot, producer] of l.producers) {
    if (!wanted(slot)) continue;
    if (v.consumers.has(slot)) {
      if (incremental && v.consumers.get(slot).producerId === producer.id) continue;
      v.consumers.get(slot).close(); v.consumers.delete(slot);
    }
    if (!l.router.canConsume({ producerId: producer.id, rtpCapabilities })) continue;
    const consumer = await v.transport.consume({ producerId: producer.id, rtpCapabilities, paused: true });
    v.consumers.set(slot, consumer);
    consumer.on("producerclose", () => { if (v.consumers.get(slot) === consumer) v.consumers.delete(slot); });
    out.push({ id: consumer.id, producerId: producer.id, kind: producer.kind, slot, label: producer.appData?.label || "", rtpParameters: consumer.rtpParameters,
      ...(isAppSlot(slot) ? { exe: producer.appData.exe || "", icon: producer.appData.icon || null } : {}) });
  }
  for (const slot of [...v.consumers.keys()]) if (!l.producers.has(slot) || !wanted(slot)) { v.consumers.get(slot).close(); v.consumers.delete(slot); }
  return incremental ? { added: out, slots: [...l.producers.keys()].filter(wanted) } : out;
}

const methods = {
  async login(c, { nick, proof, version, cid, avatar }) {
    checkProof(c, proof);
    nick = String(nick || "").trim().slice(0, 24);
    if (!nick) throw new Error("Escolha um apelido");
    c.nick = nick; c.authed = true; c.cid = cid ? String(cid).slice(0, 40) : null; c.avatar = cleanAvatar(avatar);
    c.owner = !!cfg.ownerLocal && isLoopback(c.ip);
    log(`entrou: ${nick} (v${version || "?"})`);
    dropDuplicates(c);
    setTimeout(pushPresence, 0);
    return { id: c.id, owner: c.owner, lives: livesList(), users: usersList(), rtpCapabilities: null, features: ["multiwatch", "avatar", "peek", "kick", "appaudio", "plain", "pad", "padslot", "input"] };
  },
  // Espiar a sala sem entrar (seletor de salas do app): quem está online e quem está ao vivo. Pede a senha
  // (a mesma prova do login), não aparece para ninguém e a conexão é fechada pelo app logo depois.
  async peek(c, { proof }) {
    checkProof(c, proof);
    const users = [...clients.values()].filter(x => x.authed);
    return { users: users.map(x => x.nick), lives: livesList().map(l => ({ nick: l.nick, title: l.title || "" })) };
  },
  async kick(c, { id }) {
    if (!c.owner) throw new Error("Só o dono da sala pode tirar alguém");
    const t = [...clients.values()].find(x => x.authed && x.id === id);
    if (!t) throw new Error("Essa pessoa já saiu");
    if (t === c || t.owner) throw new Error("Não dá para tirar o dono da sala");
    log(`${c.nick} tirou ${t.nick} da sala`);
    notify(t.ws, "removed", { by: c.nick });
    t.authed = false;   // sai da lista na hora
    if (t.liveId) endLive(t.liveId, "tirado da sala");
    if (t.watching.size) leaveWatch(t);
    pushPresence();
    setTimeout(() => { try { t.ws.close(4001, "tirado"); } catch {} }, 300);
    return true;
  },
  async setAvatar(c, { avatar }) {
    if (avatar && !cleanAvatar(avatar)) throw new Error("Imagem inválida ou grande demais");
    c.avatar = cleanAvatar(avatar);
    pushPresence();
    return {};
  },

  // ----- transmitir
  async startLive(c, { title, info }) {
    if (c.liveId) endLive(c.liveId, "reiniciou");
    const router = await worker.createRouter({ mediaCodecs: MEDIA_CODECS });
    const id = crypto.randomBytes(6).toString("hex");
    const l = { id, owner: c, title: String(title || "").slice(0, 60), startedAt: Date.now(), router,
                producers: new Map(), viewers: new Map(), pads: new Map(), inputs: new Set(), info: { ...(info || {}), appAudio: !!info?.appAudio }, thumb: null };
    lives.set(id, l); c.liveId = id;
    log(`ao vivo: ${c.nick} ${JSON.stringify(info || {})}`);
    return { liveId: id, rtpCapabilities: router.rtpCapabilities };
  },
  async createSendTransport(c) {
    const l = lives.get(c.liveId); if (!l) throw new Error("Você não está ao vivo");
    const p = await createTransport(c, l.router);
    const t = c.transports.get(p.id);
    await t.setMaxIncomingBitrate(cfg.maxBitrateMbps * 1e6);
    return p;
  },
  async connectTransport(c, { transportId, dtlsParameters }) {
    const t = c.transports.get(transportId); if (!t) throw new Error("transporte não existe");
    await t.connect({ dtlsParameters });
    return {};
  },
  // Cada faixa ocupa um "espaço": "audio" ou o espaço de vídeo (v0, v1… para várias telas;
  // versões antigas do app mandam sem espaço e caem em "video").
  async produce(c, { transportId, kind, rtpParameters, appData }) {
    const l = lives.get(c.liveId); if (!l) throw new Error("Você não está ao vivo");
    const t = c.transports.get(transportId);
    const slot = kind === "audio" ? (isAppSlot(appData?.slot) ? appData.slot : "audio") : String(appData?.slot || "video").slice(0, 8);
    if (kind === "video" && !isVideoSlot(slot)) throw new Error("Espaço de vídeo inválido");
    if (isAppSlot(slot) && !l.producers.has(slot) && [...l.producers.keys()].filter(isAppSlot).length >= MAX_APP_AUDIO) throw new Error("Apps de áudio demais");
    const videos = [...l.producers.keys()].filter(isVideoSlot);
    if (kind === "video" && !l.producers.has(slot) && videos.length >= 4) throw new Error("Máximo de 4 telas por transmissão");
    const old = l.producers.get(slot); if (old) old.close();
    const producer = await t.produce({ kind, rtpParameters, appData: { slot, label: String(appData?.label || "").slice(0, 60),
      ...(isAppSlot(slot) ? { exe: String(appData?.exe || "").slice(0, 80), icon: cleanIcon(appData?.icon) } : {}) } });
    l.producers.set(slot, producer);
    l.info.sources = [...l.producers.keys()].filter(isVideoSlot).length;
    // espectadores já assistindo recebem a nova faixa
    for (const v of l.viewers.values()) notify(v.client.ws, "newProducer", { liveId: l.id, kind, slot });
    pushPresence();
    return { id: producer.id };
  },
  // Motor leve do Rustmit: a tela vem do AudioHelper em RTP puro (sem WebRTC) para um PlainTransport. O Transmit não
  // usa, mas o servidor dele também aceita (este arquivo é igual nas duas branches: um app entra no servidor do outro). Quem assiste
  // não muda nada: recebe pelo WebRTC como sempre. comedia: o servidor aprende o endereço pelo primeiro pacote.
  // Quem está no próprio PC (hospedando) manda para 127.0.0.1; de fora, para o IP anunciado (porta aleatória).
  async plainProduce(c, { slot, label, ssrc, payloadType, profileLevelId }) {
    const l = lives.get(c.liveId); if (!l) throw new Error("Você não está ao vivo");
    slot = String(slot || "v0").slice(0, 8);
    if (!isVideoSlot(slot)) throw new Error("Espaço de vídeo inválido");
    const videos = [...l.producers.keys()].filter(isVideoSlot);
    if (!l.producers.has(slot) && videos.length >= 4) throw new Error("Máximo de 4 telas por transmissão");
    const local = isLoopback(c.ip);
    const t = await l.router.createPlainTransport({
      listenInfo: local ? { protocol: "udp", ip: "127.0.0.1" } : { protocol: "udp", ip: "0.0.0.0", announcedAddress: cfg.publicIp || firstLocalIp() },
      rtcpMux: true, comedia: true,
    });
    c.transports.set(t.id, t);
    t.on("routerclose", () => c.transports.delete(t.id));
    let producer;
    try {
      producer = await t.produce({ kind: "video", appData: { slot, label: String(label || "").slice(0, 60), native: true },
        rtpParameters: {
          codecs: [{ mimeType: "video/H264", payloadType: +payloadType || 102, clockRate: 90000,
            parameters: { "packetization-mode": 1, "profile-level-id": /^[0-9a-f]{6}$/i.test(profileLevelId) ? profileLevelId : "42e034", "level-asymmetry-allowed": 1 },
            rtcpFeedback: [{ type: "nack" }, { type: "nack", parameter: "pli" }, { type: "ccm", parameter: "fir" }] }],
          encodings: [{ ssrc: (+ssrc >>> 0) || 1 }],
        } });
    } catch (e) { t.close(); c.transports.delete(t.id); throw e; }
    producer.observer.on("close", () => { t.close(); c.transports.delete(t.id); });
    const old = l.producers.get(slot); if (old) old.close();
    l.producers.set(slot, producer);
    l.info.sources = [...l.producers.keys()].filter(isVideoSlot).length;
    for (const v of l.viewers.values()) notify(v.client.ws, "newProducer", { liveId: l.id, kind: "video", slot });
    pushPresence();
    log(`tela nativa ${slot} de ${c.nick}: udp ${t.tuple.localAddress}:${t.tuple.localPort}`);
    return { id: producer.id, ip: local ? "127.0.0.1" : (cfg.publicIp || firstLocalIp()), port: t.tuple.localPort };
  },
  // Números do produtor nativo (o app mostra "chegando ao servidor" como no WebRTC)
  async plainStats(c, { slot }) {
    const l = lives.get(c.liveId); const p = l && l.producers.get(slot);
    if (!p || !p.appData?.native) return null;
    const s = (await p.getStats())[0] || {};
    return { bitrate: s.bitrate || 0, packetsLost: s.packetsLost || 0, packetCount: s.packetCount || 0, fractionLost: s.fractionLost || 0, nackCount: s.nackCount || 0, pliCount: s.pliCount || 0 };
  },
  async closeProducer(c, { slot }) {
    const l = lives.get(c.liveId); if (!l) return {};
    const p = l.producers.get(slot); if (!p || slot === "audio") return {};
    p.close(); l.producers.delete(slot);
    l.info.sources = [...l.producers.keys()].filter(isVideoSlot).length;
    for (const v of l.viewers.values()) {
      const cons = v.consumers.get(slot); if (cons) { cons.close(); v.consumers.delete(slot); }
      notify(v.client.ws, "producerClosed", { liveId: l.id, slot });
    }
    pushPresence();
    return {};
  },
  async updateLive(c, { info, title }) {
    const l = lives.get(c.liveId); if (!l) return {};
    if (info) l.info = { ...l.info, ...info, appAudio: l.info.appAudio };   // o modo de áudio vale desde o início
    if (title !== undefined) l.title = String(title).slice(0, 60);
    pushPresence();
    return {};
  },
  async thumb() { return {}; },   // miniaturas foram removidas (versões antigas ainda chamam)
  async stopLive(c) { if (c.liveId) endLive(c.liveId, "encerrado"); return {}; },

  // ----- assistir
  // multi: true (app 1.1.2+) → assiste junto com as outras; sem ele, troca de transmissão (versões antigas)
  async watch(c, { liveId, multi }) {
    if (multi ? c.watching.has(liveId) : c.watching.size) leaveWatch(c, multi ? liveId : undefined);
    const l = lives.get(liveId); if (!l) throw new Error("Essa transmissão já acabou");
    if (l.owner === c) throw new Error("Você não pode assistir a si mesmo");
    if (c.watching.size >= MAX_WATCH) throw new Error(`Dá para assistir até ${MAX_WATCH} transmissões ao mesmo tempo`);
    const p = await createTransport(c, l.router);
    l.viewers.set(c.id, { client: c, transport: c.transports.get(p.id), consumers: new Map() });
    c.watching.add(liveId);
    pushRoom(l);
    pushPresence();
    return { rtpCapabilities: l.router.rtpCapabilities, transport: p, info: l.info, nick: l.owner.nick };
  },
  // Um de cada vez por espectador: dois pedidos em paralelo consumiam o mesmo produtor duas vezes (um ficava órfão).
  async consume(c, args) {
    const { v } = viewerOf(c, args.liveId); if (!v) throw new Error("Essa transmissão já acabou");
    const run = () => consumeNow(c, args);
    return (v.lock = (v.lock || Promise.resolve()).then(run, run));
  },
  async resume(c, { consumerId, liveId }) {
    const { v } = viewerOf(c, liveId); if (!v) return {};
    for (const cons of v.consumers.values()) if (cons.id === consumerId) { await cons.resume(); if (cons.kind === "video") await cons.requestKeyFrame(); }
    return {};
  },
  // Tela "desligada" por quem assiste: pausa no servidor (não gasta internet de ninguém)
  async pause(c, { consumerId, liveId }) {
    const { v } = viewerOf(c, liveId); if (!v) return {};
    for (const cons of v.consumers.values()) if (cons.id === consumerId) await cons.pause();
    return {};
  },
  async keyframe(c, { consumerId, liveId } = {}) {
    const { v } = viewerOf(c, liveId); if (!v) return {};
    for (const cons of v.consumers.values()) if (cons.kind === "video" && (!consumerId || cons.id === consumerId)) await cons.requestKeyFrame();
    return {};
  },
  async stopWatching(c, { liveId } = {}) { leaveWatch(c, liveId); return {}; },

  // ----- jogar junto (Transmit 1.4.2+ / Rustmit 1.0.1+): quem assiste pede, quem transmite libera e cada pessoa liberada vira um controle
  // virtual no PC dele (até 4, como no Xbox). Os comandos do controle vêm pelo "pad" (sem resposta, ver abaixo).
  async padAsk(c, { liveId }) {
    const { l } = viewerOf(c, liveId); if (!l) throw new Error("Essa transmissão já acabou");
    notify(l.owner.ws, "padAsk", { id: c.id, nick: c.nick });
    return {};
  },
  async padLeave(c, { liveId }) {
    const { l } = viewerOf(c, liveId); if (!l || !l.pads.has(c.id)) return {};
    l.pads.delete(c.id);
    log(`${c.nick} parou de jogar com ${l.owner.nick}`);
    pushRoom(l);
    return {};
  },
  // `slot` (0..3, feature "padslot") escolhe o número do jogador. Se ele já é de outra pessoa que joga, as duas trocam
  // de lugar (quem ainda não jogava não pode tomar o lugar de ninguém). Sem `slot`: o primeiro livre (apps antigos).
  async padGrant(c, { id, on, slot: want }) {
    const l = lives.get(c.liveId); if (!l) throw new Error("Você não está ao vivo");
    const v = l.viewers.get(id); if (!v) throw new Error("Essa pessoa não está assistindo");
    let moved = null;
    if (!on) l.pads.delete(id);
    else if (Number.isInteger(want) && want >= 0 && want < 4) {
      const otherId = [...l.pads].find(([pid, n]) => n === want && pid !== id)?.[0];
      if (otherId) {
        if (!l.pads.has(id)) throw new Error(`O jogador ${want + 1} já é de ${l.viewers.get(otherId)?.client.nick || "outra pessoa"}`);
        l.pads.set(otherId, l.pads.get(id));
        moved = otherId;
      }
      l.pads.set(id, want);
    } else if (!l.pads.has(id)) {
      const used = new Set(l.pads.values());
      const slot = [0, 1, 2, 3].find(n => !used.has(n));
      if (slot === undefined) throw new Error("Já tem 4 pessoas jogando");
      l.pads.set(id, slot);
    }
    const slot = l.pads.has(id) ? l.pads.get(id) : null;
    log(`${c.nick} ${on ? "liberou" : "tirou"} o controle de ${v.client.nick}${slot != null ? ` (jogador ${slot + 1})` : ""}`);
    notify(v.client.ws, "padGrant", { liveId: l.id, slot });
    const o = moved && l.viewers.get(moved);
    if (o) { log(`${o.client.nick} foi para o jogador ${l.pads.get(moved) + 1}`); notify(o.client.ws, "padGrant", { liveId: l.id, slot: l.pads.get(moved) }); }
    pushRoom(l);
    return { slot };
  },

  // ----- mouse e teclado (feature "input", jogos simples): quem transmite libera cada pessoa. A seta de quem joga
  // aparece no PC de quem transmite e por cima do vídeo dos outros; os comandos vêm pelo "in" (sem resposta, abaixo).
  async inputGrant(c, { id, on }) {
    const l = lives.get(c.liveId); if (!l) throw new Error("Você não está ao vivo");
    const v = l.viewers.get(id); if (!v) throw new Error("Essa pessoa não está assistindo");
    if (on) l.inputs.add(id); else l.inputs.delete(id);
    log(`${c.nick} ${on ? "liberou" : "tirou"} o mouse e o teclado de ${v.client.nick}`);
    notify(v.client.ws, "inputGrant", { liveId: l.id, on: !!on });
    pushRoom(l);
    return {};
  },
  async inputLeave(c, { liveId }) {
    const { l } = viewerOf(c, liveId); if (!l || !l.inputs.delete(c.id)) return {};
    log(`${c.nick} parou de usar o mouse e o teclado de ${l.owner.nick}`);
    pushRoom(l);
    return {};
  },

  async ping() { return { t: Date.now() }; },
};

// ---------------------------------------------------------------- rede
// Inicia o servidor. `options` sobrescreve o config.json (usado pelo app quando hospeda no PC).
async function startServer(options = {}) {
  cfg = options.noConfigFile ? { port: 7000, rtcPort: 40000, maxBitrateMbps: 50, ...options } : { ...loadConfig(), ...options };
  if (options.log) log = options.log;
  await startMediasoup();
  const server = http.createServer((req, res) => {
    if (req.url === "/health") { res.writeHead(200); return res.end("ok"); }
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    res.end("Servidor Transmit rodando. Use o app para conectar.\n");
  });
  const wss = new WebSocketServer({ server, maxPayload: 1_000_000 });

  wss.on("connection", (ws, req) => {
    const c = { id: crypto.randomBytes(6).toString("hex"), nick: "", ws, authed: false, ip: req.socket.remoteAddress || "", cid: null,
                nonce: crypto.randomBytes(16).toString("hex"), transports: new Map(), watching: new Set() };
    clients.set(ws, c);
    notify(ws, "challenge", { nonce: c.nonce });
    ws.isAlive = true; ws.on("pong", () => { ws.isAlive = true; });

    ws.on("message", async (raw) => {
      let msg; try { msg = JSON.parse(raw); } catch { return; }
      // Comando do controle de quem joga junto: vai direto para quem transmite, sem resposta (chega dezenas de vezes/s)
      if (msg.method === "pad") {
        const l = c.authed && lives.get(msg.data?.l);
        const slot = l && c.watching.has(l.id) ? l.pads.get(c.id) : undefined;
        const st = msg.data?.s;
        if (slot !== undefined && Array.isArray(st) && st.length === 7 && st.every(Number.isInteger)) notify(l.owner.ws, "pad", { n: slot, s: st });
        return;
      }
      // Mouse/teclado de quem foi liberado: vai para quem transmite; a posição da seta também vai para os outros
      // que assistem (desenham por cima do vídeo). m = seta (espaço v0..v3, x/y 0..1), h = escondeu, b = botão,
      // w = roda, k = tecla (scancode), p = "ainda estou aqui"
      if (msg.method === "in") {
        const d = msg.data || {}, l = c.authed && lives.get(d.l);
        if (!l || !c.watching.has(l.id) || !l.inputs.has(c.id)) return;
        const int = (x, a, b) => Number.isInteger(x) && x >= a && x <= b;
        const num01 = x => typeof x === "number" && x >= 0 && x <= 1;
        let fwd = null;
        if (d.t === "m" && /^v[0-3]$/.test(d.sp) && num01(d.x) && num01(d.y)) fwd = { t: "m", sp: d.sp, x: d.x, y: d.y };
        else if (d.t === "h") fwd = { t: "h" };
        else if (d.t === "b" && int(d.b, 0, 2) && int(d.d, 0, 1)) fwd = { t: "b", b: d.b, d: d.d };
        else if (d.t === "w" && int(d.d, -1200, 1200)) fwd = { t: "w", d: d.d };
        else if (d.t === "k" && int(d.c, 1, 255) && int(d.e, 0, 1) && int(d.d, 0, 1)) fwd = { t: "k", c: d.c, e: d.e, d: d.d };
        else if (d.t === "p") fwd = { t: "p" };
        if (!fwd) return;
        notify(l.owner.ws, "in", { id: c.id, ...fwd });
        if (fwd.t === "m" || fwd.t === "h")
          for (const v of l.viewers.values()) if (v.client !== c) notify(v.client.ws, "cursor", { liveId: l.id, id: c.id, nick: c.nick, ...fwd });
        return;
      }
      // Vibração pedida pelo jogo no controle virtual n: de quem transmite para quem está com esse controle
      if (msg.method === "padFx") {
        const l = c.authed && lives.get(c.liveId);
        const n = msg.data?.n, big = msg.data?.b, small = msg.data?.s;
        if (!l || ![n, big, small].every(Number.isInteger)) return;
        for (const [id, slot] of l.pads) if (slot === n) { const v = l.viewers.get(id); if (v) notify(v.client.ws, "padRumble", { liveId: l.id, b: big, s: small }); }
        return;
      }
      const fn = methods[msg.method];
      if (!fn) return send(ws, { id: msg.id, ok: false, error: "método desconhecido" });
      if (!c.authed && msg.method !== "login" && msg.method !== "peek") return send(ws, { id: msg.id, ok: false, error: "faça login" });
      try { send(ws, { id: msg.id, ok: true, data: await fn(c, msg.data || {}) }); }
      catch (e) { send(ws, { id: msg.id, ok: false, error: e.message }); }
    });
    ws.on("close", () => {
      if (c.liveId) endLive(c.liveId, "caiu");
      if (c.watching.size) leaveWatch(c);
      c.transports.forEach(t => t.close());
      clients.delete(ws);
      if (c.authed) { log(`saiu: ${c.nick}`); pushPresence(); }
    });
  });
  // derruba conexões mortas
  const pinger = setInterval(() => { for (const ws of wss.clients) { if (!ws.isAlive) ws.terminate(); else { ws.isAlive = false; ws.ping(); } } }, 15000);

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(cfg.port, () => {
      log(`Transmit servidor ouvindo em :${cfg.port} (sinalização) e :${cfg.rtcPort} UDP/TCP (mídia)`);
      log(`IP anunciado: ${cfg.publicIp || firstLocalIp() + " (local — defina publicIp na VPS)"}${cfg.lanIp ? " + rede local " + cfg.lanIp : ""}${cfg.ipv6 ? " + IPv6 " + cfg.ipv6 : ""}`);
      if (!options.noConfigFile) log(`Senha do grupo: ${cfg.password}   (em ${CONFIG_FILE})`);
      resolve();
    });
  });

  return {
    cfg,
    stats: () => ({ users: [...clients.values()].filter(c => c.authed).length, lives: lives.size }),
    async stop() {
      clearInterval(pinger);
      for (const ws of wss.clients) try { ws.terminate(); } catch {}
      for (const id of [...lives.keys()]) endLive(id, "servidor desligado");
      clients.clear();
      await new Promise(r => { wss.close(() => r()); });
      await new Promise(r => server.close(() => r()));
      worker.close();
    },
  };
}

module.exports = { startServer };
if (require.main === module) startServer().catch(e => { console.error(e); process.exit(1); });
