import * as React from "react";
import { Monitor, AppWindow, SpeakerHigh, SlidersHorizontal, Broadcast, Plus, Check, ArrowsClockwise, CircleNotch } from "@phosphor-icons/react";
import { useApp, setPicker } from "@/core/store";
import { closePicker, share, refreshSources } from "@/core/session";
import { appChecked, setAppChecked, setAudioEnabled, refreshAudioApps } from "@/core/audio";
import { S, saveSettings } from "@/core/settings";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Slider } from "@/components/ui/slider";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

const TEXT = {
  start: { title: "Escolha o que compartilhar", sub: "O Rustmit vai transmitir a tela ou janela selecionada.", go: "Compartilhar", icon: Broadcast },
  change: { title: "Alterar transmissão", sub: "Mude a tela principal, o áudio ou a qualidade. A transmissão continua e ninguém cai.", go: "Aplicar mudanças", icon: Check },
  add: { title: "Adicionar outra tela", sub: "Ela aparece junto com a que você já está transmitindo. Quem assiste pode ligar e desligar cada tela.", go: "Adicionar", icon: Plus },
};

export function Picker() {
  const p = useApp(s => s.picker);
  const t = TEXT[p.mode];
  const list = p.sources.filter(s => s.type === p.tab);
  return (
    <Dialog open={p.open} onOpenChange={(o) => !o && closePicker()}>
      <DialogContent className="chamfer glass flex h-[min(660px,92vh)] w-[min(940px,95vw)] max-w-none flex-col gap-0 p-0 sm:max-w-none">
        <DialogHeader className="px-6 pt-6 pb-3">
          <DialogTitle className="text-lg">{t.title}</DialogTitle>
          <DialogDescription>{t.sub}</DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2 px-6 pb-4">
          <ToggleGroup type="single" variant="outline" value={p.tab} onValueChange={(v) => v && setPicker({ tab: v as any })} className="chamfer-sm">
            <ToggleGroupItem value="screen" className="gap-1.5 px-4"><Monitor weight={p.tab === "screen" ? "fill" : "regular"} /> Telas</ToggleGroupItem>
            <ToggleGroupItem value="window" className="gap-1.5 px-4"><AppWindow weight={p.tab === "window" ? "fill" : "regular"} /> Janelas</ToggleGroupItem>
          </ToggleGroup>
          {p.loading && <CircleNotch className="animate-spin text-muted-foreground" />}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-4">
          {p.error && !p.sources.length ? (
            <div className="text-muted-foreground"><p>Não consegui listar as telas: {p.error}</p>
              <Button variant="secondary" onClick={refreshSources}><ArrowsClockwise /> Tentar de novo</Button>
              <p className="text-xs">Se continuar, aperte <b>F5</b> para recarregar a interface (o servidor continua ligado).</p></div>
          ) : !p.sources.length ? <p className="text-muted-foreground">Procurando telas e janelas…</p> : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-3.5">
              {list.map(s => (
                <button key={s.id} onClick={() => setPicker({ sel: s })} onDoubleClick={() => share(s)}
                  className={cn("chamfer rounded-xl border-2 bg-card/60 p-2 text-left transition-colors hover:border-muted-foreground/40",
                    p.sel?.id === s.id ? "border-primary shadow-[0_0_0_1px_var(--primary),0_8px_24px_color-mix(in_srgb,var(--primary)_25%,transparent)]" : "border-transparent")}>
                  <div className="chamfer aspect-video rounded-md bg-black bg-contain bg-center bg-no-repeat" style={s.thumb ? { backgroundImage: `url('${s.thumb}')` } : undefined} />
                  <div className="mt-2 flex items-center gap-1.5 text-[13px]">
                    {s.icon ? <img src={s.icon} className="size-4" /> : s.type === "screen" ? <Monitor size={16} /> : <AppWindow size={16} />}
                    <span className="truncate">{s.name}</span>
                    {s.width && <span className="ml-auto shrink-0 text-xs text-muted-foreground">{s.width}x{s.height}{s.refresh ? ` ${Math.round(s.refresh)}Hz` : ""}</span>}
                  </div>
                </button>
              ))}
              {!list.length && <p className="text-muted-foreground">Nada para mostrar aqui.</p>}
            </div>
          )}
        </div>

        <DialogFooter className="flex-row items-center gap-2 border-t px-6 py-4 sm:justify-start">
          {p.mode !== "add" && <AudioPicker />}
          <div className="flex-1" />
          {p.mode !== "add" && <QualityPopover />}
          <Button variant="secondary" className="chamfer-sm" onClick={closePicker}>Cancelar</Button>
          <Button className="chamfer-sm gradient-primary glow" disabled={!p.sel} onClick={() => share()}><t.icon weight="bold" /> {t.go}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AudioPicker() {
  const enabled = useApp(s => s.audioEnabled), apps = useApp(s => s.audioApps); useApp(s => s.settings);
  const on = apps.filter(appChecked);
  React.useEffect(() => { useApp.setState({ audioEnabled: S().audioEnabled !== false }); }, []);
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Switch checked={enabled} onCheckedChange={setAudioEnabled} id="pkAudio" />
      <Label htmlFor="pkAudio" className="cursor-pointer whitespace-nowrap">Compartilhar som</Label>
      <Popover onOpenChange={(o) => o && refreshAudioApps()}>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="sm" className="min-w-0 max-w-[260px] text-muted-foreground" disabled={!enabled}>
            <SpeakerHigh /> <span className="truncate">{!enabled ? "sem som" : on.length ? on.map(a => a.name).slice(0, 3).join(", ") + (on.length > 3 ? ` +${on.length - 3}` : "") : "escolher apps"}</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="chamfer glass w-[340px] p-3">
          <b className="text-sm">Compartilhar som dos seguintes apps</b>
          <p className="mt-1 mb-2 text-xs text-muted-foreground">Apps abertos agora. Desmarque um app para o som dele ficar de fora da transmissão — você continua ouvindo normalmente.</p>
          <div className="flex max-h-[300px] flex-col overflow-y-auto">
            {apps.map(a => (
              <label key={a.exe} className={cn("flex cursor-pointer items-center gap-2.5 rounded-md px-1.5 py-2 hover:bg-accent/60", a.self && "opacity-60")}>
                <Checkbox checked={appChecked(a)} disabled={a.self} onCheckedChange={v => setAppChecked(a.exe, !!v)} />
                {a.icon ? <img src={a.icon} className="size-5" /> : <span className="size-5" />}
                <span className="flex-1 truncate text-sm">{a.name}</span>
                {a.playing && <SpeakerHigh size={14} className="text-success" weight="fill" />}
                {a.self && <span className="text-[11px] text-muted-foreground">sempre sem som</span>}
              </label>
            ))}
            {!apps.length && <p className="text-xs text-muted-foreground">Nenhum app encontrado.</p>}
          </div>
          <label className="mt-2 flex cursor-pointer items-center gap-2 text-xs">
            <Checkbox checked={S().includeNewApps !== false} onCheckedChange={v => saveSettings({ includeNewApps: !!v })} /> Incluir também apps que começarem a tocar depois
          </label>
        </PopoverContent>
      </Popover>
    </div>
  );
}

function QualityPopover() {
  const q = useApp(s => s.settings.q);
  const native = useApp(s => s.settings.nativeEngine !== false);
  const setQ = (patch: any) => saveSettings({ q: { ...q, ...patch } });
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" className="text-muted-foreground"><SlidersHorizontal /> {q.res ? q.res + "p" : "Nativa"} · {q.fps} fps · {q.codec.split("/")[1]} · {q.br} Mbps</Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="chamfer glass w-[400px] p-4">
        <b className="text-sm">Qualidade</b>
        <div className="mt-3 grid grid-cols-2 gap-3">
          <Field label="Resolução"><Select value={String(q.res)} onValueChange={v => setQ({ res: +v })}>
            <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>{[["0", "Nativa"], ["2160", "4K (2160p)"], ["1440", "1440p"], ["1080", "Full HD (1080p)"], ["720", "720p"]].map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
          </Select></Field>
          <Field label="Quadros/s"><Select value={String(q.fps)} onValueChange={v => setQ({ fps: +v })}>
            <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>{[["30", "30"], ["60", "60"], ["120", "120 (máximo)"]].map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
          </Select></Field>
          <Field label="Codec"><Select value={q.codec} onValueChange={v => setQ({ codec: v })}>
            <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>{[["video/H264", "H.264 (placa de vídeo)"], ["video/VP9", "VP9"], ["video/AV1", "AV1"], ["video/VP8", "VP8"]].map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
          </Select></Field>
          <Field label="Priorizar"><Select value={q.hint} onValueChange={v => setQ({ hint: v })}>
            <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="motion">Fluidez (jogos)</SelectItem><SelectItem value="detail">Nitidez (texto)</SelectItem></SelectContent>
          </Select></Field>
        </div>
        <Field label={`Bitrate de vídeo: ${q.br} Mbps`} className="mt-4"><Slider min={2} max={50} step={1} value={[q.br]} onValueChange={v => setQ({ br: v[0] })} /></Field>
        <Field label={`Bitrate de áudio: ${q.ab} kbps`} className="mt-4"><Slider min={64} max={510} step={32} value={[q.ab]} onValueChange={v => setQ({ ab: v[0] })} /></Field>
        <label className="mt-4 flex cursor-pointer items-start gap-2 text-xs" data-slot="native-engine">
          <Checkbox className="mt-0.5" checked={native} onCheckedChange={v => saveSettings({ nativeEngine: !!v })} />
          <span><b>Motor leve (beta)</b><br /><span className="text-muted-foreground">A tela vai da placa de vídeo direto para o servidor, quase sem usar a CPU. Vale para a tela principal quando é um monitor inteiro e o servidor é o seu (ou da sua rede). Sempre em H.264; sem prévia da sua tela.</span></span>
        </label>
      </PopoverContent>
    </Popover>
  );
}

function Field({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return <div className={cn("flex flex-col gap-1.5", className)}><span className="text-xs font-semibold text-muted-foreground">{label}</span>{children}</div>;
}
