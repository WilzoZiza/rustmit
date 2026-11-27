// Testes automáticos (TRANSMITADA_AUTOTEST=…): usados para validar o app sem clicar em nada.
import { T, log, sleep } from "./util";
import { get, set } from "./store";
import { L, startLive, stopLive, changeSource, addSource, removeSource } from "./live";
import { watchLive, setTileOn, toggleSolo } from "./watch";
import { openPicker } from "./session";
import { S, saveSettings } from "./settings";

const screens = async () => { const srcs = await T.getSources(); return { srcs, screens: srcs.filter((s: any) => s.type === "screen") }; };
const firstLive = async () => { while (!get().lives.length) await sleep(500); return get().lives[0]; };

export async function runAutotest(kind: string) {
  if (!kind) return;
  try {
    if (kind === "fpsbench") return fpsBench();
    if (kind === "host" || kind === "hostserver") {
      const { srcs, screens: sc } = await screens();
      const want = get().appInfo.autotestSrc === "window" ? srcs.find((s: any) => s.type === "window") : sc[0];
      log("fonte de teste:", want.type, want.name);
      set({ audioEnabled: true });
      await startLive(want);
    } else if (kind === "viewer") {
      await watchLive(await firstLive()); set({ statsOpen: true });
    } else if (kind === "theater") {
      await watchLive(await firstLive()); await sleep(2500); set({ statsOpen: false });
      wiggle(); await sleep(400); await T.shot("watch-controles");
      for (const sl of ["media-player-volume-container", "media-player-volume", "media-player-fullscreen", "media-player-volume-trigger"]) {
        const e = document.querySelector(`[data-slot="${sl}"]`) as HTMLElement;
        log("DOM", sl, e ? `${e.offsetWidth}x${e.offsetHeight} ${getComputedStyle(e).display} ${getComputedStyle(e).visibility} ${getComputedStyle(e).opacity}` : "não existe");
      }
      const bar = document.querySelector("[data-slot='media-player-controls']");
      log("DOMBAR", bar ? bar.innerHTML.replace(/<svg[\s\S]*?<\/svg>/g, "<svg/>").replace(/class="[^"]*"/g, "").slice(0, 900) : "sem barra");
      set({ theater: true, roomOpen: true }); await sleep(1500); wiggle(); await sleep(400); await T.shot("watch-teatro");
    } else if (kind === "restart") {
      const { screens: sc } = await screens();
      set({ audioEnabled: true });
      await startLive(sc[0]); log("CICLO 1 ok");
      await sleep(4000); await stopLive(); log("CICLO parado");
      await sleep(1500);
      try { await startLive(sc[0]); log("CICLO 2 ok"); } catch (e: any) { log("CICLO 2 FALHOU", e.message); }
      await sleep(3000);
      try { await saveSettings({ q: { ...S().q, codec: "video/VP9" } }); await changeSource(sc[0]); log("TROCA de codec ok", L?.codec); } catch (e: any) { log("TROCA FALHOU", e.message); }
    } else if (kind === "alter") {
      const { screens: sc } = await screens();
      await startLive(sc[0]); log("ALTER inicio", sc[0].name);
      await sleep(6000);
      await saveSettings({ q: { ...S().q, res: 720, fps: 30, br: 5 } });
      await changeSource(sc[1] || sc[0]); log("ALTER 1 feito");
      await sleep(6000);
      const before = L!.track.id;
      await saveSettings({ q: { ...S().q, ab: 128 } });
      await changeSource(L!.src); log("ALTER 2 feito; recapturou?", L!.track.id !== before);
    } else if (kind === "multihost") {
      const { srcs, screens: sc } = await screens();
      await startLive(sc[0]);
      await addSource(srcs.find((s: any) => s.name.startsWith("Animacao")) || sc[1]);
      log("MULTI host com", 1 + L!.extras.length, "telas"); await sleep(3000); await T.shot("host-duas");
      await sleep(30000); await removeSource("v1"); log("MULTI tela extra removida");
    } else if (kind === "multiview") {
      await watchLive(await firstLive()); set({ statsOpen: true });
      await sleep(6000); log("MULTI viewer telas:", get().watch!.tiles.length, get().watch!.tiles.map(t => t.label).join(" + "));
      await sleep(2500); await T.shot("view-ambas"); await sleep(2000);
      await setTileOn("v1", false); log("MULTI desliguei v1"); await sleep(2500); await T.shot("view-desligada"); await sleep(2000);
      await setTileOn("v1", true); toggleSolo("v0"); log("MULTI liguei v1 e ampliei v0"); await sleep(2500); await T.shot("view-foco");
    } else if (kind === "picker") {
      openPicker(); await sleep(2500); await T.shot("picker");
    } else if (kind === "livepicker") {
      const { screens: sc } = await screens();
      await startLive(sc[0]); await sleep(2500); openPicker(); await sleep(2500); await T.shot("livepicker");
    } else if (kind === "settings") {
      set({ settingsOpen: true }); await sleep(1500); await T.shot("settings");
    } else if (kind === "themeedit") {
      set({ themeEditorOpen: true }); await sleep(1500); await T.shot("themeedit");
      (document.querySelectorAll("[data-slot='color-picker-trigger']")[8] as HTMLElement)?.click();
      await sleep(1200); await T.shot("colorpicker");
      log("SETTINGS tema:", S().theme, S().custom?.name, S().custom?.go);
    } else if (kind === "home") {
      await sleep(2500); await T.shot("home");
    }
  } catch (e: any) { log("ERRO autotest", kind, e.message); }
}

// "mexe o mouse" em cima do player para a barra de controles (que se esconde sozinha) aparecer no print
function wiggle() {
  const el = document.querySelector("[data-slot='media-player']") as HTMLElement; if (!el) return;
  const r = el.getBoundingClientRect();
  for (const dx of [0, 6, 12]) el.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: r.left + r.width / 2 + dx, clientY: r.top + r.height / 2 }));
  el.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
}

// Bancada de fps: quantos quadros cada método de captura entrega
async function countFrames(track: MediaStreamTrack, ms: number) {
  const reader = new (window as any).MediaStreamTrackProcessor({ track }).readable.getReader();
  let n = 0; const end = performance.now() + ms;
  while (performance.now() < end) { const { value, done } = await reader.read(); if (done) break; n++; value.close(); }
  reader.cancel().catch(() => {});
  return n / (ms / 1000);
}
async function fpsBench() {
  const { screens: sc } = await screens();
  const scr = sc[0];
  log("BENCH fonte", scr.name, scr.width + "x" + scr.height, scr.refresh + "Hz");
  for (const fps of [60, 120]) {
    let s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { mandatory: { chromeMediaSource: "desktop", chromeMediaSourceId: scr.id, maxWidth: 7680, maxHeight: 7680, maxFrameRate: fps } } as any });
    let tr = s.getVideoTracks()[0]; await sleep(800);
    log(`BENCH legado pedido ${fps}: ${(await countFrames(tr, 4000)).toFixed(1)} fps reais`); tr.stop();
    await T.selectSource(scr.id);
    s = await navigator.mediaDevices.getDisplayMedia({ audio: false, video: { frameRate: { ideal: fps, max: fps } } as any });
    tr = s.getVideoTracks()[0]; await sleep(800);
    log(`BENCH displayMedia pedido ${fps}: ${(await countFrames(tr, 4000)).toFixed(1)} fps reais`); tr.stop();
  }
  log("BENCH fim");
}
