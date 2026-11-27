import { Broadcast, Eye, Play, Monitor, Television } from "@phosphor-icons/react";
import { useApp } from "@/core/store";
import { openPicker } from "@/core/session";
import { watchLive } from "@/core/watch";
import { Button } from "@/components/ui/button";
import { LiveBadge, Avatar } from "./bits";

export function Home() {
  const lives = useApp(s => s.lives), live = useApp(s => s.live);
  const others = lives.filter(l => !(live && l.id === live.liveId));
  return (
    <div className="h-full overflow-y-auto p-6">
      <h1 className="mb-4 text-xl font-bold text-shadow-soft">Ao vivo agora</h1>
      {others.length === 0 ? (
        <div className="flex flex-col items-center gap-3 py-24 text-center text-muted-foreground">
          <Television size={64} weight="duotone" className="text-primary" />
          <p className="text-shadow-soft">Ninguém está transmitindo agora.</p>
          <Button className="chamfer-sm gradient-primary glow" onClick={() => openPicker()}><Broadcast weight="bold" /> Transmitir minha tela</Button>
        </div>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(270px,1fr))] gap-4">
          {others.map(l => (
            <div key={l.id} onClick={() => watchLive(l)}
              className="chamfer glass group flex cursor-pointer flex-col gap-3 rounded-xl border p-4 transition-all hover:-translate-y-0.5 hover:border-primary/60 hover:shadow-[0_10px_30px_color-mix(in_srgb,var(--primary)_25%,transparent)]">
              <div className="flex items-center gap-2.5">
                <Avatar nick={l.nick} size={34} />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-semibold">{l.nick}</div>
                  <div className="truncate text-xs text-muted-foreground">{l.title || "Transmissão"}</div>
                </div>
                <LiveBadge />
              </div>
              <div className="flex flex-wrap gap-1.5 text-xs text-muted-foreground">
                <span className="chamfer-sm flex items-center gap-1 rounded-full border px-2 py-0.5"><Eye size={12} /> {l.viewers} assistindo</span>
                <span className="chamfer-sm rounded-full border px-2 py-0.5">{l.width ? `${l.width}x${l.height}` : "resolução nativa"}{l.fps ? ` · ${l.fps} fps` : ""}</span>
                {(l.sources || 1) > 1 && <span className="chamfer-sm flex items-center gap-1 rounded-full border px-2 py-0.5"><Monitor size={12} /> {l.sources} telas</span>}
              </div>
              <Button size="sm" className="chamfer-sm self-start"><Play weight="fill" /> Assistir</Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
