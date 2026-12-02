// Temas: prontos + personalizado. Cada cor vira uma variável CSS do shadcn/Tailwind (ver index.css).
import { T } from "./util";
import { get } from "./store";

// [chave salva, variável CSS, rótulo no editor]
export const COLOR_FIELDS: [string, string, string][] = [
  ["bg", "--background", "Fundo do app"], ["bg2", "--sidebar", "Barra lateral"], ["panel", "--card", "Painéis e cartões"],
  ["panel2", "--secondary", "Painéis em destaque"], ["panel3", "--accent", "Botões secundários / hover"], ["line", "--border", "Bordas e divisórias"],
  ["text", "--foreground", "Texto"], ["muted", "--muted-foreground", "Texto secundário"], ["go", "--primary", "Cor principal (botões de ação)"],
  ["accent", "--highlight", "Destaque (links, seleção, foco)"], ["bad", "--destructive", "AO VIVO / perigo"], ["warn", "--warning", "Avisos"],
  ["ok", "--success", "Online / sucesso"],
];
const BASE = { bad: "#ff4d79", warn: "#f0b232", ok: "#5fe3b0" };
// Tema padrão do Rustmit: as cores do personagem do logo (jaqueta verde, visor ciano, pele salmão)
export const DEFAULT_THEME = "rustmit";
export const THEMES: Record<string, any> = {
  rustmit:   { name: "Rustmit",    bg: "#070b08", bg2: "#0b120d", panel: "#101a13", panel2: "#16251a", panel3: "#1f3424", line: "#1f3226", text: "#eef8ef", muted: "#93aa99", go: "#4fa83f", accent: "#22dfe2", bad: "#ff5a64", warn: "#fecf7a", ok: "#5fe39a" },
  neon:      { name: "Neon",       bg: "#0a0612", bg2: "#100a1c", panel: "#171026", panel2: "#221839", panel3: "#2f2250", line: "#2a2140", text: "#f1eaff", muted: "#a99cc8", go: "#b154d6", accent: "#8099fd", ...BASE },
  padrao:    { name: "Padrão",     bg: "#111214", bg2: "#18191c", panel: "#1e1f22", panel2: "#2b2d31", panel3: "#35373c", line: "#303238", text: "#ececee", muted: "#9a9ca3", go: "#1f9d6b", accent: "#5865f2", bad: "#e5484d", warn: "#f0b232", ok: "#23a55a" },
  meianoite: { name: "Meia-noite", bg: "#0b1020", bg2: "#10172b", panel: "#151d35", panel2: "#1d2745", panel3: "#283357", line: "#24305a", text: "#e6ebff", muted: "#8d98bd", go: "#3b82f6", accent: "#60a5fa", ...BASE },
  amoled:    { name: "AMOLED",     bg: "#000000", bg2: "#050505", panel: "#0c0c0c", panel2: "#161616", panel3: "#222222", line: "#1f1f1f", text: "#f2f2f2", muted: "#8a8a8a", go: "#b154d6", accent: "#8099fd", ...BASE },
  ameixa:    { name: "Ameixa",     bg: "#151019", bg2: "#1b1420", panel: "#221a29", panel2: "#2e2337", panel3: "#3a2d46", line: "#3a2d46", text: "#efe7f5", muted: "#a596b3", go: "#c0569b", accent: "#a78bfa", ...BASE },
  edgerunner:{ name: "Edgerunner", bg: "#07050d", bg2: "#0d0918", panel: "#120c20", panel2: "#1a1230", panel3: "#261a44", line: "#2a2347", text: "#e9f6ff", muted: "#8fa6c0", go: "#f7e43a", accent: "#5fe3f0", bad: "#ff2a6d", warn: "#f7e43a", ok: "#5fe3f0" },
};
export const DEFAULT_LOOK = { corners: "round", radius: 1, scale: 1, font: "Segoe UI", bgImage: null as string | null, bgDim: 0.45, panelAlpha: 0.72, blur: 14 };
export const FONTS = ["Segoe UI", "Segoe UI Variable Display", "Bahnschrift", "Trebuchet MS", "Verdana", "Tahoma", "Georgia", "Consolas", "Cascadia Code", "Comic Sans MS"];
export const ACCENTS = ["#4fa83f", "#22dfe2", "#b154d6", "#8099fd", "#5fe3f0", "#f7e43a", "#ff4d79", "#1f9d6b", "#5865f2", "#f97316"];
export const CORNERS = [{ id: "round", label: "Arredondado", base: 12 }, { id: "subtle", label: "Discreto", base: 6 }, { id: "cut", label: "Cortado", base: 0 }];

export function shade(hex: string, amt: number) {
  const n = parseInt(hex.slice(1), 16), f = (c: number) => Math.max(0, Math.min(255, Math.round(c + amt * 255)));
  return "#" + [f(n >> 16), f((n >> 8) & 255), f(n & 255)].map(x => x.toString(16).padStart(2, "0")).join("");
}
export const isLight = (hex: string) => { const n = parseInt(hex.slice(1), 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) > 150; };

// Tema efetivo: um pronto (sem ajustes) ou o personalizado. Qualquer ajuste num tema pronto vira o personalizado.
export function currentTheme(s = get().settings) {
  if (s.theme === "custom" && s.custom) return { ...THEMES[DEFAULT_THEME], ...DEFAULT_LOOK, ...s.custom };
  return { ...(THEMES[s.theme] || THEMES[DEFAULT_THEME]), ...DEFAULT_LOOK };
}

// Configurações antigas: tema "Claro" (removido) e ajustes de cor/cantos salvos por cima de um tema pronto
export function migrateTheme(s: any) {
  if (s.theme && s.theme !== "custom" && !THEMES[s.theme]) s.theme = DEFAULT_THEME;
  const extra = s.accent || s.corners || typeof s.radius === "number";
  if (extra && s.theme !== "custom") {
    const t = { ...(THEMES[s.theme] || THEMES[DEFAULT_THEME]), ...DEFAULT_LOOK };
    if (s.accent) t.go = s.accent;
    if (s.corners) t.corners = s.corners;
    if (typeof s.radius === "number") t.radius = s.radius;
    s.custom = { ...t, name: "Personalizado" }; s.theme = "custom";
  }
  delete s.accent; delete s.corners; delete s.radius;
  return s;
}

export function applyAppearance(s = get().settings) {
  const t = currentTheme(s), root = document.documentElement, r = root.style;
  for (const [k, v] of COLOR_FIELDS) if (t[k]) r.setProperty(v, t[k]);
  r.setProperty("--muted", t.panel2);
  r.setProperty("--primary-foreground", isLight(t.go) ? "#111111" : "#ffffff");
  const corner = CORNERS.find(c => c.id === t.corners) || CORNERS[0];
  root.dataset.corners = corner.id;
  r.setProperty("--radius", `${corner.base * t.radius}px`);
  r.setProperty("--cut", `${10 * Math.max(0.3, t.radius)}px`);
  r.setProperty("--glass", String(t.bgImage ? t.panelAlpha : Math.max(t.panelAlpha, 0.72)));
  r.setProperty("--blur", `${t.blur}px`);
  r.setProperty("--font", `"${String(t.font).replace(/"/g, "")}"`);
  r.setProperty("--bgimg", t.bgImage ? `linear-gradient(rgba(0,0,0,${t.bgDim}), rgba(0,0,0,${t.bgDim})), url("${t.bgImage}")` : "none");
  root.classList.toggle("has-bgimg", !!t.bgImage);
  root.classList.toggle("light", isLight(t.bg));
  root.classList.toggle("dark", !isLight(t.bg));
  root.classList.toggle("compact", s.density === "compact");
  T.setZoom?.(t.scale || 1);
}
