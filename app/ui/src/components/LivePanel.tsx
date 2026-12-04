import * as React from "react";
import { Plus, SlidersHorizontal, StopCircle, X, ChartLineUp, DotsSixVertical, SpeakerSlash, Eye, FunnelSimple, Lightning, GameController } from "@phosphor-icons/react";
import { useApp, set } from "@/core/store";
import { openPicker } from "@/core/session";
import { stopLive, removeSource, MAX_SOURCES } from "@/core/live";
import { appChecked, peaks, setAppChecked, setAppVolume } from "@/core/audio";
import { S, saveSettings } from "@/core/settings";
import { canPad, grantPad, dismissAsk, VIGEM_URL } from "@/core/pad";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Slider } from "@/components/ui/slider";
import { Sortable, SortableContent, SortableItem, SortableItemHandle, SortableOverlay } from "@/components/ui/sortable";
import { StreamVideo, IconBtn, LiveBadge, Avatar } from "./bits";
import { cn } from "@/lib/utils";

export function LivePanel() {
  const live = useApp(s => s.live), lives = useApp(s => s.lives);
  const [stats, setStats] = React.useState(true);
  if (!live) return null;
  const n = live.sources.length;
  const mine = lives.find(l => l.id === live.liveId);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="relative min-h-0 flex-1 p-3">
        <div className={cn("grid h-full gap-2", n === 2 && "grid-cols-2", n >= 3 && "grid-cols-2 grid-rows-2")}>
          {live.sources.map(s => (
            <div key={s.slot} className="chamfer relative min-h-0 overflow-hidden rounded-lg border bg-black">
              {s.native
                ? <div className="flex size-full flex-col items-center justify-center gap-2 p-4 text-center text-sm text-muted-foreground" data-slot="native-preview">
                    <Lightning size={22} weight="fill" className="text-primary" />
                    <span><b className="text-foreground">Motor leve ligado</b><br />Sua tela vai direto da placa de vídeo para o servidor. Sem prévia aqui para não gastar nada.</span>
                  </div>
                : <StreamVideo stream={s.stream} />}
              {n > 1 && (
                <div className="chamfer-sm glass absolute bottom-2 left-2 flex max-w-[calc(100%-16px)] items-center gap-1 rounded-md border py-0.5 pr-0.5 pl-2.5 text-xs">
                  <span className="truncate">{s.name}{s.main ? " (principal)" : ""}</span>
                  {!s.main && <IconBtn icon={X} label="Tirar da transmissão" size={14} className="size-6" onClick={() => removeSource(s.slot)} />}
                </div>
              )}
            </div>
          ))}
        </div>
        {stats && live.stats && (
          <pre className="chamfer-sm glass pointer-events-none absolute top-5 left-5 m-0 rounded-md border px-3 py-2 font-mono text-[12px] leading-relaxed">{live.stats}</pre>
        )}
      </div>

      <div className="chamfer glass mx-3 flex items-center gap-2 rounded-xl border px-4 py-3">
        <LiveBadge />
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold">{live.sources[0]?.name}{n > 1 ? ` + ${n - 1}` : ""}</div>
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Eye size={13} /> {live.viewers.length ? <>{live.viewers.length} assistindo: {live.viewers.map(v => v.nick).join(", ")}</> : "Ninguém assistindo ainda"}
            {live.viewers.length > 0 && <span className="ml-1 flex -space-x-1.5">{live.viewers.slice(0, 5).map(v => <Avatar key={v.id} nick={v.nick} size={18} className="ring-2 ring-card" />)}</span>}
          </div>
        </div>
        <IconBtn icon={ChartLineUp} label="Estatísticas" active={stats} onClick={() => setStats(!stats)} />
        <Button variant="secondary" className="chamfer-sm" disabled={n >= MAX_SOURCES} onClick={() => openPicker({ mode: "add" })}><Plus weight="bold" /> Adicionar tela</Button>
        <Button variant="secondary" className="chamfer-sm" onClick={() => openPicker()}><SlidersHorizontal /> Alterar transmissão</Button>
        <Button variant="destructive" className="chamfer-sm" onClick={stopLive}><StopCircle weight="fill" /> Encerrar</Button>
      </div>
      <PadStrip />
      <Mixer />
    </div>
  );
}

// Jogar junto: quem está assistindo pode ganhar um controle de Xbox virtual neste PC (até 4)
function PadStrip() {
  const live = useApp(s => s.live), pad = useApp(s => s.pad);
  if (!live || !live.viewers.length || !canPad()) return null;
  const asked = new Set(pad.asks.map(a => a.id));
  const used = live.viewers.filter(v => v.pad != null).length;
  return (
    <div data-slot="pad-strip" className="chamfer glass mx-3 mt-2 flex flex-wrap items-center gap-2 rounded-xl border px-4 py-2.5">
      <span className="flex items-center gap-1.5 text-sm font-semibold"><GameController size={18} weight="fill" className="text-primary" /> Jogar junto</span>
      {pad.driver === "missing"
        ? <span className="text-xs text-muted-foreground">Falta o driver de controle virtual (ViGEmBus) neste PC. <a href={VIGEM_URL} target="_blank" className="text-primary underline">Baixar</a> e tentar de novo.</span>
        : <span className="text-xs text-muted-foreground">{used ? `${used} de 4 controles em uso` : "Libere alguém para jogar com o controle dele."}</span>}
      <div className="ml-auto flex flex-wrap items-center gap-1.5">
        {live.viewers.map(v => {
          const on = v.pad != null, ask = asked.has(v.id);
          return (
            <div key={v.id} className={cn("chamfer-sm flex items-center gap-1.5 rounded-full border py-0.5 pr-0.5 pl-1", on && "border-primary/60 bg-primary/10", ask && !on && "border-primary animate-pulse")}>
              <Avatar nick={v.nick} size={20} />
              <span className="max-w-32 truncate text-xs">{v.nick}</span>
              {on && <span className="flex shrink-0 items-center gap-0.5 text-[11px] font-semibold text-primary"><GameController size={13} weight="fill" />{v.pad! + 1}</span>}
              {ask && !on && <span className="shrink-0 text-[11px] text-primary">quer jogar</span>}
              {on
                ? <Button size="xs" variant="ghost" className="chamfer-sm h-6 px-2 text-xs" onClick={() => grantPad(v.id, false)}>Tirar</Button>
                : <Button size="xs" variant={ask ? "default" : "secondary"} className="chamfer-sm h-6 px-2 text-xs" disabled={used >= 4} onClick={() => grantPad(v.id, true)}>Liberar</Button>}
              {ask && !on && <IconBtn icon={X} label="Recusar" size={12} className="size-6" onClick={() => dismissAsk(v.id)} />}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// Mixer: um cartão por app com som (marcar, volume, medidor). Dá para arrastar e reordenar.
function Mixer() {
  const apps = useApp(s => s.audioApps), enabled = useApp(s => s.audioEnabled), settings = useApp(s => s.settings);
  const order: string[] = settings.mixerOrder || [];
  const all = apps.filter(a => !a.self).sort((a, b) => {
    const ia = order.indexOf(a.exe), ib = order.indexOf(b.exe);
    return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
  });
  // filtro: esconder os apps desmarcados (settings.mixerHideOff)
  const hideOff = !!settings.mixerHideOff;
  const list = hideOff ? all.filter(appChecked) : all;
  const hidden = all.length - list.length;
  // reordenar com o filtro ligado: os escondidos ficam onde estavam, os visíveis entram na nova ordem
  const reorder = (items: typeof list) => {
    const seen = new Set(list.map(a => a.exe));
    let i = 0;
    saveSettings({ mixerOrder: all.map(a => seen.has(a.exe) ? items[i++].exe : a.exe) });
  };
  // medidores: lê os picos ~20x por segundo direto no DOM (sem re-renderizar o React)
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    let raf = 0, last = 0;
    const loop = (t: number) => {
      if (t - last > 50 && ref.current) {
        last = t;
        const p = peaks();
        ref.current.querySelectorAll<HTMLElement>("[data-meter]").forEach(el => { el.style.width = Math.min(100, (p[el.dataset.meter!] || 0) * 100) + "%"; });
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  if (!enabled) return <div className="mx-3 my-3 flex items-center gap-2 text-sm text-muted-foreground"><SpeakerSlash /> Som desativado nesta transmissão.</div>;
  return (
    <div ref={ref} className="flex items-center gap-2.5 px-3 pt-3 pb-3">
      {all.length > 0 && (
        <div className="flex w-12 shrink-0 flex-col items-center gap-0.5 self-stretch justify-center pb-1">
          <IconBtn icon={FunnelSimple} active={hideOff} onClick={() => saveSettings({ mixerHideOff: !hideOff })}
            label={hideOff ? `Mostrar os desativados${hidden ? ` (${hidden})` : ""}` : "Esconder os desativados"} />
          {hideOff && hidden > 0 && <span className="text-[11px] leading-none text-muted-foreground">{hidden} oculto{hidden > 1 ? "s" : ""}</span>}
        </div>
      )}
      {all.length === 0 ? <p className="text-sm text-muted-foreground">Nenhum app com som aberto.</p>
      : list.length === 0 ? <p className="text-sm text-muted-foreground">Todos os apps estão desativados. Clique no filtro para mostrar.</p> : (
        <Sortable value={list} getItemValue={a => a.exe} orientation="horizontal" onValueChange={reorder}>
          <SortableContent className="flex min-w-0 flex-1 gap-2.5 overflow-x-auto pb-1">
            {list.map(a => (
              <SortableItem key={a.exe} value={a.exe} className="chamfer glass flex w-[190px] shrink-0 flex-col gap-2 rounded-lg border p-2.5">
                <div className="flex items-center gap-2 text-[13px]">
                  <Checkbox checked={appChecked(a)} onCheckedChange={v => setAppChecked(a.exe, !!v)} />
                  {a.icon ? <img src={a.icon} className="size-[18px]" /> : <span className="size-[18px]" />}
                  <span className="flex-1 truncate" title={a.title || a.name}>{a.name}</span>
                  <SortableItemHandle className="cursor-grab text-muted-foreground hover:text-foreground"><DotsSixVertical size={16} weight="bold" /></SortableItemHandle>
                </div>
                <div className="h-1 overflow-hidden rounded-full bg-black/60"><i data-meter={a.exe} className="block h-full w-0 rounded-full bg-gradient-to-r from-success to-highlight" /></div>
                <Slider min={0} max={2} step={0.01} defaultValue={[settings.appVolume[a.exe] ?? 1]}
                  onValueChange={v => setAppVolume(a.exe, v[0])} onValueCommit={v => setAppVolume(a.exe, v[0], true)} />
              </SortableItem>
            ))}
          </SortableContent>
          <SortableOverlay>{({ value }) => <div className="chamfer glass h-full rounded-lg border border-primary/60" >{String(value)}</div>}</SortableOverlay>
        </Sortable>
      )}
    </div>
  );
}
