// Jogar junto com mouse e teclado (jogos simples). Quem transmite libera cada pessoa; ela ganha uma seta própria na cor
// dela (sem nome) que aparece no PC de quem transmite (AudioHelper input, por cima de tudo e fora da captura) e por cima do
// vídeo de quem assiste. O clique da pessoa vira um clique de verdade no ponto (a seta real do Windows pula até lá e
// volta) e o teclado vai para a janela em primeiro plano. Servidor com a feature "input".
//
// Quem assiste: com o mouse em cima do vídeo de quem liberou, a posição (0..1 do vídeo, por tela v0..v3), os botões, a
// roda e as teclas (scancodes) vão pelo "in" (sem resposta). Tirar o mouse do vídeo solta tudo e devolve o teclado.
//
// Mouse separado (settings.inputHook, chave na linha "Mouse e teclado"): em vez de a seta real pular, o helper põe a
// rustmit_hook.dll no jogo e o mouse/teclado de quem joga vão direto para ele; quem transmite continua com a seta, o
// teclado e o foco livres (técnica do Bapsec, do amigo do usuário, feita para o Mewgenics). Só em jogo sem anticheat.
import { conn } from "./conn";
import { get, setPad, useApp } from "./store";
import { T, log, toast } from "./util";

export const canInput = () => !!conn.me?.features?.includes?.("input");
export const hookWanted = () => !!(get().settings.inputHook || get().appInfo?.autotestHook);

// Em que jogo a DLL está agora (a chave mostra o nome)
export const hook = { game: "" };
const hookListeners = new Set<() => void>();
export const onHook = (f: () => void) => { hookListeners.add(f); return () => { hookListeners.delete(f); }; };
const hookEmit = (game: string) => { hook.game = game; hookListeners.forEach(f => f()); };
T.onInputMsg?.((l: string) => {
  const p = l.split(" ");
  if (p[0] !== "hook") return;
  const exe = p.slice(3).join(" ");
  if (p[1] === "ok") {
    hookEmit(exe);
    toast(`Mouse separado no ${exe}: a sua seta e o seu teclado continuam livres.`, 5000, "success");
  } else if (p[1] === "erro") {
    // "hook erro <exe> <motivo>" (o nome do .exe pode ter espaço)
    const m = l.match(/^hook erro (.+?\.exe) (.*)$/i);
    toast(m ? `O mouse separado não funciona no ${m[1]}: ${m[2]}.` : `O mouse separado não funcionou: ${p.slice(2).join(" ")}.`, 7000, "error");
  } else if (p[1] === "fim" && hook.game === exe) hookEmit("");
});

// Cor da seta de cada pessoa (igual em todo mundo: vem do apelido)
const PALETTE = ["#3fd17a", "#f0a73a", "#4aa8ff", "#ff5c8a", "#b07cff", "#2fd4d4", "#ff7a45", "#c8d43f"];
export function cursorColor(nick: string) {
  let h = 0;
  for (const ch of nick) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

// ------------------------------------------------------------------ quem transmite
let started = false;
const ids = new Map<string, number>();     // pessoa → número da seta no helper (0..15)
const lastIn = new Map<string, number>();  // última vez que a pessoa clicou/apertou algo (pontinho da HUD)
export const inputActive = (id: string) => performance.now() - (lastIn.get(id) || -1e9) < 250;

T.onInputEnded?.((code: number) => { log("[mouse] helper fechou:", code); started = false; ids.clear(); hookEmit(""); });
T.onInputCut?.(() => {
  const on = (get().live?.viewers || []).filter(v => v.input);
  for (const v of on) grantInput(v.id, false);
  if (on.length) toast("Mouse e teclado tirados de todos (Ctrl+Alt+Backspace).", 4000);
});

function syncHost() {
  const want = (get().live?.viewers || []).filter(v => v.input);
  if (want.length && !started) {
    started = true;
    T.inputStart?.().catch((e: any) => { started = false; log("[mouse] não abriu:", e.message); });
    T.inputCmd(`hookmode ${hookWanted() ? 1 : 0}`);
  }
  for (const [id, n] of ids) if (!want.some(v => v.id === id)) { T.inputCmd(`off ${n}`); ids.delete(id); lastIn.delete(id); }
  for (const v of want) if (!ids.has(v.id)) {
    const used = new Set(ids.values());
    const n = [...Array(16).keys()].find(i => !used.has(i));
    if (n == null) continue;
    ids.set(v.id, n);
    T.inputCmd(`who ${n} ${cursorColor(v.nick).slice(1)} ${v.nick}`);
  }
  if (!want.length && started) { started = false; ids.clear(); T.inputStop?.(); hookEmit(""); }
}

export async function grantInput(id: string, on: boolean) {
  try { await conn.req("inputGrant", { id, on }); }
  catch (e: any) { toast(e.message, 4000, "error"); }
}

conn.on("in", (d: any) => {
  const n = ids.get(d.id); if (n == null) return;
  if (d.t === "m") {
    const src = get().live?.sources.find(s => s.slot === d.sp); if (!src) return;
    T.inputCmd(`m ${n} ${src.id} ${(+d.x).toFixed(5)} ${(+d.y).toFixed(5)}`);
    return;
  }
  if (d.t === "h") return T.inputCmd(`hide ${n}`);
  if (d.t === "p") return T.inputCmd(`ping ${n}`);
  lastIn.set(d.id, performance.now());
  if (d.t === "b") T.inputCmd(`b ${n} ${d.b} ${d.d}`);
  else if (d.t === "w") T.inputCmd(`wh ${n} ${d.d}`);
  else if (d.t === "k") T.inputCmd(`k ${n} ${d.c} ${d.e} ${d.d}`);
});

// ------------------------------------------------------------------ quem assiste
// KeyboardEvent.code → [scancode, estendida] (conjunto 1 do PC; o teclado ABNT2 entra pelas teclas físicas)
const K: Record<string, [number, number]> = {
  Escape: [0x01, 0], Minus: [0x0c, 0], Equal: [0x0d, 0], Backspace: [0x0e, 0], Tab: [0x0f, 0], BracketLeft: [0x1a, 0],
  BracketRight: [0x1b, 0], Enter: [0x1c, 0], ControlLeft: [0x1d, 0], Semicolon: [0x27, 0], Quote: [0x28, 0], Backquote: [0x29, 0],
  ShiftLeft: [0x2a, 0], Backslash: [0x2b, 0], Comma: [0x33, 0], Period: [0x34, 0], Slash: [0x35, 0], ShiftRight: [0x36, 0],
  NumpadMultiply: [0x37, 0], AltLeft: [0x38, 0], Space: [0x39, 0], CapsLock: [0x3a, 0], NumLock: [0x45, 1], ScrollLock: [0x46, 0],
  Numpad7: [0x47, 0], Numpad8: [0x48, 0], Numpad9: [0x49, 0], NumpadSubtract: [0x4a, 0], Numpad4: [0x4b, 0], Numpad5: [0x4c, 0],
  Numpad6: [0x4d, 0], NumpadAdd: [0x4e, 0], Numpad1: [0x4f, 0], Numpad2: [0x50, 0], Numpad3: [0x51, 0], Numpad0: [0x52, 0],
  NumpadDecimal: [0x53, 0], IntlBackslash: [0x56, 0], F11: [0x57, 0], F12: [0x58, 0], IntlRo: [0x73, 0], NumpadComma: [0x7e, 0],
  NumpadEnter: [0x1c, 1], ControlRight: [0x1d, 1], NumpadDivide: [0x35, 1], PrintScreen: [0x37, 1], AltRight: [0x38, 1],
  Home: [0x47, 1], ArrowUp: [0x48, 1], PageUp: [0x49, 1], ArrowLeft: [0x4b, 1], ArrowRight: [0x4d, 1], End: [0x4f, 1],
  ArrowDown: [0x50, 1], PageDown: [0x51, 1], Insert: [0x52, 1], Delete: [0x53, 1], ContextMenu: [0x5d, 1],
};
"1234567890".split("").forEach((c, i) => { K["Digit" + c] = [0x02 + i, 0]; });
[["QWERTYUIOP", 0x10], ["ASDFGHJKL", 0x1e], ["ZXCVBNM", 0x2c]].forEach(([row, base]) =>
  (row as string).split("").forEach((c, i) => { K["Key" + c] = [(base as number) + i, 0]; }));
for (let i = 1; i <= 10; i++) K["F" + i] = [0x3a + i, 0];
export const scanOf = (code: string) => K[code];

export const sendIn = (liveId: string, d: Record<string, any>) => conn.fire("in", { l: liveId, ...d });

// Teclas/botões seguros agora (para soltar ao sair do vídeo) e o "ainda estou aqui" enquanto segura algo
export const held = { keys: new Set<string>(), buttons: new Set<number>() };
let pingTimer: any = null, heldLive = "";
export function holdChanged(liveId: string) {
  heldLive = liveId;
  const any = held.keys.size + held.buttons.size > 0;
  if (any && !pingTimer) pingTimer = setInterval(() => sendIn(heldLive, { t: "p" }), 1000);
  if (!any && pingTimer) { clearInterval(pingTimer); pingTimer = null; }
}
export function releaseAll(liveId: string) {
  for (const code of held.keys) { const s = K[code]; if (s) sendIn(liveId, { t: "k", c: s[0], e: s[1], d: 0 }); }
  for (const b of held.buttons) sendIn(liveId, { t: "b", b, d: 0 });
  held.keys.clear(); held.buttons.clear();
  holdChanged(liveId);
}

export function leaveInput() {
  const liveId = get().pad.input; if (!liveId) return;
  releaseAll(liveId); sendIn(liveId, { t: "h" });
  setPad({ input: null });
  conn.req("inputLeave", { liveId }).catch(() => {});
}

conn.on("inputGrant", ({ liveId, on }: any) => {
  const nick = get().watch?.lives.find(x => x.liveId === liveId)?.nick || "Quem transmite";
  const mine = get().pad.input;
  log("[mouse] liberado em", liveId, on);
  if (on) {
    if (mine === liveId) return;
    setPad({ input: liveId });
    toast(`Você pode usar mouse e teclado no PC de ${nick}: passe o mouse em cima do vídeo.`, 6000, "success");
  } else if (mine === liveId) {
    releaseAll(liveId);
    setPad({ input: null });
    toast(`${nick} tirou seu mouse e teclado.`, 4000);
  }
});

// Setas dos outros que estão usando mouse e teclado (desenhadas por cima do vídeo)
export type Cur = { nick: string; sp: string; x: number; y: number };
export const cursors = new Map<string, Map<string, Cur>>();   // liveId → (pessoa → seta)
let version = 0;
const listeners = new Set<() => void>();
export const cursorsVersion = () => version;
export const onCursors = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
const emit = () => { version++; listeners.forEach(f => f()); };
conn.on("cursor", (d: any) => {
  let m = cursors.get(d.liveId);
  if (!m) cursors.set(d.liveId, m = new Map());
  if (d.t === "h") m.delete(d.id); else m.set(d.id, { nick: d.nick, sp: d.sp, x: d.x, y: d.y });
  emit();
});

// ------------------------------------------------------------------ limpeza
useApp.subscribe((st, prev) => {
  if (st.live?.viewers !== prev.live?.viewers) syncHost();
  if (!st.live && prev.live && started) { started = false; ids.clear(); T.inputStop?.(); hookEmit(""); }
  if (!!st.settings.inputHook !== !!prev.settings.inputHook && started) {
    T.inputCmd(`hookmode ${hookWanted() ? 1 : 0}`);
    if (!hookWanted()) hookEmit("");
  }
  const mine = st.pad.input;
  if (mine && !st.watch?.lives.some(x => x.liveId === mine)) { releaseAll(mine); setPad({ input: null }); }
  // setas de quem saiu ou perdeu o mouse/teclado somem
  let changed = false;
  for (const [liveId, m] of cursors) {
    const room = st.watch?.lives.find(x => x.liveId === liveId)?.room;
    for (const id of m.keys()) if (!room?.viewers.some(v => v.id === id && v.input)) { m.delete(id); changed = true; }
  }
  if (changed) emit();
});
conn.on("close", () => { if (get().pad.input) setPad({ input: null }); held.keys.clear(); held.buttons.clear(); holdChanged(heldLive); });
