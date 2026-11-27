// Configurações salvas em %APPDATA%\Transmitada\settings.json (via processo principal)
import { T } from "./util";
import { get, set } from "./store";

export const DEFAULT_Q = { res: 0, fps: 60, codec: "video/H264", hint: "motion", br: 12, ab: 192 };

// Garante os campos padrão sempre que as configurações são (re)carregadas do disco
export function withDefaults(s: any) {
  s = s || {};
  s.q = { ...DEFAULT_Q, ...(s.q || {}) };
  // o Chromium não captura acima de 120 fps (acima disso ele cai para 30)
  if (!(s.q.fps > 0) || s.q.fps > 120) s.q.fps = s.q.fps > 120 ? 120 : 60;
  s.audioApps = s.audioApps || {};
  s.appVolume = s.appVolume || {};
  return s;
}

export async function loadSettings() {
  const s = withDefaults(await T.getSettings());
  set({ settings: s });
  return s;
}

// Salva só o que mudou e atualiza o estado na hora (a tela reage sem esperar o disco)
export async function saveSettings(patch: any) {
  set(st => ({ settings: withDefaults({ ...st.settings, ...patch }) }));
  const s = withDefaults(await T.setSettings(patch));
  set({ settings: s });
  return s;
}
export const S = () => get().settings;
