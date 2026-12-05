import * as React from "react";
import { ChartLineUp, Users, PictureInPicture, FilmSlate, SignOut, ArrowsOutSimple, Power, PauseCircle, UsersThree, X, Eye, UserPlus, SpeakerHigh, SpeakerSlash, Plus, CaretUp, SlidersHorizontal, GameController, Mouse } from "@phosphor-icons/react";
import { useApp, set, allTiles, type Tile, type WatchLive } from "@/core/store";
import { leaveToHome, setTileOn, toggleSolo, closeLive, watchLive, canMulti, setPersonVolume, togglePersonMute, setAppVolume, toggleAppMute, MAX_WATCH } from "@/core/watch";
import { toast } from "@/core/util";
import { askPad, leavePad, canPad } from "@/core/pad";
import { canInput, leaveInput, cursorColor } from "@/core/input";
import { InputLayer, RemoteCursors } from "./InputLayer";
import { MediaPlayer, MediaPlayerAudio, MediaPlayerControls, MediaPlayerVolume, MediaPlayerFullscreen, MediaPlayerVolumeIndicator, useMediaPlayerHold } from "@/components/ui/media-player";
import { Sortable, SortableContent, SortableItem } from "@/components/ui/sortable";
import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from "@/components/ui/resizable";
import { Slider } from "@/components/ui/slider";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { S, saveSettings } from "@/core/settings";
import { Button } from "@/components/ui/button";
import { StreamVideo, IconBtn, LiveBadge, Avatar, SectionTitle } from "./bits";
import { cn } from "@/lib/utils";

// Item da grade: uma tela ligada ou o aviso de uma transmissão ("Conectando…", "caiu"…)
type Cell = { key: string; tile?: Tile; live: WatchLive };

export function WatchPanel() {
  const watch = useApp(s => s.watch), theater = useApp(s => s.theater), roomOpen = useApp(s => s.roomOpen), statsOpen = useApp(s => s.statsOpen);
  const inputLive = useApp(s => s.pad.input);
  const audioRef = React.useRef<HTMLAudioElement | null>(null);
  const videos = React.useRef(new Map<string, HTMLVideoElement>());
  const [order, setOrder] = React.useState<string[]>([]);
  const [master, setMaster] = React.useState({ vol: 1, muted: false });
  const [peopleOpen, setPeopleOpen] = React.useState(false);
  const [mixerOpen, setMixerOpen] = React.useState(false);
  const rootRef = React.useRef<HTMLDivElement>(null);
  useSeparatorLines(rootRef);

  // O elemento de áudio do player (Dice UI controla volume/mudo dele) é só o volume geral:
  // o som de cada pessoa toca no seu próprio elemento, com volume = geral × o da pessoa.
  React.useEffect(() => {
    const a = audioRef.current; if (!a) return;
    const on = () => setMaster({ vol: a.volume, muted: a.muted });
    a.addEventListener("volumechange", on); on();
    return () => a.removeEventListener("volumechange", on);
  }, []);

  // atalhos de teclado do player
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT") return;
      const k = e.key.toLowerCase();
      if (k === "t") set(s => ({ theater: !s.theater, roomOpen: !s.theater ? true : s.roomOpen }));
      if (k === "u") set(s => ({ roomOpen: !s.roomOpen }));
      if (k === "p") pip();
      if (k === "m" && audioRef.current) audioRef.current.muted = !audioRef.current.muted;
      if (k === "f") { const el = document.querySelector("[data-slot='media-player']") as HTMLElement; document.fullscreenElement ? document.exitFullscreen() : el?.requestFullscreen(); }
      if (e.key === "Escape" && !document.fullscreenElement) { if (mixerOpen) setMixerOpen(false); else if (peopleOpen) setPeopleOpen(false); else set({ theater: false }); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!watch) return null;
  const many = watch.lives.length > 1;
  const tiles = allTiles(watch);
  const cells: Cell[] = watch.lives.flatMap(l => (l.overlay ? [{ key: `${l.liveId}:aviso`, live: l }] : l.tiles.map(t => ({ key: t.key, tile: t, live: l }))));
  const sorted = [...cells].sort((a, b) => {
    const ia = order.indexOf(a.key), ib = order.indexOf(b.key);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  let grid = sorted.filter(c => !c.tile || c.tile.on), strip = sorted.filter(c => c.tile && !c.tile.on);
  if (watch.solo && grid.length > 1 && grid.some(c => c.key === watch.solo)) {
    strip = [...grid.filter(c => c.key !== watch.solo && c.tile), ...strip];
    grid = grid.filter(c => c.key === watch.solo);
  }
  const multi = cells.length > 1;
  const labelOf = (c: Cell) => !c.tile ? c.live.nick : many ? (c.live.tiles.length > 1 ? `${c.live.nick} · ${c.tile.label}` : c.live.nick) : c.tile.label;

  // janela flutuante: a tela ampliada ou a primeira ligada
  function pip() {
    const w = useApp.getState().watch; if (!w) return;
    const key = w.solo || allTiles(w).find(t => t.on)?.key;
    const v = key && videos.current.get(key);
    if (!v) return toast("Nenhuma tela ligada para abrir na janela flutuante.");
    (document.pictureInPictureElement ? document.exitPictureInPicture() : v.requestPictureInPicture()).catch(e => toast("Não deu para abrir a janela flutuante: " + e.message, 4000, "error"));
  }
  const setVideo = (key: string) => (el: HTMLVideoElement | null) => { if (el) videos.current.set(key, el); else videos.current.delete(key); };

  const notice = (c: Cell) => (
    <div key={c.key} className="chamfer relative flex size-full min-h-0 min-w-0 flex-col items-center justify-center gap-3 overflow-hidden rounded-md bg-black/70 p-6 text-center">
      {c.live.overlay?.spinner && <div className="spinner" />}
      <div>{c.live.overlay?.text}</div>
      {many ? <Button variant="secondary" size="sm" className="chamfer-sm" onClick={() => closeLive(c.live.liveId)}><X /> Parar de assistir {c.live.nick}</Button>
        : c.live.overlay?.back && <Button variant="secondary" className="chamfer-sm" onClick={leaveToHome}>Voltar</Button>}
    </div>
  );

  const tileView = (c: Cell, mini: boolean) => {
    const t = c.tile!;
    return (
      <div key={c.key} onClick={() => (!t.on ? setTileOn(t.key, true) : mini ? toggleSolo(t.key) : undefined)}
        onDoubleClick={() => { if (t.on && !mini) multi ? toggleSolo(t.key) : document.fullscreenElement ? document.exitFullscreen() : (document.querySelector("[data-slot='media-player']") as HTMLElement)?.requestFullscreen(); }}
        className={cn("chamfer group relative min-h-0 min-w-0 overflow-hidden bg-black",
          mini ? "h-full w-[190px] shrink-0 cursor-pointer rounded-lg border outline-2 outline-transparent hover:outline-primary" : "size-full rounded-md")}>
        <StreamVideo stream={t.stream} videoRef={setVideo(t.key)} className={cn(!t.on && "brightness-50 grayscale")} />
        {/* mouse e teclado liberados: a camada manda o mouse/teclado; as setas dos outros ficam por cima */}
        {!mini && t.on && inputLive === c.live.liveId && <InputLayer liveId={c.live.liveId} slot={t.slot} nick={c.live.nick} />}
        {!mini && t.on && canInput() && <RemoteCursors liveId={c.live.liveId} slot={t.slot} />}
        {multi && (
          <div data-hud={mini ? undefined : ""} onClick={e => { if (!mini) e.stopPropagation(); }} onDoubleClick={e => { if (!mini) e.stopPropagation(); }} onPointerDown={e => { if (!mini) e.stopPropagation(); }}
            className={cn("chamfer-sm glass absolute top-2 left-2 flex max-w-[calc(100%-16px)] items-center gap-0.5 rounded-md border py-0.5 pr-0.5 pl-2.5 text-xs transition-opacity",
            mini ? "top-auto bottom-1.5 left-1.5 opacity-100" : "opacity-0 group-hover:opacity-100")}>
            <span className="mr-1 truncate">{labelOf(c)}</span>
            {!mini && <IconBtn icon={ArrowsOutSimple} label="Ampliar esta tela (duplo clique)" size={14} className="size-6" onClick={(e) => { e.stopPropagation(); toggleSolo(t.key); }} />}
            {t.on && <IconBtn icon={Power} label="Desligar esta tela (para de baixar)" size={14} className="size-6" onClick={(e) => { e.stopPropagation(); setTileOn(t.key, false); }} />}
            {many && !mini && <IconBtn icon={X} label={`Parar de assistir ${c.live.nick}`} size={14} className="size-6" onClick={(e) => { e.stopPropagation(); closeLive(c.live.liveId); }} />}
          </div>
        )}
        {many && !mini && <PersonVolume live={c.live} />}
        {!t.on && <div className="absolute inset-0 grid place-items-center bg-black/60 p-2 text-center text-xs font-semibold"><span><PauseCircle size={22} className="mx-auto mb-1" />desligada · clique para ligar</span></div>}
      </div>
    );
  };

  // grade com divisórias: até 2 colunas (até 4 itens), 3 colunas (até 9), 4 colunas (mais que isso)
  const item = (c: Cell) => (
    <SortableItem key={c.key} value={c.key} asHandle={multi && !watch.solo && !!c.tile} className="relative size-full min-h-0 min-w-0 data-dragging:z-20">
      {c.tile ? tileView(c, false) : notice(c)}
    </SortableItem>
  );
  const layout = () => {
    const n = grid.length;
    if (n <= 1) return grid.map(item);
    const cols = n <= 2 ? n : n <= 4 ? 2 : n <= 9 ? 3 : 4;
    const rows: Cell[][] = [];
    for (let i = 0; i < n; i += cols) rows.push(grid.slice(i, i + cols));
    if (rows.length === 1) return <Split name={`g${n}r0`}>{rows[0].map(item)}</Split>;
    return <Split name={`g${n}`} vertical>{rows.map((r, i) => <Split key={i} name={`g${n}r${i}`}>{r.map(item)}</Split>)}</Split>;
  };

  const title = many ? watch.lives.map(l => l.nick).join(" · ") : `${watch.lives[0]?.nick || ""}${watch.lives[0]?.title ? ` — ${watch.lives[0].title}` : ""}`;

  return (
    <div ref={rootRef} className="flex h-full min-h-0">
      {/* ao vivo: a barra, os cantos do teatro e as etiquetas das telas somem com 3 s de mouse parado (junto com o cursor) */}
      <MediaPlayer autoHide live hideDelay={3000} className={cn("chamfer relative m-0 flex min-w-0 flex-1 flex-col overflow-hidden bg-black data-[state=fullscreen]:m-0",
        "[&:not([data-controls-visible])]:cursor-none [&:not([data-controls-visible])_*]:cursor-none!",
        "[&:not([data-controls-visible])_[data-hud]]:pointer-events-none [&:not([data-controls-visible])_[data-hud]]:opacity-0!")}>
        <MediaPlayerAudio ref={audioRef} className="hidden" />
        {/* som de cada pessoa: cada app numa faixa (volume = geral × pessoa × app) ou, de app/servidor antigo, tudo junto.
            O volume da pessoa só vale assistindo 2+ (só aí ele tem controle: canal "Tudo" do mixer, canto da tela e painel
            "Assistindo"); sobrando uma, quem manda é o volume geral, senão um 0% da pessoa deixava o som mudo sem controle. */}
        {watch.lives.flatMap(l => {
          const base = master.muted || (many && l.muted) ? 0 : master.vol * (many ? l.vol : 1);
          return l.apps.length ? l.apps.map(a => <PersonAudio key={`${l.liveId}:${a.slot}`} stream={a.stream} volume={a.muted ? 0 : base * a.vol} />)
            : [<PersonAudio key={l.liveId} stream={l.audio} volume={base} />];
        })}
        {/* telas ligadas: arraste a tela para reordenar e as divisórias para redimensionar (duplo clique iguala) */}
        <Sortable value={grid} getItemValue={c => c.key} orientation="mixed" onValueChange={items => setOrder([...items.map(c => c.key), ...strip.map(c => c.key)])}>
          <SortableContent className="flex min-h-0 flex-1">{layout()}</SortableContent>
        </Sortable>
        {strip.length > 0 && <div className="flex h-[118px] shrink-0 gap-1.5 overflow-x-auto bg-black p-1.5">{strip.map(c => tileView(c, true))}</div>}
        {tiles.length > 0 && grid.length === 0 && (
          <div className="pointer-events-none absolute inset-0 bottom-32 grid place-items-center text-muted-foreground">Todas as telas estão desligadas. Clique numa miniatura para ligar.</div>
        )}

        {statsOpen && watch.stats && (
          <pre className="chamfer-sm glass pointer-events-none absolute top-3 left-3 m-0 rounded-md border px-3 py-2 font-mono text-[12px] leading-relaxed">{watch.stats}</pre>
        )}
        <MediaPlayerVolumeIndicator />
        {peopleOpen && <PeoplePanel onClose={() => setPeopleOpen(false)} bottom={strip.length > 0} />}
        {mixerOpen && <MixerPanel onClose={() => setMixerOpen(false)} bottom={strip.length > 0} theater={theater} />}

        {/* modo teatro: sem a barra, só o botão de volume no canto; clicar nele abre o slider (some junto quando o mouse para; T ou Esc sai do teatro) */}
        {theater ? (<>
          <MediaPlayerControls className={cn("chamfer-sm glass absolute right-auto bottom-3 left-3 flex items-center rounded-xl border px-2 py-1.5", strip.length > 0 && "bottom-[130px]")}>
            <MediaPlayerVolume clickToOpen sliderClassName="w-32" />
            <MixerToggle open={mixerOpen} onClick={() => setMixerOpen(!mixerOpen)} />
          </MediaPlayerControls>
          {/* no canto oposto ao volume: sair do teatro sem precisar do Esc/T */}
          <MediaPlayerControls className={cn("chamfer-sm glass absolute right-3 bottom-3 left-auto flex items-center rounded-xl border px-1.5 py-1.5", strip.length > 0 && "bottom-[130px]")}>
            <Button variant="ghost" size="sm" className="chamfer-sm" data-slot="theater-exit" title="Sair do modo teatro (T ou Esc)" onClick={() => set({ theater: false })}><FilmSlate /> Sair do modo teatro</Button>
          </MediaPlayerControls>
        </>) : (
        <MediaPlayerControls className={cn("chamfer-sm glass absolute inset-x-3 bottom-3 flex items-center gap-1.5 rounded-xl border px-3 py-2", strip.length > 0 && "bottom-[130px]")}>
          <MediaPlayerVolume expandable />
          <MixerToggle open={mixerOpen} onClick={() => setMixerOpen(!mixerOpen)} />
          <div className="ml-2 flex min-w-0 flex-1 items-center gap-2">
            <LiveBadge />
            <span className="truncate font-semibold">{title}</span>
          </div>
          <IconBtn icon={many ? UsersThree : UserPlus} label={many ? "Transmissões abertas: volume de cada pessoa e assistir mais alguém" : "Assistir mais alguém ao mesmo tempo"} active={peopleOpen} onClick={() => setPeopleOpen(!peopleOpen)} />
          <IconBtn icon={ChartLineUp} label="Estatísticas" active={statsOpen} onClick={() => set({ statsOpen: !statsOpen })} />
          <IconBtn icon={Users} label="Quem está na sala (U)" active={roomOpen} onClick={() => set({ roomOpen: !roomOpen })} />
          <IconBtn icon={PictureInPicture} label="Janela flutuante: fica por cima dos outros programas (P)" onClick={pip} />
          <IconBtn icon={FilmSlate} label="Modo teatro (T)" active={theater} onClick={() => set({ theater: !theater, roomOpen: !theater ? true : roomOpen })} />
          <MediaPlayerFullscreen />
          <Button variant="secondary" size="sm" className="chamfer-sm ml-1" onClick={leaveToHome}><SignOut /> Sair</Button>
        </MediaPlayerControls>
        )}
      </MediaPlayer>

      {roomOpen && <RoomPanel />}
    </div>
  );
}

// Seta ao lado do volume geral: abre o mixer (volume de cada app de quem transmite)
function MixerToggle({ open, onClick }: { open: boolean; onClick: () => void }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" data-slot="mixer-toggle" aria-label="Mixer: volume de cada app" aria-expanded={open} onClick={onClick}
          className={cn("chamfer-sm -ml-1 inline-grid h-8 w-5 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
            open && "bg-primary/20 text-foreground")}>
          <CaretUp size={13} weight="bold" className={cn("transition-transform", open && "rotate-180")} />
        </button>
      </TooltipTrigger>
      <TooltipContent>Mixer: volume de cada app</TooltipContent>
    </Tooltip>
  );
}

// Mixer de quem assiste: um canal (fader em pé) para cada app que a pessoa está transmitindo. Mexe só no seu som;
// fica salvo por apelido + app. Assistindo várias pessoas, cada uma tem o seu grupo com o canal "Tudo" (volume dela).
function MixerPanel({ onClose, bottom, theater }: { onClose: () => void; bottom: boolean; theater: boolean }) {
  const watch = useApp(s => s.watch);
  useMediaPlayerHold(true);   // aberto, os controles não somem
  if (!watch) return null;
  const many = watch.lives.length > 1;
  const y = (theater ? 62 : 74) + (bottom ? 122 : 0);
  return (
    <div data-slot="mixer" style={{ bottom: y }} onClick={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}
      className="chamfer glass absolute left-3 z-30 flex max-w-[calc(100%-24px)] flex-col gap-2 rounded-xl border p-3 shadow-xl">
      <div className="flex items-center gap-2">
        <SlidersHorizontal size={18} /><b className="flex-1">Mixer</b>
        <span className="mr-1 text-xs text-muted-foreground">só muda o seu som</span>
        <IconBtn icon={X} label="Fechar (Esc)" size={14} className="size-7" onClick={onClose} />
      </div>
      <div className="flex gap-3 overflow-x-auto pb-0.5">
        {watch.lives.map(l => (
          <div key={l.liveId} className="flex shrink-0 flex-col gap-1.5">
            {many && <div className="flex items-center gap-1.5 px-0.5 text-xs font-semibold"><Avatar nick={l.nick} size={18} /><span className="max-w-[160px] truncate">{l.nick}</span></div>}
            <div className="flex gap-1.5">
              {many && <MixerStrip name="Tudo" title={`Volume de ${l.nick}`} vol={l.vol} muted={l.muted} accent
                onChange={(v, p) => setPersonVolume(l.liveId, v, p)} onMute={() => togglePersonMute(l.liveId)} icon={<Avatar nick={l.nick} size={20} />} />}
              {l.apps.map(a => (
                <MixerStrip key={a.slot} name={a.name} title={`${a.name} (${a.exe})`} vol={a.vol} muted={a.muted}
                  onChange={(v, p) => setAppVolume(l.liveId, a.slot, v, p)} onMute={() => toggleAppMute(l.liveId, a.slot)}
                  icon={a.icon ? <img src={a.icon} alt="" draggable={false} className="size-5 object-contain" /> : <SpeakerHigh size={18} />} />
              ))}
              {!l.apps.length && (
                <p className="w-[220px] self-center px-1 text-xs text-muted-foreground">
                  {l.overlay ? "Conectando…" : l.audio ? `O som de ${l.nick} vem todo junto: o app de quem transmite ou o servidor é de uma versão antiga.` : `${l.nick} não está transmitindo o som de nenhum app agora.`}
                </p>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
function MixerStrip({ name, title, vol, muted, onChange, onMute, icon, accent }:
  { name: string; title: string; vol: number; muted: boolean; onChange: (v: number, persist: boolean) => void; onMute: () => void; icon: React.ReactNode; accent?: boolean }) {
  const v = muted ? 0 : vol;
  return (
    <div data-slot="mixer-strip" title={title} className={cn("chamfer-sm flex w-[74px] shrink-0 flex-col items-center gap-1.5 rounded-md border bg-background/30 px-1 pt-2 pb-2.5", accent && "border-primary/50 bg-primary/10")}>
      <span className="text-[11px] text-muted-foreground tabular-nums">{Math.round(v * 100)}%</span>
      <Slider orientation="vertical" aria-label={`Volume de ${name}`} min={0} max={1} step={0.01} value={[v]} className="h-28 data-[orientation=vertical]:min-h-28"
        onValueChange={x => onChange(x[0], false)} onValueCommit={x => onChange(x[0], true)} />
      <IconBtn icon={v === 0 ? SpeakerSlash : SpeakerHigh} label={muted ? `Ligar o som de ${name}` : `Silenciar ${name}`} size={14} className="size-7" active={muted} onClick={onMute} />
      <div className="grid size-6 place-items-center">{icon}</div>    </div>
  );
}

// Som de uma pessoa (cada transmissão toca no seu próprio elemento)
function PersonAudio({ stream, volume }: { stream: MediaStream | null; volume: number }) {
  const ref = React.useRef<HTMLAudioElement>(null);
  React.useEffect(() => {
    const a = ref.current; if (!a) return;
    if (a.srcObject !== stream) a.srcObject = stream;
    if (stream) a.play().catch(() => {});
  }, [stream]);
  React.useEffect(() => { if (ref.current) ref.current.volume = Math.max(0, Math.min(1, volume)); }, [volume]);
  // nos testes automáticos não toca nada nas caixas de som (o volume continua valendo, para conferir)
  const silent = useApp(s => !!s.appInfo?.autotest);
  return <audio ref={ref} autoPlay muted={silent} data-slot="person-audio" className="hidden" />;
}

// Volume de uma pessoa no canto inferior direito da tela dela (assistindo mais de uma transmissão): aparece com o
// mouse na tela, como as etiquetas; passando o mouse no botão abre o slider com a porcentagem. Mexe só no som dela.
// Fica no canto do vídeo de fato (não nas faixas pretas) e acima da barra do player / dos botões do teatro.
function PersonVolume({ live: l }: { live: WatchLive }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const theater = useApp(s => s.theater);
  const [drag, setDrag] = React.useState(false);   // arrastando: fica aberto mesmo com o mouse fora
  const [pos, setPos] = React.useState({ right: 8, bottom: 8 });
  useMediaPlayerHold(drag);
  React.useEffect(() => {
    if (!drag) return;
    const up = () => setDrag(false);
    window.addEventListener("pointerup", up); window.addEventListener("pointercancel", up);
    return () => { window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up); };
  }, [drag]);
  React.useEffect(() => {
    const el = ref.current, tile = el?.parentElement; if (!el || !tile) return;
    const video = tile.querySelector("video"), player = tile.closest("[data-slot='media-player']");
    let raf = 0;
    const update = () => {
      raf = 0;
      const t = tile.getBoundingClientRect();
      let right = t.right, bottom = t.bottom;
      if (video?.videoWidth && video.videoHeight) {
        const r = video.getBoundingClientRect(), k = Math.min(r.width / video.videoWidth, r.height / video.videoHeight);
        right = Math.min(t.right, r.left + (r.width + video.videoWidth * k) / 2);
        bottom = Math.min(t.bottom, r.top + (r.height + video.videoHeight * k) / 2);
      }
      for (const b of player?.querySelectorAll("[data-slot='media-player-controls']") ?? []) {
        const br = b.getBoundingClientRect();
        if (br.width && br.left < right && br.right > right - 200 && br.top < bottom && br.bottom > bottom - 40) bottom = br.top - 4;
      }
      const next = { right: Math.max(8, t.right - right + 8), bottom: Math.max(8, t.bottom - bottom + 8) };
      setPos(p => (Math.abs(p.right - next.right) < 1 && Math.abs(p.bottom - next.bottom) < 1 ? p : next));
    };
    const schedule = () => { if (!raf) raf = requestAnimationFrame(update); };
    const ro = new ResizeObserver(schedule);
    ro.observe(tile); if (player) ro.observe(player);
    video?.addEventListener("resize", schedule); video?.addEventListener("loadedmetadata", schedule);
    schedule();
    return () => { ro.disconnect(); cancelAnimationFrame(raf); video?.removeEventListener("resize", schedule); video?.removeEventListener("loadedmetadata", schedule); };
  }, [theater]);
  const v = l.muted ? 0 : l.vol;
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <div ref={ref} data-hud="" data-slot="person-volume" data-open={drag || undefined} style={{ right: pos.right, bottom: pos.bottom }}
      onClick={stop} onDoubleClick={stop} onPointerDown={stop}
      className={cn("chamfer-sm glass group/vol absolute z-10 flex items-center rounded-md border p-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100",
        drag && "opacity-100")}>
      <div className={cn("flex w-0 items-center gap-1.5 overflow-hidden opacity-0 transition-[width,opacity] duration-200 ease-in-out",
        "group-hover/vol:w-[128px] group-hover/vol:opacity-100 group-focus-within/vol:w-[128px] group-focus-within/vol:opacity-100 group-data-open/vol:w-[128px] group-data-open/vol:opacity-100")}>
        <Slider aria-label={`Volume de ${l.nick}`} min={0} max={1} step={0.01} value={[v]} className="ml-2.5 w-20 shrink-0"
          onPointerDown={() => setDrag(true)}
          onValueChange={x => setPersonVolume(l.liveId, x[0])} onValueCommit={x => setPersonVolume(l.liveId, x[0], true)} />
        <span className="w-8 shrink-0 text-right text-[11px] text-muted-foreground tabular-nums">{Math.round(v * 100)}%</span>
      </div>
      <IconBtn icon={v === 0 ? SpeakerSlash : SpeakerHigh} label={l.muted ? `Ligar o som de ${l.nick}` : `Volume de ${l.nick} (clique silencia)`} size={16} className="size-7" active={l.muted}
        onClick={() => togglePersonMute(l.liveId)} />
    </div>
  );
}

// Painel "transmissões abertas" (dentro do player, funciona em tela cheia): volume de cada pessoa,
// parar de assistir uma delas e assistir mais alguém junto.
function PeoplePanel({ onClose, bottom }: { onClose: () => void; bottom: boolean }) {
  const watch = useApp(s => s.watch), lives = useApp(s => s.lives), me = useApp(s => s.nick);
  useMediaPlayerHold(true);   // aberto, os controles não somem
  if (!watch) return null;
  const watched = new Set(watch.lives.map(l => l.liveId));
  const others = lives.filter(l => l.nick !== me && !watched.has(l.id));
  const multiOk = canMulti(), full = watch.lives.length >= MAX_WATCH, many = watch.lives.length > 1;
  return (
    <div className={cn("chamfer glass absolute right-3 z-30 flex w-[320px] flex-col gap-1 rounded-xl border p-3 shadow-xl", bottom ? "bottom-[196px]" : "bottom-[74px]")}
      onClick={e => e.stopPropagation()}>
      <div className="flex items-center gap-2"><UsersThree size={18} /><b className="flex-1">Assistindo</b>
        <IconBtn icon={X} label="Fechar (Esc)" size={14} className="size-7" onClick={onClose} /></div>
      {watch.lives.map(l => (
        <div key={l.liveId} className="flex flex-col gap-1.5 rounded-md px-1.5 py-1.5 hover:bg-accent/40">
          <div className="flex items-center gap-2">
            <Avatar nick={l.nick} size={24} />
            <span className="flex-1 truncate text-sm font-semibold">{l.nick}</span>
            {many && <IconBtn icon={X} label={`Parar de assistir ${l.nick}`} size={14} className="size-7" onClick={() => closeLive(l.liveId)} />}
          </div>
          {/* volume da pessoa só com 2+ (com uma, o volume geral faz esse papel) */}
          {many && <div className="flex items-center gap-2">
            <IconBtn icon={l.muted || l.vol === 0 ? SpeakerSlash : SpeakerHigh} label={l.muted ? "Ligar o som desta pessoa" : "Silenciar esta pessoa"} size={14} className="size-7" active={l.muted} onClick={() => togglePersonMute(l.liveId)} />
            <Slider min={0} max={1} step={0.01} value={[l.muted ? 0 : l.vol]} className="flex-1"
              onValueChange={v => setPersonVolume(l.liveId, v[0])} onValueCommit={v => setPersonVolume(l.liveId, v[0], true)} />
            <span className="w-9 text-right text-xs text-muted-foreground tabular-nums">{Math.round((l.muted ? 0 : l.vol) * 100)}%</span>
          </div>}
        </div>
      ))}
      <SectionTitle icon={UserPlus}>Assistir junto</SectionTitle>
      {!multiOk ? <p className="px-1.5 text-xs text-muted-foreground">O servidor é de uma versão antiga e só deixa assistir uma transmissão por vez. Atualize o app de quem hospeda.</p>
        : full ? <p className="px-1.5 text-xs text-muted-foreground">Máximo de {MAX_WATCH} transmissões ao mesmo tempo.</p>
        : others.length === 0 ? <p className="px-1.5 text-xs text-muted-foreground">Ninguém mais transmitindo agora.</p>
        : others.map(l => (
          <button key={l.id} onClick={() => watchLive(l, true)}
            className="chamfer-sm flex items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-sm hover:bg-accent/60">
            <Avatar nick={l.nick} size={24} /><span className="flex-1 truncate">{l.nick}</span>
            <span className="flex items-center gap-1 text-xs text-muted-foreground"><Plus size={14} /> Assistir junto</span>
          </button>
        ))}
    </div>
  );
}

// Divisória arrastável entre telas (estilo "Splitter"). Os tamanhos ficam salvos nas configurações (splits.<nome>);
// duplo clique na divisória volta as telas ao mesmo tamanho.
function Split({ name, vertical, children }: { name: string; vertical?: boolean; children: React.ReactNode[] }) {
  const [saved] = React.useState(() => S().splits?.[name]);
  if (children.length === 1) return <>{children[0]}</>;
  const ids = children.map((_, i) => `${name}-${i}`);
  const defaultLayout = saved && ids.every(id => saved[id] > 0) ? saved : undefined;
  return (
    <ResizablePanelGroup id={`split-${name}`} orientation={vertical ? "vertical" : "horizontal"} defaultLayout={defaultLayout} style={{ overflow: "visible" }}
      onLayoutChanged={(layout, meta) => { if (meta.isUserInteraction) saveSettings({ splits: { ...S().splits, [name]: meta.requestedLayout || layout } }); }}>
      {children.map((c, i) => (
        <React.Fragment key={ids[i]}>
          {i > 0 && (
            <ResizableHandle title="Arraste para mudar o tamanho das telas · duplo clique deixa do mesmo tamanho"
              className="group/sep z-10 w-1 bg-transparent after:w-3 aria-[orientation=horizontal]:h-1 aria-[orientation=horizontal]:after:h-3">
              {/* a linha só cobre a altura (ou largura) das telas vizinhas, não as faixas pretas; ver useSeparatorLines */}
              <span data-sepline className="pointer-events-none absolute inset-0 flex items-center justify-center bg-border/50 transition-colors group-data-[separator=hover]/sep:bg-primary/60 group-data-[separator=active]/sep:bg-primary">
                <span className="chamfer-sm h-10 w-1.5 shrink-0 rounded-full bg-foreground/70 opacity-0 shadow transition-opacity group-hover/sep:opacity-100 group-aria-[orientation=horizontal]/sep:h-1.5 group-aria-[orientation=horizontal]/sep:w-10 group-data-[separator=active]/sep:bg-primary-foreground group-data-[separator=active]/sep:opacity-100" />
              </span>
            </ResizableHandle>
          )}
          <ResizablePanel id={ids[i]} defaultSize={`${100 / children.length}`} minSize={children.length > 2 ? "10" : "15"} style={{ overflow: "visible" }} className="flex min-h-0 min-w-0">{c}</ResizablePanel>
        </React.Fragment>
      ))}
    </ResizablePanelGroup>
  );
}

// Ajusta a linha de cada divisória à área onde o vídeo aparece de fato (o vídeo fica centralizado com faixas
// pretas em volta): numa divisória em pé, a linha vai do topo da tela mais alta ao pé dela; deitada, idem na largura.
// A área de arraste continua do tamanho do painel inteiro.
function useSeparatorLines(rootRef: React.RefObject<HTMLDivElement | null>) {
  React.useEffect(() => {
    const root = rootRef.current; if (!root) return;
    let raf = 0;
    const content = (v: HTMLVideoElement) => {
      const r = v.getBoundingClientRect();
      if (!v.videoWidth || !v.videoHeight) return r;
      const k = Math.min(r.width / v.videoWidth, r.height / v.videoHeight), w = v.videoWidth * k, h = v.videoHeight * k;
      return { left: r.left + (r.width - w) / 2, top: r.top + (r.height - h) / 2, right: r.left + (r.width + w) / 2, bottom: r.top + (r.height + h) / 2 };
    };
    const update = () => {
      raf = 0;
      for (const sep of root.querySelectorAll<HTMLElement>("[data-slot='resizable-handle']")) {
        const line = sep.querySelector<HTMLElement>("[data-sepline]"); if (!line) continue;
        const standing = sep.getAttribute("aria-orientation") !== "horizontal";
        const vids = [sep.previousElementSibling, sep.nextElementSibling].flatMap(el => el ? [...el.querySelectorAll("video")] : []);
        const rects = vids.map(content);
        const s = sep.getBoundingClientRect();
        if (!rects.length) { line.style.inset = "0"; continue; }
        if (standing) {
          const a = Math.max(s.top, Math.min(...rects.map(r => r.top))), b = Math.min(s.bottom, Math.max(...rects.map(r => r.bottom)));
          line.style.inset = `${a - s.top}px 0 ${s.bottom - b}px 0`;
        } else {
          const a = Math.max(s.left, Math.min(...rects.map(r => r.left))), b = Math.min(s.right, Math.max(...rects.map(r => r.right)));
          line.style.inset = `0 ${s.right - b}px 0 ${a - s.left}px`;
        }
      }
    };
    const schedule = () => { if (!raf) raf = requestAnimationFrame(update); };
    const ro = new ResizeObserver(schedule);
    ro.observe(root);
    const vids = [...root.querySelectorAll("video")];
    vids.forEach(v => { ro.observe(v); v.addEventListener("resize", schedule); v.addEventListener("loadedmetadata", schedule); });
    schedule();
    return () => { ro.disconnect(); cancelAnimationFrame(raf); vids.forEach(v => { v.removeEventListener("resize", schedule); v.removeEventListener("loadedmetadata", schedule); }); };
  });
}

// Jogar junto: quem está com um controle no PC de quem transmite
function PadMark({ n }: { n: number }) {
  return (
    <Tooltip><TooltipTrigger asChild><span className="chamfer-sm flex items-center gap-0.5 rounded-full border border-primary/50 px-1.5 text-[11px] text-primary">
      <GameController size={13} weight="fill" />{n + 1}</span></TooltipTrigger>
      <TooltipContent>Jogando junto (jogador {n + 1})</TooltipContent></Tooltip>
  );
}
// Mouse e teclado liberados no PC de quem transmite
function InputMark({ nick }: { nick: string }) {
  return (
    <Tooltip><TooltipTrigger asChild><span className="chamfer-sm flex items-center rounded-full border px-1 py-px" style={{ borderColor: cursorColor(nick), color: cursorColor(nick) }}>
      <Mouse size={13} weight="fill" /></span></TooltipTrigger>
      <TooltipContent>Usando mouse e teclado</TooltipContent></Tooltip>
  );
}
// Pedir para jogar / você está jogando (servidor com a feature "pad"); mouse e teclado liberados (feature "input")
function PlayTogether({ liveId, nick }: { liveId: string; nick: string }) {
  const mine = useApp(s => s.pad.mine), device = useApp(s => s.pad.device), odd = useApp(s => s.pad.odd), input = useApp(s => s.pad.input), me = useApp(s => s.nick);
  if (!canPad() && !canInput()) return null;
  const playing = mine?.liveId === liveId;
  const inputBox = input === liveId && (
    <div data-slot="input-on" className="chamfer-sm mx-1 mt-2 rounded-md border border-primary/60 bg-primary/10 p-2.5 text-xs">
      <div className="flex items-center gap-1.5 font-semibold text-foreground"><Mouse size={16} weight="fill" style={{ color: cursorColor(me) }} /> Mouse e teclado no PC de {nick}</div>
      <p className="mt-1 text-muted-foreground">Passe o mouse em cima do vídeo: sua seta aparece lá nesta cor e o clique e as teclas vão para o jogo. Tire o mouse do vídeo para voltar.</p>
      <Button variant="secondary" size="sm" className="chamfer-sm mt-2 w-full" onClick={leaveInput}>Parar de usar mouse e teclado</Button>
    </div>
  );
  if (!canPad()) return inputBox || null;
  return (<>{inputBox}
    <div data-slot="play-together" className={cn("chamfer-sm mx-1 mt-2 rounded-md border p-2.5 text-xs", playing && "border-primary/60 bg-primary/10")}>
      {playing ? <>
        <div className="flex items-center gap-1.5 font-semibold text-foreground"><GameController size={16} weight="fill" className="text-primary" /> Jogando com {nick} · jogador {mine!.slot + 1}</div>
        <p className="mt-1 text-muted-foreground">{device ? <>Controle: {device}</> : "Nenhum controle encontrado. Conecte um e aperte um botão."}</p>
        {odd && <p data-slot="pad-odd" className="mt-1 text-destructive">Esse controle está num modo que o app não entende (DirectInput). Troque para o modo Xbox / XInput (veja o manual do controle) e aperte um botão.</p>}
        <Button variant="secondary" size="sm" className="chamfer-sm mt-2 w-full" onClick={leavePad}>Parar de jogar</Button>
      </> : <>
        <p className="text-muted-foreground">Seu controle vira um controle no PC de {nick}.{canInput() ? ` ${nick} também pode liberar seu mouse e teclado (jogos simples).` : ""}</p>
        <Button variant="secondary" size="sm" className="chamfer-sm mt-2 w-full" onClick={() => askPad(liveId)}><GameController /> Pedir para jogar</Button>
      </>}
    </div></>
  );
}

// "Na sala": quem transmite e quem assiste, para cada transmissão aberta
function RoomPanel() {
  const lives = useApp(s => s.watch?.lives), me = useApp(s => s.nick), theater = useApp(s => s.theater);
  if (!lives?.length) return null;
  const person = (nick: string, extra?: React.ReactNode) => (
    <div key={nick} className="flex items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-accent/60">
      <Avatar nick={nick} size={26} />
      <span className="flex-1 truncate text-sm">{nick}{nick === me && <span className="text-muted-foreground"> (você)</span>}</span>{extra}
    </div>
  );
  const count = lives.reduce((a, l) => a + (l.room ? l.room.viewers.length + 1 : 0), 0);
  return (
    <aside className="glass-side flex w-[240px] shrink-0 flex-col border-l p-3">
      <div className="flex items-center gap-2"><UsersThree size={18} /><b className="flex-1">Na sala</b>
        <span className="chamfer-sm rounded-full border px-2 text-xs text-muted-foreground">{count}</span>
        <IconBtn icon={X} label="Esconder (U)" size={14} className="size-7" onClick={() => set({ roomOpen: false })} /></div>
      <div className="flex flex-1 flex-col overflow-y-auto">
        {lives.map(l => l.room && (
          <React.Fragment key={l.liveId}>
            <SectionTitle>Transmitindo</SectionTitle>
            {person(l.room.owner?.nick || l.nick, <LiveBadge small />)}
            <SectionTitle icon={Eye}>Assistindo{lives.length > 1 ? ` ${l.nick}` : ""} · {l.room.viewers.length}</SectionTitle>
            {l.room.viewers.length ? l.room.viewers.map(v => person(v.nick, (v.pad != null || v.input) && <span className="flex gap-1">{v.input && <InputMark nick={v.nick} />}{v.pad != null && <PadMark n={v.pad} />}</span>)) : <p className="px-2 text-xs text-muted-foreground">Só você por enquanto.</p>}
            <PlayTogether liveId={l.liveId} nick={l.nick} />
          </React.Fragment>
        ))}
      </div>
      {theater && <Button variant="ghost" size="sm" onClick={() => set({ theater: false })}>Sair do modo teatro</Button>}
    </aside>
  );
}
