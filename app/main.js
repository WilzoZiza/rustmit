// Transmitada — processo principal (Electron)
"use strict";
const { app, BrowserWindow, ipcMain, desktopCapturer, screen, MessageChannelMain, Menu, shell, clipboard, session, globalShortcut, Notification, Tray, nativeImage } = require("electron");
const path = require("path");
const fs = require("fs");
const { spawn, execFile } = require("child_process");
const os = require("os");

const NAME = "Transmitada";
const APP_ID = "br.transmitada.app";
const DEFAULT_PORT = 7000, DEFAULT_RTC = 40000;
// Modos escolhidos na tela inicial: "will" hospeda como sempre (IPv4 + UPnP); "bapo" é para internet com
// CGNAT (descobre a rede, ouve também em IPv6 e mantém o endereço fixo do DuckDNS).

// Perfis separados (permite abrir 2 instâncias para teste: --profile=teste)
const profileArg = process.argv.find(a => a.startsWith("--profile="));
if (profileArg) app.setPath("userData", path.join(app.getPath("appData"), NAME + "-" + profileArg.split("=")[1]));
else if (!app.requestSingleInstanceLock()) { app.quit(); }

// Qualidade máxima de captura/codificação
// TRANSMITADA_FEATURES / TRANSMITADA_DISABLE_FEATURES: liga/desliga recursos do Chromium (testes de captura)
app.commandLine.appendSwitch("enable-features", ["WebRtcAllowH264HardwareEncoding,MediaFoundationH264Encoding", process.env.TRANSMITADA_FEATURES].filter(Boolean).join(","));
// Captura de TELA pelo DXGI em vez do Windows Graphics Capture: o WGC trava em ~60 fps (e cai mais com jogo
// pesando na GPU); o DXGI chega a ~110 fps nos testes. Janelas continuam no WGC (o DXGI não captura janelas).
app.commandLine.appendSwitch("disable-features", ["AllowWgcScreenCapturer", process.env.TRANSMITADA_DISABLE_FEATURES].filter(Boolean).join(","));
app.commandLine.appendSwitch("force-fieldtrials", "WebRTC-Video-MinVideoBitrate/Enabled-bps:1000000/");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
app.commandLine.appendSwitch("disable-background-timer-throttling");

const SETTINGS_FILE = () => path.join(app.getPath("userData"), "settings.json");
function readSettings() { try { return JSON.parse(fs.readFileSync(SETTINGS_FILE(), "utf8")); } catch { return {}; } }
function writeSettings(s) { fs.mkdirSync(path.dirname(SETTINGS_FILE()), { recursive: true }); fs.writeFileSync(SETTINGS_FILE(), JSON.stringify(s, null, 2)); }

// Log em arquivo (%APPDATA%\Transmitada\transmitada.log) para diagnosticar problemas
let logStream = null;
function setupFileLog() {
  try {
    const f = path.join(app.getPath("userData"), "transmitada.log");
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
    backgroundColor: "#0a0612", title: NAME, autoHideMenuBar: true, icon: path.join(__dirname, "build", "icon.ico"),
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false,
                      backgroundThrottling: false },
  });
  win.loadFile(path.join(__dirname, "renderer-dist", "index.html"));
  win.webContents.setWindowOpenHandler(({ url }) => { if (url.startsWith("https://")) shell.openExternal(url); return { action: "deny" }; });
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
  const upd = updateState.state === "ready" ? updateState.version : "";
  return Menu.buildFromTemplate([
    { label: "Abrir o " + NAME, click: showWindow },
    ...(upd ? [{ label: "Reiniciar e atualizar para " + upd, click: requestUpdateInstall }] : []),
    { type: "separator" },
    { label: t.live ? "Encerrar transmissão" : "Começar transmissão", enabled: t.app, click: () => win?.webContents.send("shortcut:fired") },
    { type: "separator" },
    { label: "Sair", click: quitApp },
  ]);
}
function updateTray() {
  if (!tray) return;
  const t = trayState;
  const status = t.live ? `ao vivo${t.viewers ? ` · ${t.viewers} assistindo` : ""}` : t.watching ? `assistindo ${t.watching}` : "";
  const upd = updateState.state === "ready" ? `\nVersão ${updateState.version} pronta: menu → Reiniciar e atualizar` : "";
  tray.setToolTip((NAME + (status ? " — " + status : "") + upd).slice(0, 127));
  tray.setContextMenu(trayMenu());
}
function createTray() {
  try {
    tray = new Tray(nativeImage.createFromPath(path.join(__dirname, "build", "icon.ico")));
    tray.on("click", showWindow);
    tray.on("double-click", showWindow);
    tray.on("balloon-click", () => updateState.state === "ready" ? onUpdateNoticeClick() : showWindow());
    updateTray();
  } catch (e) { console.warn("bandeja indisponível", e.message); }
}
ipcMain.on("tray:state", (_e, s) => { trayState = { ...trayState, ...s }; updateTray(); syncCursorGuard(); });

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
        if (l === "hidden") { try { fs.writeFileSync(CURSOR_MARK(), "1"); } catch {} win?.webContents.send("cursor:recapture", l); }
        if (l.startsWith("shown")) { try { fs.unlinkSync(CURSOR_MARK()); } catch {} if (l === "shown-arrow") win?.webContents.send("cursor:recapture", l); }
      }
    });
    proc.stderr.on("data", d => console.log("[cursor]", d.toString().trim()));
    proc.on("exit", () => { if (cursorGuard === proc) cursorGuard = null; restoreCursor(); });
  } else if (!want && cursorGuard) {
    const proc = cursorGuard; cursorGuard = null;
    try { proc.stdin.end(); } catch {}
    setTimeout(() => { try { proc.kill(); } catch {} }, 1000);
  }
}
function restoreCursor() {
  if (!fs.existsSync(CURSOR_MARK())) return;
  try { fs.unlinkSync(CURSOR_MARK()); } catch {}
  try { spawn(helperExe(), ["cursor", "--restore"], { windowsHide: true, stdio: "ignore" }); } catch {}
}
app.whenReady().then(restoreCursor);
app.on("before-quit", () => { if (cursorGuard) try { cursorGuard.stdin.end(); } catch {} });
if (process.platform === "win32") app.setAppUserModelId(APP_ID);
app.whenReady().then(() => { setupDisplayMedia(); createWindow(); createTray(); if (process.env.TRANSMITADA_ANIM) createAnimWindow(); });
app.on("window-all-closed", () => app.quit());

// ------------------------------------------------------------ IPC básicos
ipcMain.handle("settings:get", () => readSettings());
ipcMain.handle("settings:set", (_e, patch) => { const s = { ...readSettings(), ...patch }; writeSettings(s); if ("hideGameCursor" in patch) syncCursorGuard(); return s; });
ipcMain.handle("app:info", () => ({ name: NAME, version: app.getVersion(), pid: process.pid, autotest: process.env.TRANSMITADA_AUTOTEST || "",
  autotestServer: process.env.TRANSMITADA_SERVER || "", autotestPassword: process.env.TRANSMITADA_PASSWORD || "", autotestSrc: process.env.TRANSMITADA_SRC || "screen" }));
ipcMain.on("log", (_e, ...a) => console.log("[renderer]", ...a));
ipcMain.handle("clipboard:write", (_e, text) => { clipboard.writeText(String(text)); return true; });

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
  return sources
    .filter(s => !s.name.startsWith("Transmitada"))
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
ipcMain.handle("audio:apps", () => new Promise((resolve) => {
  execFile(helperExe(), ["list", "--self", String(process.pid)], { windowsHide: true, timeout: 10000, maxBuffer: 4 << 20 }, async (err, out) => {
    if (err) { console.error("helper list", err.message); return resolve({ error: err.message, apps: [] }); }
    let apps = []; try { apps = JSON.parse(out); } catch {}
    for (const a of apps) a.icon = await iconFor(a.path);
    resolve({ apps });
  });
}));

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
async function upnpMap(lan, port, rtcPort) {
  const lines = hostPorts(port, rtcPort).map(([p, n]) => `try { $m.Remove(${n},'${p}') } catch {}; $m.Add(${n},'${p}',${n},'${lan}',$true,'${NAME}') | Out-Null`);
  const r = await ps(`$n = New-Object -ComObject HNetCfg.NATUPnP; $m = $n.StaticPortMappingCollection; if ($m -eq $null) { 'sem-upnp'; exit }; ${lines.join("; ")}; 'ok'`);
  return r.out.endsWith("ok");
}
async function upnpUnmap(port, rtcPort) {
  const lines = hostPorts(port, rtcPort).map(([p, n]) => `try { $m.Remove(${n},'${p}') } catch {}`);
  await ps(`$n = New-Object -ComObject HNetCfg.NATUPnP; $m = $n.StaticPortMappingCollection; if ($m -ne $null) { ${lines.join("; ")} }`);
}
// ---- CGNAT / NAT dupla
// Com CGNAT o "IP público" é da operadora (dividido com outros clientes): o UPnP abre a porta só no
// nosso roteador e ninguém de fora chega. Descobrimos comparando o IP que o roteador tem do lado de
// fora (UPnP) com o IP que a internet vê. Sem UPnP, o tracert mostra se o caminho passa por 100.64.0.0/10.
const ip4n = a => a.split(".").reduce((n, x) => n * 256 + +x, 0);
const isIp4 = a => /^\d+\.\d+\.\d+\.\d+$/.test(a || "");
const inNet = (a, base, bits) => isIp4(a) && Math.floor(ip4n(a) / 2 ** (32 - bits)) === Math.floor(ip4n(base) / 2 ** (32 - bits));
const isCgnatIp = a => inNet(a, "100.64.0.0", 10);
const isPrivateIp = a => inNet(a, "10.0.0.0", 8) || inNet(a, "172.16.0.0", 12) || inNet(a, "192.168.0.0", 16);
async function upnpWanIp() {
  const r = await ps(`$n = New-Object -ComObject HNetCfg.NATUPnP; $m = $n.StaticPortMappingCollection; if ($m -ne $null) { foreach ($x in $m) { if ($x.ExternalIPAddress) { $x.ExternalIPAddress; break } } }`);
  return isIp4(r.out) ? r.out : null;
}
function tracertHops() {
  return new Promise(res => execFile("tracert", ["-d", "-h", "3", "-w", "700", "1.1.1.1"], { windowsHide: true, timeout: 20000 }, (_e, out) => {
    res(String(out || "").split(/\r?\n/).map(l => l.match(/^\s*\d+\s.*?(\d+\.\d+\.\d+\.\d+)\s*$/)).filter(Boolean).map(m => m[1]));
  }));
}
// nat: "aberto" (IP público no roteador), "cgnat", "duplo" (roteador atrás de outro/modem), "desconhecido"
async function detectNat(pub, upnpOk) {
  const fake = process.env.TRANSMITADA_FAKE_WAN;   // teste: simula o IP externo do roteador
  const wan = fake || (upnpOk ? await upnpWanIp() : null);
  if (wan) {
    if (pub && wan === pub) return { nat: "aberto", wanIp: wan };
    if (isPrivateIp(wan)) return { nat: "duplo", wanIp: wan };
    return { nat: "cgnat", wanIp: wan };   // 100.64.x.x ou outro IP público: há outra NAT no caminho
  }
  const hops = await tracertHops();
  return { nat: hops.some(isCgnatIp) ? "cgnat" : "desconhecido", wanIp: null, hops };
}

// ---- IPv6: com CGNAT costuma ser a única porta de entrada (o IPv6 é público, sem NAT)
function localIpv6s() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces()))
    for (const i of list || [])
      if (i.family === "IPv6" && !i.internal && /^[23]/i.test(i.address) && !/^2001:0?:|^2002:/i.test(i.address)
        && !/vEthernet|VirtualBox|VMware|WSL|Hyper-V|Teredo|isatap/i.test(name)) out.push(i.address);
  return out;
}
async function publicIpv6() {
  if (process.env.TRANSMITADA_FAKE_IPV6) return process.env.TRANSMITADA_FAKE_IPV6;
  const locals = localIpv6s();
  if (!locals.length) return null;
  let out = null;   // o Windows sai pelo endereço temporário; para receber, o fixo é melhor
  try { const r = await fetch("https://api6.ipify.org", { signal: AbortSignal.timeout(6000) }); const t = (await r.text()).trim(); if (t.includes(":")) out = t; } catch {}
  if (!out) return null;   // tem endereço mas não sai para a internet por IPv6
  return locals.find(a => a !== out) || out;
}

// ---- DuckDNS: nome fixo (fulano.duckdns.org) que acompanha o IP. Com CGNAT aponta só para o IPv6.
const duckName = s => String(s || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\.duckdns\.org.*$/, "");
let duckLast = "";   // evita limpar/regravar o registro a cada 5 min sem mudança
async function duckUpdate(info, force) {
  const s = readSettings();
  if (s.mode !== "bapo") return null;
  const dom = duckName(s.duckDomain), tok = String(s.duckToken || "").trim();
  if (!dom || !tok) return null;
  const domain = dom + ".duckdns.org";
  const useV6 = info.nat === "cgnat";
  const ip = useV6 ? info.ipv6 : info.publicIp;
  if (!ip) return { domain, ok: false, error: useV6 ? "CGNAT sem IPv6: o DuckDNS não tem para onde apontar" : "IP público desconhecido" };
  const key = `${dom}|${ip}|${useV6}`;
  if (!force && key === duckLast) return info.duck;
  const base = process.env.TRANSMITADA_DUCKDNS_URL || "https://www.duckdns.org/update";
  const call = async (o) => { const r = await fetch(base + "?" + new URLSearchParams({ domains: dom, token: tok, ...o }), { signal: AbortSignal.timeout(8000) }); return (await r.text()).trim(); };
  try {
    // limpa antes para não sobrar um IPv4 (inalcançável no CGNAT) ou um IPv6 velho
    await call({ clear: "true" });
    const t = await call(useV6 ? { ip, ipv6: ip } : { ip });
    const ok = t.startsWith("OK");
    if (ok) duckLast = key;
    console.log("[servidor] DuckDNS", domain, ok ? "atualizado" : "recusou", useV6 ? "(IPv6)" : "(IPv4)");
    return { domain, ok, ipv6: useV6, error: ok ? null : t.startsWith("KO") ? "subdomínio ou token errado" : "resposta estranha do DuckDNS" };
  } catch { return { domain, ok: false, error: "o DuckDNS não respondeu" }; }
}
// Endereço que vai no convite
function inviteAddress(i) {
  if (i.duck?.ok) return `${i.duck.domain}:${i.port}`;
  if (i.nat === "cgnat" && i.ipv6) return `[${i.ipv6}]:${i.port}`;
  return `${i.publicIp || i.lanIp}:${i.port}`;
}

const workerBin = () => path.join(__dirname.replace("app.asar", "app.asar.unpacked"), "node_modules", "mediasoup", "worker", "out", "Release", "mediasoup-worker.exe");

// Libera o app e o worker de mídia no firewall do Windows. Também apaga regras de BLOQUEIO
// criadas quando alguém clicou "Cancelar" no aviso do Windows (bloqueio vence liberação).
async function ensureFirewall() {
  const progs = [process.execPath, workerBin()].map(p => p.replace(/'/g, "''"));
  const list = progs.map(p => `'${p}'`).join(",");
  const checkScript = `$p = @(${list}); $f = Get-NetFirewallApplicationFilter | Where-Object { $p -contains $_.Program }; ` +
    `$rules = $f | Get-NetFirewallRule | Where-Object { $_.Direction -eq 'Inbound' -and $_.Enabled -eq 'True' }; ` +
    `$block = @($rules | Where-Object { $_.Action -eq 'Block' }).Count; $allow = @($rules | Where-Object { $_.Action -eq 'Allow' -and $_.DisplayName -like '${NAME} (*' }).Count; ` +
    `if ($block -eq 0 -and $allow -ge 2) { 'ok' } else { "faltando b=$block a=$allow" }`;
  const check = await ps(checkScript);
  if (check.out === "ok") return true;
  const fix = `$p = @(${list}); ` +
    `Get-NetFirewallApplicationFilter | Where-Object { $p -contains $_.Program } | Get-NetFirewallRule | Where-Object { $_.Direction -eq 'Inbound' -and $_.Action -eq 'Block' } | Remove-NetFirewallRule; ` +
    `Get-NetFirewallRule -DisplayName '${NAME} (*' -ErrorAction SilentlyContinue | Remove-NetFirewallRule; ` +
    `New-NetFirewallRule -DisplayName '${NAME} (app)' -Direction Inbound -Action Allow -Program '${progs[0]}' -Profile Any | Out-Null; ` +
    `New-NetFirewallRule -DisplayName '${NAME} (midia)' -Direction Inbound -Action Allow -Program '${progs[1]}' -Profile Any | Out-Null`;
  await ps(fix, true);
  return (await ps(checkScript)).out === "ok";
}

// Teste (TRANSMITADA_HOST_TEST=1): portas de TRANSMITADA_HOST_PORT/_RTC, sem mexer no roteador nem no firewall
const HOST_TEST = !!process.env.TRANSMITADA_HOST_TEST;
async function startHosting({ password, port = +process.env.TRANSMITADA_HOST_PORT || DEFAULT_PORT, rtcPort = +process.env.TRANSMITADA_HOST_RTC || DEFAULT_RTC } = {}) {
  if (hosted) return hosted.info;
  const s = readSettings();
  password = password || s.hostPassword || crypto.randomBytes(6).toString("base64url");
  const lan = lanIp(), bapo = s.mode === "bapo";
  const [pub, firewall, ipv6] = await Promise.all([publicIp(), HOST_TEST || ensureFirewall(), bapo ? publicIpv6() : null]);
  const upnp = HOST_TEST ? !!process.env.TRANSMITADA_FAKE_WAN : await upnpMap(lan, port, rtcPort);
  // Will: como sempre foi (só IPv4 + UPnP). Bapo: descobre CGNAT e usa IPv6.
  const nat = bapo ? await detectNat(pub, upnp) : {};
  console.log("[servidor] modo", bapo ? "Bapo" : "Will", bapo ? `| rede: ${nat.nat}` : "", "| UPnP", upnp ? "ok" : "não", bapo ? `| IPv6 ${ipv6 ? "sim" : "não"}` : "");
  // O mediasoup precisa achar o worker fora do .asar
  process.env.MEDIASOUP_WORKER_BIN = workerBin();
  const { startServer } = require("./embedded-server.js");
  const srv = await startServer({ noConfigFile: true, password, port, rtcPort, publicIp: pub || lan, lanIp: lan, ipv6,
    log: (...a) => console.log("[servidor]", ...a) });
  const info = { running: true, mode: bapo ? "bapo" : "will", publicIp: pub, lanIp: lan, port, rtcPort, password, upnp, firewall, ipv6, ...nat };
  info.duck = await duckUpdate(info, true);
  info.address = inviteAddress(info);
  hosted = { srv, info };
  writeSettings({ ...readSettings(), hostEnabled: true, hostPassword: password });
  // Se a operadora trocar o IP (v4 ou v6), reinicia anunciando o novo; o DuckDNS acompanha
  clearInterval(ipWatch);
  ipWatch = setInterval(async () => {
    if (!hosted) return;
    const [now, now6] = await Promise.all([publicIp(), bapo ? publicIpv6() : null]);
    if ((now && now !== hosted.info.publicIp) || (now6 || null) !== (hosted.info.ipv6 || null)) {
      console.log("[servidor] IP público mudou: reiniciando o servidor");
      await stopHosting(true); const i = await startHosting({ password, port, rtcPort });
      win?.webContents.send("host:changed", i);
    } else {
      const d = await duckUpdate(hosted.info, false);
      if (d && JSON.stringify(d) !== JSON.stringify(hosted.info.duck)) { hosted.info.duck = d; hosted.info.address = inviteAddress(hosted.info); win?.webContents.send("host:changed", hosted.info); }
    }
  }, 5 * 60 * 1000);
  return info;
}
// Salvar/testar o DuckDNS (Configurações). Hospedando: atualiza já e devolve o novo convite.
ipcMain.handle("host:duck", async (_e, { domain, token }) => {
  writeSettings({ ...readSettings(), duckDomain: duckName(domain), duckToken: String(token || "").trim() });
  duckLast = "";
  if (!duckName(domain) || !token) {
    if (hosted) { hosted.info.duck = null; hosted.info.address = inviteAddress(hosted.info); win?.webContents.send("host:changed", hosted.info); }
    return { cleared: true };
  }
  let info = hosted?.info;
  if (!info) {   // sem hospedar: descobre a rede só para o teste
    const [pub, ipv6] = await Promise.all([publicIp(), publicIpv6()]);
    info = { publicIp: pub, ipv6, ...(await detectNat(pub, !HOST_TEST && await upnpWanIp() != null)) };
  }
  const d = await duckUpdate(info, true);
  if (hosted) { hosted.info.duck = d; hosted.info.address = inviteAddress(hosted.info); win?.webContents.send("host:changed", hosted.info); }
  return { ...d, nat: info.nat, hasIpv6: !!info.ipv6 };
});
async function stopHosting(keepEnabled) {
  clearInterval(ipWatch);
  if (!hosted) return;
  const { srv, info } = hosted; hosted = null;
  try { await srv.stop(); } catch (e) { console.warn(e); }
  if (!HOST_TEST) upnpUnmap(info.port, info.rtcPort);
  // o require fica em cache; limpa para poder iniciar de novo do zero
  delete require.cache[require.resolve("./embedded-server.js")];
  if (!keepEnabled) writeSettings({ ...readSettings(), hostEnabled: false });
}
ipcMain.handle("host:start", async (_e, opts) => { try { return await startHosting(opts); } catch (e) { console.error(e); return { error: e.message }; } });
ipcMain.handle("host:stop", async () => { await stopHosting(false); return true; });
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

// ------------------------------------------------------------ Atualização automática (GitHub Releases)
// Procura versão nova ao abrir e a cada 30 min, baixa em segundo plano e avisa a interface.
// Instala ao fechar o app, ou na hora se a pessoa clicar em "Reiniciar e atualizar".
const { autoUpdater } = require("electron-updater");
let updateState = { state: "idle" };
function sendUpdate(s) {
  const wasReady = updateState.state === "ready";
  updateState = { ...updateState, ...s };
  win?.webContents.send("update:status", updateState);
  if (wasReady !== (updateState.state === "ready")) updateTray();   // o menu da bandeja só muda ao ficar pronta
}
function setupUpdater() {
  const isTestProfile = process.argv.some(a => a.startsWith("--profile="));
  // TRANSMITADA_UPDATE_URL: servidor de atualização de teste (liga o atualizador até em perfil de teste)
  const testFeed = process.env.TRANSMITADA_UPDATE_URL;
  if (!testFeed && (!app.isPackaged || isTestProfile)) { updateState = { state: "dev" }; return; }
  if (testFeed) autoUpdater.setFeedURL({ provider: "generic", url: testFeed });
  if (!app.isPackaged) {
    // Teste sem empacotar (electron.exe .): config do atualizador no perfil de teste, com cache separado do
    // app instalado (senão o instalador de teste iria para a fila do app de verdade). Nunca instala nada.
    const cfg = path.join(app.getPath("userData"), "dev-app-update.yml");
    fs.writeFileSync(cfg, `provider: generic\nurl: ${testFeed}\nupdaterCacheDirName: transmitada-updater-teste\n`);
    autoUpdater.forceDevUpdateConfig = true;
    autoUpdater.updateConfigPath = cfg;
  }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = app.isPackaged;
  autoUpdater.disableWebInstaller = true;
  autoUpdater.logger = { info: (m) => console.log("[update]", m), warn: (m) => console.warn("[update]", m), error: (m) => console.error("[update]", m), debug() {} };
  autoUpdater.on("checking-for-update", () => sendUpdate({ state: "checking" }));
  autoUpdater.on("update-not-available", () => sendUpdate({ state: "uptodate", checkedAt: Date.now() }));
  autoUpdater.on("update-available", (i) => sendUpdate({ state: "downloading", version: i.version, percent: 0 }));
  autoUpdater.on("download-progress", (p) => sendUpdate({ state: "downloading", percent: Math.round(p.percent) }));
  autoUpdater.on("update-downloaded", (i) => { sendUpdate({ state: "ready", version: i.version }); notifyUpdateReady(i.version); });
  autoUpdater.on("error", (e) => sendUpdate({ state: "error", error: String(e?.message || e).split("\n")[0] }));
  const check = () => autoUpdater.checkForUpdates().catch(e => console.warn("[update]", e.message));
  setTimeout(check, 5000);
  setInterval(check, 30 * 60 * 1000);
}
app.whenReady().then(setupUpdater);
ipcMain.handle("update:status", () => updateState);
ipcMain.handle("update:check", async () => {
  if (updateState.state === "dev") return updateState;
  try { await autoUpdater.checkForUpdates(); } catch (e) { sendUpdate({ state: "error", error: e.message }); }
  return updateState;
});
// Atualização pronta com a janela escondida na bandeja, minimizada ou sem foco: notificação do Windows (uma
// vez por versão). Com a janela à vista e focada, o aviso da interface basta. Nada reinicia sozinho: o clique
// segue o mesmo caminho do botão "Reiniciar" da interface e, transmitindo, só abre a janela.
let updateNotice = null;   // referência guardada: sem ela o clique na notificação pode se perder
function notifyUpdateReady(version) {
  if (readSettings().updateNotified === version) return;
  const hidden = !win || !win.isVisible() || win.isMinimized();
  if (!hidden && win.isFocused()) { console.log(`aviso de atualização: janela à vista e focada, só o aviso da interface (${version})`); return; }
  writeSettings({ ...readSettings(), updateNotified: version });
  const live = trayState.live;
  const title = `${NAME} ${version} pronta`;
  const body = live
    ? "Você está transmitindo: nada reinicia sozinho. Quando terminar, clique em \"Reiniciar e atualizar\" no menu da bandeja ou no app."
    : "Clique para reiniciar e atualizar.";
  console.log(`aviso de atualização na bandeja: ${version} (${hidden ? "janela escondida/minimizada" : "janela sem foco"}${live ? ", transmitindo: só avisa" : ""})`);
  try {
    if (Notification.isSupported()) {
      const n = new Notification({ title, body });
      n.on("click", onUpdateNoticeClick);
      n.on("show", () => console.log("aviso de atualização: notificação exibida"));
      n.on("failed", (_e, err) => console.warn("aviso de atualização: notificação falhou", err));
      n.on("close", () => { if (updateNotice === n) updateNotice = null; });
      updateNotice = n;
      n.show();
    } else if (tray) tray.displayBalloon({ title, content: body, iconType: "info" });
  } catch (e) { console.warn("aviso de atualização falhou", e.message); }
  // Teste: simula o clique na notificação
  if (process.env.TRANSMITADA_UPDATE_AUTOCLICK) setTimeout(() => { console.log("aviso de atualização: clique simulado"); onUpdateNoticeClick(); }, 3000);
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
  // Um "relançador" invisível espera o app fechar e o instalador terminar, e então abre o Transmitada
  // (se ele já tiver sido aberto, o bloqueio de instância única evita duas janelas).
  try {
    const exe = process.execPath.replace(/'/g, "''");
    const script = `$app = ${process.pid}; ` +
      `while (Get-Process -Id $app -ErrorAction SilentlyContinue) { Start-Sleep -Milliseconds 500 }; ` +
      `Start-Sleep 2; $t = 0; ` +
      `while ((Get-Process | Where-Object { $_.ProcessName -like 'Transmitada-Setup*' -or $_.ProcessName -like 'Un_*' }) -and $t -lt 240) { Start-Sleep 1; $t++ }; ` +
      `Start-Sleep 2; ` +
      `if (-not (Get-Process -Name '${NAME}' -ErrorAction SilentlyContinue)) { Start-Process -FilePath '${exe}' }`;
    spawn("powershell.exe", ["-NoProfile", "-WindowStyle", "Hidden", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
      { detached: true, stdio: "ignore", windowsHide: true }).unref();
    console.log("[update] relançador agendado");
  } catch (e) { console.warn("[update] relançador falhou", e.message); }
  quitting = true;   // a janela não pode ir para a bandeja no meio da instalação
  setImmediate(() => autoUpdater.quitAndInstall(true, true));   // instala em silêncio
  return true;
}
// Depuração: print da janela sob demanda (só com TRANSMITADA_SHOT)
ipcMain.handle("debug:shot", async (_e, name) => {
  if (!process.env.TRANSMITADA_SHOT || !win) return false;
  const img = await win.webContents.capturePage();
  fs.writeFileSync(path.join(process.env.TRANSMITADA_SHOT, String(name).replace(/[^\w-]/g, "") + ".png"), img.toPNG());
  return true;
});
