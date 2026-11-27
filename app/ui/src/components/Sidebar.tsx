import * as React from "react";
import { Broadcast, RadioButton, UsersThree, Eye, GearSix, SignOut, HardDrives, Copy, Power, ArrowCircleUp, CircleNotch, Monitor, Plus, PencilSimple } from "@phosphor-icons/react";
import { useApp, set, type HostInfo } from "@/core/store";
import { openPicker, copyInvite, stopHosting, logout, installUpdate } from "@/core/session";
import { watchLive, canMulti } from "@/core/watch";
import { chooseAvatar } from "@/core/avatar";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ScrollArea } from "@/components/ui/scroll-area";
import { IconBtn, Avatar, LiveBadge, SectionTitle } from "./bits";
import { NotesPopover, VersionNotes } from "./Notes";
import { RoomSwitcher } from "./Rooms";
import { cn } from "@/lib/utils";

export function Sidebar() {
  const lives = useApp(s => s.lives), users = useApp(s => s.users), live = useApp(s => s.live), watch = useApp(s => s.watch);
  const watched = new Set(watch?.lives.map(x => x.liveId) || []);
  // clicar numa transmissão já aberta só volta para o player (não fecha as outras)
  const open = (l: (typeof lives)[number]) => (watched.has(l.id) ? set({ panel: "watch" }) : watchLive(l));
  const nick = useApp(s => s.nick), connected = useApp(s => s.connected), host = useApp(s => s.host), panel = useApp(s => s.panel);
  const update = useApp(s => s.update);
  const others = lives.filter(l => !(live && l.id === live.liveId));
  const mine = live && lives.find(l => l.id === live.liveId);

  return (
    <aside className="glass-side flex h-full min-h-0 flex-col border-r px-3 pt-3.5">
      <div className="mb-3 flex items-center gap-2.5 px-1">
        <img src="logo.png" className="chamfer-sm size-8 rounded-lg shadow-[0_0_14px_color-mix(in_srgb,var(--primary)_55%,transparent)]" />
        <span className="text-[17px] font-bold">Transmitada</span>
        <VersionNotes className="mt-1" />
      </div>

      {(update.state === "downloading" || update.state === "ready" || update.state === "installing") && (
        <div className="chamfer-sm glass mb-3 flex items-center gap-2 rounded-lg border border-primary/60 px-3 py-2 text-xs">
          {update.state === "ready" ? <ArrowCircleUp size={18} weight="fill" className="text-primary" /> : <CircleNotch size={16} className="animate-spin" />}
          <span className="flex min-w-0 flex-1 flex-col">
            <span>{update.state === "ready" ? `Versão ${update.version} pronta` : update.state === "installing" ? "Instalando… o app reabre sozinho" : `Baixando ${update.version || ""}… ${update.percent || 0}%`}</span>
            {!!update.notes?.length && update.state !== "installing" && (
              <NotesPopover which="update" title={`O que muda na ${update.version}`} list={update.notes} side="right">
                <button type="button" className="self-start text-[11px] text-primary underline-offset-2 hover:underline">O que muda</button>
              </NotesPopover>
            )}
          </span>
          {update.state === "ready" && <Button size="sm" className="chamfer-sm h-7 px-2" onClick={installUpdate}>Reiniciar</Button>}
        </div>
      )}

      <Button size="lg" className="chamfer-sm gradient-primary glow w-full font-semibold" onClick={() => (live ? set({ panel: "live" }) : openPicker())}>
        <Broadcast weight="bold" /> {live ? "Sua transmissão" : "Transmitir minha tela"}
      </Button>

      {live && (
        <button onClick={() => set({ panel: "live" })}
          className={cn("chamfer-sm mt-2 flex items-center gap-2.5 rounded-lg border p-2 text-left transition-colors hover:bg-accent", panel === "live" && "bg-accent")}>
          <LiveBadge />
          <div className="min-w-0"><div className="font-semibold">Você está ao vivo</div>
            <div className="text-xs text-muted-foreground">{mine ? mine.viewers : live.viewers.length} assistindo · {live.sources.length} {live.sources.length > 1 ? "telas" : "tela"}</div></div>
        </button>
      )}

      {host && (
        <div className="chamfer glass mt-3 flex flex-col gap-2 rounded-lg border p-2.5">
          <div className="flex items-center gap-2">
            <HardDrives size={16} className={host.upnp && host.firewall ? "text-success" : "text-warning"} />
            <b className="flex-1 text-sm">Seu servidor</b>
            <IconBtn icon={Power} label="Desligar o servidor (todos caem)" size={16} className="size-7"
              onClick={() => { if (confirm("Desligar o servidor? Todo mundo conectado nele vai cair.")) stopHosting(); }} />
          </div>
          <code className="select-text break-all text-xs text-muted-foreground">{host.address || `${host.publicIp || "?"}:${host.port}`}</code>
          <HostNetworkNotes host={host} />
          <Button size="sm" variant="secondary" className="chamfer-sm" onClick={copyInvite}><Copy /> Copiar convite</Button>
        </div>
      )}

      <ScrollArea className="-mx-1 min-h-0 flex-1 px-1">
        <SectionTitle icon={RadioButton}>Ao vivo agora</SectionTitle>
        {others.length === 0 && <p className="px-1 text-xs text-muted-foreground text-shadow-soft">Ninguém transmitindo no momento.</p>}
        <div className="flex flex-col gap-1.5">
          {others.map(l => (
            <div key={l.id} role="button" tabIndex={0} onClick={() => open(l)} onKeyDown={e => e.key === "Enter" && open(l)}
              className={cn("chamfer-sm group/live flex cursor-pointer items-center gap-2.5 rounded-lg border border-transparent p-2 text-left transition-colors hover:border-border hover:bg-card/70",
                watched.has(l.id) && "border-border bg-card/80")}>
              <LiveBadge />
              <div className="min-w-0 flex-1">
                <div className="truncate font-semibold">{l.nick}</div>
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span className="flex items-center gap-1"><Eye size={12} /> {l.viewers}</span>
                  {(l.sources || 1) > 1 && <span className="flex items-center gap-1"><Monitor size={12} /> {l.sources}</span>}
                  {l.height ? <span>{l.height}p{l.fps || ""}</span> : null}
                </div>
              </div>
              {watch && !watched.has(l.id) && canMulti() && (
                <IconBtn icon={Plus} label="Assistir junto com a transmissão aberta" size={16} className="size-8 opacity-0 group-hover/live:opacity-100"
                  onClick={e => { e.stopPropagation(); watchLive(l, true); }} />
              )}
            </div>
          ))}
        </div>

        <SectionTitle icon={UsersThree}>Online · {users.length}</SectionTitle>
        <div className="flex flex-col pb-2">
          {users.map(u => (
            <div key={u.id} className="flex items-center gap-2.5 px-1.5 py-1.5 text-sm">
              <Avatar nick={u.nick} size={24} />
              <span className="flex-1 truncate">{u.nick}</span>
              {u.live && <LiveBadge small />}
            </div>
          ))}
        </div>
      </ScrollArea>

      <div className="-mx-3 mt-auto flex items-center gap-2 border-t px-3 py-2.5">
        <span className={cn("size-2 rounded-full", connected ? "bg-success" : "blink bg-destructive")} />
        <Tooltip>
          <TooltipTrigger asChild>
            <button type="button" aria-label="Trocar seu ícone" onClick={chooseAvatar}
              className="group/av relative grid shrink-0 place-items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <Avatar nick={nick} size={24} />
              <span className="avatar absolute inset-0 grid place-items-center rounded-full bg-black/55 text-white opacity-0 transition-opacity group-hover/av:opacity-100">
                <PencilSimple size={12} weight="bold" />
              </span>
            </button>
          </TooltipTrigger>
          <TooltipContent>Trocar seu ícone</TooltipContent>
        </Tooltip>
        <span className="flex-1 truncate text-sm">{nick}</span>
        <RoomSwitcher />
        <IconBtn icon={GearSix} label="Configurações" onClick={() => set({ settingsOpen: true })} />
        <IconBtn icon={SignOut} label="Sair do servidor" onClick={logout} />
      </div>
    </aside>
  );
}

// Avisos da rede de quem hospeda: portas e firewall
function HostNetworkNotes({ host }: { host: HostInfo }) {
  const notes: string[] = [];
  if (!host.publicIp) notes.push("Não descobri seu IP público.");
  if (!host.upnp) notes.push(`O roteador não abriu as portas sozinho: abra TCP ${host.port} e TCP/UDP ${host.rtcPort} para ${host.lanIp}.`);
  if (!host.firewall) notes.push("Firewall do Windows sem regra: se ele perguntar, clique em Permitir.");
  if (!notes.length) return null;
  return (
    <div className="flex flex-col gap-1">
      {notes.map((n, i) => <p key={i} className="text-[11px] leading-snug text-warning">{n}</p>)}
    </div>
  );
}
