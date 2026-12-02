// Transmitir: captura da(s) tela(s), envio ao servidor (mediasoup) e ajustes ao vivo.
import { Device } from "mediasoup-client";
import { T, log, toast, fmtBits } from "./util";
import { conn } from "./conn";
import { get, set, setLive, type Source } from "./store";
import { S, saveSettings } from "./settings";
import { playSound } from "./sounds";
import { ensureAudio, refreshAudioApps, syncCaptures, stopAllCaptures, mixTrack, appOutputs, onAppOutputsChange, takeAudioGaps } from "./audio";

export const MAX_SOURCES = 4;

type Extra = { slot: string; src: Source; track: MediaStreamTrack; producer?: any; codec?: string };
type AppProd = { slot: string; track: MediaStreamTrack; producer: any };
// Estado "de verdade" da transmissão (objetos que não vão para a tela)
export let L: null | {
  src: Source; track: MediaStreamTrack; liveId: string | null; device?: any; transport?: any; vProducer?: any; aProducer?: any;
  codec?: string; extras: Extra[]; appProds: Map<string, AppProd>; appliedQ: any; lastOut?: any; timers?: any[]; statN?: number; infoKey?: string | null;
  /** motor leve: a tela principal vai pelo AudioHelper (Rust) em vez do WebRTC */
  useNative?: boolean; nv?: Native | null;
} = null;

export async function captureVideo(src: Source) {
  const q = S().q;
  // "720p/1080p…" vale para o lado menor: numa tela vertical (1080x1920) 720p vira 720x1280
  const portrait = src.width && src.height && src.height > src.width;
  const short = q.res, long = q.res ? Math.round(q.res * 2.4) : 0;
  const maxW = q.res ? (portrait ? short : long) : 7680, maxH = q.res ? (portrait ? long : short) : 7680;
  const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { mandatory: {
    chromeMediaSource: "desktop", chromeMediaSourceId: src.id, maxWidth: maxW, maxHeight: maxH, maxFrameRate: Math.min(q.fps, 120), minFrameRate: 1 } } as any });
  const track = stream.getVideoTracks()[0];
  (track as any).contentHint = q.hint;
  return track;
}

// Lista de telas que a interface mostra na prévia
function pushSources() {
  if (!L) return;
  setLive({ sources: [
    { slot: "v0", id: L.src.id, name: L.src.name, stream: new MediaStream([L.track]), main: true, native: !!L.useNative },
    ...L.extras.map(x => ({ slot: x.slot, id: x.src.id, name: x.src.name, stream: new MediaStream([x.track]), main: false })),
  ], codec: L.codec });
}

export async function startLive(src: Source) {
  await ensureAudio();
  const native = await wantNative(src);
  const track = native ? blankTrack() : await captureVideo(src);
  L = { src, track, liveId: null, extras: [], appProds: new Map(), appliedQ: { ...S().q }, useNative: native, nv: null };
  set({ live: { liveId: null, sources: [], viewers: [], stats: "" } });
  pushSources();
  saveSettings({ lastSourceId: src.id });   // o atalho global reusa esta tela
  track.onended = () => toast("A tela/janela capturada foi fechada.");
  // Áudio com problema não impede a transmissão de vídeo
  try { await refreshAudioApps(); await syncCaptures(); }
  catch (e: any) { log("ERRO áudio ao iniciar", e.message); toast("Transmitindo sem áudio: " + e.message, 6000, "error"); }
  // Se algo falhar daqui pra frente, desfaz tudo (nada de estado pela metade)
  try { await publish(); }
  catch (e) { await stopLive(); throw e; }
  set({ panel: "live" });
  L.timers = [
    setInterval(liveStats, 1000),
    setInterval(async () => {
      if (!get().audioEnabled) return;
      const before = get().audioApps.map(a => a.exe + a.pids).join();
      await refreshAudioApps();
      if (get().audioApps.map(a => a.exe + a.pids).join() !== before) await syncCaptures();
    }, 4000),
  ];
  log("ao vivo", src.name, JSON.stringify(S().q));
  playSound("voce-transmitindo");
}

async function publish() {
  const q = S().q;
  const ns = L!.useNative ? nativeSize(L!.src) : null;
  const st = ns ? { width: ns.w, height: ns.h } : L!.track.getSettings();
  const r = await conn.req("startLive", { title: L!.src.name, info: { width: st.width, height: st.height, fps: q.fps, codec: ns ? "H264" : q.codec.split("/")[1], appAudio: canAppAudio() } });
  L!.liveId = r.liveId; setLive({ liveId: r.liveId });
  const device = new Device();
  await device.load({ routerRtpCapabilities: r.rtpCapabilities });
  const tp = await conn.req("createSendTransport");
  const transport = device.createSendTransport(tp);
  transport.on("connect", ({ dtlsParameters }: any, cb: any, eb: any) => conn.req("connectTransport", { transportId: transport.id, dtlsParameters }).then(cb, eb));
  transport.on("produce", ({ kind, rtpParameters, appData }: any, cb: any, eb: any) =>
    conn.req("produce", { transportId: transport.id, kind, rtpParameters, appData }).then(d => cb({ id: d.id }), eb));
  transport.on("connectionstatechange", (s: string) => log("transporte envio:", s));
  L!.device = device; L!.transport = transport;
  await produceVideo();
  L!.aProducer = await transport.produce({
    track: mixTrack(),
    codecOptions: { opusStereo: true, opusDtx: false, opusFec: true, opusMaxAverageBitrate: q.ab * 1000 },
    encodings: [{ maxBitrate: q.ab * 1000, priority: "high", networkPriority: "high" } as any],
    stopTracks: false,      // a faixa da mixagem é reaproveitada entre transmissões
  });
  for (const x of L!.extras) await produceExtra(x);
  L!.appProds = new Map();
  await syncAppProducers();
}

// ----- som de cada app numa faixa própria (servidor 1.3.12+: feature "appaudio"). A mixagem continua indo junto
// para quem assiste com app antigo; o servidor manda para cada um só o que ele entende.
const canAppAudio = () => !!conn.me?.features?.includes?.("appaudio");
const audioEnc = () => ({
  codecOptions: { opusStereo: true, opusDtx: false, opusFec: true, opusMaxAverageBitrate: S().q.ab * 1000 },
  encodings: [{ maxBitrate: S().q.ab * 1000, priority: "high", networkPriority: "high" } as any],
});
let appSync: Promise<void> = Promise.resolve();
export function syncAppProducers() {
  appSync = appSync.then(doSyncApps, doSyncApps);   // um de cada vez (apps entrando e saindo juntos)
  return appSync;
}
async function doSyncApps() {
  const l = L;
  if (!l?.transport || !canAppAudio()) return;
  const outs = new Map(appOutputs().map(o => [o.exe, o]));
  for (const [exe, p] of l.appProds) {
    const o = outs.get(exe);
    if (o && o.dest.stream.getAudioTracks()[0] === p.track && p.track.readyState === "live") continue;
    l.appProds.delete(exe);
    try { p.producer.close(); } catch {}
    conn.req("closeProducer", { slot: p.slot }).catch(() => {});
  }
  for (const o of outs.values()) {
    if (l.appProds.has(o.exe)) continue;
    const used = new Set([...l.appProds.values()].map(p => p.slot));
    const slot = Array.from({ length: 12 }, (_, i) => `a:${i}`).find(s => !used.has(s));
    if (!slot) break;
    const track = o.dest.stream.getAudioTracks()[0];
    try {
      const producer = await l.transport.produce({ track, ...audioEnc(), stopTracks: false,
        appData: { slot, label: o.name, exe: o.exe, icon: o.icon && o.icon.length <= 16000 ? o.icon : null } });
      if (L !== l || l.transport.closed) { try { producer.close(); } catch {} return; }
      l.appProds.set(o.exe, { slot, track, producer });
      log("áudio do app em faixa própria:", o.exe, slot);
    } catch (e: any) { log("ERRO faixa do app", o.exe, e.message); }
  }
}
onAppOutputsChange(() => { syncAppProducers(); });

// Usa os codecs que ESTE PC consegue ENVIAR (sendRtpCapabilities). O antigo `rtpCapabilities` é o de receber: um PC
// que decodifica H264 mas não codifica (ou só codifica o perfil básico) dava "no matching codec found" ao transmitir.
let warnedCodec = "";
function pickCodec() {
  const q = S().q;
  const codecs = (L!.device.sendRtpCapabilities?.codecs || L!.device.rtpCapabilities.codecs).filter((c: any) => c.kind === "video");
  const by = (m: string) => codecs.find((c: any) => c.mimeType.toLowerCase() === m.toLowerCase());
  const codec = by(q.codec) || by("video/VP9") || by("video/H264") || by("video/VP8") || codecs[0];
  if (!codec) throw new Error("este PC não tem nenhum codec de vídeo para transmitir");
  if (codec.mimeType.toLowerCase() !== q.codec.toLowerCase() && warnedCodec !== q.codec) {
    warnedCodec = q.codec;
    log("codec", q.codec, "não disponível para enviar neste PC; usando", codec.mimeType, "| envio:", codecs.map((c: any) => c.mimeType).join(","));
    toast(`Este PC não consegue transmitir em ${q.codec.split("/")[1]}: usando ${codec.mimeType.split("/")[1]}.`, 6000);
  }
  return codec;
}
function encodings() {
  const q = S().q;
  return [{ maxBitrate: q.br * 1e6, maxFramerate: q.fps, priority: "high", networkPriority: "high" } as any];
}

// PC apertado (jogo pesado): o WebRTC precisa aliviar o codificador. Com "balanced" (o que valia para "Fluidez") ele
// cortava a RESOLUÇÃO (1080p → 720p → 540p) mesmo com 100 fps sobrando. Pedido do usuário: manter a resolução e
// perder um pouco de fps, nos dois modos e em todas as telas.
const DEGRADATION = "maintain-resolution";
async function keepResolution(sender: any, p = sender.getParameters()) {
  p.degradationPreference = DEGRADATION;
  await sender.setParameters(p);
}

async function produceVideo() {
  const q = S().q;
  if (L!.vProducer) { L!.vProducer.close(); L!.vProducer = null; }
  if (L!.useNative) {
    try { await startNative(L!.src); pushSources(); return; }
    catch (e: any) {
      log("ERRO motor leve", e.message);
      toast("Motor leve indisponível (" + e.message + "): usando o modo normal.", 6000, "error");
      await stopNative();
      L!.useNative = false;
      const old = L!.track; L!.track = await captureVideo(L!.src); old.stop();
      L!.track.onended = () => toast("A tela/janela capturada foi fechada.");
    }
  }
  const codec = pickCodec();
  L!.vProducer = await L!.transport.produce({
    track: L!.track, codec, appData: { slot: "v0", label: L!.src.name },
    encodings: encodings(),
    stopTracks: false,      // nós mesmos paramos a captura quando precisa
    codecOptions: { videoGoogleStartBitrate: Math.round(Math.min(q.br * 600, 12000)) },
  });
  L!.codec = codec.mimeType.split("/")[1];
  try {
    await keepResolution(L!.vProducer.rtpSender);
    log("degradação:", L!.vProducer.rtpSender.getParameters().degradationPreference);
  } catch (e: any) { log("ERRO degradação", e.message); }
  pushSources();
}

// ----- Motor leve (1.5+): a tela principal, quando é um monitor inteiro, vai do AudioHelper (Rust) direto para o
// servidor: DXGI → cursor → NV12 → H.264 da placa → RTP para um PlainTransport (pedido "plainProduce"). Nada de
// WebRTC no envio nem de quadros passando pela CPU. Quem assiste não percebe diferença (recebe pelo WebRTC).
// Só com servidor que conhece "plain" e que está neste PC ou na rede local: a porta do PlainTransport é aleatória e
// não passa por roteador. Se o motor falhar, volta sozinho para o caminho normal.
type Native = { srcId: string; size: { w: number; h: number }; ready: any; stats: any; srv: any; stopping?: boolean };
const canPlain = () => !!conn.me?.features?.includes?.("plain");
const PRIVATE = /^(127\.|localhost$|::1$|\[::1\]$|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/;
function serverHost() { try { return new URL((conn as any).url).hostname; } catch { return ""; } }
export async function wantNative(src: Source) {
  if (!(S().nativeEngine !== false || get().appInfo.autotestNative) || src.type !== "screen" || !canPlain() || !PRIVATE.test(serverHost())) return false;
  try { return !!(await T.engineCan?.(src.id))?.ok; } catch { return false; }
}
// Tamanho de envio: "720p/1080p…" vale para o lado menor, como no caminho normal
function nativeSize(src: Source) {
  const q = S().q;
  let w = src.width || 1920, h = src.height || 1080;
  const short = Math.min(w, h);
  if (q.res && short > q.res) { w = Math.round(w * q.res / short); h = Math.round(h * q.res / short); }
  return { w: w & ~1, h: h & ~1 };
}
// Faixa vazia no lugar da captura (a prévia mostra um aviso; nada é capturado pelo Chromium)
function blankTrack() {
  const c = document.createElement("canvas"); c.width = c.height = 2;
  return (c as any).captureStream(0).getVideoTracks()[0] as MediaStreamTrack;
}
let nativeWait: null | ((d: any) => void) = null;
T.onEngineMsg?.(({ key, kind, data }: any) => {
  if (key !== "v0" || !L?.nv) return;
  if (kind === "ready") { L.nv.ready = data; nativeWait?.(data); nativeWait = null; }
  else if (kind === "stats") L.nv.stats = data;
});
T.onEngineEnded?.(async ({ key, code, err }: any) => {
  if (key !== "v0" || !L?.nv || L.nv.stopping) return;
  if (nativeWait) { log("ERRO motor leve ao começar", code, err); nativeWait(null); nativeWait = null; return; }   // o startNative trata
  if (/tela mudou/.test(err || "") && L.src) {
    // resolução ou orientação do monitor mudou: recomeça o motor com o tamanho novo
    log("motor leve: a tela mudou de tamanho, reiniciando", err);
    const m = /(\d+)x(\d+)/.exec(err);
    if (m) L.src = { ...L.src, width: +m[1], height: +m[2] };
    try { await startNative(L.src); pushSources(); return; } catch (e: any) { log("ERRO reiniciar o motor leve", e.message); }
  }
  log("ERRO motor leve parou", code, err);
  toast("O motor leve parou (" + (err || "código " + code) + "). Voltando para o modo normal.", 7000, "error");
  await fallbackToWebRTC();
});
async function startNative(src: Source) {
  const q = S().q, size = nativeSize(src);
  await stopNative();
  const ssrc = (Math.random() * 2 ** 32) >>> 0;
  const r = await conn.req("plainProduce", { slot: "v0", label: src.name, ssrc, payloadType: 102, profileLevelId: "640034" });
  // mesmo PC/rede: manda para o endereço que já usamos para falar com o servidor
  const host = PRIVATE.test(serverHost()) ? serverHost() : r.ip;
  const nv: Native = { srcId: src.id, size, ready: null, stats: null, srv: null };
  L!.nv = nv;
  const ready = new Promise<any>(res => { nativeWait = res; setTimeout(() => res(null), 8000); });
  await T.engineStart({ key: "v0", srcId: src.id, dest: `${host.includes(":") ? `[${host}]` : host}:${r.port}`, ssrc, pt: 102,
    fps: q.fps, kbps: q.br * 1000, width: size.w, height: size.h });
  const info = await ready;
  nativeWait = null;
  if (!info || L?.nv !== nv) throw new Error("o motor não começou");
  L!.codec = "H264";
  log("motor leve:", JSON.stringify(info));
}
async function stopNative() {
  if (!L?.nv) return;
  L.nv.stopping = true;
  L.nv = null;
  await T.engineStop?.("v0");
}
async function fallbackToWebRTC() {
  if (!L) return;
  await stopNative();
  L.useNative = false;
  try {
    const old = L.track; L.track = await captureVideo(L.src); old?.stop();
    L.track.onended = () => toast("A tela/janela capturada foi fechada.");
    if (L.transport) await produceVideo();
  } catch (e: any) { log("ERRO voltar ao modo normal", e.message); toast("A captura da tela falhou: " + e.message, 6000, "error"); }
}

async function produceExtra(x: Extra) {
  const q = S().q;
  if (x.producer) { try { x.producer.close(); } catch {} x.producer = null; }
  const codec = pickCodec();
  x.producer = await L!.transport.produce({
    track: x.track, codec, appData: { slot: x.slot, label: x.src.name }, encodings: encodings(),
    stopTracks: false, codecOptions: { videoGoogleStartBitrate: Math.round(Math.min(q.br * 600, 12000)) },
  });
  x.codec = codec.mimeType.split("/")[1];
  try { await keepResolution(x.producer.rtpSender); } catch (e: any) { log("ERRO degradação", x.slot, e.message); }
}

// ----- várias telas
export async function addSource(src: Source) {
  if (!L) return startLive(src);
  if (1 + L.extras.length >= MAX_SOURCES) return toast(`Máximo de ${MAX_SOURCES} telas por transmissão.`);
  if (src.id === L.src.id || L.extras.some(x => x.src.id === src.id)) return toast("Essa tela já está na transmissão.");
  const used = new Set(["v0", ...L.extras.map(x => x.slot)]);
  const slot = ["v1", "v2", "v3"].find(s => !used.has(s))!;
  const x: Extra = { slot, src, track: await captureVideo(src) };
  x.track.onended = () => { toast(`"${src.name}" foi fechada e saiu da transmissão.`); removeSource(slot); };
  try { await produceExtra(x); }
  catch (e) { x.track.stop(); throw e; }
  L.extras.push(x);
  pushSources();
  conn.req("updateLive", { info: { sources: 1 + L.extras.length } }).catch(() => {});
  toast(`"${src.name}" adicionada (${1 + L.extras.length} telas). Cada tela usa o próprio bitrate do seu upload.`, 5000, "success");
  log("tela extra adicionada", slot, src.name);
}
export async function removeSource(slot: string) {
  if (!L) return;
  const i = L.extras.findIndex(x => x.slot === slot); if (i < 0) return;
  const [x] = L.extras.splice(i, 1);
  try { x.producer?.close(); } catch {}
  x.track?.stop();
  conn.req("closeProducer", { slot }).catch(() => {});
  conn.req("updateLive", { info: { sources: 1 + L.extras.length } }).catch(() => {});
  pushSources();
}

export async function restartLive() {
  if (!L) return;
  try { L.transport?.close(); } catch {}
  L.vProducer = L.aProducer = null;
  for (const x of L.extras) x.producer = null;
  L.appProds = new Map();
  await publish();
  toast("Transmissão retomada.", 3500, "success");
}

// Cursor de jogo: quando o jogo esconde o cursor, a captura do Chromium guarda a seta do momento em que ele
// sumiu e continua desenhando-a (parada no meio da tela). O processo principal deixa a seta do sistema
// transparente e pede uma captura nova, que já nasce sem ela ("hidden"); quando a seta padrão volta, outra
// captura nova a mostra de novo ("shown-arrow"). A antiga para antes, senão o Chromium reaproveita o capturador.
let recapturing = false, again = "";
export async function recaptureForCursor(why = "hidden") {
  if (!L || (!L.vProducer && !L.nv)) return;
  if (recapturing) { again = why; return; }
  recapturing = true;
  const t0 = performance.now();
  const fresh = async (src: Source, old: MediaStreamTrack, producer: any) => {
    old.stop();
    const track = await captureVideo(src);
    await producer?.replaceTrack({ track });
    return track;
  };
  try {
    // no motor leve a tela principal não precisa: o cursor escondido simplesmente não é desenhado
    if (!L.nv) {
      L.track = await fresh(L.src, L.track, L.vProducer);
      L.track.onended = () => toast("A tela/janela capturada foi fechada.");
    }
    for (const x of L.extras) {
      x.track = await fresh(x.src, x.track, x.producer);
      x.track.onended = () => { toast(`"${x.src.name}" foi fechada e saiu da transmissão.`); removeSource(x.slot); };
    }
    pushSources();
    log(why === "hidden" ? "cursor escondido pelo jogo" : "seta de volta", "· captura renovada em", Math.round(performance.now() - t0), "ms");
  } catch (e: any) {
    log("ERRO renovar captura (cursor)", e.message);
    toast("A captura da tela falhou: " + e.message, 6000, "error");
  } finally { recapturing = false; }
  if (again) { const w = again; again = ""; recaptureForCursor(w); }
}

// Aplica tela + áudio + qualidade sem encerrar a transmissão (quem assiste não cai).
// Só recaptura a tela quando é preciso; o resto muda na hora.
export async function changeSource(src: Source) {
  if (!L) return startLive(src);
  if (!L.vProducer && !L.nv) { await stopLive(); return startLive(src); }   // transmissão pela metade: recomeça
  const q = S().q, prev = L.appliedQ || {};
  const changed: string[] = [];
  const native = await wantNative(src);
  if (native || L.nv) {
    const was = !!L.nv;
    if (native && was && src.id === L.src.id && q.res === prev.res && q.fps === prev.fps) {
      if (q.br !== prev.br) { await T.engineCmd("v0", `kbps ${q.br * 1000}`); changed.push(`${q.br} Mbps`); }
    } else {
      L.src = src; L.useNative = native;
      if (native) {
        if (L.vProducer) { try { L.vProducer.close(); } catch {} L.vProducer = null; }
        const old = L.track; L.track = blankTrack(); old?.stop();
      } else {
        await stopNative();
        const old = L.track; L.track = await captureVideo(src); old?.stop();
        L.track.onended = () => toast("A tela/janela capturada foi fechada.");
      }
      await produceVideo();
      changed.push(!native ? "motor leve desligado" : was ? "tela/qualidade (motor leve)" : "motor leve ligado");
    }
  } else if (src.id !== L.src.id || q.res !== prev.res || q.fps !== prev.fps) {
    const old = L.track;
    const track = await captureVideo(src);
    track.onended = () => toast("A tela/janela capturada foi fechada.");
    await L.vProducer.replaceTrack({ track });
    L.track = track;
    old.stop();
    if (src.id !== L.src.id) changed.push("tela");
    if (q.res !== prev.res) changed.push("resolução");
    if (q.fps !== prev.fps) changed.push(`${q.fps} fps`);
  }
  L.src = src;
  saveSettings({ lastSourceId: src.id });
  (L.track as any).contentHint = q.hint;
  if (L.nv) { /* motor leve: sempre H.264; o bitrate já foi acima */ }
  else if (L.codec !== pickCodec().mimeType.split("/")[1]) { await produceVideo(); changed.push("codec " + L.codec); }
  else {
    try {
      const p = L.vProducer.rtpSender.getParameters();
      p.encodings[0].maxBitrate = q.br * 1e6; p.encodings[0].maxFramerate = q.fps;
      await keepResolution(L.vProducer.rtpSender, p);
      if (q.br !== prev.br) changed.push(`${q.br} Mbps`);
      if (q.hint !== prev.hint) changed.push(q.hint === "detail" ? "nitidez" : "fluidez");
    } catch (e: any) { log("ERRO ajustar vídeo", e.message); }
  }
  for (const x of L.extras) {
    try {
      if (x.codec !== L.codec) await produceExtra(x);
      else { const p = x.producer.rtpSender.getParameters(); p.encodings[0].maxBitrate = q.br * 1e6; p.encodings[0].maxFramerate = q.fps; await keepResolution(x.producer.rtpSender, p); }
    } catch (e: any) { log("ERRO ajustar tela extra", e.message); }
  }
  if (L.aProducer && q.ab !== prev.ab) {
    try {
      for (const pr of [L.aProducer, ...[...L.appProds.values()].map(x => x.producer)]) {
        const p = pr.rtpSender.getParameters(); p.encodings[0].maxBitrate = q.ab * 1000; await pr.rtpSender.setParameters(p);
      }
      changed.push(`áudio ${q.ab} kbps`);
    }
    catch (e: any) { log("ERRO ajustar áudio", e.message); }
  }
  try { await refreshAudioApps(); await syncCaptures(); } catch (e: any) { log("ERRO áudio", e.message); }
  L.appliedQ = { ...q };
  L.infoKey = null;
  pushSources();
  conn.req("updateLive", { title: src.name, info: { fps: q.fps, codec: L.codec } }).catch(() => {});
  set({ panel: "live" });
  toast(changed.length ? "Transmissão atualizada: " + changed.join(", ") : "Transmissão atualizada", 3500, "success");
  log("alterado:", changed.join(", ") || "nada", JSON.stringify(q));
}

export async function stopLive() {
  if (!L) return;
  if (L.liveId) playSound("voce-parou");   // só se chegou a ficar ao vivo
  L.timers?.forEach(clearInterval);
  await stopNative();
  try { await conn.req("stopLive"); } catch {}
  try { L.transport?.close(); } catch {}
  L.track?.stop();
  for (const x of L.extras) x.track?.stop();
  stopAllCaptures();
  L = null;
  set(s => ({ live: null, panel: s.panel === "live" ? "home" : s.panel }));
}

conn.on("viewers", (list: any[]) => { if (get().live) setLive({ viewers: list }); });

// Números do motor leve: os do próprio motor (por segundo) e, a cada 5 s, o que chega ao servidor
async function nativeStats() {
  const l = L!, n = l.nv!, s = n.stats, r = n.ready;
  if (!s || !r) return;
  l.statN = (l.statN || 0) + 1;
  if (l.statN % 5 === 1) conn.req("plainStats", { slot: "v0" }).then(x => { if (l.nv === n) n.srv = x; }).catch(() => {});
  const mon = String(r.monitor || "").split(",");
  const text =
    `Captura:  ${mon[2] || "?"}x${mon[3] || "?"} @ ${s.changed} fps reais (meta ${S().q.fps})\n` +
    `Enviando: ${s.width}x${s.height} @ ${Math.round(s.fps)} fps\n` +
    `Codec:    H264 (motor leve: ${r.encoder})\n` +
    `Bitrate:  ${fmtBits(s.kbps * 1000)}` +
    (n.srv ? `\nServidor: ${fmtBits(n.srv.bitrate)} · ${n.srv.packetsLost} perdidos` : "") +
    (s.drops ? `\n⚠ Limitado por: placa de vídeo (${s.drops} quadros/s descartados)` : "");
  setLive({ stats: text });
  if (get().appInfo.autotest || l.statN % 15 === 1) log("HOST", text.replace(/\n/g, " | "));
  if (get().appInfo.autotest && l.statN % 10 === 5) await logAppTracks();
  const key = `${s.width}x${s.height}`;
  if (key !== l.infoKey) { l.infoKey = key; conn.req("updateLive", { info: { width: s.width, height: s.height, fps: S().q.fps, codec: "H264" } }).catch(() => {}); }
}
async function logAppTracks() {
  if (!L) return;
  const sent: string[] = [];
  for (const [exe, p] of L.appProds) {
    (await p.producer.getStats()).forEach((r: any) => { if (r.type === "outbound-rtp") sent.push(`${exe} ${Math.round((r.bytesSent || 0) / 1024)} KB`); });
  }
  log("HOST faixas dos apps:", sent.join(" | ") || "nenhuma", "| buracos no som (10 s):", takeAudioGaps());
}

async function liveStats() {
  if (L?.nv) return nativeStats();
  if (!L?.vProducer) return;
  const stats = await L.vProducer.getStats();
  let out: any = null, src: any = null;
  stats.forEach((r: any) => {
    if (r.type === "outbound-rtp" && r.kind === "video" && !out) out = r;
    if (r.type === "media-source" && r.kind === "video") src = r;   // quadros que a captura entrega de verdade
  });
  if (!out) return;
  let br = 0;
  if (L.lastOut) br = (out.bytesSent - L.lastOut.b) * 8 / ((out.timestamp - L.lastOut.t) / 1000);
  L.lastOut = { b: out.bytesSent, t: out.timestamp };
  const st = L.track.getSettings();
  const lim = ({ cpu: "CPU/placa de vídeo", bandwidth: "internet (upload)", other: "outro" } as any)[out.qualityLimitationReason];
  const capFps = src?.framesPerSecond != null ? Math.round(src.framesPerSecond) : "?";
  const text =
    `Captura:  ${st.width}x${st.height} @ ${capFps} fps reais (meta ${S().q.fps})\n` +
    `Enviando: ${out.frameWidth || "?"}x${out.frameHeight || "?"} @ ${Math.round(out.framesPerSecond || 0)} fps\n` +
    `Codec:    ${L.codec}${out.encoderImplementation ? " (" + out.encoderImplementation + ")" : ""}\n` +
    `Bitrate:  ${fmtBits(br)}` + (lim ? `\n⚠ Limitado por: ${lim}` : "");
  setLive({ stats: text });
  L.statN = (L.statN || 0) + 1;
  if (get().appInfo.autotest || L.statN % 15 === 1) log("HOST", text.replace(/\n/g, " | "));
  if (get().appInfo.autotest && L.statN % 10 === 5) await logAppTracks();
  const key = `${st.width}x${st.height}`;
  if (key !== L.infoKey) { L.infoKey = key; conn.req("updateLive", { info: { width: st.width, height: st.height, fps: S().q.fps, codec: L.codec } }).catch(() => {}); }
}
