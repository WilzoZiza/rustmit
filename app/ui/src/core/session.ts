// Sessão: login, servidor hospedado, presença, seletor de tela, atualizações e atalho global.
import { T, log, toast } from "./util";
import { conn } from "./conn";
import { get, set, setPicker, setWL, useApp, type Source } from "./store";
import { loadSettings, saveSettings, S } from "./settings";
import { applyAppearance } from "./theme";
import { refreshAudioApps } from "./audio";
import { L, startLive, stopLive, restartLive, changeSource, addSource, recaptureForCursor } from "./live";
import { watchLive, leaveWatch, waitForNick, checkPending, watchingId } from "./watch";
import { runAutotest } from "./autotest";

// ---------------------------------------------------------------- início
export async function init() {
  const appInfo = await T.info();
  set({ appInfo });
  const s = await loadSettings();
  applyAppearance(s);
  // Depois de uma atualização, avisa uma vez
  const wasUpdated = s.lastVersion ? s.lastVersion !== appInfo.version : !!s.nick;
  if (wasUpdated) setTimeout(() => toast(`Atualizado para a versão ${appInfo.version}`, 6000, "success"), 800);
  if (s.lastVersion !== appInfo.version) saveSettings({ lastVersion: appInfo.version });
  T.onHostChanged((i: any) => setHost(i));
  T.onUpdate((u: any) => set({ update: u }));
  T.updateStatus().then((u: any) => set({ update: u }));
  // "Reiniciar e atualizar" pela bandeja ou pela notificação do Windows: mesmo caminho do botão da interface
  T.onUpdateInstallRequest?.(() => { log("atualização pedida pela bandeja/notificação"); installUpdate(); });
  T.onShortcut(() => { log("atalho global acionado"); shortcutToggle(); });
  T.onCursorRecapture?.((why: string) => recaptureForCursor(why));
  // Bandeja do Windows: o menu e a dica do ícone mostram se está ao vivo ou assistindo
  let lastTray = "";
  const sendTray = () => {
    const st = get();
    const t = { app: st.screen === "app", live: !!st.live, viewers: st.live?.viewers.length || 0, watching: st.watch?.lives.map(l => l.nick).join(", ") || "" };
    const k = JSON.stringify(t);
    if (k !== lastTray) { lastTray = k; T.trayState?.(t); }
  };
  useApp.subscribe(sendTray);
  set({ screen: "login" });
  if (appInfo.autotest === "fpsbench") return runAutotest("fpsbench");
  const nick = s.nick || "";
  if (appInfo.autotest === "hostserver") return doHost("dono-" + Math.random().toString(36).slice(2, 5));
  if (appInfo.autotest) return doLogin(appInfo.autotestServer, appInfo.autotestPassword, appInfo.autotest + "-" + Math.random().toString(36).slice(2, 5), false);
  if (s.hostEnabled && s.autoLogin && nick) doHost(nick);
  else if (s.autoLogin && s.server && s.password && nick) doLogin(s.server, s.password, nick, true);
}

// ---------------------------------------------------------------- login / hospedar
export async function doLogin(server: string, pass: string, nick: string, remember: boolean) {
  nick = nick.trim();
  set({ loginError: "", loginBusy: "login" });
  try {
    const r = await conn.open(server, pass, nick);
    if (!get().appInfo.autotest) await saveSettings({ server, nick, password: remember ? pass : "", autoLogin: remember });
    enterApp(r);
  } catch (e: any) { set({ loginError: e.message }); }
  finally { set({ loginBusy: "" }); }
}
export async function doHost(nick: string) {
  nick = nick.trim();
  set({ loginError: "" });
  if (!nick) { set({ loginError: "Escolha um apelido primeiro." }); return; }
  set({ loginBusy: "host" });
  try {
    const info = await T.hostStart({});
    if (info.error) throw new Error(info.error);
    const r = await conn.open(`127.0.0.1:${info.port}`, info.password, nick);
    await saveSettings({ nick, autoLogin: true });
    setHost(info);
    enterApp(r);
  } catch (e: any) { set({ loginError: "Não consegui ligar o servidor: " + e.message }); }
  finally { set({ loginBusy: "" }); }
}
function setHost(i: any) {
  set({ host: i && i.running ? i : null });
  if (i && get().appInfo.autotest) log("HOSTINFO", JSON.stringify({ ...i, password: "***" }));
}
export const inviteText = (i = get().host!) => `Transmitada\nServidor: ${i.address || `${i.publicIp || i.lanIp}:${i.port}`}\nSenha: ${i.password}`;
export async function copyInvite() { await T.copy(inviteText()); toast("Convite copiado! Cole no Discord/WhatsApp para os amigos.", 3500, "success"); }

function enterApp(r: any) {
  set({ screen: "app", connected: true, nick: conn.nick, lives: r.lives || [], users: r.users || [], panel: "home" });
  applyShortcutSetting(true);   // registra o atalho global salvo (se estiver ligado)
  runAutotest(get().appInfo.autotest);
}
export async function logout() {
  if (L) await stopLive();
  if (watchingId()) leaveWatch();
  conn.close();
  if (get().host) { await T.hostStop(); set({ host: null }); }
  await saveSettings({ autoLogin: false });
  set({ screen: "login", watch: null, live: null, theater: false });
}
export async function stopHosting() {
  if (L) await stopLive();
  if (watchingId()) leaveWatch();
  conn.close();
  await T.hostStop();
  set({ host: null });
  await saveSettings({ autoLogin: false });
  set({ screen: "login", watch: null, live: null, theater: false });
}

// ---------------------------------------------------------------- presença
conn.on("lives", (lives: any[]) => { set({ lives }); checkPending(lives); });
conn.on("users", (users: any[]) => set({ users }));
conn.on("close", () => {
  set({ connected: false });
  toast("Conexão com o servidor caiu. Reconectando…", 6000, "error");
  conn.reconnectLoop();
});
conn.on("reconnected", async () => {
  set({ connected: true, lives: conn.me.lives || [], users: conn.me.users || [] });
  toast("Reconectado!", 3500, "success");
  if (L) { try { await restartLive(); } catch (e: any) { toast("Não consegui retomar a transmissão: " + e.message, 6000, "error"); } }
  const w = get().watch;
  if (w && watchingId()) {
    leaveWatch(true);
    for (const l of w.lives) { setWL(l.liveId, { overlay: { text: `Reconectando à transmissão de ${l.nick}…`, spinner: true } }); waitForNick(l.nick); }
  }
});
conn.on("kicked", (msg: string) => { toast(msg, 5000, "error"); logout(); });
export { watchLive };

// ---------------------------------------------------------------- seletor de tela
let pickTimer: any = null, pickLoading = false;
export function openPicker(opts: { mode?: "add" } = {}) {
  const isLive = !!L;
  const mode = isLive && opts.mode === "add" ? "add" : isLive ? "change" : "start";
  const sel = mode === "change" && L ? (L.src as Source) : mode === "add" ? null : get().picker.sel;
  setPicker({ open: true, mode, tab: mode === "change" && L ? (L.src.type || "screen") : get().picker.tab, sel, error: null, loading: true });
  clearInterval(pickTimer);
  pickTimer = setInterval(refreshSources, 5000);
  refreshSources();
  refreshAudioApps().catch(e => log("ERRO apps de áudio", e.message));
}
export function closePicker() { setPicker({ open: false }); clearInterval(pickTimer); pickTimer = null; }
export async function refreshSources() {
  if (pickLoading) return;           // não empilha buscas (cada uma tira print de todas as janelas)
  pickLoading = true;
  try {
    const sources: Source[] = await T.getSources();
    const p = get().picker;
    let sel = p.sel;
    if (!sel && p.mode !== "add") sel = sources.find(s => s.type === "screen") || null;
    setPicker({ sources, sel, error: null, loading: false });
  } catch (e: any) {
    const msg = e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
    log("ERRO telas", msg); setPicker({ error: msg, loading: false });
  } finally { pickLoading = false; }
}
export async function share(src = get().picker.sel) {
  if (!src) return;
  const mode = get().picker.mode;
  closePicker();
  try {
    if (mode === "add" && L) await addSource(src);
    else if (L) await changeSource(src);
    else await startLive(src);
  } catch (e: any) { console.error(e); toast((L ? "Erro ao alterar: " : "Erro ao iniciar: ") + e.message, 6000, "error"); log("ERRO share", e.message); }
}

// ---------------------------------------------------------------- atalho global
export async function applyShortcutSetting(silent = false) {
  const on = S().shortcutOn && S().shortcut;
  const r = await T.setShortcut(on ? S().shortcut : null);
  if (on && !r.ok && !silent) toast(`Não consegui usar ${S().shortcut}: outro programa já usa essa combinação.`, 5000, "error");
  return { on: !!on, ok: !!r.ok };
}
let shortcutBusy = false;
function shortcutNote(body: string) {
  toast(body);
  if (S().shortcutNotify !== false) T.notify("Transmitada", body);
}
export async function shortcutToggle() {
  if (shortcutBusy || get().screen !== "app" || !conn.isOpen()) return;
  shortcutBusy = true;
  try {
    if (L) { await stopLive(); shortcutNote("Transmissão encerrada"); }
    else {
      const srcs: Source[] = await T.getSources();
      const src = srcs.find(s => s.id === S().lastSourceId) || srcs.find(s => s.type === "screen");
      if (!src) throw new Error("nenhuma tela encontrada");
      set({ audioEnabled: S().audioEnabled !== false });
      closePicker();
      await startLive(src);
      shortcutNote(`Ao vivo: ${src.name} · ${S().q.fps} fps`);
    }
  } catch (e: any) { shortcutNote("Atalho: " + e.message); log("ERRO atalho", e.message); }
  finally { shortcutBusy = false; }
}

// ---------------------------------------------------------------- atualização
export async function checkUpdate() { set({ update: await T.updateCheck() }); }
export async function installUpdate() {
  const busy = [L && "sua transmissão", get().host && "o servidor (quem estiver conectado cai e volta sozinho)"].filter(Boolean);
  if (busy.length && !confirm(`Atualizar agora vai encerrar ${busy.join(" e ")} por alguns segundos. Continuar?`)) return;
  if (L) await stopLive();
  set({ update: { ...get().update, state: "installing" } });
  await T.updateInstall();
}
