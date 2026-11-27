// Assistir: recebe as telas e o áudio de uma transmissão; cada tela pode ser ligada/desligada.
import { Device } from "mediasoup-client";
import { log, fmtBits, toast } from "./util";
import { conn } from "./conn";
import { get, set, setWatch, type LiveItem, type Tile } from "./store";
import { S } from "./settings";

// Objetos de verdade (consumidores mediasoup) — a tela só recebe streams
let W: null | { liveId: string; nick: string; device?: any; transport?: any; consumers: Map<string, any>; audio?: any; timer?: any; last: Record<string, any> } = null;
let pendingNick: string | null = null, pendingTimer: any;

export function watchingId() { return W?.liveId || null; }

export async function watchLive(l: LiveItem) {
  if (W) leaveWatch(true);
  W = { liveId: l.id, nick: l.nick, consumers: new Map(), last: {} };
  set(s => ({
    panel: "watch",
    theater: S().theaterAuto ? true : s.theater,
    statsOpen: !!S().statsAuto,
    roomOpen: S().theaterAuto ? true : !!S().roomOpen,
    watch: { liveId: l.id, nick: l.nick, title: l.title || "", tiles: [], solo: null, audio: null, stats: "",
      overlay: { text: `Conectando à transmissão de ${l.nick}…`, spinner: true }, room: { owner: { nick: l.nick }, viewers: [] } },
  }));
  try {
    const r = await conn.req("watch", { liveId: l.id });
    const device = new Device();
    await device.load({ routerRtpCapabilities: r.rtpCapabilities });
    const transport = device.createRecvTransport(r.transport);
    transport.on("connect", ({ dtlsParameters }: any, cb: any, eb: any) => conn.req("connectTransport", { transportId: transport.id, dtlsParameters }).then(cb, eb));
    transport.on("connectionstatechange", (s: string) => {
      log("transporte recebimento:", s);
      if (s === "failed") setWatch({ overlay: { text: "Não foi possível receber o vídeo (rede bloqueando UDP/TCP para o servidor).", back: true } });
    });
    W.device = device; W.transport = transport;
    await consumeAll();
    W.timer = setInterval(watchStats, 1000);
  } catch (e: any) {
    setWatch({ overlay: { text: "Erro: " + e.message, back: true } });
  }
}

function pushTiles(p: Partial<NonNullable<ReturnType<typeof get>["watch"]>> = {}) { setWatch(p); }

async function consumeAll() {
  if (!W) return;
  const r = await conn.req("consume", { rtpCapabilities: W.device.rtpCapabilities, incremental: true });
  const oldServer = Array.isArray(r);              // servidor de versão antiga recria tudo
  const list = oldServer ? r : r.added;
  let tiles: Tile[] = oldServer ? [] : [...(get().watch?.tiles || [])];
  if (oldServer) { for (const c of W.consumers.values()) try { c.close(); } catch {} W.consumers.clear(); }
  let n = tiles.length;
  let audio = get().watch?.audio || null;
  for (const p of list) {
    const c = await W.transport.consume({ id: p.id, producerId: p.producerId, kind: p.kind, rtpParameters: p.rtpParameters });
    if (p.kind === "audio") {
      try { W.audio?.close(); } catch {}
      W.audio = c; audio = new MediaStream([c.track]);
    } else {
      const slot = p.slot || "video";
      const old = W.consumers.get(slot); if (old) try { old.close(); } catch {}
      W.consumers.set(slot, c);
      const prev = tiles.find(t => t.slot === slot);
      const tile: Tile = { slot, label: p.label || prev?.label || `Tela ${++n}`, on: prev ? prev.on : true, stream: new MediaStream([c.track]), trackId: c.track.id, consumerId: c.id };
      tiles = prev ? tiles.map(t => (t.slot === slot ? tile : t)) : [...tiles, tile];
    }
    await conn.req("resume", { consumerId: c.id });
  }
  if (!oldServer) {
    for (const t of tiles) if (!r.slots.includes(t.slot)) { try { W.consumers.get(t.slot)?.close(); } catch {} W.consumers.delete(t.slot); }
    tiles = tiles.filter(t => r.slots.includes(t.slot));
  }
  tiles.sort((a, b) => a.slot.localeCompare(b.slot));
  pushTiles({ tiles, audio, overlay: tiles.length ? null : { text: "Aguardando o vídeo…", spinner: true } });
}
conn.on("newProducer", ({ liveId }: any) => { if (W && W.liveId === liveId) consumeAll().catch(e => console.warn(e)); });
conn.on("producerClosed", ({ liveId, slot }: any) => {
  if (!W || W.liveId !== liveId) return;
  try { W.consumers.get(slot)?.close(); } catch {} W.consumers.delete(slot);
  const w = get().watch; if (!w) return;
  setWatch({ tiles: w.tiles.filter(t => t.slot !== slot), solo: w.solo === slot ? null : w.solo });
});
conn.on("room", (room: any) => { if (W && room.liveId === W.liveId) setWatch({ room }); });
conn.on("liveEnded", ({ liveId, reason }: any) => {
  if (!W || W.liveId !== liveId) return;
  const nick = W.nick;
  leaveWatch(true);
  setWatch({ tiles: [], audio: null });
  if (reason === "caiu" || reason === "reiniciou") { setWatch({ overlay: { text: `A conexão de ${nick} caiu. Esperando voltar…`, spinner: true } }); waitForNick(nick); }
  else setWatch({ overlay: { text: `${nick} encerrou a transmissão.`, back: true } });
});

// ----- liga/desliga e ampliar
export async function setTileOn(slot: string, on: boolean) {
  const w = get().watch; if (!w || !W) return;
  const t = w.tiles.find(x => x.slot === slot); if (!t || t.on === on) return;
  if (!on && w.tiles.filter(x => x.on).length === 1 && w.tiles.length > 1) toast("Essa é a única tela ligada. Ligue outra antes, ou ela fica desligada.");
  setWatch({ tiles: w.tiles.map(x => (x.slot === slot ? { ...x, on } : x)), solo: !on && w.solo === slot ? null : w.solo });
  const c = W.consumers.get(slot);
  try {
    if (on) { c?.resume(); await conn.req("resume", { consumerId: t.consumerId }); }
    else { c?.pause(); await conn.req("pause", { consumerId: t.consumerId }); }
  } catch (e: any) { log("ERRO liga/desliga tela", e.message); }
}
export function toggleSolo(slot: string) {
  const w = get().watch; if (!w) return;
  const t = w.tiles.find(x => x.slot === slot); if (!t) return;
  if (!t.on) setTileOn(slot, true);
  setWatch({ solo: get().watch!.solo === slot ? null : slot });
}

export function leaveWatch(keepPanel = false) {
  if (!W) return;
  clearInterval(W.timer);
  try { W.transport?.close(); } catch {}
  conn.req("stopWatching").catch(() => {});
  W = null;
  if (!keepPanel) set({ watch: null });
}
export function leaveToHome() { pendingNick = null; leaveWatch(); set({ theater: false, panel: "home" }); }

// Se quem transmitia caiu, espera até 90 s a pessoa voltar e reconecta sozinho
export function waitForNick(nick: string) {
  pendingNick = nick;
  clearTimeout(pendingTimer);
  pendingTimer = setTimeout(() => { if (pendingNick === nick) { pendingNick = null; setWatch({ overlay: { text: "A transmissão terminou.", back: true } }); } }, 90000);
  checkPending(get().lives);
}
export function checkPending(lives: LiveItem[]) {
  if (!pendingNick) return;
  const l = lives.find(x => x.nick === pendingNick);
  if (l) { pendingNick = null; watchLive(l); }
}

async function watchStats() {
  if (!W?.transport) return;
  const stats = await W.transport.getStats();
  const vids: any[] = []; let inA: any = null, pair: any = null;
  stats.forEach((r: any) => {
    if (r.type === "inbound-rtp" && r.kind === "video") vids.push(r);
    if (r.type === "inbound-rtp" && r.kind === "audio") inA = r;
    if (r.type === "candidate-pair" && r.nominated) pair = r;
  });
  const w = get().watch; if (!w || !vids.length) return;
  let total = 0; const lines: string[] = []; const matched: any[] = [];
  for (const v of vids) {
    const prev = W.last[v.id];
    const br = prev ? (v.bytesReceived - prev.b) * 8 / ((v.timestamp - prev.t) / 1000) : 0;
    W.last[v.id] = { b: v.bytesReceived, t: v.timestamp };
    const tile = w.tiles.find(t => t.trackId === v.trackIdentifier);
    if (!tile) continue;              // faixa interna do servidor (medição de banda), não é uma tela
    matched.push(v);
    total += br;
    if (!tile.on) continue;
    const codec = v.codecId && stats.get(v.codecId);
    lines.push(`${w.tiles.length > 1 ? tile.label + ": " : ""}${v.frameWidth || "?"}x${v.frameHeight || "?"} @ ${Math.round(v.framesPerSecond || 0)} fps · ${codec ? codec.mimeType.split("/")[1] : "?"} · ${fmtBits(br)}`);
  }
  if (!matched.length) return;
  const lost = matched.reduce((a, v) => a + Math.max(0, v.packetsLost || 0), 0), dropped = matched.reduce((a, v) => a + (v.framesDropped || 0), 0);
  const v0 = matched[0];
  const jb = v0.jitterBufferEmittedCount ? Math.round(v0.jitterBufferDelay / v0.jitterBufferEmittedCount * 1000) : null;
  const ac = inA?.codecId && stats.get(inA.codecId);
  const text = lines.join("\n") + "\n" +
    (w.tiles.length > 1 ? `Total recebido: ${fmtBits(total)}\n` : "") +
    `Áudio: ${ac ? `opus ${ac.channels || 2}ch` : "—"}\n` +
    `Perdidos: ${lost} pacotes · ${dropped} quadros\n` +
    (pair?.currentRoundTripTime != null ? `Ping até o servidor: ${Math.round(pair.currentRoundTripTime * 1000)} ms\n` : "") +
    (jb != null ? `Buffer: ${jb} ms` : "");
  setWatch({ stats: text });
  if (get().appInfo.autotest) log("VIEWER", text.replace(/\n/g, " | "));
}
