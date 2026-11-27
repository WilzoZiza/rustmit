// Ícone do usuário: a imagem escolhida vira um quadrado de 96 px (corte no centro) e vai para o servidor,
// que repassa para todo o grupo junto com a lista de quem está online.
import { get } from "./store";
import { saveSettings } from "./settings";
import { conn } from "./conn";
import { log, toast } from "./util";

const PX = 96, MAX = 24000;   // o servidor recusa acima de MAX caracteres

export const canAvatar = () => !!conn.me?.features?.includes?.("avatar");

export async function avatarFromFile(file: File) {
  const bmp = await createImageBitmap(file);
  const side = Math.min(bmp.width, bmp.height);
  const c = document.createElement("canvas"); c.width = c.height = PX;
  const g = c.getContext("2d")!; g.imageSmoothingQuality = "high";
  g.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, PX, PX);
  bmp.close();
  for (const [type, q] of [["image/webp", 0.85], ["image/webp", 0.6], ["image/jpeg", 0.6]] as const) {
    const url = c.toDataURL(type, q);
    if (url.length <= MAX && url.startsWith("data:" + type)) return url;
  }
  throw new Error("não consegui reduzir a imagem");
}

export async function setAvatar(url: string | null) {
  await saveSettings({ avatar: url });
  if (!get().connected) return;
  if (!canAvatar()) { toast("Salvo. O servidor deste grupo é de uma versão antiga, então só você vê o seu ícone por enquanto.", 6000); return; }
  try { await conn.req("setAvatar", { avatar: url }); }
  catch (e: any) { log("ERRO ícone", e.message); toast("O servidor recusou o ícone: " + e.message, 5000, "error"); }
}

// Abre o seletor de arquivo do Windows e aplica a imagem escolhida
export function chooseAvatar() {
  const input = document.createElement("input");
  input.type = "file"; input.accept = "image/png,image/jpeg,image/webp,image/gif,image/bmp";
  input.onchange = async () => {
    const f = input.files?.[0]; if (!f) return;
    try { await setAvatar(await avatarFromFile(f)); toast("Ícone atualizado.", 2500, "success"); }
    catch (e: any) { toast("Não deu para usar essa imagem: " + e.message, 5000, "error"); }
  };
  input.click();
}
