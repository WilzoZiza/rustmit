// Áudio por aplicativo: cada app marcado é capturado pelo AudioHelper (WASAPI) e mixado aqui (WebAudio).
import { T, log } from "./util";
import { get, set } from "./store";
import { S, saveSettings } from "./settings";

// Apps de voz ficam desmarcados por padrão (para não transmitir a call de volta)
const VOICE_APPS = /^(discord|discordptb|discordcanary|teamspeak|ts3client_win64|zoom|skype|ms-teams|teams|whatsapp|telegram|slack|guilded|element|signal|vesktop|transmitada|electron)\.exe$/i;

let audioCtx: AudioContext | null = null;
let audioDest: MediaStreamAudioDestinationNode | null = null;
let portReady = false;
const caps = new Map<string, { exe: string; node: AudioWorkletNode; gain: GainNode; analyser: AnalyserNode }>();

export async function ensureAudio() {
  if (audioCtx) { audioCtx.resume(); return; }
  audioCtx = new AudioContext({ sampleRate: 48000, latencyHint: "interactive" });
  await audioCtx.audioWorklet.addModule("pcm-worklet.js");
  audioDest = audioCtx.createMediaStreamDestination();
  audioDest.channelCount = 2;
  if (!portReady) {
    await T.openAudioPort((key: string, pcm: ArrayBuffer) => { const c = caps.get(key); if (c) c.node.port.postMessage(pcm, [pcm]); });
    portReady = true;
  }
  T.onAudioEnded(({ key }: any) => { const c = caps.get(key); if (c) { c.node.disconnect(); caps.delete(key); } });
  audioCtx.resume();
}

// Faixa da mixagem para a transmissão (recria se tiver sido encerrada por qualquer motivo)
export function mixTrack(): MediaStreamTrack {
  if (audioDest!.stream.getAudioTracks()[0]?.readyState !== "live") {
    const nd = audioCtx!.createMediaStreamDestination(); nd.channelCount = 2;
    for (const c of caps.values()) { try { c.gain.disconnect(audioDest!); } catch {} c.gain.connect(nd); }
    audioDest = nd;
    log("faixa de áudio recriada");
  }
  return audioDest!.stream.getAudioTracks()[0];
}

// Picos por app (para os medidores do mixer)
const buf = new Float32Array(1024);
export function peaks(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const c of caps.values()) {
    c.analyser.getFloatTimeDomainData(buf);
    let p = 0; for (const v of buf) p = Math.max(p, Math.abs(v));
    out[c.exe] = Math.max(out[c.exe] || 0, p);
  }
  return out;
}

export function appChecked(a: { exe: string; self?: boolean }) {
  if (a.self) return false;
  const v = S().audioApps[a.exe];
  if (v !== undefined) return v;
  return S().includeNewApps === false ? false : !VOICE_APPS.test(a.exe);
}
export async function refreshAudioApps() {
  const r = await T.listAudioApps();
  if (r.error) log("ERRO lista de apps de áudio", r.error);
  set({ audioApps: r.apps || [] });
  return get().audioApps;
}
// Liga/desliga capturas para bater com a seleção atual
export async function syncCaptures() {
  await ensureAudio();
  const want = new Map<string, { a: any; pid: number }>();
  if (get().audioEnabled) for (const a of get().audioApps) if (appChecked(a)) for (const pid of a.pids) want.set(`${a.exe}:${pid}`, { a, pid });
  for (const [key, c] of caps) if (!want.has(key)) { T.stopAudio(key); c.node.disconnect(); caps.delete(key); }
  for (const [key, { a, pid }] of want) {
    if (caps.has(key)) continue;
    const node = new AudioWorkletNode(audioCtx!, "pcm-player", { numberOfInputs: 0, outputChannelCount: [2] });
    const gain = audioCtx!.createGain(); gain.gain.value = S().appVolume[a.exe] ?? 1;
    const analyser = audioCtx!.createAnalyser(); analyser.fftSize = 1024;
    node.connect(gain); gain.connect(analyser); gain.connect(audioDest!);
    caps.set(key, { exe: a.exe, node, gain, analyser });
    await T.startAudio(key, pid, "include");
  }
}
export function stopAllCaptures() { T.stopAllAudio(); for (const c of caps.values()) c.node.disconnect(); caps.clear(); }

export async function setAppChecked(exe: string, on: boolean) {
  await saveSettings({ audioApps: { ...S().audioApps, [exe]: on } });
  if (get().live) await syncCaptures();
}
export function setAppVolume(exe: string, v: number, persist = false) {
  for (const c of caps.values()) if (c.exe === exe) c.gain.gain.value = v;
  if (persist) saveSettings({ appVolume: { ...S().appVolume, [exe]: v } });
}
export function setAudioEnabled(on: boolean) {
  set({ audioEnabled: on });
  saveSettings({ audioEnabled: on });
}
