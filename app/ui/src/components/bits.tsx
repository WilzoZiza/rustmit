// Peças pequenas reaproveitadas em todo o app
import * as React from "react";
import type { Icon as PhIcon } from "@phosphor-icons/react";
import { Record as RecordIcon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { avColor } from "@/core/util";
import { useApp } from "@/core/store";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

// Botão de ícone: Phosphor Regular, que vira Fill quando ativo
export function IconBtn({ icon: I, label, active, onClick, className, size = 18, disabled }:
  { icon: PhIcon; label: string; active?: boolean; onClick?: (e: React.MouseEvent) => void; className?: string; size?: number; disabled?: boolean }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" aria-label={label} disabled={disabled} onClick={onClick}
          className={cn("chamfer-sm inline-grid size-9 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40",
            active && "bg-primary/20 text-foreground ring-1 ring-primary/60", className)}>
          <I size={size} weight={active ? "fill" : "regular"} />
        </button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export function Avatar({ nick, size = 26, className }: { nick: string; size?: number; className?: string }) {
  // o próprio ícone vem das configurações (aparece na hora); o dos outros, da lista de quem está online
  const src = useApp(s => (s.nick && nick === s.nick ? s.settings?.avatar : s.users.find(u => u.nick === nick)?.avatar) || null);
  if (src) return <img src={src} alt="" draggable={false} className={cn("avatar shrink-0 rounded-full object-cover", className)} style={{ width: size, height: size }} />;
  return (
    <span className={cn("avatar inline-grid shrink-0 place-items-center rounded-full font-bold text-white", className)}
      style={{ width: size, height: size, fontSize: size * 0.45, background: avColor(nick) }}>
      {String(nick).slice(0, 1).toUpperCase()}
    </span>
  );
}

export function LiveBadge({ className, small }: { className?: string; small?: boolean }) {
  return (
    <span className={cn("chamfer-sm inline-flex shrink-0 items-center gap-1 rounded-sm bg-destructive font-extrabold tracking-wide text-white shadow-[0_0_10px_color-mix(in_srgb,var(--destructive)_55%,transparent)]",
      small ? "px-1.5 py-px text-[9px]" : "px-2 py-0.5 text-[10px]", className)}>
      <RecordIcon weight="fill" size={small ? 8 : 10} /> AO VIVO
    </span>
  );
}

// <video> ligado a um MediaStream (a tela da transmissão)
export function StreamVideo({ stream, muted = true, className, onDoubleClick, videoRef }:
  { stream: MediaStream | null; muted?: boolean; className?: string; onDoubleClick?: () => void; videoRef?: React.Ref<HTMLVideoElement> }) {
  const ref = React.useRef<HTMLVideoElement>(null);
  React.useImperativeHandle(videoRef as any, () => ref.current);
  React.useEffect(() => {
    const v = ref.current; if (!v) return;
    if (v.srcObject !== stream) v.srcObject = stream;
    v.play().catch(() => {});
  }, [stream]);
  return <video ref={ref} autoPlay playsInline muted={muted} onDoubleClick={onDoubleClick} className={cn("block size-full bg-black object-contain", className)} />;
}

export function SectionTitle({ icon: I, children, className }: { icon?: PhIcon; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("mt-4 mb-1.5 flex items-center gap-1.5 px-1 text-[11px] font-semibold uppercase tracking-[.08em] text-muted-foreground text-shadow-soft", className)}>
      {I && <I size={13} />} {children}
    </div>
  );
}
