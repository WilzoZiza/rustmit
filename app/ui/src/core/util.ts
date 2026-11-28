// Utilidades compartilhadas pelo núcleo
import { toast as sonner } from "sonner";

export const T: any = (window as any).transmitada;
export const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
export const fmtBits = (b: number) => (b >= 1e6 ? (b / 1e6).toFixed(1) + " Mbps" : Math.round(b / 1e3) + " kbps");
export const log = (...a: any[]) => T.log(...a);

export function toast(msg: string, ms = 3500, kind: "info" | "success" | "error" = "info", action?: { label: string; onClick: () => void }, id?: string) {
  // ms = Infinity: fica até a pessoa fechar (botão X), sem contagem de tempo
  const opts = { duration: ms, action, id, closeButton: ms === Infinity };
  if (kind === "success") sonner.success(msg, opts);
  else if (kind === "error") sonner.error(msg, opts);
  else sonner(msg, opts);
}
export const dismissToast = (id: string) => sonner.dismiss(id);

// Cor do avatar a partir do apelido
const AV = ["#b154d6", "#8099fd", "#1f9d6b", "#ff4d79", "#f0b232", "#06b6d4", "#f97316", "#ec4899"];
export const avColor = (nick: string) => AV[[...String(nick)].reduce((a, c) => a + c.charCodeAt(0), 0) % AV.length];
