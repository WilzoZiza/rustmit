import * as React from "react";
import { ChartLineUp, Users, PictureInPicture, FilmSlate, SignOut, ArrowsOutSimple, Power, PauseCircle, UsersThree, X, Eye } from "@phosphor-icons/react";
import { useApp, set, type Tile } from "@/core/store";
import { leaveToHome, setTileOn, toggleSolo } from "@/core/watch";
import { toast } from "@/core/util";
import { MediaPlayer, MediaPlayerAudio, MediaPlayerControls, MediaPlayerVolume, MediaPlayerFullscreen, MediaPlayerVolumeIndicator } from "@/components/ui/media-player";
import { Sortable, SortableContent, SortableItem } from "@/components/ui/sortable";
import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from "@/components/ui/resizable";
import { S, saveSettings } from "@/core/settings";
import { Button } from "@/components/ui/button";
import { StreamVideo, IconBtn, LiveBadge, Avatar, SectionTitle } from "./bits";
import { cn } from "@/lib/utils";

export function WatchPanel() {
  const watch = useApp(s => s.watch), theater = useApp(s => s.theater), roomOpen = useApp(s => s.roomOpen), statsOpen = useApp(s => s.statsOpen);
  const audioRef = React.useRef<HTMLAudioElement | null>(null);
  const videos = React.useRef(new Map<string, HTMLVideoElement>());
  const [order, setOrder] = React.useState<string[]>([]);

  // som da transmissão no elemento de áudio do player (Dice UI controla volume/mudo dele)
  React.useEffect(() => {
    const a = audioRef.current; if (!a) return;
    if (a.srcObject !== (watch?.audio || null)) a.srcObject = watch?.audio || null;
    a.play().catch(() => {});
  }, [watch?.audio]);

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
      if (e.key === "Escape" && !document.fullscreenElement) set({ theater: false });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!watch) return null;
  const sorted = [...watch.tiles].sort((a, b) => {
    const ia = order.indexOf(a.slot), ib = order.indexOf(b.slot);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.slot.localeCompare(b.slot);
  });
  let grid = sorted.filter(t => t.on), strip = sorted.filter(t => !t.on);
  if (watch.solo && grid.length > 1 && grid.some(t => t.slot === watch.solo)) {
    strip = [...grid.filter(t => t.slot !== watch.solo), ...strip];
    grid = grid.filter(t => t.slot === watch.solo);
  }
  const multi = watch.tiles.length > 1;

  // janela flutuante: a tela ampliada ou a primeira ligada
  function pip() {
    const w = useApp.getState().watch; if (!w) return;
    const slot = w.solo || w.tiles.find(t => t.on)?.slot;
    const v = slot && videos.current.get(slot);
    if (!v) return toast("Nenhuma tela ligada para abrir na janela flutuante.");
    (document.pictureInPictureElement ? document.exitPictureInPicture() : v.requestPictureInPicture()).catch(e => toast("Não deu para abrir a janela flutuante: " + e.message, 4000, "error"));
  }
  const setVideo = (slot: string) => (el: HTMLVideoElement | null) => { if (el) videos.current.set(slot, el); else videos.current.delete(slot); };

  const tileView = (t: Tile, mini: boolean) => (
    <div key={t.slot} onClick={() => (!t.on ? setTileOn(t.slot, true) : mini ? toggleSolo(t.slot) : undefined)}
      onDoubleClick={() => { if (t.on && !mini) multi ? toggleSolo(t.slot) : document.fullscreenElement ? document.exitFullscreen() : (document.querySelector("[data-slot='media-player']") as HTMLElement)?.requestFullscreen(); }}
      className={cn("chamfer group relative min-h-0 min-w-0 overflow-hidden bg-black",
        mini ? "h-full w-[190px] shrink-0 cursor-pointer rounded-lg border outline-2 outline-transparent hover:outline-primary" : "size-full rounded-md")}>
      <StreamVideo stream={t.stream} videoRef={setVideo(t.slot)} className={cn(!t.on && "brightness-50 grayscale")} />
      {multi && (
        <div className={cn("chamfer-sm glass absolute top-2 left-2 flex max-w-[calc(100%-16px)] items-center gap-0.5 rounded-md border py-0.5 pr-0.5 pl-2.5 text-xs transition-opacity",
          mini ? "top-auto bottom-1.5 left-1.5 opacity-100" : "opacity-0 group-hover:opacity-100")}>
          <span className="mr-1 truncate">{t.label}</span>
          {!mini && <IconBtn icon={ArrowsOutSimple} label="Ampliar esta tela (duplo clique)" size={14} className="size-6" onClick={(e) => { e.stopPropagation(); toggleSolo(t.slot); }} />}
          {t.on && <IconBtn icon={Power} label="Desligar esta tela (para de baixar)" size={14} className="size-6" onClick={(e) => { e.stopPropagation(); setTileOn(t.slot, false); }} />}
        </div>
      )}
      {!t.on && <div className="absolute inset-0 grid place-items-center bg-black/60 p-2 text-center text-xs font-semibold"><span><PauseCircle size={22} className="mx-auto mb-1" />desligada · clique para ligar</span></div>}
    </div>
  );

  return (
    <div className="flex h-full min-h-0">
      <MediaPlayer autoHide className="chamfer relative m-0 flex min-w-0 flex-1 flex-col overflow-hidden bg-black data-[state=fullscreen]:m-0">
        <MediaPlayerAudio ref={audioRef} autoPlay className="hidden" />
        {/* telas ligadas: arraste a tela para reordenar e as divisórias para redimensionar (duplo clique iguala) */}
        <Sortable value={grid} getItemValue={t => t.slot} orientation="mixed" onValueChange={items => setOrder([...items.map(t => t.slot), ...strip.map(t => t.slot)])}>
          <SortableContent className="flex min-h-0 flex-1">
            {(() => {
              const item = (t: Tile) => <SortableItem key={t.slot} value={t.slot} asHandle={multi && !watch.solo} className="relative size-full min-h-0 min-w-0 data-dragging:z-20">{tileView(t, false)}</SortableItem>;
              if (grid.length <= 1) return grid.map(item);
              if (grid.length === 2) return <Split name="cols">{grid.map(item)}</Split>;
              return (
                <Split name="rows" vertical>
                  <Split name="top">{grid.slice(0, 2).map(item)}</Split>
                  <Split name="bottom">{grid.slice(2).map(item)}</Split>
                </Split>
              );
            })()}
          </SortableContent>
        </Sortable>
        {strip.length > 0 && <div className="flex h-[118px] shrink-0 gap-1.5 overflow-x-auto bg-black p-1.5">{strip.map(t => tileView(t, true))}</div>}
        {watch.tiles.length > 0 && grid.length === 0 && (
          <div className="pointer-events-none absolute inset-0 bottom-32 grid place-items-center text-muted-foreground">Todas as telas estão desligadas. Clique numa miniatura para ligar.</div>
        )}

        {statsOpen && watch.stats && (
          <pre className="chamfer-sm glass pointer-events-none absolute top-3 left-3 m-0 rounded-md border px-3 py-2 font-mono text-[12px] leading-relaxed">{watch.stats}</pre>
        )}
        {watch.overlay && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/70 p-6 text-center">
            {watch.overlay.spinner && <div className="spinner" />}
            <div>{watch.overlay.text}</div>
            {watch.overlay.back && <Button variant="secondary" className="chamfer-sm" onClick={leaveToHome}>Voltar</Button>}
          </div>
        )}
        <MediaPlayerVolumeIndicator />

        <MediaPlayerControls className={cn("chamfer-sm glass absolute inset-x-3 bottom-3 flex items-center gap-1.5 rounded-xl border px-3 py-2", strip.length > 0 && "bottom-[130px]")}>
          <MediaPlayerVolume expandable />
          <div className="ml-2 flex min-w-0 flex-1 items-center gap-2">
            <LiveBadge />
            <span className="truncate font-semibold">{watch.nick}{watch.title ? ` — ${watch.title}` : ""}</span>
          </div>
          <IconBtn icon={ChartLineUp} label="Estatísticas" active={statsOpen} onClick={() => set({ statsOpen: !statsOpen })} />
          <IconBtn icon={Users} label="Quem está na sala (U)" active={roomOpen} onClick={() => set({ roomOpen: !roomOpen })} />
          <IconBtn icon={PictureInPicture} label="Janela flutuante: fica por cima dos outros programas (P)" onClick={pip} />
          <IconBtn icon={FilmSlate} label="Modo teatro (T)" active={theater} onClick={() => set({ theater: !theater, roomOpen: !theater ? true : roomOpen })} />
          <MediaPlayerFullscreen />
          <Button variant="secondary" size="sm" className="chamfer-sm ml-1" onClick={leaveToHome}><SignOut /> Sair</Button>
        </MediaPlayerControls>
      </MediaPlayer>

      {roomOpen && <RoomPanel />}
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
              className="group/sep z-10 w-1 bg-border/50 transition-colors after:w-3 aria-[orientation=horizontal]:h-1 aria-[orientation=horizontal]:after:h-3 data-[separator=active]:bg-primary data-[separator=hover]:bg-primary/60">
              <div className="chamfer-sm pointer-events-none h-10 w-1.5 shrink-0 rounded-full bg-foreground/70 opacity-0 shadow transition-opacity group-hover/sep:opacity-100 group-data-[separator=active]/sep:bg-primary-foreground group-data-[separator=active]/sep:opacity-100" />
            </ResizableHandle>
          )}
          <ResizablePanel id={ids[i]} defaultSize={`${100 / children.length}`} minSize="15" style={{ overflow: "visible" }} className="flex min-h-0 min-w-0">{c}</ResizablePanel>
        </React.Fragment>
      ))}
    </ResizablePanelGroup>
  );
}

function RoomPanel() {
  const room = useApp(s => s.watch?.room), me = useApp(s => s.nick), theater = useApp(s => s.theater);
  if (!room) return null;
  const person = (nick: string, extra?: React.ReactNode) => (
    <div key={nick} className="flex items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-accent/60">
      <Avatar nick={nick} size={26} />
      <span className="flex-1 truncate text-sm">{nick}{nick === me && <span className="text-muted-foreground"> (você)</span>}</span>{extra}
    </div>
  );
  return (
    <aside className="glass-side flex w-[240px] shrink-0 flex-col border-l p-3">
      <div className="flex items-center gap-2"><UsersThree size={18} /><b className="flex-1">Na sala</b>
        <span className="chamfer-sm rounded-full border px-2 text-xs text-muted-foreground">{room.viewers.length + 1}</span>
        <IconBtn icon={X} label="Esconder (U)" size={14} className="size-7" onClick={() => set({ roomOpen: false })} /></div>
      <SectionTitle>Transmitindo</SectionTitle>
      {person(room.owner?.nick || "?", <LiveBadge small />)}
      <SectionTitle icon={Eye}>Assistindo · {room.viewers.length}</SectionTitle>
      <div className="flex flex-1 flex-col overflow-y-auto">
        {room.viewers.length ? room.viewers.map(v => person(v.nick)) : <p className="px-2 text-xs text-muted-foreground">Só você por enquanto.</p>}
      </div>
      {theater && <Button variant="ghost" size="sm" onClick={() => set({ theater: false })}>Sair do modo teatro</Button>}
    </aside>
  );
}
