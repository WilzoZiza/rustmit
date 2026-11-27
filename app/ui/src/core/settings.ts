// Configurações salvas em %APPDATA%\Transmitada\settings.json (via processo principal)
import { T } from "./util";
import { get, set } from "./store";
import { THEMES, migrateTheme, currentTheme, applyAppearance } from "./theme";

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
  const disk = await T.getSettings() || {};
  const old = ["accent", "corners", "radius"].some(k => disk[k] != null) || (disk.theme && disk.theme !== "custom" && !THEMES[disk.theme]);
  const s = withDefaults(migrateTheme(disk));
  set({ settings: s });
  // grava a migração no disco (null apaga os ajustes antigos que ficavam por cima do tema pronto)
  if (old) await saveSettings({ theme: s.theme, custom: s.custom, accent: null, corners: null, radius: null });
  // o modo Bapo (CGNAT/IPv6/DuckDNS) saiu do app: apaga o que sobrou dele
  if (["mode", "duckDomain", "duckToken"].some(k => k in disk)) await saveSettings({ mode: null, duckDomain: null, duckToken: null });
  return get().settings;
}

// Salva só o que mudou e atualiza o estado na hora (a tela reage sem esperar o disco)
export async function saveSettings(patch: any) {
  set(st => ({ settings: withDefaults({ ...st.settings, ...patch }) }));
  const s = withDefaults(await T.setSettings(patch));
  set({ settings: s });
  return s;
}
export const S = () => get().settings;

// Qualquer ajuste de aparência (cor, cantos, fundo...) vai para o tema Personalizado, que fica ativo na hora.
// Num tema pronto, ele vira a base do Personalizado.
let editT: any;
export function editTheme(patch: any) {
  const st = S();
  const custom = { ...currentTheme(st), ...(st.theme === "custom" ? st.custom : { name: "Personalizado" }), ...patch };
  set(x => ({ settings: { ...x.settings, theme: "custom", custom } }));
  applyAppearance();
  clearTimeout(editT); editT = setTimeout(() => saveSettings({ theme: "custom", custom }), 300);
}
export async function selectTheme(id: string) {
  clearTimeout(editT);   // um ajuste pendente não pode voltar para o Personalizado depois da troca
  await saveSettings({ theme: id });
  applyAppearance();
}
