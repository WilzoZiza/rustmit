"use strict";
const { contextBridge, ipcRenderer, webFrame } = require("electron");

let portResolve;
ipcRenderer.on("audio:port", (e) => {
  const port = e.ports[0];
  if (portResolve) { portResolve(port); portResolve = null; }
});

contextBridge.exposeInMainWorld("transmitada", {
  getSettings: () => ipcRenderer.invoke("settings:get"),
  setSettings: (patch) => ipcRenderer.invoke("settings:set", patch),
  info: () => ipcRenderer.invoke("app:info"),
  log: (...a) => ipcRenderer.send("log", ...a.map(String)),

  getSources: () => ipcRenderer.invoke("capture:sources"),
  selectSource: (id) => ipcRenderer.invoke("capture:select", id),
  setShortcut: (accel) => ipcRenderer.invoke("shortcut:set", accel),
  onShortcut: (fn) => ipcRenderer.on("shortcut:fired", () => fn()),
  onCursorRecapture: (fn) => ipcRenderer.on("cursor:recapture", (_e, why) => fn(why)),
  notify: (title, body) => ipcRenderer.send("notify", { title, body }),
  trayState: (s) => ipcRenderer.send("tray:state", s),
  shot: (name) => ipcRenderer.invoke("debug:shot", name),
  setZoom: (f) => { const z = Math.min(1.5, Math.max(0.7, +f || 1)); if (Math.abs(webFrame.getZoomFactor() - z) > 0.001) webFrame.setZoomFactor(z); },
  updateStatus: () => ipcRenderer.invoke("update:status"),
  updateCheck: () => ipcRenderer.invoke("update:check"),
  updateInstall: () => ipcRenderer.invoke("update:install"),
  updateDownload: () => ipcRenderer.invoke("update:download"),
  onUpdate: (fn) => ipcRenderer.on("update:status", (_e, s) => fn(s)),
  onUpdateInstallRequest: (fn) => ipcRenderer.on("update:install-request", () => fn()),
  notesCurrent: () => ipcRenderer.invoke("notes:current"),
  onNotesOpen: (fn) => ipcRenderer.on("notes:open", (_e, which) => fn(which)),

  listAudioApps: () => ipcRenderer.invoke("audio:apps"),
  // Recebe PCM float32 estéreo 48 kHz: onChunk(key, ArrayBuffer)
  openAudioPort: (onChunk) => new Promise((resolve) => {
    portResolve = (port) => { port.onmessage = (ev) => onChunk(ev.data.key, ev.data.pcm); port.start(); resolve(true); };
    ipcRenderer.invoke("audio:port");
  }),
  startAudio: (key, pid, mode) => ipcRenderer.invoke("audio:start", { key, pid, mode }),
  stopAudio: (key) => ipcRenderer.invoke("audio:stop", { key }),
  stopAllAudio: () => ipcRenderer.invoke("audio:stopAll"),
  onAudioEnded: (fn) => ipcRenderer.on("audio:ended", (_e, d) => fn(d)),
  // motor leve (vídeo nativo)
  engineCan: (srcId) => ipcRenderer.invoke("engine:can", srcId),
  engineStart: (opts) => ipcRenderer.invoke("engine:start", opts),
  engineCmd: (key, line) => ipcRenderer.invoke("engine:cmd", { key, line }),
  engineStop: (key) => ipcRenderer.invoke("engine:stop", { key }),
  onEngineMsg: (fn) => ipcRenderer.on("engine:msg", (_e, d) => fn(d)),
  onEngineEnded: (fn) => ipcRenderer.on("engine:ended", (_e, d) => fn(d)),

  // jogar junto: controles virtuais no PC de quem transmite
  padStart: () => ipcRenderer.invoke("pad:start"),
  padStop: () => ipcRenderer.invoke("pad:stop"),
  padCmd: (line) => ipcRenderer.send("pad:cmd", line),
  onPadMsg: (fn) => ipcRenderer.on("pad:msg", (_e, l) => fn(l)),
  onPadEnded: (fn) => ipcRenderer.on("pad:ended", (_e, code) => fn(code)),
  inputStart: () => ipcRenderer.invoke("input:start"),
  inputStop: () => ipcRenderer.invoke("input:stop"),
  inputCmd: (line) => ipcRenderer.send("input:cmd", line),
  onInputMsg: (fn) => ipcRenderer.on("input:msg", (_e, l) => fn(l)),
  onInputEnded: (fn) => ipcRenderer.on("input:ended", (_e, code) => fn(code)),
  onInputCut: (fn) => ipcRenderer.on("input:cut", () => fn()),

  hostStart: (opts) =>ipcRenderer.invoke("host:start", opts),
  hostStop: () => ipcRenderer.invoke("host:stop"),
  hostPassword: (password) => ipcRenderer.invoke("host:password", password),
  hostStatus: () => ipcRenderer.invoke("host:status"),
  onHostChanged: (fn) => ipcRenderer.on("host:changed", (_e, d) => fn(d)),
  copy: (text) => ipcRenderer.invoke("clipboard:write", text),
  soundGet: (name) => ipcRenderer.invoke("sounds:get", name),
  soundsFolder: () => ipcRenderer.invoke("sounds:folder"),
  soundsExport: () => ipcRenderer.invoke("sounds:export"),
  soundsImport: () => ipcRenderer.invoke("sounds:import"),
  soundsPack: () => ipcRenderer.invoke("sounds:pack"),
  autostartGet: () => ipcRenderer.invoke("autostart:get"),
  autostartSet: (on) => ipcRenderer.invoke("autostart:set", on),
});
