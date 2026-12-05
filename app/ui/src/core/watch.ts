// Assistir: recebe as telas e o áudio de uma ou mais transmissões (pessoas diferentes ao mesmo tempo, se o servidor
// permitir); cada tela pode ser ligada/desligada e cada pessoa tem o próprio volume.
import { Device } from "mediasoup-client";
import { log, fmtBits, toast } from "./util";
import { conn } from "./conn";
import { get, set, setWatch, setWL, allTiles, type LiveItem, type Tile, type WatchLive, type AppAudio } from "./store";
import { S, saveSettings } from "./settings";

export const MAX_WATCH = 4;

// Objetos de verdade (consumidores mediasoup) por transmissão — a tela só recebe streams
type W1 = { liveId: string; nick: string; device?: any; transport?: any; consumers: Map<string, any>; audio?: any; last: Record<string, any>; busy?: Promise<void>; again?: boolean };
const W = new Map<string, W1>();
let statsTimer: any = null;
const pending = new Map<string, any>();   // apelido → espera a pessoa voltar (a conexão dela caiu)
// Transmissões que acabaram: o servidor manda o "liveEnded" antes da lista nova, e o checkPending achava a mesma
// transmissão (velha) do apelido e dava "Essa transmissão já acabou" em vez de esperar a pessoa voltar.
const ended = new Set<string>();
// Mudo de cada pessoa e de cada app dela: dura a sessão, para voltar igual se a transmissão cair ou reiniciar
// (o volume fica salvo nas configurações: personVol / watchAppVol)
const mutes = new Set<string>();
const muteKey = (nick: string, exe?: string) => (exe ? `${nick}\n${exe}` : nick);
const keepMute = (key: string, on: boolean) => { if (on) mutes.add(key); else mutes.delete(key); return on; };

export function watchingId() { return W.size ? [...W.keys()][0] : null; }
// Servidor 1.1.2+ deixa assistir várias transmissões; os antigos só uma (trocar = sair da anterior)
export const canMulti = () => !!conn.me?.features?.includes?.("multiwatch");
const entry = (liveId: string) => get().watch?.lives.find(x => x.liveId === liveId);

// add = assistir junto com as que já estão abertas (senão troca)
export async function watchLive(l: LiveItem, add = false) {
  add = add && canMulti() && !!get().watch?.lives.length;
  if (add && W.has(l.id)) return;
  if (add && get().watch!.lives.filter(x => x.nick !== l.nick).length >= MAX_WATCH) return toast(`Dá para assistir até ${MAX_WATCH} transmissões ao mesmo tempo.`);
  if (!add) leaveWatch(true);
  pending.delete(l.nick);
  const e: WatchLive = { liveId: l.id, nick: l.nick, title: l.title || "", tiles: [], audio: null, apps: [], room: { owner: { nick: l.nick }, viewers: [] },
    overlay: { text: `Conectando à transmissão de ${l.nick}…`, spinner: true }, vol: S().personVol?.[l.nick] ?? 1, muted: mutes.has(muteKey(l.nick)) };
  // a mesma pessoa voltando (a conexão dela caiu) substitui o quadro antigo
  if (add) for (const x of get().watch!.lives) if (x.nick === l.nick && x.liveId !== l.id) drop(x.liveId, true);
  set(s => {
    const keep = add && s.watch ? s.watch.lives.filter(x => x.liveId !== l.id && x.nick !== l.nick) : [];
    if (keep.length) return { panel: "watch", watch: { ...s.watch!, lives: [...keep, e] } };
    return {
      panel: "watch",
      theater: S().theaterAuto ? true : s.theater,
      statsOpen: !!S().statsAuto,
      roomOpen: S().theaterAuto ? true : !!S().roomOpen,
      watch: { lives: [e], solo: null, stats: "" },
    };
  });
  const w: W1 = { liveId: l.id, nick: l.nick, consumers: new Map(), last: {} };
  W.set(l.id, w);
  try {
    const r = await conn.req("watch", { liveId: l.id, multi: canMulti() });
    if (W.get(l.id) !== w) return;               // saiu enquanto conectava
    const device = new Device();
    await device.load({ routerRtpCapabilities: r.rtpCapabilities });
    const transport = device.createRecvTransport(r.transport);
    transport.on("connect", ({ dtlsParameters }: any, cb: any, eb: any) => conn.req("connectTransport", { transportId: transport.id, dtlsParameters }).then(cb, eb));
    transport.on("connectionstatechange", (s: string) => {
      log("transporte recebimento", l.nick + ":", s);
      if (s === "failed") setWL(l.id, { overlay: { text: "Não foi possível receber o vídeo (rede bloqueando UDP/TCP para o servidor).", back: true } });
    });
    w.device = device; w.transport = transport;
    await consumeQueued(w);
    if (!statsTimer) statsTimer = setInterval(watchStats, 1000);
  } catch (e: any) {
    setWL(l.id, { overlay: { text: "Erro: " + e.message, back: true } });
  }
}

// Um "consume" de cada vez por transmissão: várias faixas novas juntas (o som de cada app chega em rajada) abriam
// pedidos em paralelo; o mesmo produtor era consumido duas vezes e o último a terminar apagava as telas do outro.
// Pedidos que chegam durante um em andamento viram um só, feito logo depois.
function consumeQueued(w: W1): Promise<void> {
  if (w.busy) { w.again = true; return w.busy; }
  w.busy = (async () => {
    try { do { w.again = false; await consumeAll(w); } while (w.again && W.get(w.liveId) === w); }
    finally { w.busy = undefined; }
  })();
  return w.busy;
}
async function consumeAll(w: W1) {
  // appAudio: o som de cada app vem separado (servidor 1.3.12+, se quem transmite manda separado); senão vem tudo junto
  const r = await conn.req("consume", { rtpCapabilities: w.device.rtpCapabilities, incremental: true, liveId: w.liveId, appAudio: true });
  if (W.get(w.liveId) !== w) return;
  const oldServer = Array.isArray(r);              // servidor de versão antiga recria tudo
  const list = oldServer ? r : r.added;
  let tiles: Tile[] = oldServer ? [] : [...(entry(w.liveId)?.tiles || [])];
  if (oldServer) { for (const c of w.consumers.values()) try { c.close(); } catch {} w.consumers.clear(); }
  let n = tiles.length;
  let audio = entry(w.liveId)?.audio || null;
  let apps: AppAudio[] = oldServer ? [] : [...(entry(w.liveId)?.apps || [])];
  for (const p of list) {
    const c = await w.transport.consume({ id: p.id, producerId: p.producerId, kind: p.kind, rtpParameters: p.rtpParameters });
    if (p.kind === "audio" && /^a:/.test(p.slot || "")) {
      const old = w.consumers.get(p.slot); if (old) try { old.close(); } catch {}
      w.consumers.set(p.slot, c);
      const prev = apps.find(a => a.slot === p.slot);
      const exe = p.exe || p.label || p.slot;
      const same = prev && prev.exe === exe;
      const app: AppAudio = { slot: p.slot, exe, name: p.label || exe.replace(/\.exe$/i, ""), icon: p.icon || null, stream: new MediaStream([c.track]),
        vol: same ? prev.vol : S().watchAppVol?.[w.nick]?.[exe] ?? 1, muted: same ? prev.muted : mutes.has(muteKey(w.nick, exe)) };
      apps = prev ? apps.map(a => (a.slot === p.slot ? app : a)) : [...apps, app];
      log("som do app", w.nick + ":", exe, p.slot);
    } else if (p.kind === "audio") {
      try { w.audio?.close(); } catch {}
      w.audio = c; audio = new MediaStream([c.track]);
    } else {
      const slot = p.slot || "video";
      const old = w.consumers.get(slot); if (old) try { old.close(); } catch {}
      w.consumers.set(slot, c);
      const prev = tiles.find(t => t.slot === slot);
      const tile: Tile = { key: `${w.liveId}:${slot}`, liveId: w.liveId, slot, label: p.label || prev?.label || `Tela ${++n}`, on: prev ? prev.on : true,
        stream: new MediaStream([c.track]), trackId: c.track.id, consumerId: c.id };
      tiles = prev ? tiles.map(t => (t.slot === slot ? tile : t)) : [...tiles, tile];
    }
    await conn.req("resume", { consumerId: c.id, liveId: w.liveId });
  }
  if (!oldServer) {
    for (const t of [...tiles, ...apps]) if (!r.slots.includes(t.slot)) { try { w.consumers.get(t.slot)?.close(); } catch {} w.consumers.delete(t.slot); }
    tiles = tiles.filter(t => r.slots.includes(t.slot));
    apps = apps.filter(a => r.slots.includes(a.slot));
    if (!r.slots.includes("audio") && w.audio) { try { w.audio.close(); } catch {} w.audio = null; audio = null; }
  }
  tiles.sort((a, b) => a.slot.localeCompare(b.slot));
  apps.sort((a, b) => +a.slot.slice(2) - +b.slot.slice(2));
  setWL(w.liveId, { tiles, audio, apps, overlay: tiles.length ? null : { text: `Aguardando o vídeo de ${w.nick}…`, spinner: true } });
}
conn.on("newProducer", ({ liveId }: any) => { const w = W.get(liveId); if (w?.transport) consumeQueued(w).catch(e => console.warn(e)); });
conn.on("producerClosed", ({ liveId, slot }: any) => {
  const w = W.get(liveId); if (!w) return;
  try { w.consumers.get(slot)?.close(); } catch {} w.consumers.delete(slot);
  const e = entry(liveId); if (!e) return;
  setWL(liveId, { tiles: e.tiles.filter(t => t.slot !== slot), apps: e.apps.filter(a => a.slot !== slot) });
  const key = `${liveId}:${slot}`;
  if (get().watch?.solo === key) setWatch({ solo: null });
});
conn.on("room", (room: any) => { if (W.has(room.liveId)) setWL(room.liveId, { room }); });
conn.on("liveEnded", ({ liveId, reason }: any) => {
  ended.add(liveId);
  const w = W.get(liveId); if (!w) return;
  const nick = w.nick;
  drop(liveId, false);
  setWL(liveId, { tiles: [], audio: null, apps: [] });
  if (reason === "caiu" || reason === "reiniciou") { setWL(liveId, { overlay: { text: `A conexão de ${nick} caiu. Esperando voltar…`, spinner: true } }); waitForNick(nick); }
  else if ((get().watch?.lives.length || 0) > 1) { removeEntry(liveId); toast(`${nick} encerrou a transmissão.`); }
  else setWL(liveId, { overlay: { text: `${nick} encerrou a transmissão.`, back: true } });
});

// ----- liga/desliga e ampliar (key = "<liveId>:<espaço>")
export async function setTileOn(key: string, on: boolean) {
  const w = get().watch; if (!w) return;
  const tiles = allTiles(w);
  const t = tiles.find(x => x.key === key); if (!t || t.on === on) return;
  const ww = W.get(t.liveId); if (!ww) return;
  if (!on && tiles.filter(x => x.on).length === 1 && tiles.length > 1) toast("Essa é a única tela ligada. Ligue outra antes, ou ela fica desligada.");
  const e = entry(t.liveId)!;
  setWL(t.liveId, { tiles: e.tiles.map(x => (x.key === key ? { ...x, on } : x)) });
  if (!on && w.solo === key) setWatch({ solo: null });
  const c = ww.consumers.get(t.slot);
  try {
    if (on) { c?.resume(); await conn.req("resume", { consumerId: t.consumerId, liveId: t.liveId }); }
    else { c?.pause(); await conn.req("pause", { consumerId: t.consumerId, liveId: t.liveId }); }
  } catch (e: any) { log("ERRO liga/desliga tela", e.message); }
}
export function toggleSolo(key: string) {
  const w = get().watch; if (!w) return;
  const t = allTiles(w).find(x => x.key === key); if (!t) return;
  if (!t.on) setTileOn(key, true);
  setWatch({ solo: get().watch!.solo === key ? null : key });
}

// Volume de cada pessoa (multiplica o volume geral do player); fica salvo pelo apelido. Só vale assistindo 2+ pessoas
// (WatchPanel): é quando ele tem controle na tela.
export function setPersonVolume(liveId: string, vol: number, persist = false) {
  const e = entry(liveId); if (!e) return;
  setWL(liveId, { vol, muted: keepMute(muteKey(e.nick), vol === 0 && e.muted) });
  if (persist) saveSettings({ personVol: { ...(S().personVol || {}), [e.nick]: vol } });
}
export function togglePersonMute(liveId: string) { const e = entry(liveId); if (e) setWL(liveId, { muted: keepMute(muteKey(e.nick), !e.muted) }); }

// Volume de cada app de quem transmite (só para você; multiplica o da pessoa e o geral); salvo por apelido + exe
export function setAppVolume(liveId: string, slot: string, vol: number, persist = false) {
  const e = entry(liveId); if (!e) return;
  const a = e.apps.find(x => x.slot === slot); if (!a) return;
  const muted = keepMute(muteKey(e.nick, a.exe), vol === 0 && a.muted);
  setWL(liveId, { apps: e.apps.map(x => (x.slot === slot ? { ...x, vol, muted } : x)) });
  if (persist) {
    const all = S().watchAppVol || {};
    saveSettings({ watchAppVol: { ...all, [e.nick]: { ...(all[e.nick] || {}), [a.exe]: vol } } });
    if (get().appInfo.autotest) log("MIXER-VIEW", e.nick, a.exe, Math.round(vol * 100) + "%");
  }
}
// Testes: quanto chegou de cada faixa de áudio (app ou a mixagem) e o nível do som
export async function audioStats() {
  const out: string[] = [];
  for (const w of W.values()) {
    if (!w.transport) continue;
    const e = entry(w.liveId), st = await w.transport.getStats();
    st.forEach((r: any) => {
      if (r.type !== "inbound-rtp" || r.kind !== "audio") return;
      const a = e?.apps.find(x => x.stream.getAudioTracks()[0]?.id === r.trackIdentifier);
      out.push(`${w.nick}:${a ? a.exe : "mixagem"} ${Math.round((r.bytesReceived || 0) / 1024)} KB nível ${(r.audioLevel ?? 0).toFixed(3)}`);
    });
  }
  return out;
}
export function toggleAppMute(liveId: string, slot: string) {
  const e = entry(liveId); if (!e) return;
  const a = e.apps.find(x => x.slot === slot); if (!a) return;
  const muted = keepMute(muteKey(e.nick, a.exe), !a.muted);
  setWL(liveId, { apps: e.apps.map(x => (x.slot === slot ? { ...x, muted } : x)) });
}

// Fecha os objetos de uma transmissão (tell = avisar o servidor)
function drop(liveId: string, tell: boolean) {
  const w = W.get(liveId); if (!w) return;
  try { w.transport?.close(); } catch {}
  W.delete(liveId);
  if (tell) conn.req("stopWatching", canMulti() ? { liveId } : {}).catch(() => {});
  if (!W.size) { clearInterval(statsTimer); statsTimer = null; }
}
function removeEntry(liveId: string) {
  set(s => {
    if (!s.watch) return {};
    const lives = s.watch.lives.filter(x => x.liveId !== liveId);
    return { watch: { ...s.watch, lives, solo: s.watch.solo?.startsWith(liveId + ":") ? null : s.watch.solo } };
  });
}
// Para de assistir uma pessoa (as outras continuam); se era a última, volta para o início
export function closeLive(liveId: string) {
  const e = entry(liveId);
  if (e) pending.delete(e.nick);
  if ((get().watch?.lives.length || 0) <= 1) return leaveToHome();
  drop(liveId, true);
  removeEntry(liveId);
}

export function leaveWatch(keepPanel = false) {
  if (W.size) {
    for (const id of [...W.keys()]) drop(id, false);
    conn.req("stopWatching").catch(() => {});
  }
  if (!keepPanel) set({ watch: null });
}
export function leaveToHome() { pending.clear(); leaveWatch(); set({ theater: false, panel: "home" }); }

// Se quem transmitia caiu, espera até 90 s a pessoa voltar e reconecta sozinho
export function waitForNick(nick: string) {
  clearTimeout(pending.get(nick));
  pending.set(nick, setTimeout(() => {
    if (!pending.has(nick)) return;
    pending.delete(nick);
    const e = get().watch?.lives.find(x => x.nick === nick);
    if (e) setWL(e.liveId, { overlay: { text: `A transmissão de ${nick} terminou.`, back: true } });
  }, 90000));
  checkPending(get().lives);
}
export function checkPending(lives: LiveItem[]) {
  for (const nick of [...pending.keys()]) {
    const l = lives.find(x => x.nick === nick && !ended.has(x.id));
    if (l) { clearTimeout(pending.get(nick)); pending.delete(nick); watchLive(l, true); }
  }
}

async function watchStats() {
  const w = get().watch; if (!w || !W.size) return;
  const many = w.lives.length > 1;
  let total = 0; const lines: string[] = []; let lost = 0, dropped = 0, any = false;
  let ping: number | null = null, jb: number | null = null, ac: any = null;
  for (const ww of W.values()) {
    if (!ww.transport) continue;
    const e = w.lives.find(x => x.liveId === ww.liveId); if (!e) continue;
    const stats = await ww.transport.getStats();
    const vids: any[] = []; let inA: any = null, pair: any = null;
    stats.forEach((r: any) => {
      if (r.type === "inbound-rtp" && r.kind === "video") vids.push(r);
      if (r.type === "inbound-rtp" && r.kind === "audio") inA = r;
      if (r.type === "candidate-pair" && r.nominated) pair = r;
    });
    for (const v of vids) {
      const prev = ww.last[v.id];
      const br = prev ? (v.bytesReceived - prev.b) * 8 / ((v.timestamp - prev.t) / 1000) : 0;
      ww.last[v.id] = { b: v.bytesReceived, t: v.timestamp };
      const tile = e.tiles.find(t => t.trackId === v.trackIdentifier);
      if (!tile) continue;              // faixa interna do servidor (medição de banda), não é uma tela
      any = true; total += br;
      lost += Math.max(0, v.packetsLost || 0); dropped += v.framesDropped || 0;
      if (jb == null && v.jitterBufferEmittedCount) jb = Math.round(v.jitterBufferDelay / v.jitterBufferEmittedCount * 1000);
      if (!tile.on) continue;
      const codec = v.codecId && stats.get(v.codecId);
      const name = many ? (e.tiles.length > 1 ? `${e.nick} · ${tile.label}` : e.nick) : e.tiles.length > 1 ? tile.label : "";
      lines.push(`${name ? name + ": " : ""}${v.frameWidth || "?"}x${v.frameHeight || "?"} @ ${Math.round(v.framesPerSecond || 0)} fps · ${codec ? codec.mimeType.split("/")[1] : "?"} · ${fmtBits(br)}`);
    }
    if (!ac && inA?.codecId) ac = stats.get(inA.codecId);
    if (ping == null && pair?.currentRoundTripTime != null) ping = Math.round(pair.currentRoundTripTime * 1000);
  }
  if (!any) return;
  const text = lines.join("\n") + "\n" +
    (lines.length > 1 ? `Total recebido: ${fmtBits(total)}\n` : "") +
    `Áudio: ${ac ? `opus ${ac.channels || 2}ch` : "—"}\n` +
    `Perdidos: ${lost} pacotes · ${dropped} quadros\n` +
    (ping != null ? `Ping até o servidor: ${ping} ms\n` : "") +
    (jb != null ? `Buffer: ${jb} ms` : "");
  setWatch({ stats: text });
  if (get().appInfo.autotest) log("VIEWER", text.replace(/\n/g, " | "));
}
