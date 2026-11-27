// Seletor de salas: só as salas (servidores) já usadas que estão de pé agora, com quem está nelas.
import * as React from "react";
import { DoorOpen, X, CircleNotch, ArrowsLeftRight, Lock } from "@phosphor-icons/react";
import { useApp, type RoomStatus } from "@/core/store";
import { activeRooms, forgetRoom, refreshRooms, roomLabel, roomUrl, watchRooms } from "@/core/rooms";
import { switchRoom } from "@/core/session";
import { conn } from "@/core/conn";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Avatar, IconBtn, LiveBadge } from "./bits";
import { cn } from "@/lib/utils";

// "Ana ao vivo · 3 online" ou "3 online · Wilzo, Ana e mais 1"
function summary(users: string[], lives: { nick: string }[]) {
  if (!users.length) return "ninguém online agora";
  if (lives.length) return `${lives.map(l => l.nick).join(", ")} ao vivo · ${users.length} online`;
  const names = users.slice(0, 2).join(", ");
  return `${users.length} online · ${users.length > 2 ? `${names} e mais ${users.length - 2}` : names}`;
}

export function RoomRow({ room, onPick, busy, current }: { room: RoomStatus; onPick: (r: RoomStatus) => void; busy?: boolean; current?: boolean }) {
  const lives = room.lives || [];
  if (current) busy = false;
  const pick = () => !busy && !current && onPick(room);
  return (
    <div role={current ? undefined : "button"} tabIndex={current ? undefined : 0} onClick={pick} onKeyDown={e => e.key === "Enter" && pick()}
      className={cn("chamfer-sm group/room flex items-center gap-2.5 rounded-lg border bg-card/40 p-2 text-left transition-colors",
        current ? "border-primary/50 bg-primary/10" : "cursor-pointer hover:border-primary/60 hover:bg-card/80",
        busy && "pointer-events-none opacity-60")}>
      <div className="flex shrink-0 -space-x-2">
        {(room.users?.length ? room.users.slice(0, 3) : ["?"]).map((n, i) => (
          n === "?" ? <span key={i} className="grid size-7 place-items-center rounded-full bg-primary/20 text-primary"><DoorOpen size={15} weight="fill" /></span>
            : <Avatar key={n + i} nick={n} size={28} className="ring-2 ring-background" />
        ))}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-sm font-semibold">{roomLabel(room)}</span>
          {lives.length > 0 && <LiveBadge small />}
          {current && <span className="ml-auto shrink-0 rounded bg-success/15 px-1.5 text-[10px] font-semibold text-success">conectado</span>}
        </div>
        <div className="truncate text-[11px] text-muted-foreground">
          {room.needPass ? <span className="inline-flex items-center gap-1"><Lock size={11} /> {room.password ? "senha mudou: digite de novo" : "digite a senha para entrar"}</span>
            : room.users ? summary(room.users, lives)
            : "sala ativa"}
        </div>
      </div>
      {current ? null : busy ? <CircleNotch size={16} className="animate-spin text-muted-foreground" /> : (
        <IconBtn icon={X} label="Esquecer esta sala" size={14} className="size-7 opacity-0 group-hover/room:opacity-100 focus-visible:opacity-100"
          onClick={e => { e.stopPropagation(); forgetRoom(room.server); }} />
      )}
    </div>
  );
}

// Tela inicial: lista discreta acima do formulário. Some quando nenhuma sala salva está ativa.
export function LoginRooms({ onPick }: { onPick: (r: RoomStatus) => void }) {
  const rooms = useApp(s => s.rooms), busy = useApp(s => s.loginBusy);
  React.useEffect(() => watchRooms(), []);
  const on = activeRooms(rooms);
  const checking = rooms.some(r => r.status === "checking");
  if (!on.length && !checking) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
        <DoorOpen size={14} /> Salas ativas
        {checking && <CircleNotch size={12} className="animate-spin" />}
      </div>
      <div className="-mr-1 flex max-h-[186px] flex-col gap-1.5 overflow-y-auto pr-1">
        {on.map(r => <RoomRow key={r.url} room={r} onPick={onPick} busy={busy === "login"} />)}
      </div>
      {!on.length && <p className="text-[11px] text-muted-foreground">Procurando as salas em que você já entrou…</p>}
    </div>
  );
}

// Dentro do app: botão na barra de baixo que abre as outras salas ativas
export function RoomSwitcher() {
  const rooms = useApp(s => s.rooms), host = useApp(s => s.host);
  const [open, setOpen] = React.useState(false);
  React.useEffect(() => (open ? watchRooms() : undefined), [open]);
  React.useEffect(() => { refreshRooms(); }, []);   // uma espiada ao entrar, para o botão saber se há outras
  const current = host ? "" : roomUrl(conn.url || "");
  const here = current ? rooms.find(r => r.url === current) : undefined;   // a sala em que você está (no topo)
  const on = activeRooms(rooms, current);
  const checking = rooms.some(r => r.status === "checking");
  if (!rooms.length) return null;   // nenhuma sala salva
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label="Trocar de sala" title="Trocar de sala"
          className="chamfer-sm relative inline-grid size-9 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
          <ArrowsLeftRight size={18} />
          {on.length > 0 && <span className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-success" />}
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="end" className="chamfer flex w-[320px] flex-col gap-2 bg-popover/[.97] p-3 shadow-2xl backdrop-blur-xl">
        <div className="flex items-center gap-1.5 text-sm font-semibold">
          <DoorOpen size={16} className="text-primary" /> Salas
          {checking && <CircleNotch size={12} className="animate-spin text-muted-foreground" />}
        </div>
        <div className="-mr-1 flex max-h-[300px] flex-col gap-1.5 overflow-y-auto pr-1">
          {here && <RoomRow room={here} current onPick={() => {}} />}
          {on.map(r => <RoomRow key={r.url} room={r} onPick={x => { setOpen(false); switchRoom(x); }} />)}
        </div>
        {!on.length && <p className="text-xs text-muted-foreground">{checking ? "Procurando…" : "Nenhuma outra sala em que você já entrou está de pé agora."}</p>}
      </PopoverContent>
    </Popover>
  );
}
