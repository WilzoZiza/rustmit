// Sons de aviso: poucos e curtos. Os padrão ficam em public/sons; um arquivo com o mesmo nome em
// %APPDATA%\Transmitada\sons (pasta "sons próprios") substitui o padrão, sem reiniciar o app.
import { T, log } from "./util";
import { S } from "./settings";
import { get, type LiveItem, type User } from "./store";
import { conn } from "./conn";

export type SoundName = "alguem-transmitindo" | "voce-transmitindo" | "voce-parou" | "entrou" | "saiu" | "atualizacao";
export const SOUNDS: { id: SoundName; label: string; presence?: boolean }[] = [
  { id: "alguem-transmitindo", label: "Alguém começou a transmitir" },
  { id: "voce-transmitindo", label: "Você entrou ao vivo" },
  { id: "voce-parou", label: "Você encerrou" },
  { id: "entrou", label: "Alguém entrou na sala", presence: true },
  { id: "saiu", label: "Alguém saiu da sala", presence: true },
  { id: "atualizacao", label: "Achou versão nova" },
];
const MIME: Record<string, string> = { wav: "audio/wav", mp3: "audio/mpeg", ogg: "audio/ogg", opus: "audio/ogg", flac: "audio/flac", m4a: "audio/mp4" };
const MAX_MS = 5000;   // som próprio comprido para sozinho (aviso, não música)

const custom = new Map<string, { stamp: string; url: string }>();
async function soundUrl(name: SoundName): Promise<[string, boolean]> {
  let c: any = null;
  try { c = await T.soundGet(name); } catch {}
  const old = custom.get(name);
  if (!c) { if (old) { URL.revokeObjectURL(old.url); custom.delete(name); } return [`sons/${name}.wav`, false]; }
  if (old?.stamp === c.stamp) return [old.url, true];
  if (old) URL.revokeObjectURL(old.url);
  const url = URL.createObjectURL(new Blob([c.data], { type: MIME[c.ext] || "audio/wav" }));
  custom.set(name, { stamp: c.stamp, url });
  return [url, true];
}

// Começa baixinho (5%): quem quiser aumenta em Configurações → Sons de aviso
export const SOUND_VOL_DEFAULT = 0.05;
export const soundVolume = () => { const v = S().soundVol; return typeof v === "number" ? v : SOUND_VOL_DEFAULT; };
let lastAt = 0;
/** Toca um som de aviso. `test` (botão de testar) ignora as chaves liga/desliga e o intervalo mínimo. */
export async function playSound(name: SoundName, test = false) {
  if (!test) {
    if (S().sounds === false) return;
    if (SOUNDS.find(s => s.id === name)?.presence && S().soundsPresence === false) return;   // ligado por padrão (1.3.8+)
    if (Date.now() - lastAt < 400) return;   // dois avisos juntos viram um só
  }
  lastAt = Date.now();
  const [url, own] = await soundUrl(name);
  const autotest = !!get().appInfo.autotest;
  log(`[som] ${name}${own ? " (próprio)" : ""}${test ? " (teste)" : ""}`);
  const a = new Audio(url);
  a.volume = autotest && !test ? 0 : Math.min(1, Math.max(0, soundVolume()));
  try { await a.play(); } catch (e: any) { log("[som] não tocou", name, e.message); return; }
  setTimeout(() => { try { a.pause(); } catch {} }, MAX_MS);
}

// ---------------------------------------------------------------- avisos de presença
// Reconexões e trocas de conexão fazem a pessoa "sair e voltar" em menos de um segundo, e trocar de codec
// encerra e recomeça a transmissão: nesses casos não toca nada.
const GRACE = 3000;
const leaving = new Map<string, any>();
export function usersChanged(before: User[], after: User[]) {
  const me = conn.nick, was = new Set(before.map(u => u.nick)), now = new Set(after.map(u => u.nick));
  let joined = false;
  for (const n of now) {
    if (n === me || was.has(n)) continue;
    if (leaving.has(n)) { clearTimeout(leaving.get(n)); leaving.delete(n); continue; }   // voltou logo: nada mudou
    joined = true;
  }
  for (const n of was) {
    if (n === me || now.has(n) || leaving.has(n)) continue;
    leaving.set(n, setTimeout(() => { leaving.delete(n); if (get().connected) playSound("saiu"); }, GRACE));
  }
  if (joined) playSound("entrou");
}
const stoppedAt = new Map<string, number>();
export function livesChanged(before: LiveItem[], after: LiveItem[]) {
  const me = conn.nick, was = new Set(before.map(l => l.nick)), now = new Set(after.map(l => l.nick));
  for (const n of was) if (!now.has(n)) stoppedAt.set(n, Date.now());
  const started = [...now].filter(n => n !== me && !was.has(n) && Date.now() - (stoppedAt.get(n) || 0) > GRACE);
  if (started.length) playSound("alguem-transmitindo");
}
