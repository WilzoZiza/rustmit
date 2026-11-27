// Novidades (notas da versão): painel pequeno que abre a partir da versão no topo da barra lateral (ou do
// aviso de atualização). Nada abre sozinho: um pontinho na versão avisa que há novidades ainda não vistas.
import * as React from "react";
import { Sparkle } from "@phosphor-icons/react";
import { useApp, type NoteList } from "@/core/store";
import { openNotes } from "@/core/session";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export function NotesBody({ title, list }: { title: string; list: NoteList }) {
  return (
    <>
      <div className="flex items-center gap-2 border-b px-3.5 py-2.5 text-sm font-semibold">
        <Sparkle size={16} weight="fill" className="text-primary" /> {title}
      </div>
      <div className="flex max-h-[min(380px,60vh)] flex-col gap-3 overflow-y-auto px-3.5 py-3">
        {list.map(n => (
          <div key={n.version} className="flex flex-col gap-2">
            {list.length > 1 && <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Versão {n.version}</div>}
            <ul className="flex flex-col gap-2">
              {n.items.map((x, i) => (
                <li key={i} className="flex gap-2 text-xs leading-snug">
                  <span className="mt-[5px] size-1.5 shrink-0 rounded-full bg-primary" />
                  <span><b className="text-foreground">{x.t}</b>{x.d && <span className="text-muted-foreground"> · {x.d}</span>}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </>
  );
}

// Painel controlado pelo estado (`notesOpen`), para a bandeja e o aviso de "atualizado" poderem abrir também
export function NotesPopover({ which, title, list, children, side = "bottom", align = "start" }:
  { which: "current" | "update"; title: string; list: NoteList; children: React.ReactElement; side?: "bottom" | "right"; align?: "start" | "center" }) {
  const open = useApp(s => s.notesOpen === which);
  return (
    <Popover open={open} onOpenChange={o => openNotes(o ? which : null)}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent side={side} align={align} className="chamfer w-[340px] bg-popover/[.97] p-0 shadow-2xl backdrop-blur-xl">
        <NotesBody title={title} list={list} />
      </PopoverContent>
    </Popover>
  );
}

// "v1.2.3" no topo: com novidades guardadas vira botão; pontinho enquanto não foram vistas
export function VersionNotes({ className }: { className?: string }) {
  const version = useApp(s => s.appInfo.version), notes = useApp(s => s.currentNotes), seen = useApp(s => s.settings.notesSeen === s.appInfo.version);
  if (!notes) return <span className={cn("text-[11px] text-muted-foreground", className)}>v{version}</span>;
  return (
    <NotesPopover which="current" title={`Novidades da versão ${notes.version}`} list={notes.list}>
      <button type="button" title="Novidades desta versão"
        className={cn("chamfer-sm relative inline-flex items-center gap-1 rounded px-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground", className)}>
        v{version}
        <Sparkle size={11} weight={seen ? "regular" : "fill"} className={seen ? "" : "text-primary"} />
        {!seen && <span className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-primary shadow-[0_0_6px_var(--primary)]" />}
      </button>
    </NotesPopover>
  );
}
