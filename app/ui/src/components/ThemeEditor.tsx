import * as React from "react";
import { Palette, Image as ImageIcon, TextAa, ShareNetwork, X, ArrowCounterClockwise, Copy, DownloadSimple, Trash } from "@phosphor-icons/react";
import { useApp, set } from "@/core/store";
import { saveSettings, S } from "@/core/settings";
import { THEMES, DEFAULT_LOOK, COLOR_FIELDS, CORNERS, FONTS, currentTheme, applyAppearance } from "@/core/theme";
import { T, toast } from "@/core/util";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { Checkbox } from "@/components/ui/checkbox";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ColorPicker, ColorPickerArea, ColorPickerContent, ColorPickerEyeDropper, ColorPickerHueSlider, ColorPickerInput, ColorPickerTrigger, ColorPickerSwatch } from "@/components/ui/color-picker";
import { Section, Row } from "./SettingsDialog";

const hex6 = (v: string) => (/^#[0-9a-f]{6}/i.test(v) ? v.slice(0, 7).toLowerCase() : v);

let saveT: any;
function edit(patch: any) {
  const custom = { ...currentTheme(), ...(S().theme === "custom" ? S().custom : {}), ...patch };
  useApp.setState(s => ({ settings: { ...s.settings, theme: "custom", custom } }));
  applyAppearance();
  clearTimeout(saveT); saveT = setTimeout(() => saveSettings({ theme: "custom", custom }), 300);
}

// Editor lateral: o app fica visível ao lado, então tudo muda ao vivo enquanto você mexe
export function ThemeEditor() {
  const open = useApp(s => s.themeEditorOpen);
  useApp(s => s.settings);
  React.useEffect(() => { if (open && S().theme !== "custom") edit({ name: "Personalizado" }); }, [open]);
  if (!open) return null;
  const t = currentTheme();
  return (
    <div className="chamfer fixed top-4 right-4 bottom-4 z-50 bg-popover/[.97] backdrop-blur-xl flex w-[min(560px,94vw)] flex-col rounded-xl border shadow-2xl">
      <div className="flex items-start gap-3 p-5 pb-3">
        <div className="flex-1"><div className="text-lg font-semibold">Editor de tema</div>
          <p className="text-sm text-muted-foreground">Tudo muda ao vivo no app. Seu tema fica salvo como "{t.name || "Personalizado"}".</p></div>
        <Button variant="ghost" size="icon" onClick={() => set({ themeEditorOpen: false })}><X /></Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 pb-4">
        <Section icon={Palette} title="Nome e base">
          <div className="flex gap-2">
            <Input value={t.name || ""} maxLength={24} onChange={e => edit({ name: e.target.value || "Personalizado" })} placeholder="Nome do tema" />
            <Select value="" onValueChange={id => edit({ ...THEMES[id], name: t.name, bgImage: t.bgImage })}>
              <SelectTrigger className="w-[220px]"><SelectValue placeholder="Começar de um tema pronto…" /></SelectTrigger>
              <SelectContent>{Object.entries(THEMES).map(([id, x]) => <SelectItem key={id} value={id}>{x.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        </Section>

        <Section icon={Palette} title="Cores">
          <div className="grid grid-cols-2 gap-x-4 gap-y-2">
            {COLOR_FIELDS.map(([k, , label]) => <ColorField key={k} k={k} label={label} value={t[k]} />)}
          </div>
        </Section>

        <Section icon={ImageIcon} title="Imagem de fundo">
          <div className="flex items-center gap-3">
            <div className="chamfer grid h-[90px] w-[160px] shrink-0 place-items-center rounded-lg border bg-background bg-cover bg-center text-xs text-muted-foreground"
              style={t.bgImage ? { backgroundImage: `url("${t.bgImage}")` } : undefined}>{t.bgImage ? "" : "Sem imagem"}</div>
            <div className="flex flex-col gap-2">
              <Button variant="secondary" size="sm" onClick={() => (document.getElementById("teBgFile") as HTMLInputElement).click()}><ImageIcon /> Escolher imagem…</Button>
              <Button variant="ghost" size="sm" disabled={!t.bgImage} onClick={() => edit({ bgImage: null })}><Trash /> Remover imagem</Button>
              <input type="file" id="teBgFile" accept="image/*" hidden onChange={async (e) => {
                const f = e.target.files?.[0]; e.target.value = ""; if (!f) return;
                try {
                  // reduz para no máximo 1920 px (JPEG) para não pesar
                  const bmp = await createImageBitmap(f);
                  const k = Math.min(1, 1920 / Math.max(bmp.width, bmp.height));
                  const c = document.createElement("canvas"); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
                  c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
                  edit({ bgImage: c.toDataURL("image/jpeg", 0.85) });
                } catch (err: any) { toast("Não consegui abrir essa imagem: " + err.message, 4000, "error"); }
              }} />
            </div>
          </div>
          <Row label={`Escurecer a imagem: ${Math.round(t.bgDim * 100)}%`}><Slider className="w-[200px]" disabled={!t.bgImage} min={0} max={0.9} step={0.05} value={[t.bgDim]} onValueChange={v => edit({ bgDim: v[0] })} /></Row>
          <Row label={`Opacidade dos painéis: ${Math.round(t.panelAlpha * 100)}%`}><Slider className="w-[200px]" min={0.3} max={1} step={0.02} value={[t.panelAlpha]} onValueChange={v => edit({ panelAlpha: v[0] })} /></Row>
          <Row label={`Desfoque do vidro: ${t.blur}px`}><Slider className="w-[200px]" min={0} max={30} step={1} value={[t.blur]} onValueChange={v => edit({ blur: v[0] })} /></Row>
        </Section>

        <Section icon={TextAa} title="Formato e texto">
          <Row label="Cantos">
            <ToggleGroup type="single" variant="outline" size="sm" value={t.corners} onValueChange={v => v && edit({ corners: v })}>
              {CORNERS.map(c => <ToggleGroupItem key={c.id} value={c.id} className="px-3">{c.label}</ToggleGroupItem>)}
            </ToggleGroup>
          </Row>
          <Row label={`Intensidade dos cantos: ${Math.round(t.radius * 100)}%`}><Slider className="w-[200px]" min={0} max={2.5} step={0.1} value={[t.radius]} onValueChange={v => edit({ radius: v[0] })} /></Row>
          <Row label={`Tamanho da interface: ${Math.round(t.scale * 100)}%`}><Slider className="w-[200px]" min={0.8} max={1.3} step={0.05} defaultValue={[t.scale]} onValueCommit={v => edit({ scale: v[0] })} /></Row>
          <Row label="Fonte">
            <Select value={FONTS.includes(t.font) ? t.font : ""} onValueChange={v => edit({ font: v })}>
              <SelectTrigger className="w-[220px]"><SelectValue placeholder={t.font} /></SelectTrigger>
              <SelectContent>{FONTS.map(f => <SelectItem key={f} value={f} style={{ fontFamily: f }}>{f}</SelectItem>)}</SelectContent>
            </Select>
          </Row>
          <Row label="Ou outra fonte instalada no PC"><Input className="w-[220px]" placeholder="ex.: Montserrat" defaultValue={FONTS.includes(t.font) ? "" : t.font}
            onBlur={e => e.target.value.trim() && edit({ font: e.target.value.trim().slice(0, 60) })} /></Row>
        </Section>

        <ShareSection />
      </div>
      <div className="flex items-center gap-2 border-t px-5 py-3">
        <Button variant="ghost" onClick={() => edit({ ...THEMES.neon, ...DEFAULT_LOOK, name: "Personalizado" })}><ArrowCounterClockwise /> Restaurar padrão (Neon)</Button>
        <div className="flex-1" />
        <Button className="chamfer" onClick={() => set({ themeEditorOpen: false })}>Pronto</Button>
      </div>
    </div>
  );
}

// Uma cor do tema com o seletor do Dice UI. Só aplica mudanças com o seletor aberto: ao montar,
// ele converte a cor (hex → hsv → hex) e "arredondaria" o tema sozinho.
function ColorField({ k, label, value }: { k: string; label: string; value: string }) {
  const [open, setOpen] = React.useState(false);
  return (
    <ColorPicker value={value} open={open} onOpenChange={setOpen} defaultFormat="hex"
      onValueChange={v => { if (open && hex6(v) !== value) edit({ [k]: hex6(v) }); }}>
      <ColorPickerTrigger asChild>
        <button className="flex items-center gap-2.5 rounded-md px-1 py-1 text-left text-xs hover:bg-accent/60">
          <span className="chamfer size-7 shrink-0 rounded-md border" style={{ background: value }} />
          <span className="flex-1">{label}</span>
          <code className="text-[11px] text-muted-foreground">{value}</code>
        </button>
      </ColorPickerTrigger>
      <ColorPickerContent className="chamfer bg-popover">
        <ColorPickerArea />
        <div className="flex items-center gap-2"><ColorPickerEyeDropper /><ColorPickerHueSlider className="flex-1" /></div>
        <ColorPickerInput withoutAlpha />
      </ColorPickerContent>
    </ColorPicker>
  );
}

// Compartilhar: o tema vira um código de texto que dá para mandar no Discord/WhatsApp
function ShareSection() {
  const [withImg, setWithImg] = React.useState(false), [code, setCode] = React.useState("");
  return (
    <Section icon={ShareNetwork} title="Compartilhar">
      <p className="text-xs text-muted-foreground">Gere um código do seu tema para mandar aos amigos, ou cole o código que alguém te mandou.</p>
      <div className="flex items-center gap-3">
        <Button variant="secondary" size="sm" onClick={async () => {
          const t: any = { ...currentTheme() }; if (!withImg) delete t.bgImage;
          const c = "TRANSMITADA-TEMA:" + btoa(unescape(encodeURIComponent(JSON.stringify(t))));
          await T.copy(c);
          toast(t.bgImage ? `Código copiado (com imagem, ${Math.round(c.length / 1024)} KB).` : "Código do tema copiado! Mande para os amigos.", 3500, "success");
        }}><Copy /> Copiar código do tema</Button>
        <label className="flex cursor-pointer items-center gap-2 text-xs"><Checkbox checked={withImg} onCheckedChange={v => setWithImg(!!v)} /> incluir imagem de fundo</label>
      </div>
      <div className="flex gap-2">
        <Input value={code} onChange={e => setCode(e.target.value)} placeholder="Cole aqui um código TRANSMITADA-TEMA:…" />
        <Button variant="secondary" size="sm" className="h-9" onClick={() => {
          try {
            const m = code.trim().match(/TRANSMITADA-TEMA:([A-Za-z0-9+/=]+)/); if (!m) throw new Error("não parece um código de tema");
            const t = JSON.parse(decodeURIComponent(escape(atob(m[1]))));
            const clean: any = {};
            for (const [k] of COLOR_FIELDS) if (/^#[0-9a-f]{6}$/i.test(t[k] || "")) clean[k] = t[k];
            for (const k of ["radius", "scale", "bgDim", "panelAlpha", "blur"]) if (typeof t[k] === "number" && isFinite(t[k])) clean[k] = t[k];
            if (["round", "subtle", "cut"].includes(t.corners)) clean.corners = t.corners;
            if (typeof t.font === "string") clean.font = t.font.slice(0, 60);
            if (typeof t.name === "string") clean.name = t.name.slice(0, 24);
            if (typeof t.bgImage === "string" && t.bgImage.startsWith("data:image/")) clean.bgImage = t.bgImage;
            edit({ ...THEMES.neon, ...DEFAULT_LOOK, ...clean });
            setCode(""); toast(`Tema "${clean.name || "Personalizado"}" aplicado!`, 3500, "success");
          } catch (e: any) { toast("Código inválido: " + e.message, 4000, "error"); }
        }}><DownloadSimple /> Aplicar</Button>
      </div>
    </Section>
  );
}
