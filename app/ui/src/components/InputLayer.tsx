import * as React from "react";
import { Mouse } from "@phosphor-icons/react";
import { useApp } from "@/core/store";
import { cursors, cursorsVersion, onCursors, cursorColor, sendIn, scanOf, held, holdChanged, releaseAll } from "@/core/input";

// Área do vídeo de verdade (sem as faixas pretas) dentro do elemento <video>
function contentRect(v: HTMLVideoElement | null) {
  if (!v) return null;
  const r = v.getBoundingClientRect();
  if (!v.videoWidth || !v.videoHeight || !r.width) return null;
  const k = Math.min(r.width / v.videoWidth, r.height / v.videoHeight), w = v.videoWidth * k, h = v.videoHeight * k;
  return { left: r.left + (r.width - w) / 2, top: r.top + (r.height - h) / 2, width: w, height: h, box: r };
}

// Seta na cor da pessoa, sem nome (mesmo desenho da que aparece no PC de quem transmite)
export function CursorMark({ nick, style }: { nick: string; style?: React.CSSProperties }) {
  const c = cursorColor(nick);
  return (
    <div data-slot="remote-cursor" className="pointer-events-none absolute z-30" style={style}>
      <svg width="19" height="27" viewBox="0 0 14 21" className="block drop-shadow-[0_1px_2px_rgba(0,0,0,.5)]">
        <path d="M1 1v16l4.2-3.6 2.8 6.2 2.6-1.2-2.7-6h5.1z" fill={c} stroke="#fff" strokeWidth="1.4" strokeLinejoin="round" />
      </svg>
    </div>
  );
}

// Setas das outras pessoas que usam mouse e teclado nessa tela
export function RemoteCursors({ liveId, slot }: { liveId: string; slot: string }) {
  React.useSyncExternalStore(onCursors, cursorsVersion);
  const ref = React.useRef<HTMLDivElement>(null);
  const [, redraw] = React.useReducer((x: number) => x + 1, 0);
  React.useEffect(() => {
    const host = ref.current?.parentElement; if (!host) return;
    const ro = new ResizeObserver(() => redraw()); ro.observe(host);
    const v = host.querySelector("video"); v?.addEventListener("resize", redraw);
    return () => { ro.disconnect(); v?.removeEventListener("resize", redraw); };
  }, []);
  const list = [...(cursors.get(liveId)?.entries() || [])].filter(([, c]) => c.sp === slot);
  const host = ref.current?.parentElement;
  const cr = contentRect(host?.querySelector("video") as HTMLVideoElement | null);
  const hb = host?.getBoundingClientRect();
  return (
    <div ref={ref} className="pointer-events-none absolute inset-0 overflow-hidden">
      {cr && hb && list.map(([id, c]) => (
        <CursorMark key={id} nick={c.nick} style={{ left: cr.left - hb.left + c.x * cr.width - 1, top: cr.top - hb.top + c.y * cr.height - 1 }} />
      ))}
    </div>
  );
}

// Camada por cima do vídeo de quem liberou o mouse e o teclado: manda a posição, os cliques, a roda e as teclas
export function InputLayer({ liveId, slot, nick }: { liveId: string; slot: string; nick: string }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [over, setOver] = React.useState(false);
  const me = useApp(s => s.nick);

  React.useEffect(() => {
    const el = ref.current; if (!el) return;
    const video = () => el.parentElement?.querySelector("video") as HTMLVideoElement | null;
    let inside = false, last = 0, pending: null | { x: number; y: number } = null, timer: any = null;
    const flush = () => { timer = null; if (pending) { sendIn(liveId, { t: "m", sp: slot, ...pending }); pending = null; last = performance.now(); } };
    const pos = (e: { clientX: number; clientY: number }) => {
      const r = contentRect(video()); if (!r) return null;
      const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
      return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x: +x.toFixed(5), y: +y.toFixed(5) } : null;
    };
    const hide = () => { if (inside) { inside = false; sendIn(liveId, { t: "h" }); } };
    // movimento: no máximo ~60 por segundo (manda o último)
    const move = (e: PointerEvent) => {
      const p = pos(e);
      if (!p) { if (!held.buttons.size) hide(); return; }
      inside = true; pending = p;
      if (!timer) timer = setTimeout(flush, Math.max(0, 16 - (performance.now() - last)));
    };
    const down = (e: PointerEvent) => {
      if (e.button > 2) return;
      e.preventDefault(); e.stopPropagation();
      const p = pos(e); if (!p) return;
      try { el.setPointerCapture(e.pointerId); } catch { /* evento sintético (autotest) */ }
      pending = p; clearTimeout(timer); flush(); inside = true;
      held.buttons.add(e.button); holdChanged(liveId);
      sendIn(liveId, { t: "b", b: e.button, d: 1 });
    };
    const up = (e: PointerEvent) => {
      if (!held.buttons.has(e.button)) return;
      e.preventDefault(); e.stopPropagation();
      const p = pos(e); if (p) { pending = p; clearTimeout(timer); flush(); }
      held.buttons.delete(e.button); holdChanged(liveId);
      sendIn(liveId, { t: "b", b: e.button, d: 0 });
    };
    // captura perdida sem soltar (ex.: Alt+Tab com o botão apertado): solta os botões
    const lost = () => {
      for (const b of held.buttons) sendIn(liveId, { t: "b", b, d: 0 });
      held.buttons.clear(); holdChanged(liveId);
    };
    const wheel = (e: WheelEvent) => {
      if (!pos(e)) return;
      e.preventDefault(); e.stopPropagation();
      const px = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 300 : e.deltaY;
      const d = Math.max(-1200, Math.min(1200, Math.round(-px * 1.2)));
      if (d) sendIn(liveId, { t: "w", d });
    };
    const stop = (e: Event) => { e.preventDefault(); e.stopPropagation(); };
    // teclado: só com o mouse em cima do vídeo (fase de captura: os atalhos do player não disparam)
    const key = (e: KeyboardEvent) => {
      const s = scanOf(e.code); if (!s) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.type === "keydown") { held.keys.add(e.code); holdChanged(liveId); sendIn(liveId, { t: "k", c: s[0], e: s[1], d: 1 }); }
      else if (held.keys.delete(e.code)) { holdChanged(liveId); sendIn(liveId, { t: "k", c: s[0], e: s[1], d: 0 }); }
    };
    const enter = () => { setOver(true); window.addEventListener("keydown", key, true); window.addEventListener("keyup", key, true); };
    const leave = () => {
      setOver(false); window.removeEventListener("keydown", key, true); window.removeEventListener("keyup", key, true);
      releaseAll(liveId); hide();
    };
    el.addEventListener("pointerenter", enter);
    el.addEventListener("pointerleave", leave);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointerup", up);
    el.addEventListener("lostpointercapture", lost);
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("contextmenu", stop);
    el.addEventListener("click", e => e.stopPropagation());
    el.addEventListener("dblclick", e => e.stopPropagation());
    window.addEventListener("blur", leave);
    return () => {
      leave(); clearTimeout(timer);
      el.removeEventListener("pointerenter", enter); el.removeEventListener("pointerleave", leave);
      el.removeEventListener("pointermove", move); el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointerup", up); el.removeEventListener("lostpointercapture", lost);
      el.removeEventListener("wheel", wheel); el.removeEventListener("contextmenu", stop);
      window.removeEventListener("blur", leave);
    };
  }, [liveId, slot]);

  return (
    <div ref={ref} data-slot="input-layer" className="absolute inset-0">
      <div data-hud="" className={`chamfer-sm glass pointer-events-none absolute top-2 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-opacity ${over ? "opacity-100" : "opacity-0"}`}>
        <Mouse size={14} weight="fill" style={{ color: cursorColor(me) }} />
        Seu mouse e teclado estão no PC de {nick} · tire o mouse do vídeo para voltar
      </div>
    </div>
  );
}
