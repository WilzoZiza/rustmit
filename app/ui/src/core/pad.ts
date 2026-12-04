// Jogar junto: quem assiste pede, quem transmite libera e o controle de quem assiste vira um controle de Xbox virtual
// no PC de quem transmite (AudioHelper pad + driver ViGEmBus). Até 4 pessoas (os números 0..3 vêm do servidor).
//
// Quem assiste: lê o controle pela Gamepad API do Chromium a cada 4 ms e manda o estado (formato XInput) quando muda,
// mais um "estou vivo" a cada 0,5 s (o helper solta os botões depois de 1,5 s sem nada).
// Quem transmite: recebe o estado pelo servidor e repassa ao helper; a vibração do jogo faz o caminho inverso.
import { conn } from "./conn";
import { get, set, setPad, useApp } from "./store";
import { T, log, toast, dismissToast } from "./util";

export const VIGEM_URL = "https://github.com/nefarius/ViGEmBus/releases/latest";
export const canPad = () => !!conn.me?.features?.includes?.("pad");

// ------------------------------------------------------------------ quem transmite
let helper: null | Promise<boolean> = null;   // helper aberto: true = driver ok
let readyWait: null | ((ok: boolean) => void) = null;
let active = new Set<number>();               // controles ligados no helper

T.onPadMsg?.((l: string) => {
  const [kind, a, b, c] = l.split(" ");
  if (kind === "ready" || kind === "nodriver") {
    setPad({ driver: kind === "ready" ? "ok" : "missing" });
    readyWait?.(kind === "ready"); readyWait = null;
  } else if (kind === "rumble") conn.fire("padFx", { n: +a, b: +b, s: +c });
  else if (kind === "on") log("[controle] ligado", a, "→ jogador", +b + 1);
  else if (kind === "erro") { log("[controle] erro", a, l); toast("Não deu para ligar o controle virtual: " + l.slice(l.indexOf(" ", 6) + 1), 6000, "error"); }
  else if (kind === "solto") log("[controle] sem sinal, botões soltos:", a);
});
T.onPadEnded?.((code: number) => { log("[controle] helper fechou:", code); helper = null; active = new Set(); readyWait?.(false); readyWait = null; });

// Abre o helper (uma vez) e espera ele dizer se o driver existe
function ensureHelper(): Promise<boolean> {
  if (helper) return helper;
  helper = new Promise<boolean>((resolve) => {
    readyWait = resolve;
    T.padStart().catch((e: any) => { log("[controle] não abriu:", e.message); resolve(false); });
    setTimeout(() => { if (readyWait === resolve) { readyWait = null; resolve(false); } }, 5000);
  }).then((ok) => { if (!ok) helper = null; return ok; });
  return helper;
}
function stopHelper() {
  if (!helper && !active.size) return;
  helper = null; active = new Set();
  T.padStop?.();
}

export async function grantPad(id: string, on: boolean) {
  try {
    if (on && !(await ensureHelper())) {
      toast("Para jogar junto, este PC precisa do driver ViGEmBus (controle virtual). Instale e tente de novo.", 10000, "error",
        { label: "Baixar driver", onClick: () => window.open(VIGEM_URL) }, "pad-driver", true);
      return;
    }
    await conn.req("padGrant", { id, on });
    dismissAsk(id);
  } catch (e: any) { toast(e.message, 4000, "error"); }
}
export const dismissAsk = (id: string) => { setPad({ asks: get().pad.asks.filter(x => x.id !== id) }); dismissToast("pad-ask-" + id); };

// Liga/desliga os controles conforme a lista de quem assiste (o servidor diz quem está com qual número)
function syncHost() {
  const live = get().live;
  const want = new Set((live?.viewers || []).filter(v => v.pad != null).map(v => v.pad as number));
  if (want.size && !helper) ensureHelper();
  for (const n of active) if (!want.has(n)) T.padCmd(`off ${n}`);
  for (const n of want) if (!active.has(n)) T.padCmd(`on ${n}`);
  active = want;
  // pedidos de quem já saiu somem
  const ids = new Set((live?.viewers || []).map(v => v.id));
  if (get().pad.asks.some(a => !ids.has(a.id))) setPad({ asks: get().pad.asks.filter(a => ids.has(a.id)) });
}

conn.on("padAsk", ({ id, nick }: any) => {
  if (!get().live) return;
  setPad({ asks: [...get().pad.asks.filter(x => x.id !== id), { id, nick }] });
  toast(`${nick} quer jogar junto`, 10000, "info", { label: "Liberar", onClick: () => grantPad(id, true) }, "pad-ask-" + id, true);
});
conn.on("pad", ({ n, s }: any) => { if (active.has(n)) T.padCmd(`s ${n} ${s.join(" ")}`); });

// ------------------------------------------------------------------ quem assiste
// Gamepad API (mapeamento "standard") → botões do XInput
const BTN: [number, number][] = [[0, 0x1000], [1, 0x2000], [2, 0x4000], [3, 0x8000], [4, 0x100], [5, 0x200], [8, 0x20], [9, 0x10],
  [10, 0x40], [11, 0x80], [12, 0x1], [13, 0x2], [14, 0x4], [15, 0x8], [16, 0x400]];
const trig = (b?: GamepadButton) => Math.round(Math.min(1, Math.max(0, b?.value || 0)) * 255);
// eixo -1..1 → i16 (o Y do navegador cresce para baixo; no XInput para cima). Passos de 64: o ruído do analógico não
// vira dezenas de mensagens por segundo.
const axis = (v: number, inv = false) => Math.max(-32768, Math.min(32767, Math.round(((inv ? -v : v) || 0) * 511) * 64));
export function readPad(g: Gamepad): number[] {
  let b = 0;
  for (const [i, m] of BTN) if (g.buttons[i]?.pressed) b |= m;
  return [b, trig(g.buttons[6]), trig(g.buttons[7]), axis(g.axes[0]), axis(g.axes[1], true), axis(g.axes[2]), axis(g.axes[3], true)];
}
// Primeiro controle conectado (de preferência com o mapeamento padrão; o virtual do próprio PC fica de fora)
function pickPad(): Gamepad | null {
  const list = [...(navigator.getGamepads?.() || [])].filter((g): g is Gamepad => !!g && g.connected);
  return list.find(g => g.mapping === "standard") || list[0] || null;
}

// "Xbox 360 Controller (XInput STANDARD GAMEPAD)" → "Xbox 360 Controller"; "Unknown Gamepad (Vendor: 2dc8 ...)" → fabricante
const VENDORS: Record<string, string> = { "045e": "Xbox", "054c": "PlayStation", "057e": "Nintendo", "2dc8": "8BitDo", "046d": "Logitech", "0f0d": "Hori", "0e6f": "PDP", "24c6": "PowerA" };
function padName(g: Gamepad) {
  const n = g.id.replace(/\s*\(.*$/, "").trim();
  const v = /Vendor: ([0-9a-f]{4})/i.exec(g.id)?.[1]?.toLowerCase();
  return !n || /^unknown/i.test(n) ? `Controle ${v && VENDORS[v] ? VENDORS[v] : "genérico"}` : n;
}

let timer: any = null, lastSent = "", lastAt = 0, padIdx = -1;
function poll() {
  const mine = get().pad.mine;
  if (!mine) return stopPoll();
  const g = pickPad();
  const name = g ? padName(g) : "", odd = !!g && g.mapping !== "standard";
  if (name !== get().pad.device || odd !== get().pad.odd) {
    setPad({ device: name, odd });
    if (g) log("[controle] usando", g.id, "mapeamento:", g.mapping || "nenhum");
  }
  padIdx = g ? g.index : -1;
  // Sem o mapeamento "standard" (controle em modo DirectInput, ex.: 8BitDo fora do modo Xbox) cada marca põe os botões
  // e eixos num lugar: um analógico parado chegava como "todo para cima". Melhor não mandar nada do que girar a câmera.
  const s = g && !odd ? readPad(g) : [0, 0, 0, 0, 0, 0, 0];
  const key = s.join(" "), now = performance.now();
  if (key !== lastSent || now - lastAt > 500) {
    conn.fire("pad", { l: mine.liveId, s });
    lastSent = key; lastAt = now;
  }
}
function startPoll() { if (!timer) { lastSent = ""; timer = setInterval(poll, 4); } }
function stopPoll() { if (timer) { clearInterval(timer); timer = null; } }

export async function askPad(liveId: string) {
  try { await conn.req("padAsk", { liveId }); toast("Pedido enviado. Espere quem transmite liberar.", 4000); }
  catch (e: any) { toast(e.message, 4000, "error"); }
}
export function leavePad() {
  const mine = get().pad.mine; if (!mine) return;
  conn.fire("pad", { l: mine.liveId, s: [0, 0, 0, 0, 0, 0, 0] });   // solta tudo antes de sair
  setPad({ mine: null });
  stopPoll();
  conn.req("padLeave", { liveId: mine.liveId }).catch(() => {});
}

conn.on("padGrant", ({ liveId, slot }: any) => {
  const nick = get().watch?.lives.find(x => x.liveId === liveId)?.nick || "Quem transmite";
  if (slot == null) {
    if (get().pad.mine?.liveId === liveId) { setPad({ mine: null }); stopPoll(); toast(`${nick} tirou seu controle.`, 4000); }
    return;
  }
  setPad({ mine: { liveId, slot } });
  startPoll();
  log("[controle] liberado em", liveId, "como", slot);
  toast(pickPad() ? `Você pode jogar! Seu controle é o jogador ${slot + 1} no PC de ${nick}.`
    : `Você pode jogar! Conecte um controle e aperte um botão.`, 6000, "success");
});
conn.on("padRumble", ({ liveId, b, s }: any) => {
  if (get().pad.mine?.liveId !== liveId || padIdx < 0) return;
  const g = navigator.getGamepads?.()[padIdx] as any;
  const act = g?.vibrationActuator; if (!act) return;
  if (!b && !s) act.reset?.().catch?.(() => {});
  else act.playEffect?.("dual-rumble", { duration: 2000, strongMagnitude: b / 255, weakMagnitude: s / 255 }).catch?.(() => {});
});

// ------------------------------------------------------------------ limpeza
useApp.subscribe((st, prev) => {
  if (st.live?.viewers !== prev.live?.viewers) syncHost();
  if (!st.live && prev.live) { stopHelper(); if (st.pad.asks.length) set(s => ({ pad: { ...s.pad, asks: [] } })); }
  const mine = st.pad.mine;
  if (mine && !st.watch?.lives.some(x => x.liveId === mine.liveId)) { setPad({ mine: null }); stopPoll(); }
});
conn.on("close", () => { stopPoll(); if (get().pad.mine) setPad({ mine: null }); });
