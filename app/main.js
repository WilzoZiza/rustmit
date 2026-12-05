// Rustmit (Transmit com motor em Rust) — processo principal (Electron)
"use strict";
const { app, BrowserWindow, ipcMain, desktopCapturer, screen, MessageChannelMain, Menu, shell, clipboard, session, globalShortcut, Notification, Tray, nativeImage, dialog, net } = require("electron");
const { readZip, writeZip } = require("./zip");
const path = require("path");
const fs = require("fs");
const { spawn, execFile } = require("child_process");
const os = require("os");

// Rustmit é um app separado do Transmit (dá para ter os dois instalados): nome, pasta de dados (%APPDATA%\Rustmit),
// .exe, entrada de inicialização do Windows, regras do firewall, instalador e atualizador próprios.
const NAME = "Rustmit";
const ID = "Rustmit";
const APP_ID = "br.rustmit.app";
const DEFAULT_PORT = 7000, DEFAULT_RTC = 40000;
const GH_OWNER = "WilzoZiza", GH_REPO = "rustmit";
const REPO_URL = `https://github.com/${GH_OWNER}/${GH_REPO}`;   // instalador, versões e novidades
// Pasta de dados do Transmit: na primeira vez o Rustmit copia login, configurações e sons de lá
const TRANSMIT_ID = "Transmitada";
// O outro app (Transmit ↔ Rustmit): mesmo servidor, protocolo e portas. Se ele já hospeda neste PC, este entra no
// servidor dele em vez de falhar (ver startHosting). id = pasta de dados dele, name = como aparece para a pessoa.
const OTHER = { id: TRANSMIT_ID, name: "Transmit" };

// Perfis separados (permite abrir 2 instâncias para teste: --profile=teste)
const profileArg = process.argv.find(a => a.startsWith("--profile="));
app.setPath("userData", path.join(app.getPath("appData"), profileArg ? ID + "-" + profileArg.split("=")[1] : ID));
if (!profileArg && !app.requestSingleInstanceLock()) app.quit();

// Primeira vez (pasta do Rustmit sem settings.json): copia uma vez o settings.json e os sons do Transmit.
// Depois cada app segue o seu. Perfil de teste copia do perfil de mesmo nome do Transmit (TRANSMITADA_COPY_FROM troca).
let copiedFromTransmit = "";
function copyFromTransmit() {
  const dst = app.getPath("userData");
  if (fs.existsSync(path.join(dst, "settings.json"))) return;
  const src = process.env.TRANSMITADA_COPY_FROM ||
    path.join(app.getPath("appData"), profileArg ? TRANSMIT_ID + "-" + profileArg.split("=")[1] : TRANSMIT_ID);
  try {
    const sf = path.join(src, "settings.json");
    if (!fs.existsSync(sf)) return;
    const s = JSON.parse(fs.readFileSync(sf, "utf8"));
    for (const k of ["updateNotes", "currentNotes", "notesSeen"]) delete s[k];   // são da versão do Transmit
    s.lastVersion = app.getVersion();   // sem o aviso "Atualizado para a versão…"
    fs.mkdirSync(dst, { recursive: true });
    const sons = path.join(src, "sons");
    if (fs.existsSync(sons)) fs.cpSync(sons, path.join(dst, "sons"), { recursive: true });
    fs.writeFileSync(path.join(dst, "settings.json"), JSON.stringify(s, null, 2));
    copiedFromTransmit = src;
  } catch (e) { copiedFromTransmit = "erro: " + e.message; }
}
if (profileArg || app.hasSingleInstanceLock()) copyFromTransmit();

// Qualidade máxima de captura/codificação
// TRANSMITADA_FEATURES / TRANSMITADA_DISABLE_FEATURES: liga/desliga recursos do Chromium (testes de captura)
app.commandLine.appendSwitch("enable-features", ["WebRtcAllowH264HardwareEncoding,MediaFoundationH264Encoding", process.env.TRANSMITADA_FEATURES].filter(Boolean).join(","));
// Captura de TELA pelo DXGI em vez do Windows Graphics Capture: o WGC trava em ~60 fps (e cai mais com jogo
// pesando na GPU); o DXGI chega a ~110 fps nos testes. Janelas continuam no WGC (o DXGI não captura janelas).
app.commandLine.appendSwitch("disable-features", ["AllowWgcScreenCapturer", process.env.TRANSMITADA_DISABLE_FEATURES].filter(Boolean).join(","));
// TRANSMITADA_FIELDTRIALS acrescenta trials de teste (ex.: "WebRTC-ForceSimulatedOveruseIntervalMs/1-3000-50/" simula PC apertado)
app.commandLine.appendSwitch("force-fieldtrials", "WebRTC-Video-MinVideoBitrate/Enabled-bps:1000000/" + (process.env.TRANSMITADA_FIELDTRIALS || ""));
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
app.commandLine.appendSwitch("disable-background-timer-throttling");

const SETTINGS_FILE = () => path.join(app.getPath("userData"), "settings.json");
function readSettings() { try { return JSON.parse(fs.readFileSync(SETTINGS_FILE(), "utf8")); } catch { return {}; } }
function writeSettings(s) { fs.mkdirSync(path.dirname(SETTINGS_FILE()), { recursive: true }); fs.writeFileSync(SETTINGS_FILE(), JSON.stringify(s, null, 2)); }

// Log em arquivo (%APPDATA%\Rustmit\rustmit.log) para diagnosticar problemas
let logStream = null;
function setupFileLog() {
  try {
    const f = path.join(app.getPath("userData"), ID.toLowerCase() + ".log");
    fs.mkdirSync(path.dirname(f), { recursive: true });
    if (fs.existsSync(f) && fs.statSync(f).size > 2 * 1024 * 1024) fs.renameSync(f, f + ".old");
    logStream = fs.createWriteStream(f, { flags: "a" });
    for (const level of ["log", "warn", "error"]) {
      const orig = console[level].bind(console);
      console[level] = (...a) => {
        orig(...a);
        try { logStream.write(`${new Date().toISOString()} ${level.toUpperCase()} ${a.map(x => x instanceof Error ? x.stack : typeof x === "string" ? x : JSON.stringify(x)).join(" ")}\n`); } catch {}
      };
    }
    console.log(`==== ${NAME} ${app.getVersion()} iniciado (Electron ${process.versions.electron}, ${os.release()})`);
    if (copiedFromTransmit) console.log(`[dados] primeira vez: copiados do Transmit (${copiedFromTransmit.startsWith("erro") ? copiedFromTransmit : path.basename(copiedFromTransmit)})`);
  } catch {}
}
setupFileLog();
process.on("uncaughtException", (e) => console.error("uncaughtException", e));
process.on("unhandledRejection", (e) => console.error("unhandledRejection", e));

// Se o processo gráfico cair, o Chromium o reinicia; força a janela a se redesenhar.
app.on("child-process-gone", (_e, d) => {
  console.warn("processo filho caiu:", d.type, d.reason, d.exitCode, d.name || "");
  if (d.type === "GPU") setTimeout(() => { try { win?.webContents.invalidate(); } catch {} }, 1500);
});

const helperExe = () => app.isPackaged
  ? path.join(process.resourcesPath, "audio-helper", "AudioHelper.exe")
  : path.join(__dirname, "resources", "audio-helper", "AudioHelper.exe");

let win;
function createWindow() {
  Menu.setApplicationMenu(null);
  win = new BrowserWindow({
    width: 1280, height: 800, minWidth: 900, minHeight: 600,
    // testes automáticos: sempre no monitor principal (o usuário trabalha nos outros)
    ...(process.env.TRANSMITADA_AUTOTEST ? (({ x, y, width, height }) => ({ x: x + Math.max(0, Math.round((width - 1280) / 2)), y: y + Math.max(0, Math.round((height - 800) / 2)) }))(screen.getPrimaryDisplay().workArea) : {}),
    backgroundColor: "#070b08", title: NAME, autoHideMenuBar: true, icon: path.join(__dirname, "build", "icon.ico"),
    show: !startHidden(),   // aberto junto com o Windows: começa na bandeja
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false,
                      backgroundThrottling: false },
  });
  win.loadFile(path.join(__dirname, "renderer-dist", "index.html"));
  // https em geral; http só para a página do roteador (IP da rede local), usada no aviso de portas do servidor
  const routerPage = (u) => /^http:\/\/(10|192\.168|172\.(1[6-9]|2\d|3[01]))\.[\d.]+\/?$/.test(u);
  win.webContents.setWindowOpenHandler(({ url }) => { if (url.startsWith("https://") || routerPage(url)) shell.openExternal(url); return { action: "deny" }; });
  if (process.env.TRANSMITADA_DEVTOOLS) win.webContents.openDevTools({ mode: "detach" });
  // Depuração: salva capturas da janela (TRANSMITADA_SHOT=pasta)
  if (process.env.TRANSMITADA_SHOT) {
    let n = 0;
    setInterval(async () => { if (!win) return; const img = await win.webContents.capturePage(); fs.writeFileSync(path.join(process.env.TRANSMITADA_SHOT, `shot-${n++ % 4}.png`), img.toPNG()); }, 4000);
  }
  // Fechar a janela só a esconde na bandeja (a transmissão, o servidor e o player continuam); "Sair" fecha de vez
  win.on("close", (e) => {
    if (quitting || readSettings().closeToTray === false) return;
    e.preventDefault();
    win.hide();
    if (!readSettings().trayHintShown) {
      writeSettings({ ...readSettings(), trayHintShown: true });
      try { new Notification({ title: NAME, body: "Continuo aberto na bandeja, perto do relógio. Para fechar de vez, clique com o botão direito no ícone e escolha Sair." }).show(); } catch {}
    }
  });
  win.on("session-end", () => { quitting = true; });
  win.on("closed", () => { stopAllCaptures(); win = null; });
  // Interface travou/caiu: recarrega (o servidor hospedado continua de pé no processo principal)
  win.webContents.on("render-process-gone", (_e, d) => {
    console.error("interface caiu:", d.reason, d.exitCode);
    if (d.reason !== "clean-exit" && win) setTimeout(() => win?.reload(), 1000);
  });
  win.webContents.on("unresponsive", () => console.warn("interface sem resposta"));
  win.webContents.on("console-message", (e) => { if (e.level === "error" || e.level === 3) console.error("[renderer]", e.message); });
  // F5 / Ctrl+R recarrega a interface
  win.webContents.on("before-input-event", (e, input) => {
    if (input.type === "keyDown" && (input.key === "F5" || (input.control && input.key.toLowerCase() === "r"))) { e.preventDefault(); win.reload(); }
  });
  win.on("restore", () => win.webContents.invalidate());
  win.on("maximize", () => win.webContents.invalidate());
}

function showWindow() {
  if (!win) return;
  if (!win.isVisible()) win.show();
  if (win.isMinimized()) win.restore();
  win.focus();
}
app.on("second-instance", showWindow);

// ------------------------------------------------------------ Bandeja do Windows
let quitting = false, tray = null, trayState = { app: false, live: false, viewers: 0, watching: "" };
app.on("before-quit", () => { quitting = true; });
function quitApp() { quitting = true; app.quit(); }
function trayMenu() {
  const t = trayState;
  const st = updateState.state;
  const upd = st === "ready" || st === "available" ? updateState.version : "";
  return Menu.buildFromTemplate([
    { label: "Abrir o " + NAME, click: showWindow },
    ...(st === "ready" ? [{ label: "Reiniciar e atualizar para " + upd, click: requestUpdateInstall }] : []),
    ...(st === "available" ? [{ label: "Baixar a versão " + upd, click: () => downloadUpdate() }] : []),
    ...(upd && updateState.notes?.length ? [{ label: "O que muda na " + upd, submenu: notesMenu(updateState.notes) }] : []),
    { type: "separator" },
    { label: t.live ? "Encerrar transmissão" : "Começar transmissão", enabled: t.app, click: () => win?.webContents.send("shortcut:fired") },
    { type: "separator" },
    { label: "Página do " + NAME + " no GitHub", click: () => shell.openExternal(REPO_URL) },
    { type: "separator" },
    { label: "Sair", click: quitApp },
  ]);
}
// Tópicos das notas no menu da bandeja (só os títulos); clicar abre as novidades completas na interface
function notesMenu(list) {
  const open = () => { showWindow(); win?.webContents.send("notes:open", "update"); };
  const items = [];
  for (const n of list) {
    if (list.length > 1) items.push({ label: "Versão " + n.version, enabled: false });
    for (const x of n.items) items.push({ label: "•  " + x.t.replace(/&/g, "&&").slice(0, 70), click: open });
  }
  items.push({ type: "separator" }, { label: "Ver tudo no app", click: open });
  return items;
}
function updateTray() {
  if (!tray) return;
  const t = trayState;
  const status = t.live ? `ao vivo${t.viewers ? ` · ${t.viewers} assistindo` : ""}` : t.watching ? `assistindo ${t.watching}` : "";
  const upd = updateState.state === "ready" ? `\nVersão ${updateState.version} pronta: menu → Reiniciar e atualizar`
    : updateState.state === "available" ? `\nVersão ${updateState.version} disponível: menu → Baixar` : "";
  tray.setToolTip((NAME + (status ? " — " + status : "") + upd).slice(0, 127));
  tray.setContextMenu(trayMenu());
}
function createTray() {
  try {
    tray = new Tray(nativeImage.createFromPath(path.join(__dirname, "build", "icon.ico")));
    tray.on("click", showWindow);
    tray.on("double-click", showWindow);
    tray.on("balloon-click", () => updateState.state === "ready" ? onUpdateNoticeClick() : showWindow());   // "disponível" só abre a janela
    updateTray();
  } catch (e) { console.warn("bandeja indisponível", e.message); }
}
ipcMain.on("tray:state", (_e, s) => { trayState = { ...trayState, ...s }; updateTray(); syncCursorGuard(); sendCursorTargets(); });

// ------------------------------------------------------------ Iniciar com o Windows
// Entrada em HKCU\...\Run (a mesma que o Gerenciador de Tarefas mostra em "Aplicativos de inicialização"). O
// próprio registro é a fonte da verdade: a pessoa pode desligar por lá. Aberto assim (--autostart), o app vai
// direto para a bandeja e entra sozinho na sala (se "lembrar" estiver ligado). Perfis de teste e o app sem
// empacotar usam outro nome de entrada, para nunca mexer na do app instalado.
const startedAtLogin = process.argv.includes("--autostart");
const startHidden = () => startedAtLogin && readSettings().closeToTray !== false;   // sem bandeja: abre a janela normal
const loginProfile = profileArg ? profileArg.split("=")[1] : (app.isPackaged ? "" : "dev");
const loginName = loginProfile ? `${ID}-${loginProfile}` : ID;
const loginArgs = () => [...(app.isPackaged ? [] : [app.getAppPath()]), ...(profileArg ? [profileArg] : []), "--autostart"];
const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const APPROVED_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run";
// Lê o registro direto: o getLoginItemSettings do Electron só reconhece a entrada com o nome padrão dele
function regValue(key, name) {
  return new Promise(res => execFile("reg", ["query", key, "/v", name], { windowsHide: true }, (err, out) => {
    if (err) return res(null);
    const m = String(out).split(/\r?\n/).map(l => l.match(/^\s+(.+?)\s+REG_\w+\s+(.*)$/)).find(x => x && x[1] === name);
    res(m ? m[2].trim() : null);
  }));
}
async function autostartState() {
  const cmd = await regValue(RUN_KEY, loginName);
  if (!cmd) return { on: false, blocked: false, cmd: "" };
  const approved = await regValue(APPROVED_KEY, loginName);   // binário: 02... = ativo, 03... = desativado
  return { on: true, blocked: !!approved && parseInt(approved.slice(0, 2), 16) % 2 === 1, cmd };
}
const loginItem = (on, enabled = true) => ({ openAtLogin: on, path: process.execPath, args: loginArgs(), name: loginName, enabled });
async function setAutostart(on) {
  app.setLoginItemSettings(loginItem(!!on));
  const st = await autostartState();
  console.log(`[inicio] iniciar com o Windows: ${st.on ? "ligado" : "desligado"} (${loginName})`);
  return { on: st.on, blocked: st.blocked };
}
ipcMain.handle("autostart:get", async () => { const st = await autostartState(); return { on: st.on, blocked: st.blocked }; });
ipcMain.handle("autostart:set", (_e, on) => setAutostart(on));
// App mudou de pasta (reinstalado em outro lugar): a entrada com o nosso nome aponta para o .exe antigo
app.whenReady().then(async () => {
  try {
    const st = await autostartState();
    if (st.on && !st.cmd.toLowerCase().startsWith(`"${process.execPath.toLowerCase()}"`)) {
      app.setLoginItemSettings(loginItem(true, !st.blocked));
      console.log("[inicio] entrada de inicialização atualizada para a pasta nova");
    }
  } catch (e) { console.warn("[inicio]", e.message); }
});

// ------------------------------------------------------------ Cursor escondido por jogos
// Quando um jogo esconde o cursor, a captura do Chromium desenha a seta padrão no lugar (parada no meio da
// tela). Enquanto transmite, o helper deixa a seta do sistema transparente nesses momentos e avisa a
// interface, que recaptura a tela (a captura só lê a seta quando o cursor some). Marcador em disco: se o app
// cair com a seta transparente, a próxima abertura devolve a seta.
let cursorGuard = null;
const CURSOR_MARK = () => path.join(app.getPath("userData"), "cursor-blank");
function syncCursorGuard() {
  const want = trayState.live && readSettings().hideGameCursor !== false;
  if (want && !cursorGuard) {
    const proc = spawn(helperExe(), ["cursor"], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    cursorGuard = proc;
    proc.stdout.on("data", (b) => {
      for (const l of String(b).split(/\r?\n/).filter(Boolean)) {
        if (l === "hidden") { console.log("[cursor] jogo escondeu o cursor: seta transparente, recapturando"); try { fs.writeFileSync(CURSOR_MARK(), "1"); } catch {} win?.webContents.send("cursor:recapture", l); }
        if (l.startsWith("shown")) {
          console.log(`[cursor] seta devolvida (${l === "shown-arrow" ? "voltou a seta padrão: recapturando" : "outro cursor, sem recaptura"})`);
          try { fs.unlinkSync(CURSOR_MARK()); } catch {}
          if (l === "shown-arrow") win?.webContents.send("cursor:recapture", l);
        }
      }
    });
    lastTargets = ""; sendCursorTargets();
    proc.stderr.on("data", d => console.log("[cursor]", d.toString().trim()));
    proc.on("exit", () => { if (cursorGuard === proc) cursorGuard = null; restoreCursor(); });
  } else if (!want && cursorGuard) {
    const proc = cursorGuard; cursorGuard = null;
    try { proc.stdin.end(); } catch {}
    setTimeout(() => { try { proc.kill(); } catch {} }, 1000);
  }
}
// Só esconde a seta quando o jogo em primeiro plano está no que está sendo transmitido: a janela capturada ou
// um monitor capturado (o SetSystemCursor vale para o Windows inteiro). Os alvos vão pelo stdin do helper:
// "targets w:<hwnd> r:<x>,<y>,<w>,<h>" (retângulos em pixels físicos). Sem alvos conhecidos, vale qualquer janela.
const sourceDisplay = new Map();   // id da fonte de captura → display_id (do último getSources)
let lastTargets = "";
function cursorTargets() {
  const out = [];
  for (const id of trayState.srcIds || []) {
    const w = String(id).match(/^window:(\d+):/);
    if (w) { out.push("w:" + w[1]); continue; }
    const d = screen.getAllDisplays().find(x => String(x.id) === String(sourceDisplay.get(id)));
    if (!d) return [];   // não sei qual é o monitor: melhor esconder em qualquer lugar do que nunca
    const b = process.platform === "win32" ? screen.dipToScreenRect(null, d.bounds) : d.bounds;
    out.push(`r:${b.x},${b.y},${b.width},${b.height}`);
  }
  return out;
}
function sendCursorTargets() {
  if (!cursorGuard) return;
  const line = "targets " + cursorTargets().join(" ");
  if (line === lastTargets) return;
  lastTargets = line;
  console.log("[cursor] alvos:", line.slice(8) || "qualquer janela");
  try { cursorGuard.stdin.write(line + "\n"); } catch {}
}
function restoreCursor() {
  if (!fs.existsSync(CURSOR_MARK())) return;
  try { fs.unlinkSync(CURSOR_MARK()); } catch {}
  try { spawn(helperExe(), ["cursor", "--restore"], { windowsHide: true, stdio: "ignore" }); } catch {}
}
app.whenReady().then(restoreCursor);
app.on("before-quit", () => { if (cursorGuard) try { cursorGuard.stdin.end(); } catch {} });
if (process.platform === "win32") app.setAppUserModelId(APP_ID);
app.whenReady().then(() => {
  setupDisplayMedia(); createWindow(); createTray();
  if (startHidden()) { console.log("[inicio] aberto junto com o Windows: na bandeja"); if (!tray) win?.show(); }
  if (process.env.TRANSMITADA_ANIM) createAnimWindow();
});
app.on("window-all-closed", () => app.quit());

// ------------------------------------------------------------ IPC básicos
ipcMain.handle("settings:get", () => readSettings());
ipcMain.handle("settings:set", (_e, patch) => {
  const s = { ...readSettings(), ...patch };
  for (const k of Object.keys(patch)) if (patch[k] === null) delete s[k];   // null apaga a chave
  writeSettings(s); if ("hideGameCursor" in patch) syncCursorGuard(); return s; });
ipcMain.handle("app:info", () => ({ name: NAME, version: app.getVersion(), pid: process.pid, autotest: process.env.TRANSMITADA_AUTOTEST || "",
  autotestServer: process.env.TRANSMITADA_SERVER || "", autotestPassword: process.env.TRANSMITADA_PASSWORD || "", autotestSrc: process.env.TRANSMITADA_SRC || "screen", autotestPadSecs: Number(process.env.TRANSMITADA_PAD_SECS) || 0, autotestNick: process.env.TRANSMITADA_NICK || "",
  autotestNative: process.env.TRANSMITADA_NATIVE === "1", autotestHook: process.env.TRANSMITADA_INPUT_HOOK === "1" }));
ipcMain.on("log", (_e, ...a) => console.log("[renderer]", ...a));
ipcMain.handle("clipboard:write", (_e, text) => { clipboard.writeText(String(text)); return true; });

// ------------------------------------------------------------ Sons próprios
// Um arquivo em %APPDATA%\Rustmit\sons com o nome de um som (ex.: entrou.wav) substitui o som que vem no app.
// Ficam só neste PC: nunca vão para o instalador nem para o git.
const SOUND_NAMES = ["alguem-transmitindo", "voce-transmitindo", "voce-parou", "entrou", "saiu", "atualizacao"];
const SOUND_EXTS = ["wav", "mp3", "ogg", "opus", "flac", "m4a"];
const SOUNDS_DIR = () => path.join(app.getPath("userData"), "sons");
ipcMain.handle("sounds:get", (_e, name) => {
  if (!SOUND_NAMES.includes(name)) return null;
  for (const ext of SOUND_EXTS) {
    const f = path.join(SOUNDS_DIR(), `${name}.${ext}`);
    try {
      const st = fs.statSync(f);
      if (!st.isFile() || st.size > 8 * 1024 * 1024) continue;   // nada de música inteira
      return { ext, stamp: `${st.size}-${st.mtimeMs}`, data: fs.readFileSync(f) };
    } catch {}
  }
  return null;
});
const soundsReadme = () => [   // reescrito a cada vez: a lista cresce quando entra som novo
  `Sons próprios do ${NAME}`,
  "",
  "Coloque aqui um arquivo com um destes nomes para trocar o som que vem no app",
  "(.wav, .mp3, .ogg, .opus, .flac ou .m4a, até 8 MB):",
  "",
  "  alguem-transmitindo  -> alguém começou a transmitir na sala",
  "  voce-transmitindo    -> você entrou ao vivo",
  "  voce-parou           -> você encerrou a transmissão",
  "  entrou               -> alguém entrou na sala",
  "  saiu                 -> alguém saiu da sala",
  "  atualizacao          -> \"Procurar agora\" achou versão nova do app",
  "",
  "Exemplo: entrou.mp3. Apague o arquivo para voltar ao som padrão. Não precisa reiniciar o app.",
  "",
  "Para passar os seus sons para um amigo: Configurações > Sons de aviso > Exportar (gera um .zip).",
  "Ele usa o Importar no app dele e escolhe esse .zip.",
].join("\r\n");
ipcMain.handle("sounds:folder", async () => {
  const dir = SOUNDS_DIR();
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "LEIA-ME.txt"), soundsReadme());
  } catch (e) { return { ok: false, error: e.message }; }
  const err = await shell.openPath(dir);
  return { ok: !err, error: err || undefined };
});
// Exportar/importar os sons próprios num .zip (para passar para os amigos). Nos testes automáticos o caminho vem de
// TRANSMITADA_SOUNDS_ZIP (exportar: _OUT, se tiver) em vez da janela de escolher arquivo.
const MAX_SOUND = 8 * 1024 * 1024;
const testZip = (out) => (process.env.TRANSMITADA_AUTOTEST && ((out && process.env.TRANSMITADA_SOUNDS_ZIP_OUT) || process.env.TRANSMITADA_SOUNDS_ZIP)) || "";
function ownSounds() {
  const out = [];
  for (const name of SOUND_NAMES) for (const ext of SOUND_EXTS) {
    const f = path.join(SOUNDS_DIR(), `${name}.${ext}`);
    try { const st = fs.statSync(f); if (st.isFile() && st.size && st.size <= MAX_SOUND) { out.push({ name, ext, file: f }); break; } } catch {}
  }
  return out;
}
ipcMain.handle("sounds:export", async () => {
  const own = ownSounds();
  if (!own.length) return { ok: false, error: "Você ainda não tem sons próprios para exportar. Coloque os arquivos na pasta de sons primeiro." };
  let file = testZip(true);
  if (!file) {
    const r = await dialog.showSaveDialog(win, { title: "Exportar sons", buttonLabel: "Exportar",
      defaultPath: path.join(app.getPath("downloads"), `Sons do ${NAME}.zip`), filters: [{ name: "Arquivo .zip", extensions: ["zip"] }] });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };
    file = r.filePath;
  }
  try {
    const files = own.map(s => ({ name: `${s.name}.${s.ext}`, data: fs.readFileSync(s.file) }));
    files.push({ name: "LEIA-ME.txt", data: Buffer.from(soundsReadme(), "utf8") });
    fs.writeFileSync(file, writeZip(files));
  } catch (e) { return { ok: false, error: "Não consegui salvar o .zip: " + e.message }; }
  console.log(`[som] exportados ${own.length} som(ns)`);
  return { ok: true, count: own.length, file };
});
// Troca os sons próprios pelos que estiverem no .zip (só os que têm nome de som do app)
function importSoundsZip(buf) {
  const found = new Map();   // nome do som -> { ext, entry }
  for (const e of readZip(buf)) {
    if (e.dir || /(^|\/)__MACOSX\//.test(e.name)) continue;
    const m = /^(.+)\.([a-z0-9]+)$/i.exec(path.posix.basename(e.name.replace(/\\/g, "/")));
    if (!m) continue;
    const name = m[1].toLowerCase(), ext = m[2].toLowerCase();
    if (!SOUND_NAMES.includes(name) || !SOUND_EXTS.includes(ext) || !e.size || e.size > MAX_SOUND || found.has(name)) continue;
    found.set(name, { ext, entry: e });
  }
  if (!found.size) return { ok: false, error: `Esse .zip não tem nenhum som do ${NAME} (os nomes estão no LEIA-ME da pasta de sons).` };
  const data = [...found].map(([name, { ext, entry }]) => ({ name, ext, buf: entry.read() }));   // lê tudo antes de trocar algum
  fs.mkdirSync(SOUNDS_DIR(), { recursive: true });
  for (const { name, ext, buf } of data) {
    for (const x of SOUND_EXTS) try { fs.unlinkSync(path.join(SOUNDS_DIR(), `${name}.${x}`)); } catch {}
    fs.writeFileSync(path.join(SOUNDS_DIR(), `${name}.${ext}`), buf);
  }
  return { ok: true, count: found.size, names: [...found.keys()] };
}
ipcMain.handle("sounds:import", async () => {
  let file = testZip();
  if (!file) {
    const r = await dialog.showOpenDialog(win, { title: "Importar sons", buttonLabel: "Importar", properties: ["openFile"],
      filters: [{ name: "Arquivo .zip", extensions: ["zip"] }] });
    if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
    file = r.filePaths[0];
  }
  let r;
  try {
    if (fs.statSync(file).size > 100 * 1024 * 1024) throw new Error("o arquivo é grande demais");
    r = importSoundsZip(fs.readFileSync(file));
  } catch (e) { return { ok: false, error: "Não consegui importar: " + e.message }; }
  if (r.ok) console.log(`[som] importados ${r.count} som(ns): ${r.names.join(", ")}`);
  return r;
});
// Pacote de sons opcional (os sons do dono do projeto), guardado numa release separada do GitHub ("sons"): não vai no
// instalador nem no git. Baixa e importa como um .zip comum. TRANSMITADA_SOUNDS_PACK_URL troca o endereço (testes).
const SOUNDS_PACK_URL = process.env.TRANSMITADA_SOUNDS_PACK_URL || "https://github.com/WilzoZiza/transmitada/releases/download/sons/Sons-do-Transmit.zip";
ipcMain.handle("sounds:pack", async () => {
  let r;
  try {
    const res = await net.fetch(SOUNDS_PACK_URL, { cache: "no-store" });
    if (!res.ok) throw new Error(res.status === 404 ? "o pacote ainda não está no GitHub" : `o GitHub respondeu ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 100 * 1024 * 1024) throw new Error("o pacote é grande demais");
    r = importSoundsZip(buf);
  } catch (e) { console.error("[som] pacote:", e.message); return { ok: false, error: "Não consegui baixar o pacote de sons: " + e.message }; }
  if (r.ok) console.log(`[som] pacote baixado: ${r.count} som(ns)`);
  return r;
});

// ------------------------------------------------------------ Telas e janelas
async function getSourcesSafe() {
  const opts = { types: ["screen", "window"], thumbnailSize: { width: 400, height: 225 }, fetchWindowIcons: true };
  for (let i = 0; i < 3; i++) {
    try {
      const s = await Promise.race([desktopCapturer.getSources(opts), new Promise((_, rej) => setTimeout(() => rej(new Error("tempo esgotado")), 8000))]);
      if (s.length) return s;
      console.warn("getSources voltou vazio, tentativa", i + 1);
    } catch (e) { console.error("getSources falhou, tentativa", i + 1, e.message); }
    // sem miniaturas costuma funcionar mesmo com a GPU instável
    if (i === 1) opts.thumbnailSize = { width: 0, height: 0 };
    await new Promise(r => setTimeout(r, 600));
  }
  throw new Error("O Windows não devolveu as telas para captura");
}
ipcMain.handle("capture:sources", async () => {
  const sources = await getSourcesSafe();
  const displays = screen.getAllDisplays();
  for (const s of sources) if (s.display_id) sourceDisplay.set(s.id, s.display_id);
  return sources
    .filter(s => !s.name.startsWith(NAME))   // a própria janela
    .map(s => {
      const d = s.display_id ? displays.find(x => String(x.id) === String(s.display_id)) : null;
      return {
        id: s.id, name: s.name, type: s.id.startsWith("screen:") ? "screen" : "window",
        thumb: s.thumbnail.isEmpty() ? null : s.thumbnail.toDataURL(),
        icon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : null,
        width: d ? Math.round(d.size.width * d.scaleFactor) : null,
        height: d ? Math.round(d.size.height * d.scaleFactor) : null,
        refresh: d ? d.displayFrequency : null,
      };
    });
});

// ------------------------------------------------------------ Apps de áudio
const iconCache = new Map();
async function iconFor(p) {
  if (!p) return null;
  if (iconCache.has(p)) return iconCache.get(p);
  let url = null;
  try { url = (await app.getFileIcon(p, { size: "normal" })).toDataURL(); } catch {}
  iconCache.set(p, url);
  return url;
}
const listOnce = () => new Promise((resolve) => {
  execFile(helperExe(), ["list", "--self", String(process.pid)], { windowsHide: true, timeout: 10000, maxBuffer: 4 << 20 },
    (err, out) => resolve(err ? { error: err.message } : { out }));
});
// A lista vem de um AudioHelper "watch" que fica aberto enquanto a interface pede (a cada 4 s ao transmitir) e
// fecha 30 s depois do último pedido. Antes cada pedido abria um processo .NET novo (~0,35 s de CPU a cada 4 s).
let appWatch = null;
function watchedList() {
  if (!appWatch) {
    const proc = spawn(helperExe(), ["watch", "--self", String(process.pid)], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    const w = appWatch = { proc, last: null, waiters: [], buf: "", idle: null };
    const done = () => { if (appWatch === w) appWatch = null; clearTimeout(w.idle); w.waiters.splice(0).forEach(f => f(null)); };
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (d) => {
      w.buf += d;
      for (let i; (i = w.buf.indexOf("\n")) >= 0;) {
        const l = w.buf.slice(0, i).trim(); w.buf = w.buf.slice(i + 1);
        if (l) { w.last = l; w.waiters.splice(0).forEach(f => f(l)); }
      }
    });
    proc.stderr.on("data", d => console.log("[apps]", d.toString().trim()));
    proc.on("error", (e) => { console.error("helper watch", e.message); done(); });
    proc.on("exit", done);
  }
  const w = appWatch;
  clearTimeout(w.idle);
  w.idle = setTimeout(() => {
    if (appWatch === w) appWatch = null;
    try { w.proc.stdin.end(); } catch {}
    setTimeout(() => { try { w.proc.kill(); } catch {} }, 1000);
  }, 30000);
  if (w.last) return Promise.resolve(w.last);
  return new Promise((r) => { w.waiters.push(r); setTimeout(() => r(null), 8000); });
}
ipcMain.handle("audio:apps", async () => {
  let out = await watchedList();
  if (out == null) {   // o watch falhou ou demorou: uma consulta avulsa, como antes
    const r = await listOnce();
    if (r.error) { console.error("helper list", r.error); return { error: r.error, apps: [] }; }
    out = r.out;
  }
  let apps = []; try { apps = JSON.parse(out); } catch {}
  for (const a of apps) a.icon = await iconFor(a.path);
  return { apps };
});

// Capturas ativas: key -> { proc }
// Cada captura é um processo AudioHelper; o PCM vai para o renderer por um MessagePort.
const captures = new Map();
let audioPort = null;
ipcMain.handle("audio:port", () => {
  if (audioPort) try { audioPort.close(); } catch {}
  const { port1, port2 } = new MessageChannelMain();
  audioPort = port1;
  audioPort.start();
  win.webContents.postMessage("audio:port", null, [port2]);
  return true;
});
ipcMain.handle("audio:start", (_e, { key, pid, mode }) => {
  stopCapture(key);
  const proc = spawn(helperExe(), ["capture", String(pid), mode === "exclude" ? "exclude" : "include"], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  let rest = Buffer.alloc(0);
  proc.stdout.on("data", (chunk) => {
    let buf = rest.length ? Buffer.concat([rest, chunk]) : chunk;
    const usable = buf.length - (buf.length % 8);
    rest = Buffer.from(buf.subarray(usable));
    if (!usable || !audioPort) return;
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + usable);
    audioPort.postMessage({ key, pcm: ab });
  });
  proc.stderr.on("data", d => console.log(`[audio ${key}]`, d.toString().trim()));
  proc.on("exit", (code) => {
    if (captures.get(key)?.proc === proc) { captures.delete(key); win?.webContents.send("audio:ended", { key, code }); }
  });
  captures.set(key, { proc });
  return true;
});
function stopCapture(key) {
  const c = captures.get(key); if (!c) return;
  captures.delete(key);
  try { c.proc.stdin.end(); } catch {}
  setTimeout(() => { try { c.proc.kill(); } catch {} }, 500);
}
function stopAllCaptures() { for (const k of [...captures.keys()]) stopCapture(k); }
ipcMain.handle("audio:stop", (_e, { key }) => { stopCapture(key); return true; });
ipcMain.handle("audio:stopAll", () => { stopAllCaptures(); return true; });
app.on("before-quit", stopAllCaptures);

// ------------------------------------------------------------ Motor leve (vídeo nativo, Rust)
// "AudioHelper video": captura o monitor com DXGI, codifica H.264 na placa e manda RTP direto para o servidor
// (PlainTransport). A interface só pede o espaço no servidor (plainProduce) e manda aqui o destino.
// Mensagens do motor: "ready {json}" e "stats {json}" no stdout; vão para a interface como engine:msg.
const engines = new Map();   // chave (espaço "v0") → { proc }
function monitorRect(srcId) {
  const d = screen.getAllDisplays().find(x => String(x.id) === String(sourceDisplay.get(srcId)));
  if (!d) return null;
  const b = process.platform === "win32" ? screen.dipToScreenRect(null, d.bounds) : d.bounds;
  return `${b.x},${b.y},${b.width},${b.height}`;
}
ipcMain.handle("engine:can", (_e, srcId) => ({ ok: fs.existsSync(helperExe()) && String(srcId).startsWith("screen:") && !!monitorRect(srcId) }));
ipcMain.handle("engine:start", (_e, { key, srcId, dest, ssrc, pt, fps, kbps, width, height, cursor }) => {
  stopEngine(key);
  const rect = monitorRect(srcId);
  if (!rect) throw new Error("monitor não encontrado para " + srcId);
  const args = ["video", "--rect", rect, "--fps", String(fps), "--kbps", String(kbps), "--dest", dest, "--ssrc", String(ssrc >>> 0), "--pt", String(pt)];
  if (width && height) args.push("--size", `${width}x${height}`);
  if (cursor === false) args.push("--no-cursor");
  const proc = spawn(helperExe(), args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  const e = { proc, buf: "", err: "" };
  engines.set(key, e);
  console.log(`[motor ${key}]`, "ligando:", args.slice(1).join(" "));
  proc.stdout.setEncoding("utf8");
  proc.stdout.on("data", (d) => {
    e.buf += d;
    for (let i; (i = e.buf.indexOf("\n")) >= 0;) {
      const l = e.buf.slice(0, i).trim(); e.buf = e.buf.slice(i + 1);
      const sp = l.indexOf(" "); if (sp < 0) continue;
      let data = null; try { data = JSON.parse(l.slice(sp + 1)); } catch { continue; }
      win?.webContents.send("engine:msg", { key, kind: l.slice(0, sp), data });
    }
  });
  proc.stderr.on("data", d => { const t = d.toString().trim(); e.err = (e.err + "\n" + t).slice(-600); console.log(`[motor ${key}]`, t); });
  proc.on("error", (err) => { e.err += "\n" + err.message; });
  proc.on("exit", (code) => {
    if (engines.get(key) === e) { engines.delete(key); win?.webContents.send("engine:ended", { key, code, err: e.err.trim().split("\n").pop() || "" }); }
  });
  return true;
});
ipcMain.handle("engine:cmd", (_e, { key, line }) => { const e = engines.get(key); if (e) try { e.proc.stdin.write(line + "\n"); } catch {} return !!e; });
function stopEngine(key) {
  const e = engines.get(key); if (!e) return;
  engines.delete(key);
  try { e.proc.stdin.end(); } catch {}
  setTimeout(() => { try { e.proc.kill(); } catch {} }, 1500);
}
ipcMain.handle("engine:stop", (_e, { key }) => { stopEngine(key); return true; });
app.on("before-quit", () => { for (const k of [...engines.keys()]) stopEngine(k); });

// ------------------------------------------------------------ Jogar junto (controles virtuais)
// "AudioHelper pad": cada pessoa liberada vira um controle de Xbox neste PC (driver ViGEmBus). Fica aberto enquanto
// alguém pode jogar; a interface manda "on/off/s ..." e recebe as linhas do helper (ready, nodriver, on, rumble...).
let padProc = null;
function startPad() {
  if (padProc) return true;
  if (!fs.existsSync(helperExe())) throw new Error("AudioHelper não encontrado");
  const proc = spawn(helperExe(), process.env.TRANSMITADA_PAD_FAKE ? ["pad", "--fake", ...process.env.TRANSMITADA_PAD_FAKE.split(",")] : ["pad"], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  padProc = proc;
  let buf = "";
  proc.stdout.setEncoding("utf8");
  proc.stdout.on("data", (d) => {
    buf += d;
    for (let i; (i = buf.indexOf("\n")) >= 0;) {
      const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!l) continue;
      if (!l.startsWith("rumble")) console.log("[controle]", l);
      win?.webContents.send("pad:msg", l);
    }
  });
  proc.stderr.on("data", d => console.log("[controle]", d.toString().trim()));
  proc.on("error", (err) => console.log("[controle] erro:", err.message));
  proc.on("exit", (code) => { if (padProc === proc) { padProc = null; win?.webContents.send("pad:ended", code); } });
  return true;
}
function stopPad() {
  const p = padProc; if (!p) return;
  padProc = null;
  try { p.stdin.end(); } catch {}
  setTimeout(() => { try { p.kill(); } catch {} }, 1500);
}
ipcMain.handle("pad:start", () => startPad());
ipcMain.handle("pad:stop", () => { stopPad(); return true; });
ipcMain.on("pad:cmd", (_e, line) => { if (padProc) try { padProc.stdin.write(line + "\n"); } catch {} });
app.on("before-quit", stopPad);

// ------------------------------------------------------------ Jogar junto: mouse e teclado (jogos simples)
// "AudioHelper input": cada pessoa liberada ganha uma seta própria na cor dela neste PC (fora da captura) e o clique
// dela vira clique de verdade no ponto. A interface manda "m <n> <id da fonte> <x> <y>" e aqui o id da fonte vira o
// alvo do helper (janela ou retângulo do monitor em pixels físicos). Ctrl+Alt+Backspace tira o mouse/teclado de todos.
// "hookmode 1" (mouse separado): o helper põe a rustmit_hook.dll (ao lado dele) no jogo e o mouse/teclado vão direto
// para o jogo, sem mexer na seta e no foco de quem transmite.
const INPUT_CUT = "Control+Alt+Backspace";
let inputProc = null;
const inputTargets = new Map();   // id da fonte → { t: alvo, at: quando calculou }
function inputTarget(id) {
  const c = inputTargets.get(id);
  if (c && Date.now() - c.at < 2000) return c.t;
  let t = null;
  const w = String(id).match(/^window:(\d+):/);
  if (w) t = "w:" + w[1];
  else {
    const d = screen.getAllDisplays().find(x => String(x.id) === String(sourceDisplay.get(id)));
    if (d) { const b = process.platform === "win32" ? screen.dipToScreenRect(null, d.bounds) : d.bounds; t = `r:${b.x},${b.y},${b.width},${b.height}`; }
  }
  inputTargets.set(id, { t, at: Date.now() });
  return t;
}
function startInput() {
  if (inputProc) return true;
  if (!fs.existsSync(helperExe())) throw new Error("AudioHelper não encontrado");
  const proc = spawn(helperExe(), ["input", ...(process.env.TRANSMITADA_INPUT_CAPTURE ? ["--capture"] : [])], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  inputProc = proc;
  let buf = "";
  proc.stdout.setEncoding("utf8");
  proc.stdout.on("data", (d) => {
    buf += d;
    for (let i; (i = buf.indexOf("\n")) >= 0;) {
      const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (l) { console.log("[mouse]", l); win?.webContents.send("input:msg", l); }
    }
  });
  proc.stderr.on("data", d => console.log("[mouse]", d.toString().trim()));
  proc.on("error", (err) => console.log("[mouse] erro:", err.message));
  proc.on("exit", (code) => { if (inputProc === proc) { inputProc = null; win?.webContents.send("input:ended", code); } });
  try {
    const ok = globalShortcut.register(INPUT_CUT, () => {
      console.log("[mouse] atalho: tirando o mouse e o teclado de todos");
      try { inputProc?.stdin.write("cut\n"); } catch {}
      win?.webContents.send("input:cut");
    });
    if (!ok) console.log("[mouse] atalho", INPUT_CUT, "em uso por outro programa");
  } catch {}
  return true;
}
function stopInput() {
  const p = inputProc; if (!p) return;
  inputProc = null;
  try { globalShortcut.unregister(INPUT_CUT); } catch {}
  try { p.stdin.end(); } catch {}
  setTimeout(() => { try { p.kill(); } catch {} }, 1500);
}
ipcMain.handle("input:start", () => startInput());
ipcMain.handle("input:stop", () => { stopInput(); return true; });
ipcMain.on("input:cmd", (_e, line) => {
  if (!inputProc) return;
  if (line.startsWith("m ")) {
    const p = line.split(" ");
    const t = inputTarget(p[2]); if (!t) return;
    p[2] = t; line = p.join(" ");
  } else if (line.startsWith("who ") || line.startsWith("off ") || line.startsWith("hookmode ")) console.log("[mouse]", line);
  try { inputProc.stdin.write(line + "\n"); } catch {}
});
app.on("before-quit", stopInput);

// ------------------------------------------------------------ Servidor hospedado neste PC
// O servidor roda dentro do app. O UPnP abre as portas no roteador e o firewall do Windows
// ganha uma regra (pede permissão de administrador uma única vez).
const crypto = require("crypto");
let hosted = null;          // { srv, info }
let ipWatch = null;

function lanIp() {
  const cands = [];
  for (const [name, list] of Object.entries(os.networkInterfaces()))
    for (const i of list || []) if (i.family === "IPv4" && !i.internal && !/vEthernet|VirtualBox|VMware|WSL|Hyper-V/i.test(name)) cands.push(i.address);
  return cands.find(a => /^192\.168\./.test(a)) || cands.find(a => /^10\./.test(a)) || cands.find(a => /^172\.(1[6-9]|2\d|3[01])\./.test(a)) || cands[0] || "127.0.0.1";
}
async function publicIp() {
  for (const u of ["https://api.ipify.org", "https://ifconfig.me/ip", "https://icanhazip.com"]) {
    try { const r = await fetch(u, { signal: AbortSignal.timeout(6000) }); const t = (await r.text()).trim(); if (/^\d+\.\d+\.\d+\.\d+$/.test(t)) return t; } catch {}
  }
  return null;
}
function ps(script, elevated) {
  return new Promise((resolve) => {
    const enc = Buffer.from(script, "utf16le").toString("base64");
    const args = elevated
      ? ["-NoProfile", "-Command", `Start-Process powershell -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile','-EncodedCommand','${enc}'`]
      : ["-NoProfile", "-EncodedCommand", enc];
    execFile("powershell.exe", args, { windowsHide: true, timeout: 60000 }, (err, out) => resolve({ ok: !err, out: String(out || "").trim(), err: err?.message }));
  });
}
function hostPorts(port, rtcPort) { return [["TCP", port], ["TCP", rtcPort], ["UDP", rtcPort]]; }
// Testa se as portas estão livres NESTE PC antes de mexer no roteador. Se outro Transmit/Rustmit (ou outro programa) já
// usa as portas, abrir/fechar o mapeamento no roteador derruba quem está conectado no servidor que já existe.
function portBusy(proto, port, host) {
  return new Promise(resolve => {
    const done = (busy, sock) => { try { sock.close(); } catch {} resolve(busy); };
    if (proto === "UDP") {
      const sock = require("dgram").createSocket("udp4");
      sock.once("error", e => done(e.code === "EADDRINUSE" || e.code === "EACCES", sock));
      sock.bind({ port, address: "0.0.0.0", exclusive: true }, () => done(false, sock));
    } else {
      const sock = require("net").createServer();
      sock.once("error", e => done(e.code === "EADDRINUSE" || e.code === "EACCES", sock));
      // sem host = "::" (IPv4 + IPv6), que é como o servidor escuta; com 0.0.0.0 o Windows deixava passar
      sock.listen({ port, host, exclusive: true }, () => done(false, sock));
    }
  });
}
async function busyPorts(port, rtcPort) {
  const out = [];
  for (const [p, n] of hostPorts(port, rtcPort))
    if (p === "UDP" ? await portBusy(p, n) : (await portBusy(p, n, undefined)) || (await portBusy(p, n, "0.0.0.0"))) out.push(`${n} (${p})`);
  return out;
}
// Senha do servidor que o outro app (Transmit ↔ Rustmit) hospeda neste PC: ele grava a senha no settings.json dele ao
// ligar o servidor (mesmo usuário, mesmo PC). Perfil de teste olha o perfil de mesmo nome do outro app.
function otherHostPassword() {
  const dir = path.join(app.getPath("appData"), profileArg ? OTHER.id + "-" + profileArg.split("=")[1] : OTHER.id);
  try {
    const s = JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8"));
    return typeof s.hostPassword === "string" ? s.hostPassword : "";
  } catch { return ""; }
}
// Portas no roteador: nat.js fala direto com o roteador (UPnP/NAT-PMP). O componente do Windows (HNetCfg) fica
// só como último recurso: ele depende de serviços do Windows e falhava em roteadores com UPnP ligado.
const nat = require("./nat.js");
async function windowsUpnpMap(lan, port, rtcPort) {
  const lines = hostPorts(port, rtcPort).map(([p, n]) => `try { $m.Remove(${n},'${p}') } catch {}; $m.Add(${n},'${p}',${n},'${lan}',$true,'${ID}') | Out-Null`);
  const r = await ps(`$n = New-Object -ComObject HNetCfg.NATUPnP; $m = $n.StaticPortMappingCollection; if ($m -eq $null) { 'sem-upnp'; exit }; ${lines.join("; ")}; 'ok'`);
  if (!r.out.endsWith("ok")) return null;
  return { close: async () => {
    const del = hostPorts(port, rtcPort).map(([p, n]) => `try { $m.Remove(${n},'${p}') } catch {}`);
    await ps(`$n = New-Object -ComObject HNetCfg.NATUPnP; $m = $n.StaticPortMappingCollection; if ($m -ne $null) { ${del.join("; ")} }`);
  } };
}
// Gateway (roteador) da placa de rede que tem o IP local
async function gatewayIp(lan) {
  const r = await ps(`$i = (Get-NetIPAddress -IPAddress '${lan}' -ErrorAction SilentlyContinue).InterfaceIndex; ` +
    `(Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Where-Object { -not $i -or $_.InterfaceIndex -eq $i } | Sort-Object RouteMetric | Select-Object -First 1).NextHop`);
  return /^\d+\.\d+\.\d+\.\d+$/.test(r.out) && r.out !== "0.0.0.0" ? r.out : null;
}
const workerBin = () => path.join(__dirname.replace("app.asar", "app.asar.unpacked"), "node_modules", "mediasoup", "worker", "out", "Release", "mediasoup-worker.exe");

// Libera o app e o worker de mídia no firewall do Windows. Também apaga regras de BLOQUEIO
// criadas quando alguém clicou "Cancelar" no aviso do Windows (bloqueio vence liberação).
async function ensureFirewall() {
  const progs = [process.execPath, workerBin()].map(p => p.replace(/'/g, "''"));
  const list = progs.map(p => `'${p}'`).join(",");
  const checkScript = `$p = @(${list}); $f = Get-NetFirewallApplicationFilter | Where-Object { $p -contains $_.Program }; ` +
    `$rules = $f | Get-NetFirewallRule | Where-Object { $_.Direction -eq 'Inbound' -and $_.Enabled -eq 'True' }; ` +
    `$block = @($rules | Where-Object { $_.Action -eq 'Block' }).Count; $allow = @($rules | Where-Object { $_.Action -eq 'Allow' -and $_.DisplayName -like '${ID} (*' }).Count; ` +
    `if ($block -eq 0 -and $allow -ge 2) { 'ok' } else { "faltando b=$block a=$allow" }`;
  const check = await ps(checkScript);
  if (check.out === "ok") return true;
  const fix = `$p = @(${list}); ` +
    `Get-NetFirewallApplicationFilter | Where-Object { $p -contains $_.Program } | Get-NetFirewallRule | Where-Object { $_.Direction -eq 'Inbound' -and $_.Action -eq 'Block' } | Remove-NetFirewallRule; ` +
    `Get-NetFirewallRule -DisplayName '${ID} (*' -ErrorAction SilentlyContinue | Remove-NetFirewallRule; ` +
    `New-NetFirewallRule -DisplayName '${ID} (app)' -Direction Inbound -Action Allow -Program '${progs[0]}' -Profile Any | Out-Null; ` +
    `New-NetFirewallRule -DisplayName '${ID} (midia)' -Direction Inbound -Action Allow -Program '${progs[1]}' -Profile Any | Out-Null`;
  await ps(fix, true);
  return (await ps(checkScript)).out === "ok";
}

// Teste (TRANSMITADA_HOST_TEST=1): portas de TRANSMITADA_HOST_PORT/_RTC, sem mexer no roteador nem no firewall
const HOST_TEST = !!process.env.TRANSMITADA_HOST_TEST;
async function startHosting({ password, port = +process.env.TRANSMITADA_HOST_PORT || DEFAULT_PORT, rtcPort = +process.env.TRANSMITADA_HOST_RTC || DEFAULT_RTC } = {}) {
  if (hosted) return hosted.info;
  const busy = await busyPorts(port, rtcPort);
  if (busy.length) {
    console.log("[servidor] portas ocupadas neste PC:", busy.join(", "), "| roteador não foi mexido");
    const err = new Error(`as portas ${busy.join(", ")} já estão em uso neste PC. Provavelmente o Transmit ou o Rustmit já está hospedando ` +
      `(talvez escondido na bandeja) ou outro programa usa essas portas. Para entrar no servidor que já está ligado, use ` +
      `"Entrar" com o servidor 127.0.0.1:${port}.`);
    // Pode ser o outro app (ou este mesmo em outro perfil) hospedando: a interface tenta entrar nele com estas senhas
    // (a do outro app e a deste) antes de mostrar o erro. As senhas não vão para o log.
    err.busy = { port, other: OTHER.name, passwords: [...new Set([otherHostPassword(), readSettings().hostPassword].filter(p => typeof p === "string" && p))] };
    throw err;
  }
  const s = readSettings();
  password = password || s.hostPassword || crypto.randomBytes(6).toString("base64url");
  const lan = lanIp();
  const [pub, firewall, gateway] = await Promise.all([publicIp(), HOST_TEST || ensureFirewall(), gatewayIp(lan)]);
  // TRANSMITADA_HOST_TEST: não mexe no roteador; TRANSMITADA_NAT_FAKE=<nat>[,<porta aberta 0/1>] simula a rede
  const fake = process.env.TRANSMITADA_NAT_FAKE;
  const ports = HOST_TEST
    ? { ok: fake ? fake.split(",")[1] === "1" : false, method: null, nat: fake ? fake.split(",")[0] : "unknown", why: fake ? "simulado" : "teste", gateway, close: async () => {} }
    : await nat.openPorts({ lan, gateway, publicIp: pub, ports: hostPorts(port, rtcPort), desc: ID,
        windowsFallback: () => windowsUpnpMap(lan, port, rtcPort) });
  const upnp = ports.ok;
  console.log("[servidor] portas", upnp ? `ok (${ports.method})` : "não", "| rede", ports.nat, "| IP público", pub ? "ok" : "desconhecido");
  // O mediasoup precisa achar o worker fora do .asar
  process.env.MEDIASOUP_WORKER_BIN = workerBin();
  const { startServer } = require("./embedded-server.js");
  let srv;
  try {
    srv = await startServer({ noConfigFile: true, ownerLocal: true, password, port, rtcPort, publicIp: pub || lan, lanIp: lan,
      log: (...a) => console.log("[servidor]", ...a) });
  } catch (e) {
    // não ligou: fecha as portas que acabou de abrir no roteador e deixa o próximo require começar do zero
    await Promise.race([ports.close().catch(() => {}), new Promise(r => setTimeout(r, 4000))]);
    delete require.cache[require.resolve("./embedded-server.js")];
    throw e;
  }
  const info = { running: true, publicIp: pub, lanIp: lan, port, rtcPort, password, upnp, firewall, address: `${pub || lan}:${port}`,
    nat: ports.nat, wanIp: ports.nat === "double" || ports.nat === "cgnat" ? ports.wanIp : undefined, gateway: ports.gateway || null, natWhy: ports.why || "" };
  hosted = { srv, info, ports };
  writeSettings({ ...readSettings(), hostEnabled: true, hostPassword: password });
  // Se a operadora trocar o IP, reinicia anunciando o novo
  clearInterval(ipWatch);
  ipWatch = setInterval(async () => {
    if (!hosted) return;
    const now = await publicIp();
    if (now && now !== hosted.info.publicIp) {
      console.log("[servidor] IP público mudou: reiniciando o servidor");
      await stopHosting(true); const i = await startHosting({ password, port, rtcPort });
      win?.webContents.send("host:changed", i);
    }
  }, 5 * 60 * 1000);
  return info;
}
async function stopHosting(keepEnabled) {
  clearInterval(ipWatch);
  if (!hosted) return;
  const { srv, ports } = hosted; hosted = null;
  try { await srv.stop(); } catch (e) { console.warn(e); }
  // espera fechar (máx. 4 s): ao reiniciar (senha/IP novo) as mesmas portas são abertas logo em seguida
  await Promise.race([ports.close().catch(e => console.warn("[nat] fechar portas:", e.message)), new Promise(r => setTimeout(r, 4000))]);
  // o require fica em cache; limpa para poder iniciar de novo do zero
  delete require.cache[require.resolve("./embedded-server.js")];
  if (!keepEnabled) writeSettings({ ...readSettings(), hostEnabled: false });
}
ipcMain.handle("host:start", async (_e, opts) => {
  try { return await startHosting(opts); }
  catch (e) { if (!e.busy) console.error(e); return { error: e.message, busy: e.busy }; }   // portas ocupadas: já foi para o log
});
ipcMain.handle("host:stop", async () => { await stopHosting(false); return true; });
// Trocar a senha do servidor hospedado: reinicia com a senha nova nas mesmas portas (todos caem e quem tiver a
// senha nova entra de novo)
ipcMain.handle("host:password", async (_e, password) => {
  password = String(password || "").trim();
  if (password.length < 4 || /\s/.test(password)) return { error: "A senha precisa ter pelo menos 4 caracteres, sem espaços." };
  if (!hosted) return { error: "O servidor não está ligado." };
  const { port, rtcPort } = hosted.info;
  try {
    await stopHosting(true);
    const info = await startHosting({ password, port, rtcPort });
    console.log("[servidor] senha trocada: servidor reiniciado");
    return info;
  } catch (e) { console.error(e); return { error: e.message }; }
});
ipcMain.handle("host:status", () => hosted ? hosted.info : { running: false });
app.on("before-quit", (e) => {
  if (hosted) { e.preventDefault(); stopHosting(true).finally(() => app.exit(0)); }
});

// ------------------------------------------------------------ Captura via getDisplayMedia
// O renderer escolhe a fonte (capture:select) e depois chama getDisplayMedia; aqui entregamos a fonte.
let nextDisplaySource = null;
ipcMain.handle("capture:select", (_e, id) => { nextDisplaySource = id; return true; });
function setupDisplayMedia() {
  session.defaultSession.setDisplayMediaRequestHandler(async (_req, cb) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ["screen", "window"], thumbnailSize: { width: 0, height: 0 } });
      const s = sources.find(x => x.id === nextDisplaySource) || sources.find(x => x.id.startsWith("screen:"));
      cb(s ? { video: s } : {});
    } catch (e) { console.error("displayMedia", e); cb({}); }
  });
}

// Teste de bancada: janela com animação na taxa máxima do monitor (TRANSMITADA_ANIM=1)
function createAnimWindow() {
  const w = new BrowserWindow({ title: "Animacao de teste", x: 60, y: 60, width: 900, height: 500, alwaysOnTop: true, frame: false, webPreferences: { backgroundThrottling: false } });
  w.on("page-title-updated", (e) => e.preventDefault());
  w.loadURL("data:text/html," + encodeURIComponent(`<body style="margin:0;background:#000;overflow:hidden"><canvas id=c width=900 height=500></canvas><script>
    const g=c.getContext('2d');let n=0,t0=performance.now(),fps=0;
    function f(t){n++;if(t-t0>1000){fps=n;n=0;t0=t;}g.fillStyle='#000';g.fillRect(0,0,900,500);
      const x=(t*0.9)%900;g.fillStyle='hsl('+(t/5%360)+',90%,55%)';g.fillRect(x,0,60,500);
      g.fillStyle='#fff';g.font='48px monospace';g.fillText('rAF '+fps+' fps  '+Math.floor(t),20,60);requestAnimationFrame(f);}
    requestAnimationFrame(f);</script></body>`));
}

// ------------------------------------------------------------ Atalho global (configurável)
// Funciona mesmo com outro programa (ex.: um jogo) em primeiro plano. Desligado por padrão.
let shortcutAccel = null;
function applyShortcut(accel) {
  if (shortcutAccel) { try { globalShortcut.unregister(shortcutAccel); } catch {} shortcutAccel = null; }
  if (!accel) return { ok: true };
  let ok = false;
  try { ok = globalShortcut.register(accel, () => { console.log("atalho global apertado:", accel); win?.webContents.send("shortcut:fired"); }); } catch (e) { console.warn("atalho inválido", accel, e.message); }
  if (ok) shortcutAccel = accel;
  console.log("atalho global", accel, ok ? "registrado" : "NÃO registrado (em uso por outro programa?)");
  return { ok };
}
ipcMain.handle("shortcut:set", (_e, accel) => applyShortcut(accel || null));
app.on("will-quit", () => globalShortcut.unregisterAll());
// Aviso do Windows (o app pode estar atrás do jogo)
ipcMain.on("notify", (_e, { title, body }) => { try { const n = new Notification({ title, body, silent: false }); n.on("click", showWindow); n.show(); } catch {} });

// ------------------------------------------------------------ Atualização (GitHub Releases)
// Procura versão nova ao abrir e a cada 30 min, mas NÃO baixa sozinha: avisa que existe uma versão nova e a
// pessoa escolhe baixar. Ao baixar, procura de novo e sempre pega a mais recente (se uma versão antiga já
// estava baixada e saiu outra, baixa a nova). Baixada, pede para reiniciar; se a pessoa não reiniciar, instala
// ao fechar o app (só se a baixada ainda for a mais recente).
const { autoUpdater } = require("electron-updater");
// O GitHubProvider descobre a última versão por github.com/<repo>/releases/latest, que o GitHub guarda em cache
// por alguns minutos (logo depois da 1.3.2 sair, ainda respondia 1.3.1 e "Procurar atualização" não achava nada).
// O redirecionamento de releases/latest/download/latest.yml vem sem cache: pega a versão por ele e, se falhar,
// volta ao jeito normal. O resto (blockmap, notas de todas as versões) continua sendo do GitHubProvider.
const { GitHubProvider } = require("electron-updater/out/providers/GitHubProvider");
class FreshGitHubProvider extends GitHubProvider {
  async getLatestTagName(cancellationToken) {
    try {
      const r = await fetch(`https://github.com/${GH_OWNER}/${GH_REPO}/releases/latest/download/latest.yml`,
        { method: "HEAD", redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(10000) });
      const tag = (/\/releases\/download\/([^/]+)\/latest\.yml/.exec(r.headers.get("location") || "") || [])[1];
      if (tag) return decodeURIComponent(tag);
      console.warn("[update] sem redirecionamento do latest.yml (HTTP " + r.status + "), usando o jeito padrão");
    } catch (e) { console.warn("[update] latest.yml direto falhou:", e.message); }
    return super.getLatestTagName(cancellationToken);
  }
}
let updateState = { state: "idle" };
let downloadedVersion = "", fetchingLatest = false;
function sendUpdate(s) {
  const before = updateState.state + updateState.version;
  updateState = { ...updateState, ...s };
  win?.webContents.send("update:status", updateState);
  if (before !== updateState.state + updateState.version) updateTray();   // menu da bandeja: disponível/pronta
}
const updateBusy = () => updateState.state === "downloading" || updateState.state === "installing" || fetchingLatest;
function setupUpdater() {
  const isTestProfile = process.argv.some(a => a.startsWith("--profile="));
  // TRANSMITADA_UPDATE_URL: servidor de atualização de teste (liga o atualizador até em perfil de teste)
  const testFeed = process.env.TRANSMITADA_UPDATE_URL;
  if (!testFeed && (!app.isPackaged || isTestProfile)) { updateState = { state: "dev" }; return; }
  if (testFeed) autoUpdater.setFeedURL({ provider: "generic", url: testFeed });
  else autoUpdater.setFeedURL({ provider: "custom", updateProvider: FreshGitHubProvider, owner: GH_OWNER, repo: GH_REPO });
  if (!app.isPackaged) {
    // Teste sem empacotar (electron.exe .): config do atualizador no perfil de teste, com cache separado do
    // app instalado (senão o instalador de teste iria para a fila do app de verdade). Nunca instala nada.
    const cfg = path.join(app.getPath("userData"), "dev-app-update.yml");
    fs.writeFileSync(cfg, `provider: generic\nurl: ${testFeed}\nupdaterCacheDirName: rustmit-updater-teste\n`);
    autoUpdater.forceDevUpdateConfig = true;
    autoUpdater.updateConfigPath = cfg;
  }
  autoUpdater.autoDownload = false;          // só baixa quando a pessoa escolhe
  autoUpdater.autoInstallOnAppQuit = false;  // liga ao terminar de baixar a mais recente
  autoUpdater.disableWebInstaller = true;
  autoUpdater.fullChangelog = true;   // notas de todas as versões entre a atual e a nova
  autoUpdater.logger = { info: (m) => console.log("[update]", m), warn: (m) => console.warn("[update]", m), error: (m) => console.error("[update]", m), debug() {} };
  autoUpdater.on("checking-for-update", () => { if (!fetchingLatest && updateState.state !== "ready") sendUpdate({ state: "checking" }); });
  autoUpdater.on("update-not-available", () => sendUpdate({ state: "uptodate", checkedAt: Date.now() }));
  autoUpdater.on("update-available", (i) => {
    const notes = releaseNotesFor(i);
    if (i.version === downloadedVersion) { sendUpdate({ state: "ready", version: i.version, notes }); return; }
    // Saiu uma versão mais nova que a já baixada: a antiga não instala mais ao fechar
    if (downloadedVersion) { console.log(`[update] ${i.version} saiu depois da ${downloadedVersion} baixada: vale a mais nova`); autoUpdater.autoInstallOnAppQuit = false; }
    if (fetchingLatest) return;   // o "Baixar" continua daqui
    console.log(`[update] versão ${i.version} disponível (esperando a pessoa escolher baixar)`);
    sendUpdate({ state: "available", version: i.version, percent: 0, notes, checkedAt: Date.now() });
    notifyUpdate(i.version, "available");
  });
  autoUpdater.on("download-progress", (p) => sendUpdate({ state: "downloading", percent: Math.round(p.percent) }));
  autoUpdater.on("update-downloaded", (i) => {
    downloadedVersion = i.version;
    autoUpdater.autoInstallOnAppQuit = app.isPackaged;
    sendUpdate({ state: "ready", version: i.version, notes: releaseNotesFor(i) });
    notifyUpdate(i.version, "ready");
  });
  autoUpdater.on("error", (e) => { fetchingLatest = false; sendUpdate({ state: "error", error: String(e?.message || e).split("\n")[0] }); });
  const check = () => { if (!updateBusy()) autoUpdater.checkForUpdates().catch(e => console.warn("[update]", e.message)); };
  setTimeout(check, 5000);
  setInterval(check, 30 * 60 * 1000);
}
// "Baixar": procura de novo (para pegar a mais recente) e baixa essa
async function downloadUpdate() {
  if (updateState.state === "dev" || updateBusy()) return updateState;
  fetchingLatest = true;
  try {
    const r = await autoUpdater.checkForUpdates();
    const v = r?.updateInfo?.version;
    if (!r || r.isUpdateAvailable === false || !v) { fetchingLatest = false; sendUpdate({ state: "uptodate", checkedAt: Date.now() }); return updateState; }
    fetchingLatest = false;
    if (v === downloadedVersion) { sendUpdate({ state: "ready", version: v }); return updateState; }
    console.log(`[update] baixando a versão ${v} (a mais recente)`);
    sendUpdate({ state: "downloading", version: v, percent: 0, notes: releaseNotesFor(r.updateInfo) });
    await autoUpdater.downloadUpdate();
  } catch (e) { fetchingLatest = false; sendUpdate({ state: "error", error: String(e?.message || e).split("\n")[0] }); }
  return updateState;
}
// Guarda as notas junto da versão baixada: depois de instalar, a versão nova mostra as próprias novidades
function releaseNotesFor(i) {
  const list = parseReleaseNotes(i.releaseNotes, i.version);
  if (list.length && JSON.stringify(readSettings().updateNotes) !== JSON.stringify({ version: i.version, list }))
    writeSettings({ ...readSettings(), updateNotes: { version: i.version, list } });
  return list;
}
app.whenReady().then(setupUpdater);
ipcMain.handle("update:status", () => updateState);
ipcMain.handle("update:check", async () => {
  if (updateState.state === "dev" || updateBusy()) return updateState;
  try { await autoUpdater.checkForUpdates(); } catch (e) { sendUpdate({ state: "error", error: e.message }); }
  return updateState;
});
ipcMain.handle("update:download", () => downloadUpdate());
// Versão nova disponível ou pronta com a janela escondida na bandeja, minimizada ou sem foco: notificação do
// Windows (uma vez por versão e tipo). Com a janela à vista e focada, o aviso da interface basta. Nada baixa nem
// reinicia sozinho: "disponível" só abre a janela; "pronta" segue o mesmo caminho do botão "Reiniciar" da
// interface e, transmitindo, só abre a janela.
let updateNotice = null;   // referência guardada: sem ela o clique na notificação pode se perder
function notifyUpdate(version, kind) {
  const key = kind === "ready" ? version : `disponivel:${version}`;
  if (readSettings().updateNotified === key) return;
  const hidden = !win || !win.isVisible() || win.isMinimized();
  if (!hidden && win.isFocused()) { console.log(`aviso de atualização: janela à vista e focada, só o aviso da interface (${kind} ${version})`); return; }
  writeSettings({ ...readSettings(), updateNotified: key });
  const live = trayState.live;
  const title = kind === "ready" ? `${NAME} ${version} pronta` : `${NAME} ${version} disponível`;
  const body = kind === "available" ? "Tem uma versão nova. Clique para ver o que muda e baixar."
    : live ? "Você está transmitindo: nada reinicia sozinho. Quando terminar, clique em \"Reiniciar e atualizar\" no menu da bandeja ou no app."
    : "Clique para reiniciar e atualizar.";
  const onClick = kind === "ready" ? onUpdateNoticeClick : showWindow;
  console.log(`aviso de atualização na bandeja: ${kind} ${version} (${hidden ? "janela escondida/minimizada" : "janela sem foco"}${live ? ", transmitindo: só avisa" : ""})`);
  try {
    if (Notification.isSupported()) {
      const n = new Notification({ title, body });
      n.on("click", onClick);
      n.on("show", () => console.log("aviso de atualização: notificação exibida"));
      n.on("failed", (_e, err) => console.warn("aviso de atualização: notificação falhou", err));
      n.on("close", () => { if (updateNotice === n) updateNotice = null; });
      updateNotice = n;
      n.show();
    } else if (tray) tray.displayBalloon({ title, content: body, iconType: "info" });
  } catch (e) { console.warn("aviso de atualização falhou", e.message); }
  // Teste: simula o clique na notificação
  if (process.env.TRANSMITADA_UPDATE_AUTOCLICK) setTimeout(() => { console.log("aviso de atualização: clique simulado"); onClick(); }, 3000);
}
function onUpdateNoticeClick() {
  if (trayState.live) { console.log("aviso de atualização: transmitindo, só abre a janela"); showWindow(); return; }
  requestUpdateInstall();
}
// Bandeja/notificação → o mesmo caminho do botão da interface (session.ts → installUpdate: pede confirmação se
// estiver transmitindo ou hospedando e encerra a transmissão antes). Sem a interface, instala direto.
function requestUpdateInstall() {
  if (updateState.state !== "ready") return;
  showWindow();
  if (win && !win.webContents.isLoading() && !win.webContents.isCrashed()) win.webContents.send("update:install-request");
  else if (!trayState.live) installUpdate();
}
ipcMain.handle("update:install", () => installUpdate());
async function installUpdate() {
  if (updateState.state !== "ready") return false;
  // Desliga o servidor e as capturas antes, para o "before-quit" não segurar o fechamento
  await stopHosting(true);
  stopAllCaptures();
  if (!app.isPackaged) { console.log(`[update] teste (app não empacotado): instalação de ${updateState.version} simulada, nada foi instalado`); return true; }
  // O instalador com assistente, em modo silencioso, instala mas nem sempre reabre o app.
  // Um "relançador" invisível espera o app fechar e o instalador terminar, e então abre o app
  // (se ele já tiver sido aberto, o bloqueio de instância única evita duas janelas).
  try {
    const exe = process.execPath.replace(/'/g, "''");
    const script = `$app = ${process.pid}; ` +
      `while (Get-Process -Id $app -ErrorAction SilentlyContinue) { Start-Sleep -Milliseconds 500 }; ` +
      `Start-Sleep 2; $t = 0; ` +
      `while ((Get-Process | Where-Object { $_.ProcessName -like '${ID}-Setup*' -or $_.ProcessName -like 'Un_*' }) -and $t -lt 240) { Start-Sleep 1; $t++ }; ` +
      `Start-Sleep 2; ` +
      `if (-not (Get-Process -Name '${ID}' -ErrorAction SilentlyContinue)) { Start-Process -FilePath '${exe}' }`;
    spawn("powershell.exe", ["-NoProfile", "-WindowStyle", "Hidden", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
      { detached: true, stdio: "ignore", windowsHide: true }).unref();
    console.log("[update] relançador agendado");
  } catch (e) { console.warn("[update] relançador falhou", e.message); }
  quitting = true;   // a janela não pode ir para a bandeja no meio da instalação
  setImmediate(() => autoUpdater.quitAndInstall(true, true));   // instala em silêncio
  return true;
}
// ---- Novidades (notas da versão)
// O atualizador traz as notas da release (GitHub: HTML; feed de teste: texto/markdown do latest.yml). Viram
// tópicos curtos { t: título, d: detalhe } para o menu da bandeja e para o painel discreto da interface.
const decodeHtml = (s) => s.replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(+n)).replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
function noteTopics(text) {
  text = String(text || "");
  const raw = /<li[\s>]/i.test(text)
    ? [...text.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)].map(m => { const b = m[1].match(/^\s*<strong>([\s\S]*?)<\/strong>([\s\S]*)$/i); return b ? [decodeHtml(b[1]), decodeHtml(b[2])] : ["", decodeHtml(m[1])]; })
    : text.split(/\r?\n/).filter(l => /^\s*[-*]\s+/.test(l)).map(l => { l = l.replace(/^\s*[-*]\s+/, ""); const b = l.match(/^\*\*(.+?)\*\*\s*(.*)$/); return b ? [b[1], b[2]] : ["", l]; });
  return raw.map(([t, d]) => {
    t = t.replace(/[:：.]\s*$/, "").trim(); d = d.replace(/^[:：]\s*/, "").replace(/\*\*/g, "").trim();
    if (!t) { const i = d.search(/[.:]\s/); t = i > 0 && i < 60 ? d.slice(0, i) : d.slice(0, 60); d = i > 0 && i < 60 ? d.slice(i + 1).trim() : d.slice(60).trim(); }
    return { t, d: d ? d[0].toUpperCase() + d.slice(1) : "" };
  }).filter(x => x.t).slice(0, 12);
}
// releaseNotes do electron-updater: texto (só a última) ou lista { version, note } (fullChangelog, versões puladas)
function parseReleaseNotes(rn, version) {
  const list = Array.isArray(rn) ? rn.map(x => ({ version: x.version, items: noteTopics(x.note) })) : [{ version, items: noteTopics(rn) }];
  return list.filter(x => x.items.length);
}
const verNum = (v) => String(v || "0").split(/[.-]/).slice(0, 3).map(n => +n || 0).reduce((a, n) => a * 1000 + n, 0);
// Notas da versão que está rodando: as guardadas quando ela foi baixada ou, se veio de uma versão sem isso,
// as da release no GitHub (TRANSMITADA_NOTES_URL troca por um arquivo de teste com { body }).
let currentNotes;
async function getCurrentNotes() {
  const v = app.getVersion(), s = readSettings();
  if (currentNotes !== undefined) return currentNotes;
  const saved = [s.updateNotes, s.currentNotes].find(n => n && n.version === v && Array.isArray(n.list));
  if (saved) return (currentNotes = { version: v, list: saved.list.filter(x => verNum(x.version) <= verNum(v)) });
  const url = process.env.TRANSMITADA_NOTES_URL || (app.isPackaged ? `https://api.github.com/repos/${GH_OWNER}/${GH_REPO}/releases/tags/v${v}` : "");
  if (!url) return (currentNotes = null);
  try {
    const r = await fetch(url, { headers: { accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error("HTTP " + r.status);
    const items = noteTopics((await r.json()).body);
    currentNotes = items.length ? { version: v, list: [{ version: v, items }] } : null;
    if (currentNotes) writeSettings({ ...readSettings(), currentNotes });
    console.log("novidades da versão", v, currentNotes ? `${items.length} tópicos` : "sem tópicos");
  } catch (e) { console.warn("novidades da versão", v, "indisponíveis:", e.message); return null; }   // tenta de novo depois
  return currentNotes;
}
ipcMain.handle("notes:current", () => getCurrentNotes());
// Depuração: print da janela sob demanda (só com TRANSMITADA_SHOT)
ipcMain.handle("debug:shot", async (_e, name) => {
  if (!process.env.TRANSMITADA_SHOT || !win) return false;
  const img = await win.webContents.capturePage();
  fs.writeFileSync(path.join(process.env.TRANSMITADA_SHOT, String(name).replace(/[^\w-]/g, "") + ".png"), img.toPNG());
  return true;
});
