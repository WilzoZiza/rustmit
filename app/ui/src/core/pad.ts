// Jogar junto: quem assiste pede, quem transmite libera e o controle de quem assiste vira um controle de Xbox virtual
// no PC de quem transmite (AudioHelper pad + driver ViGEmBus). Até 4 pessoas (os números 0..3 vêm do servidor).
//
// Quem assiste: lê o controle pela Gamepad API do Chromium a cada 4 ms e manda o estado (formato XInput) quando muda,
// mais um "estou vivo" a cada 0,5 s (o helper solta os botões depois de 1,5 s sem nada).
// Quem transmite: recebe o estado pelo servidor e repassa ao helper; a vibração do jogo faz o caminho inverso.
import { conn } from "./conn";
import { get, set, setPad, useApp } from "./store";
import { T, log, toast, dismissToast } from "./util";
import { S, saveSettings } from "./settings";

export const VIGEM_URL = "https://github.com/nefarius/ViGEmBus/releases/latest";
export const canPad = () => !!conn.me?.features?.includes?.("pad");

// ------------------------------------------------------------------ quem transmite
// Cada número (0..3) é um controle virtual fixo = o "jogador N" do jogo (o helper liga cada um no índice certo do
// XInput). Trocar alguém de número só muda quem dirige qual controle (no servidor); quem cai deixa o lugar guardado
// (o controle continua ligado, o jogo não percebe) e volta para ele sozinho quando entra de novo.
export const canPadSlot = () => !!conn.me?.features?.includes?.("padslot");
let helper: null | Promise<boolean> = null;   // helper aberto: true = driver ok
let readyWait: null | ((ok: boolean) => void) = null;
let active = new Set<number>();               // controles ligados no helper
const lastAct = [0, 0, 0, 0];                 // último comando (fora do repouso) de cada controle, para a HUD
export const padActive = (n: number) => performance.now() - lastAct[n] < 250;

T.onPadMsg?.((l: string) => {
  const [kind, a, b, c] = l.split(" ");
  if (kind === "ready" || kind === "nodriver") {
    setPad({ driver: kind === "ready" ? "ok" : "missing" });
    readyWait?.(kind === "ready"); readyWait = null;
  } else if (kind === "rumble") conn.fire("padFx", { n: +a, b: +b, s: +c });
  else if (kind === "xi") setPad({ xi: l.split(" ").slice(1) });
  else if (kind === "on") {
    log("[controle] ligado", a, "→ jogador", +b + 1, +b === +a ? "" : "(pedido: " + (+a + 1) + ")");
    setPad({ real: { ...get().pad.real, [+a]: +b } });
  } else if (kind === "off") { const real = { ...get().pad.real }; delete real[+a]; setPad({ real }); }
  else if (kind === "erro") { log("[controle] erro", a, l); toast("Não deu para ligar o controle virtual: " + l.slice(l.indexOf(" ", 6) + 1), 6000, "error"); }
  else if (kind === "solto") log("[controle] sem sinal, botões soltos:", a);
});
T.onPadEnded?.((code: number) => { log("[controle] helper fechou:", code); helper = null; active = new Set(); setPad({ xi: [], real: {} }); readyWait?.(false); readyWait = null; });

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

// Números que ainda podem receber alguém: sem ninguém jogando, sem lugar guardado (a não ser para `nick`) e sem um
// controle deste PC naquele número do Windows
export function freeSlots(nick?: string): number[] {
  const { live, pad } = get();
  const taken = new Set<number>([...(live?.viewers || []).filter(v => v.pad != null).map(v => v.pad as number),
    ...pad.reserved.filter(r => r.nick !== nick).map(r => r.slot)]);
  return [0, 1, 2, 3].filter(n => !taken.has(n) && pad.xi[n] !== "p");
}

// Libera (on) ou tira alguém. `slot` = número escolhido na HUD; sem ele vai o último que essa pessoa usou (se estiver
// livre) ou o primeiro livre. Escolher o número de outra pessoa que joga troca as duas de lugar.
export async function grantPad(id: string, on: boolean, slot?: number) {
  const v = get().live?.viewers.find(x => x.id === id);
  try {
    if (on && !(await ensureHelper())) {
      toast("Para jogar junto, este PC precisa do driver ViGEmBus (controle virtual). Instale e tente de novo.", 10000, "error",
        { label: "Baixar driver", onClick: () => window.open(VIGEM_URL) }, "pad-driver", true);
      return;
    }
    if (on && slot == null && v?.pad == null) {
      const free = freeSlots(v?.nick), pref = v ? S().padSlots?.[v.nick] : undefined;
      slot = pref != null && free.includes(pref) ? pref : free[0];
      if (slot == null) { toast("Os 4 controles já estão em uso.", 4000, "error"); return; }
    }
    // trocar de número com um lugar guardado: quem caiu fica com o número antigo de quem trocou
    const res = get().pad.reserved.find(r => r.slot === slot);
    if (on && res && v && res.nick !== v.nick) {
      if (v.pad == null) { toast(`O jogador ${slot! + 1} está guardado para ${res.nick}.`, 4000, "error"); return; }
      setPad({ reserved: get().pad.reserved.map(r => r === res ? { ...r, slot: v.pad as number } : r) });
    }
    await conn.req("padGrant", canPadSlot() && on ? { id, on, slot } : { id, on });
    dismissAsk(id);
  } catch (e: any) { toast(e.message, 4000, "error"); }
}
export const dismissAsk = (id: string) => { setPad({ asks: get().pad.asks.filter(x => x.id !== id) }); dismissToast("pad-ask-" + id); };
export const dropReserved = (slot: number) => setPad({ reserved: get().pad.reserved.filter(r => r.slot !== slot) });

// Liga/desliga os controles conforme a lista de quem assiste (o servidor diz quem está com qual número) e os lugares
// guardados; guarda o lugar de quem sumiu da sala jogando e devolve quando a pessoa volta
let holders = new Map<string, { nick: string; slot: number }>();   // quem jogava na última lista (id → apelido, número)
const regranting = new Set<string>();
function syncHost() {
  const live = get().live, viewers = live?.viewers || [];
  const ids = new Set(viewers.map(v => v.id));
  let reserved = get().pad.reserved;
  if (live) {
    for (const [id, h] of holders) if (!ids.has(id) && !reserved.some(r => r.nick === h.nick)) {
      reserved = [...reserved.filter(r => r.slot !== h.slot), { slot: h.slot, nick: h.nick }];
      log("[controle] guardando o jogador", h.slot + 1, "para", h.nick);
    }
    // lugar guardado que alguém ocupou, ou cuja pessoa já voltou a jogar
    reserved = reserved.filter(r => !viewers.some(v => v.pad === r.slot || (v.nick === r.nick && v.pad != null)));
  } else reserved = [];
  holders = new Map(viewers.filter(v => v.pad != null).map(v => [v.id, { nick: v.nick, slot: v.pad as number }]));
  if (JSON.stringify(reserved) !== JSON.stringify(get().pad.reserved)) setPad({ reserved });
  // quem voltou: mesmo número de antes
  for (const r of reserved) {
    const v = viewers.find(x => x.nick === r.nick && x.pad == null);
    if (v && !regranting.has(v.id)) {
      regranting.add(v.id);
      log("[controle]", v.nick, "voltou: jogador", r.slot + 1);
      conn.req("padGrant", canPadSlot() ? { id: v.id, on: true, slot: r.slot } : { id: v.id, on: true })
        .catch((e: any) => log("[controle] não devolveu o lugar:", e.message)).finally(() => regranting.delete(v.id));
    }
  }
  // o último número de cada um fica salvo (a próxima vez que liberar, vai o mesmo)
  const prefs = { ...(S().padSlots || {}) };
  let changed = false;
  for (const v of viewers) if (v.pad != null && prefs[v.nick] !== v.pad) { prefs[v.nick] = v.pad; changed = true; }
  if (changed) saveSettings({ padSlots: prefs });

  const want = new Set([...viewers.filter(v => v.pad != null).map(v => v.pad as number), ...reserved.map(r => r.slot)]);
  // com alguém na sala o helper já abre: a HUD mostra os controles deste PC antes de liberar alguém
  if ((want.size || (viewers.length && canPad())) && !helper && get().pad.driver !== "missing") ensureHelper();
  for (const n of active) if (!want.has(n)) T.padCmd(`off ${n}`);
  for (const n of want) if (!active.has(n)) T.padCmd(`on ${n}`);
  active = want;
  // pedidos de quem já saiu somem
  if (get().pad.asks.some(a => !ids.has(a.id))) setPad({ asks: get().pad.asks.filter(a => ids.has(a.id)) });
}

conn.on("padAsk", ({ id, nick }: any) => {
  if (!get().live) return;
  setPad({ asks: [...get().pad.asks.filter(x => x.id !== id), { id, nick }] });
  toast(`${nick} quer jogar junto`, 10000, "info", { label: "Liberar", onClick: () => grantPad(id, true) }, "pad-ask-" + id, true);
});
conn.on("pad", ({ n, s }: any) => {
  if (!active.has(n)) return;
  if (s[0] || s[1] > 30 || s[2] > 30 || s.slice(3).some((x: number) => Math.abs(x) > 8000)) lastAct[n] = performance.now();
  T.padCmd(`s ${n} ${s.join(" ")}`);
});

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
  const before = get().pad.mine;
  setPad({ mine: { liveId, slot } });
  startPoll();
  log("[controle] liberado em", liveId, "como", slot);
  if (before?.liveId === liveId) { if (before.slot !== slot) toast(`${nick} mudou você para o jogador ${slot + 1}.`, 5000, "info"); return; }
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
  if (st.live?.viewers !== prev.live?.viewers || st.pad.reserved !== prev.pad.reserved) syncHost();
  if (!st.live && prev.live) { stopHelper(); holders = new Map(); if (st.pad.asks.length || st.pad.reserved.length) set(s => ({ pad: { ...s.pad, asks: [], reserved: [] } })); }
  const mine = st.pad.mine;
  if (mine && !st.watch?.lives.some(x => x.liveId === mine.liveId)) { setPad({ mine: null }); stopPoll(); }
});
conn.on("close", () => { stopPoll(); if (get().pad.mine) setPad({ mine: null }); });
