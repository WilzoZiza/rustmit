// Sessão: login, servidor hospedado, presença, seletor de tela, atualizações e atalho global.
import { T, log, toast, dismissToast } from "./util";
import { conn } from "./conn";
import { get, set, setPicker, setWL, useApp, type Source, type RoomStatus, type User } from "./store";
import { loadSettings, saveSettings, S } from "./settings";
import { applyAppearance } from "./theme";
import { refreshAudioApps } from "./audio";
import { L, startLive, stopLive, restartLive, changeSource, addSource, recaptureForCursor } from "./live";
import { watchLive, leaveWatch, waitForNick, checkPending, watchingId } from "./watch";
import { runAutotest } from "./autotest";
import { rememberRoom, peekRoom } from "./rooms";
import { usersChanged, livesChanged, playSound } from "./sounds";

// ---------------------------------------------------------------- início
export async function init() {
  const appInfo = await T.info();
  set({ appInfo });
  const s = await loadSettings();
  applyAppearance(s);
  // Depois de uma atualização, avisa uma vez
  const wasUpdated = s.lastVersion ? s.lastVersion !== appInfo.version : !!s.nick;
  // Novidades desta versão: ficam no menu (versão no topo da barra lateral); o aviso só oferece abrir
  T.notesCurrent?.().then((n: any) => { if (n?.list?.length) set({ currentNotes: n }); });
  T.onNotesOpen?.((which: "current" | "update") => openNotes(which));
  if (wasUpdated) setTimeout(() => toast(`Atualizado para a versão ${appInfo.version}`, 8000, "success",
    { label: "Novidades", onClick: () => openNotes("current") }), 800);
  if (s.lastVersion !== appInfo.version) saveSettings({ lastVersion: appInfo.version });
  T.onHostChanged((i: any) => setHost(i));
  T.onUpdate((u: any) => onUpdateStatus(u));
  T.updateStatus().then((u: any) => onUpdateStatus(u));
  // "Reiniciar e atualizar" pela bandeja ou pela notificação do Windows: mesmo caminho do botão da interface
  T.onUpdateInstallRequest?.(() => { log("atualização pedida pela bandeja/notificação"); installUpdate(); });
  T.onShortcut(() => { log("atalho global acionado"); shortcutToggle(); });
  T.onCursorRecapture?.((why: string) => recaptureForCursor(why));
  // Bandeja do Windows: o menu e a dica do ícone mostram se está ao vivo ou assistindo
  let lastTray = "";
  const sendTray = () => {
    const st = get();
    const t = { app: st.screen === "app", live: !!st.live, srcIds: st.live?.sources.map(x => x.id) || [], viewers: st.live?.viewers.length || 0, watching: st.watch?.lives.map(l => l.nick).join(", ") || "" };
    const k = JSON.stringify(t);
    if (k !== lastTray) { lastTray = k; T.trayState?.(t); }
  };
  useApp.subscribe(sendTray);
  set({ screen: "login" });
  if (appInfo.autotest === "fpsbench") return runAutotest("fpsbench");
  const nick = s.nick || "";
  if (appInfo.autotest === "rooms" || appInfo.autotest === "loginsettings" || appInfo.autotest === "autostart" || appInfo.autotest === "soundszip" || appInfo.autotest === "soundspack") return runAutotest(appInfo.autotest);   // começam na tela inicial
  if (["hostserver", "hostpass", "update", "hostjoin"].includes(appInfo.autotest)) return doHost(appInfo.autotestNick || "dono-" + Math.random().toString(36).slice(2, 5));
  if (appInfo.autotest) return doLogin(appInfo.autotestServer, appInfo.autotestPassword, appInfo.autotestNick || appInfo.autotest + "-" + Math.random().toString(36).slice(2, 5), false);
  if (s.hostEnabled && s.autoLogin && nick) doHost(nick);
  else if (s.autoLogin && s.server && s.password && nick) doLogin(s.server, s.password, nick, true);
}

// ---------------------------------------------------------------- login / hospedar
export async function doLogin(server: string, pass: string, nick: string, remember: boolean) {
  nick = nick.trim();
  sharedNick = "";
  set({ loginError: "", loginBusy: "login" });
  try {
    const r = await conn.open(server, pass, nick);
    if (!get().appInfo.autotest) await saveSettings({ server, nick, password: remember ? pass : "", autoLogin: remember });
    if (!get().appInfo.autotest) await rememberRoom(server, remember ? pass : "");
    enterApp(r);
  } catch (e: any) { set({ loginError: e.message }); }
  finally { set({ loginBusy: "" }); }
}
export async function doHost(nick: string) {
  nick = nick.trim();
  set({ loginError: "" });
  if (!nick) { set({ loginError: "Escolha um apelido primeiro." }); return; }
  set({ loginBusy: "host" });
  sharedNick = "";
  try {
    const info = await T.hostStart({});
    if (info.error) {
      // portas ocupadas: se for o servidor do outro app (Transmit ↔ Rustmit) neste PC, entra nele
      if (info.busy && await joinLocalServer(nick, info.busy)) return;
      throw new Error(info.error);
    }
    const r = await conn.open(`127.0.0.1:${info.port}`, info.password, nick);
    await saveSettings({ nick, autoLogin: true });
    setHost(info);
    enterApp(r);
  } catch (e: any) { set({ loginError: "Não consegui ligar o servidor: " + e.message }); }
  finally { set({ loginBusy: "" }); }
}
// O outro app (Transmit ↔ Rustmit: mesmo servidor, protocolo e portas) já hospeda neste PC. Em vez de falhar, entra
// no servidor dele, como dono (a conexão vem do próprio PC). O main.js manda as senhas possíveis (a do settings.json
// do outro app e a deste) e o "peek" confere sem entrar. Se o apelido já está lá dentro (o Rustmit copia o login do
// Transmit), entra como "apelido (Rustmit)": com o mesmo apelido um app esconderia a transmissão do outro como "sua".
// Não vira "Seu servidor" aqui (quem desliga/troca a senha é o app que hospeda).
let sharedNick = "";   // o apelido de verdade quando entrou com o nome do app junto (trocar de sala volta a ele)
async function joinLocalServer(nick: string, busy: { port: number; other: string; passwords: string[] }) {
  const server = `127.0.0.1:${busy.port}`;
  for (const pass of busy.passwords || []) {
    const p = await peekRoom(server, pass);
    if (p.status !== "on" || p.needPass) continue;
    const tag = ` (${get().appInfo.name || "app"})`;
    const as = p.users?.includes(nick) ? nick.slice(0, 24 - tag.length).trim() + tag : nick;
    let r: any;
    try { r = await conn.open(server, pass, as); }
    catch (e: any) { if (/senha/i.test(e.message)) continue; throw e; }   // servidor antigo sem "peek": tenta a próxima
    log(`servidor do ${busy.other} já ligado neste PC (porta ${busy.port}): entrei nele como ${as}`);
    sharedNick = as !== nick ? nick : "";
    // continua "hospedar" ligado: na próxima vez hospeda de novo (ou entra no do outro app, se ele ainda estiver hospedando)
    if (!get().appInfo.autotest) await saveSettings({ nick, autoLogin: true, hostEnabled: true });
    enterApp(r);
    toast(`O ${busy.other} já está hospedando o servidor neste PC: você entrou nele${as !== nick ? ` como "${as}"` : ""}.`, 8000, "success");
    return true;
  }
  return false;
}
function setHost(i: any) {
  set({ host: i && i.running ? i : null });
  if (i && get().appInfo.autotest) log("HOSTINFO", JSON.stringify({ ...i, password: "***" }));
}
export const inviteText = (i = get().host!) => `Rustmit\nServidor: ${i.address || `${i.publicIp || i.lanIp}:${i.port}`}\nSenha: ${i.password}`;
export async function copyInvite() { await T.copy(inviteText()); toast("Convite copiado! Cole no Discord/WhatsApp para os amigos.", 3500, "success"); }

function enterApp(r: any) {
  set({ screen: "app", connected: true, nick: conn.nick, lives: r.lives || [], users: r.users || [], panel: "home" });
  applyShortcutSetting(true);   // registra o atalho global salvo (se estiver ligado)
  if (get().appInfo.autotest !== "rooms") runAutotest(get().appInfo.autotest);   // o de salas já está rodando
}
export async function logout() {
  if (L) await stopLive();
  if (watchingId()) leaveWatch();
  conn.close();
  if (get().host) { await T.hostStop(); set({ host: null }); }
  await saveSettings({ autoLogin: false });
  set({ screen: "login", watch: null, live: null, theater: false });
}
// Seletor de salas: sai da atual (encerrando o que estiver aberto) e entra na escolhida
export async function switchRoom(room: RoomStatus) {
  if (!room.password) return toast("Essa sala não tem a senha salva: saia e entre por ela na tela inicial.", 5000, "error");
  const busy = [L && "sua transmissão", watchingId() && "o que você está assistindo", get().host && "o seu servidor (quem estiver nele cai)"].filter(Boolean);
  if (busy.length && !confirm(`Trocar de sala vai encerrar ${busy.join(", ")}. Continuar?`)) return;
  const nick = sharedNick || get().nick || S().nick || "";
  if (L) await stopLive();
  if (watchingId()) leaveWatch();
  conn.close();
  if (get().host) { await T.hostStop(); set({ host: null }); await saveSettings({ hostEnabled: false }); }
  set({ watch: null, live: null, theater: false, connected: false, screen: "login" });
  await doLogin(room.server, room.password, nick, true);
}
// Trocar a senha do seu servidor: reinicia o servidor com a senha nova (todo mundo cai, inclusive o que você
// transmite ou assiste) e você entra de novo sozinho. Os amigos precisam da senha nova (o convite já sai com ela).
export async function changeHostPassword(password: string) {
  password = password.trim();
  if (password.length < 4 || /\s/.test(password)) { toast("A senha precisa ter pelo menos 4 caracteres, sem espaços.", 4000, "error"); return false; }
  if (!get().host) return false;
  if (password === get().host!.password) { toast("Essa já é a senha do servidor.", 3000); return false; }
  const nick = get().nick || S().nick || "";
  if (L) await stopLive();
  if (watchingId()) leaveWatch();
  conn.close();
  set({ watch: null, live: null, theater: false, connected: false });
  let info = await T.hostPassword(password);
  if (info?.error || !info?.running) {
    log("ERRO trocar senha do servidor", info?.error);
    const st = await T.hostStatus();
    if (!st?.running) {   // o servidor não voltou: volta para a tela inicial
      set({ host: null, screen: "login", loginError: "Não consegui religar o servidor com a senha nova: " + (info?.error || "erro") });
      return false;
    }
    toast(info?.error || "Não consegui trocar a senha.", 5000, "error");
    info = st;   // continua com a senha antiga
  }
  try {
    const r = await conn.open(`127.0.0.1:${info.port}`, info.password, nick);
    setHost(info);
    set({ screen: "app", connected: true, nick: conn.nick, lives: r.lives || [], users: r.users || [] });
    if (info.password === password) toast("Senha trocada. Todos caíram: mande o convite novo para os amigos.", 8000, "success", { label: "Copiar convite", onClick: () => copyInvite() });
    return true;
  } catch (e: any) {
    set({ host: null, screen: "login", loginError: "Não consegui entrar no servidor depois de trocar a senha: " + e.message });
    return false;
  }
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
conn.on("lives", (lives: any[]) => { livesChanged(get().lives, lives); set({ lives }); checkPending(lives); });
conn.on("users", (users: any[]) => { usersChanged(get().users, users); set({ users }); });
conn.on("close", () => {
  if (!conn.wanted) return;   // saída de propósito (sair, ser tirado da sala)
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
// O dono da sala tirou você: volta para a tela inicial sem tentar reconectar
conn.on("removed", async (d: any) => {
  const by = d?.by || "O dono da sala";
  log("tirado da sala por", by);
  conn.wanted = false;
  await logout();
  set({ loginError: `${by} tirou você da sala.` });
  toast(`${by} tirou você da sala.`, 6000, "error");
});
/** Dono da sala (quem hospeda no próprio PC): tira alguém. A pessoa pode entrar de novo quando quiser. */
export const amOwner = () => !!get().users.find(u => u.id === conn.me?.id)?.owner;
export async function kickUser(u: User, ask = true) {
  if (ask && !confirm(`Tirar ${u.nick} da sala?

A pessoa volta para a tela inicial e pode entrar de novo quando quiser.`)) return false;
  try { await conn.req("kick", { id: u.id }); toast(`${u.nick} foi tirado da sala.`, 3500, "success"); return true; }
  catch (e: any) { toast("Não deu para tirar: " + e.message, 5000, "error"); log("ERRO kick", e.message); return false; }
}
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
  if (S().shortcutNotify !== false) T.notify("Rustmit", body);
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
export function openNotes(which: "current" | "update" | null) {
  if (which === "current" && !get().currentNotes) which = null;
  if (which === "update" && !get().update.notes?.length) which = null;
  if (which && get().screen === "app" && get().theater) set({ theater: false });   // a barra lateral precisa estar à vista
  set({ notesOpen: which });
  if (which === "current" && S().notesSeen !== get().appInfo.version) saveSettings({ notesSeen: get().appInfo.version });
}
// Versão nova: avisa e espera a pessoa escolher baixar. Baixada a pedido dela, pede para reiniciar.
let toastedAvailable = "";
function onUpdateStatus(u: any) {
  const prev = get().update;
  set({ update: u });
  if (u.state === "available" && u.version && toastedAvailable !== u.version && get().updateDismissed !== u.version) {
    toastedAvailable = u.version;
    toast(`Versão ${u.version} disponível.`, 12000, "info", { label: "Baixar", onClick: () => downloadUpdate() }, "update-available", true);
  }
  if (u.state !== "available") dismissToast("update-available");
  if (u.state === "ready" && prev.state === "downloading") {   // só baixa quando a pessoa pede
    toast(`Versão ${u.version} baixada. Reinicie para atualizar.`, 15000, "success", { label: "Reiniciar", onClick: () => installUpdate() }, undefined, true);
  }
}
// "Procurar agora": toca o som toda vez que a busca feita pela pessoa acha versão nova (a busca automática fica quieta)
export async function checkUpdate() {
  const u = await T.updateCheck();
  onUpdateStatus(u);
  if ((u.state === "available" || u.state === "ready") && u.version) playSound("atualizacao");
}
export async function downloadUpdate() {
  set({ updateDismissed: "" });
  onUpdateStatus(await T.updateDownload());
}
export function dismissUpdate() { set({ updateDismissed: get().update.version || "" }); dismissToast("update-available"); }
export async function installUpdate() {
  const busy = [L && "sua transmissão", get().host && "o servidor (quem estiver conectado cai e volta sozinho)"].filter(Boolean);
  if (busy.length && !confirm(`Atualizar agora vai encerrar ${busy.join(" e ")} por alguns segundos. Continuar?`)) return;
  if (L) await stopLive();
  set({ update: { ...get().update, state: "installing" } });
  await T.updateInstall();
}
