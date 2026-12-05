// Testes automáticos (TRANSMITADA_AUTOTEST=…): usados para validar o app sem clicar em nada.
import { T, log, sleep } from "./util";
import { get, set, allTiles } from "./store";
import { L, startLive, stopLive, changeSource, addSource, removeSource } from "./live";
import { watchLive, setTileOn, toggleSolo, closeLive, setPersonVolume, setAppVolume, toggleAppMute, audioStats } from "./watch";
import { openPicker, openNotes, doLogin, switchRoom, changeHostPassword, kickUser, amOwner } from "./session";
import { conn } from "./conn";
import { S, saveSettings } from "./settings";
import { avatarFromFile, setAvatar } from "./avatar";
import { savedRooms } from "./rooms";
import { playSound } from "./sounds";
import { grantPad, askPad, leavePad, readPad } from "./pad";
import { grantInput, leaveInput, cursors, hook } from "./input";

const screens = async () => { const srcs = await T.getSources(); return { srcs, screens: srcs.filter((s: any) => s.type === "screen") }; };
const firstLive = async () => { while (!get().lives.length) await sleep(500); return get().lives[0]; };

export async function runAutotest(kind: string) {
  if (!kind) return;
  try {
    if (kind === "fpsbench") return fpsBench();
    if (kind === "hostjoin") {
      // Hospedar com o outro app (Transmit ↔ Rustmit, mesmo --profile) já hospedando nas mesmas portas: tem que entrar
      // no servidor dele (sem "Seu servidor", como dono, com o nome do app junto ao apelido se for o mesmo) e transmitir
      log("JUNTO", get().host ? "hospedando (não achou outro servidor)" : `entrou no servidor que já estava ligado como ${conn.nick}`,
        "| na sala:", get().users.map((u: any) => u.nick + (u.owner ? " (dono)" : "")).join(", "));
    }
    if (kind === "host" || kind === "hostserver" || kind === "hostjoin") {
      const { srcs, screens: sc } = await screens();
      const want = get().appInfo.autotestSrc === "window" ? srcs.find((s: any) => s.type === "window") : sc[0];
      log("fonte de teste:", want.type, want.name);
      set({ audioEnabled: true });
      await startLive(want);
      if (kind === "hostserver") { await sleep(1500); await T.shot("servidor"); }   // cartão "Seu servidor" (com TRANSMITADA_NAT_FAKE)
    } else if (kind === "viewer") {
      await watchLive(await firstLive()); set({ statsOpen: true });
    } else if (kind === "padhost") {
      // Jogar junto, quem transmite: libera sozinho quem pedir e mostra a faixa "Jogar junto" (com TRANSMITADA_PAD_FAKE=1
      // o helper finge o driver e loga "got"/"rumble")
      const { screens: sc } = await screens();
      await startLive(sc[0]);
      conn.on("padAsk", ({ id, nick }: any) => { log("PAD pedido de", nick); setTimeout(async () => { await T.shot("pad-pedido"); await grantPad(id, true); log("PAD liberado", nick, "driver:", get().pad.driver); }, 1500); });
      for (let i = 0; i < 30; i++) {
        await sleep(1000);
        const v = get().live?.viewers || [];
        if (v.some(x => x.pad != null)) { log("PAD na lista:", v.map(x => `${x.nick}=${x.pad}`).join(" ")); await T.shot("pad-host"); break; }
      }
    } else if (kind === "inputhost") {
      // Mouse e teclado, quem transmite: libera o mouse/teclado de todo mundo que entrar e mostra a faixa
      // (com TRANSMITADA_INPUT_CAPTURE=1 as setas aparecem nos prints da tela; o helper loga em "[mouse]").
      // TRANSMITADA_INPUT_HOOK=1 liga o "Mouse separado" (o jogo no meio da tela recebe tudo; a seta real não mexe).
      if (get().appInfo.autotestHook) await saveSettings({ inputHook: true });
      const { screens: sc } = await screens();
      await startLive(sc[0]);
      const done = new Set<string>();
      for (let i = 0; i < 90; i++) {
        await sleep(1000);
        const v = get().live?.viewers || [];
        for (const x of v) if (!x.input && !done.has(x.id)) { done.add(x.id); log("MOUSE liberando", x.nick); await grantInput(x.id, true); }
        if (i === 8) { log("MOUSE na lista:", v.map(x => `${x.nick}=${x.input ? "sim" : "não"}`).join(" ")); await T.shot("mouse-host"); }
        if (i === 14) log("MOUSE separado:", S().inputHook ? "ligado" : "desligado", "| jogo:", hook.game || "nenhum");
        if (i > 10 && !v.length) break;
      }
    } else if (kind === "inputview") {
      // Mouse e teclado, quem assiste: seta no meio do vídeo (2ª pessoa = apelido com "2", mais para baixo), clique,
      // duplo clique, direito, roda, "oi" no teclado, arrastar e sair do vídeo. Usar com uma janela de teste no meio
      // da tela principal que registra os cliques.
      await watchLive(await firstLive()); set({ roomOpen: true });
      for (let i = 0; i < 30 && !get().pad.input; i++) await sleep(500);
      log("MOUSE liberado:", get().pad.input);
      await sleep(1500);
      const el = document.querySelector("[data-slot='input-layer']") as HTMLElement | null;
      const v = el?.parentElement?.querySelector("video") as HTMLVideoElement | null;
      if (!el || !v) { log("MOUSE sem camada no vídeo"); return; }
      const r = v.getBoundingClientRect(), k = Math.min(r.width / v.videoWidth, r.height / v.videoHeight);
      const cw = v.videoWidth * k, ch = v.videoHeight * k, left = r.left + (r.width - cw) / 2, top = r.top + (r.height - ch) / 2;
      const second = get().nick.includes("2");
      const at = (fx: number, fy: number) => ({ clientX: left + cw * fx, clientY: top + ch * fy });
      const pe = (type: string, fx: number, fy: number, button = 0, buttons = 0) =>
        el.dispatchEvent(new PointerEvent(type, { bubbles: type !== "pointerenter" && type !== "pointerleave", cancelable: true, pointerId: 1, pointerType: "mouse", isPrimary: true, button, buttons, ...at(fx, fy) }));
      const [fx, fy] = second ? [0.46, 0.58] : [0.5, 0.5];
      pe("pointerenter", 0.2, 0.2);
      for (let i = 0; i <= 10; i++) { pe("pointermove", 0.2 + (fx - 0.2) * i / 10, 0.2 + (fy - 0.2) * i / 10); await sleep(40); }
      await sleep(1500);
      log("MOUSE posicionado", fx, fy, "setas dos outros:", JSON.stringify([...(cursors.get(get().pad.input!)?.values() || [])].map(c => c.nick)));
      await sleep(300);
      const rc = document.querySelector("[data-slot='remote-cursor'] path");
      log("MOUSE seta dos outros desenhada:", rc ? `${(rc.closest("[data-slot]") as HTMLElement).style.left} ${(rc.closest("[data-slot]") as HTMLElement).style.top} cor ${rc.getAttribute("fill")}` : "nenhuma");
      await T.shot(second ? "mouse-view2" : "mouse-view");
      await sleep(3000);
      if (!second) {
        const click = async (b = 0) => { pe("pointerdown", fx, fy, b, 1 << b); await sleep(60); pe("pointerup", fx, fy, b, 0); await sleep(60); };
        await click(); await sleep(600);
        await click(); await click(); await sleep(600);   // duplo clique
        await click(2); await sleep(400);
        el.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 100, ...at(fx, fy) })); await sleep(400);
        for (const code of ["KeyO", "KeyI"]) { window.dispatchEvent(new KeyboardEvent("keydown", { code, bubbles: true })); await sleep(50); window.dispatchEvent(new KeyboardEvent("keyup", { code, bubbles: true })); await sleep(100); }
        pe("pointerdown", fx - 0.1, fy - 0.1, 0, 1); for (let i = 1; i <= 6; i++) { pe("pointermove", fx - 0.1 + 0.03 * i, fy - 0.1 + 0.03 * i, 0, 1); await sleep(30); } pe("pointerup", fx + 0.08, fy + 0.08, 0, 0);
        await sleep(800);
        log("MOUSE cliques enviados");
      } else await sleep(4000);
      pe("pointerleave", 0, 0);
      await sleep(1000);
      leaveInput();
      await sleep(1500);
      log("MOUSE saiu:", get().pad.input, "sala:", JSON.stringify(get().watch?.lives[0].room?.viewers.map(x => `${x.nick}=${x.input ? "sim" : "não"}`)));
    } else if (kind === "padslots") {
      // Jogar junto, números fixos (rodar 2 padview com TRANSMITADA_NICK diferentes): o 1º que pede vira o jogador 3 e o
      // 2º o jogador 2; depois o 1º vai para o 2 (troca com o outro). Quem cai fica com o lugar guardado e volta nele.
      // Com TRANSMITADA_PAD_FAKE=1,p0 o helper finge um controle deste PC no jogador 1. Log "PADSLOT".
      const { screens: sc } = await screens();
      await startLive(sc[0]);
      const order: string[] = [];
      conn.on("padAsk", ({ id, nick }: any) => {
        if (order.includes(nick)) return;
        order.push(nick);
        const n = order.length === 1 ? 2 : 1;
        setTimeout(() => grantPad(id, true, n).then(() => log("PADSLOT liberou", nick, "como jogador", n + 1)), 1000);
      });
      const fmt = () => (get().live?.viewers || []).map(x => `${x.nick}=${x.pad == null ? "-" : x.pad + 1}`).join(" ")
        + " | guardados: " + (get().pad.reserved.map(r => `${r.nick}=${r.slot + 1}`).join(" ") || "-")
        + " | xi: " + get().pad.xi.join(" ") + " | real: " + JSON.stringify(get().pad.real);
      let last = "", swapped = false, shots = new Set<string>();
      for (let i = 0; i < (get().appInfo.autotestPadSecs || 60) * 2; i++) {
        await sleep(500);
        const s = fmt();
        if (s !== last) { log("PADSLOT", s); last = s; }
        const v = get().live?.viewers || [];
        const playing = v.filter(x => x.pad != null);
        if (playing.length === 2 && !shots.has("hud")) { shots.add("hud"); await sleep(800); await T.shot("pad-hud"); }
        if (playing.length === 2 && !swapped && shots.has("hud")) {
          swapped = true;
          const first = v.find(x => x.nick === order[0]);
          log("PADSLOT trocando", order[0], "para o jogador 2");
          if (first) await grantPad(first.id, true, 1);
        }
        if (get().pad.reserved.length && !shots.has("guardado")) { shots.add("guardado"); await sleep(300); await T.shot("pad-guardado"); }
        if (shots.has("guardado") && !get().pad.reserved.length && playing.length === 2 && !shots.has("voltou")) { shots.add("voltou"); await sleep(300); await T.shot("pad-voltou"); }
      }
    } else if (kind === "padreal") {
      // Jogar junto com um controle de verdade: pede, fica 60 s (TRANSMITADA_PAD_SECS) logando o que o controle manda e sai
      await watchLive(await firstLive()); set({ roomOpen: true });
      await sleep(2500);
      await askPad(get().watch!.lives[0].liveId);
      for (let i = 0; i < 20 && !get().pad.mine; i++) await sleep(500);
      log("PAD liberado:", JSON.stringify(get().pad.mine));
      let last = "", shot = false;
      for (let i = 0; i < (get().appInfo.autotestPadSecs || 60) * 50; i++) {
        await sleep(20);
        const g = [...(navigator.getGamepads?.() || [])].filter(Boolean) as Gamepad[];
        const s = g[0] ? JSON.stringify(readPad(g[0])) : "sem controle";
        if (s !== last) { log("PAD real:", g.map(x => `${x.index}:${x.id}:${x.mapping}`).join(" | ") || "-", s); last = s; }
        if (!shot && i === 500) { await T.shot("pad-real"); shot = true; }
      }
      leavePad();
      await sleep(1000);
    } else if (kind === "padview") {
      // Jogar junto, quem assiste: um controle falso (Gamepad API) aperta o A a cada 400 ms e mexe o analógico
      // (o falso não depende do foco da janela: serve para testar um jogo no mesmo PC)
      let t = 0;
      const btn = (p: boolean, v = p ? 1 : 0) => ({ pressed: p, touched: p, value: v });
      const fakePad: any = { id: "Controle de teste (STANDARD GAMEPAD)", index: 0, connected: true, mapping: "standard", timestamp: 0,
        get buttons() { const a = Math.floor(t / 400) % 2 === 1; return Array.from({ length: 17 }, (_, i) => i === 0 ? btn(a) : i === 7 ? btn(a, a ? 0.5 : 0) : btn(false)); },
        get axes() { return [Math.sin(t / 300), -0.5, 0, 0]; },
        vibrationActuator: { playEffect: async (_k: string, o: any) => { log("PAD vibrou", o.strongMagnitude.toFixed(2), o.weakMagnitude.toFixed(2)); return "complete"; }, reset: async () => "complete" } };
      const tick = setInterval(() => { t += 50; }, 50);
      (navigator as any).getGamepads = () => [fakePad, null, null, null];
      await watchLive(await firstLive()); set({ roomOpen: true });
      await sleep(3000);
      const liveId = get().watch!.lives[0].liveId;
      await T.shot("pad-antes");
      log("PAD pedindo");
      await askPad(liveId);
      for (let i = 0; i < 20 && !get().pad.mine; i++) await sleep(500);
      log("PAD liberado:", JSON.stringify(get().pad.mine), "controle:", get().pad.device);
      log("PAD leitura:", JSON.stringify(readPad(fakePad)));
      await sleep((get().appInfo.autotestPadSecs || 4) * 1000);   // TRANSMITADA_PAD_SECS: jogar mais tempo (teste num jogo)
      await T.shot("pad-jogando");
      leavePad();
      clearInterval(tick);
      await sleep(1500);
      log("PAD saiu:", JSON.stringify(get().pad.mine), "sala:", JSON.stringify(get().watch?.lives[0].room?.viewers));
    } else if (kind === "cursorview") {
      // Cursor escondido por jogo: conta os pixels "não verdes" no centro do vídeo recebido (o jogo de teste é
      // uma janela verde-escura no meio da tela principal; a seta desenhada pela captura aparece como ~130 pixels)
      await watchLive(await firstLive());
      const c = document.createElement("canvas"); c.width = c.height = 120;
      const g = c.getContext("2d", { willReadFrequently: true })!;
      for (let i = 0; i < 40; i++) {
        await sleep(1000);
        const v = document.querySelector("video") as HTMLVideoElement | null;
        if (!v?.videoWidth) { log("CURSOR sem vídeo"); continue; }
        g.drawImage(v, v.videoWidth / 2 - 40, v.videoHeight / 2 - 40, 120, 120, 0, 0, 120, 120);
        const px = g.getImageData(0, 0, 120, 120).data; let odd = 0, green = 0;
        for (let j = 0; j < px.length; j += 4) {
          const isGreen = px[j] < 40 && px[j + 1] > 70 && px[j + 1] < 130 && px[j + 2] < 40;
          if (isGreen) green++; else odd++;
        }
        log("CURSOR", i, green > 10000 ? `jogo na tela, fora do verde: ${odd}` : "jogo fechado");
      }
    } else if (kind === "avatar") {
      // Ícone: gera uma imagem retangular (testa o corte no centro), envia e confere o que o grupo recebeu
      const c = document.createElement("canvas"); c.width = 640; c.height = 400;
      const g = c.getContext("2d")!, hue = Math.floor(Math.random() * 360);
      const grad = g.createLinearGradient(0, 0, 640, 400); grad.addColorStop(0, `hsl(${hue},80%,55%)`); grad.addColorStop(1, `hsl(${hue + 120},80%,35%)`);
      g.fillStyle = grad; g.fillRect(0, 0, 640, 400); g.fillStyle = "#fff"; g.font = "bold 220px sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
      g.fillText(get().nick.slice(0, 1).toUpperCase() + "!", 320, 210);
      const blob: Blob = await new Promise(r => c.toBlob(b => r(b!), "image/png"));
      const url = await avatarFromFile(new File([blob], "teste.png", { type: "image/png" }));
      log("AVATAR gerado", url.slice(0, 22), url.length, "caracteres");
      await setAvatar(url);
      await sleep(6000);
      log("AVATAR online:", get().users.map(u => `${u.nick}=${u.avatar ? u.avatar.length : "sem"}`).join(" "));
      await T.shot("avatar-lista");
      set({ settingsOpen: true }); await sleep(1200); await T.shot("avatar-config");
      set({ settingsOpen: false }); await setAvatar(null); await sleep(1500);
      log("AVATAR depois de remover:", get().users.map(u => `${u.nick}=${u.avatar ? u.avatar.length : "sem"}`).join(" "));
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
      // no teatro a barra vira só o volume, e o volume anda de 1 em 1% (antes de 10 em 10%)
      const tb = document.querySelector("[data-slot='media-player-controls']") as HTMLElement | null;
      const vol = document.querySelector("[data-slot='media-player-volume'] input") as HTMLInputElement | null;
      log("TEATRO barra:", tb ? `${tb.offsetWidth}x${tb.offsetHeight}, ${tb.querySelectorAll("button").length} botão(ões)` : "sem barra", "| passo do volume:", vol?.step || "?");
      set({ roomOpen: false }); await sleep(800); wiggle(); await sleep(400); await T.shot("watch-teatro-sem-sala");
      const volW = () => (document.querySelector("[data-slot='media-player-volume']") as HTMLElement | null)?.offsetWidth ?? -1;
      const trig = document.querySelector("[data-slot='media-player-volume-trigger']") as HTMLElement | null;
      const w0 = volW(); trig?.click(); await sleep(400); const w1 = volW(); wiggle(); await T.shot("watch-teatro-volume-aberto");
      const muted = (document.querySelector("[data-slot='media-player-volume-trigger']") as HTMLElement | null)?.getAttribute("aria-pressed");
      trig?.click(); await sleep(400);
      log("TEATRO volume: fechado", w0, "px, aberto", w1, "px, fechado de novo", volW(), "px, mudo após clicar:", muted);
      const ex = document.querySelector("[data-slot='theater-exit']") as HTMLElement | null;
      wiggle(); await sleep(1000); log("HUD teatro, 1 s parado:", hud()); await sleep(2800); log("HUD teatro, 3,8 s parado:", hud()); await T.shot("watch-teatro-parado");
      trig?.click(); await sleep(3800); log("HUD teatro com o volume aberto, 3,8 s parado:", hud()); trig?.click(); await sleep(300);
      log("TEATRO sair:", ex ? ex.textContent : "sem botão"); wiggle(); ex?.click(); await sleep(600);
      log("TEATRO depois de clicar em sair:", get().theater ? "ainda no teatro" : "saiu do teatro");
      wiggle(); await sleep(1000); log("HUD normal, 1 s parado:", hud()); await sleep(2800); log("HUD normal, 3,8 s parado:", hud());
      // mouse parado em cima da barra: não some
      const bar2 = document.querySelector("[data-slot='media-player-controls']") as HTMLElement | null;
      if (bar2) { const r = bar2.getBoundingClientRect(); bar2.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: r.left + 20, clientY: r.top + r.height / 2 })); }
      await sleep(3800); log("HUD normal, mouse parado em cima da barra:", hud());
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
      const four = get().appInfo.autotestSrc === "4";   // TRANSMITADA_SRC=4: completa as 4 telas com janelas
      if (four) for (const w of srcs.filter((s: any) => s.type === "window" && !s.name.startsWith("Animacao")).slice(0, 2)) await addSource(w);
      log("MULTI host com", 1 + L!.extras.length, "telas"); await sleep(3000); await T.shot("host-duas");
      await sleep(four ? 50000 : 30000); await removeSource("v1"); log("MULTI tela extra removida");
    } else if (kind === "multiview") {
      await watchLive(await firstLive()); set({ statsOpen: true });
      await sleep(6000); log("MULTI viewer telas:", allTiles(get().watch).length, allTiles(get().watch).map(t => t.label).join(" + "));
      const k = (slot: string) => `${get().watch!.lives[0].liveId}:${slot}`;
      await sleep(2500); await T.shot("view-ambas"); await sleep(1000);
      // divisórias: arrasta cada uma até 30% do seu grupo, depois duplo clique para igualar
      const seps = () => [...document.querySelectorAll("[data-separator]")] as HTMLElement[];
      log("SPLIT divisórias:", seps().length, "salvo:", JSON.stringify(S().splits || {}), sizes());
      for (const el of seps()) dragSep(el, 0.3);
      await sleep(1200); log("SPLIT depois de arrastar:", JSON.stringify(S().splits), sizes()); wiggle(); await sleep(300); await T.shot("view-divisoria");
      { const m = rectMid(seps()[0]); document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 1, pointerType: "mouse", isPrimary: true, clientX: m.x, clientY: m.y })); }
      await sleep(500); await T.shot("view-divisoria-mouse");
      seps()[0]?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, clientX: rectMid(seps()[0]).x, clientY: rectMid(seps()[0]).y }));
      await sleep(1200); log("SPLIT depois do duplo clique:", JSON.stringify(S().splits), sizes()); await sleep(800);
      await setTileOn(k("v1"), false); log("MULTI desliguei v1"); await sleep(2500); await T.shot("view-desligada"); await sleep(2000);
      await setTileOn(k("v1"), true); toggleSolo(k("v0")); log("MULTI liguei v1 e ampliei v0"); await sleep(2500); await T.shot("view-foco");
    } else if (kind === "soundspack") {
      // Pacote de sons opcional (TRANSMITADA_SOUNDS_PACK_URL = endereço de teste): baixa, importa e toca um
      const r = await T.soundsPack();
      log("PACOTE", JSON.stringify(r), "| volume dos sons:", Math.round((S().soundVol ?? 0.05) * 100) + "%");
      set({ settingsOpen: true }); await sleep(1500);
      document.querySelector("[data-slot='sounds-pack']")?.scrollIntoView({ block: "center" }); await sleep(500);
      await T.shot("sons-pacote");
    } else if (kind === "appmix") {
      // Mixer de quem assiste: o som de cada app de quem transmite chega numa faixa própria e tem volume próprio
      await watchLive(await firstLive());
      let e = get().watch?.lives[0];
      for (let i = 0; i < 30 && !e?.apps.length; i++) { await sleep(1000); e = get().watch?.lives[0]; }
      log("APPMIX apps:", e?.apps.map(a => `${a.exe}=${a.name} (${a.slot}${a.icon ? ", ícone" : ""})`).join(", ") || "nenhum", "| mixagem junto:", !!e?.audio);
      await sleep(4000);
      log("APPMIX chegando:", (await audioStats()).join(" | "));
      set({ statsOpen: false });
      wiggle(); await sleep(300);
      (document.querySelector("[data-slot='mixer-toggle']") as HTMLElement | null)?.click();
      await sleep(900);
      log("APPMIX canais no mixer:", document.querySelectorAll("[data-slot='mixer-strip']").length);
      await T.shot("mixer");
      e = get().watch!.lives[0];
      if (e.apps[0]) {
        setAppVolume(e.liveId, e.apps[0].slot, 0.3, true);
        if (e.apps[1]) toggleAppMute(e.liveId, e.apps[1].slot);
        await sleep(600);
        const els = [...document.querySelectorAll("[data-slot='person-audio']")] as HTMLAudioElement[];
        log("APPMIX volumes dos elementos:", els.map(a => a.volume.toFixed(2)).join(" "), "| salvo:", JSON.stringify(S().watchAppVol?.[e.nick] || {}));
        wiggle(); await sleep(300); await T.shot("mixer-ajustado");
      }
      set({ theater: true }); await sleep(1200); wiggle(); await sleep(300);
      if (!document.querySelector("[data-slot='mixer']")) (document.querySelector("[data-slot='mixer-toggle']") as HTMLElement | null)?.click();
      await sleep(800); await T.shot("mixer-teatro");
      log("APPMIX teatro: seta", !!document.querySelector("[data-slot='mixer-toggle']"), "mixer", !!document.querySelector("[data-slot='mixer']"));
      await sleep(5000);
      log("APPMIX chegando depois:", (await audioStats()).join(" | "));
      // quem transmite reinicia (fechar e abrir o "host" com o mesmo apelido): cada app volta com o volume e o mudo de antes
      const old = get().watch!.lives[0];
      const faixas = (l?: typeof old) => l?.apps.map(a => `${a.exe}=${a.muted ? "mudo" : Math.round(a.vol * 100) + "%"}`).join(" ") || "nenhuma";
      log("APPMIX antes de reiniciar:", faixas(old));
      let now = old;
      for (let i = 0; i < 90 && (now.liveId === old.liveId || now.apps.length < old.apps.length); i++) { await sleep(1000); now = get().watch?.lives[0] || now; }
      if (now.liveId === old.liveId) log("APPMIX reinício: não houve");
      else {
        await sleep(1500); now = get().watch!.lives[0];
        const els = [...document.querySelectorAll("[data-slot='person-audio']")] as HTMLAudioElement[];
        log("APPMIX depois de reiniciar:", faixas(now), "| elementos:", els.map(a => a.volume.toFixed(2)).join(" "));
        wiggle(); await sleep(300);
        if (!document.querySelector("[data-slot='mixer']")) (document.querySelector("[data-slot='mixer-toggle']") as HTMLElement | null)?.click();
        await sleep(800); await T.shot("mixer-reiniciou");
      }
    } else if (kind === "multilive") {
      // assiste duas pessoas ao mesmo tempo (rodar dois "host" antes), mexe no volume de uma e fecha a outra
      while (get().lives.length < 2) await sleep(500);
      const [a, b] = get().lives;
      await watchLive(a); await sleep(3000);
      await watchLive(b, true); set({ statsOpen: true }); await sleep(6000);
      const w = get().watch!;
      log("MULTILIVE assistindo:", w.lives.map(l => `${l.nick}(${l.tiles.length} telas, som ${l.audio ? "sim" : "não"})`).join(" + "), "| online:", JSON.stringify(get().users.map(u => [u.nick, (u as any).watchingAll])));
      wiggle(); await sleep(300); await T.shot("multilive-duas");
      setPersonVolume(w.lives[0].liveId, 0.3, true);
      (document.querySelector("[aria-label^='Transmissões abertas']") as HTMLElement)?.click(); await sleep(800); wiggle(); await T.shot("multilive-pessoas");
      const vols = [...document.querySelectorAll("audio")].map(x => x.volume.toFixed(2) + (x.srcObject ? "" : "(vazio)")).join(" ");
      log("MULTILIVE volumes dos elementos:", vols, "salvo:", JSON.stringify(S().personVol));
      // volume de cada pessoa na etiqueta da tela dela: mexe numa e confere que a outra não mudou
      (document.querySelector("[aria-label^='Transmissões abertas']") as HTMLElement)?.click(); await sleep(400);
      const pv = [...document.querySelectorAll("[data-slot='person-volume']")] as HTMLElement[];
      log("MULTILIVE volume nas telas:", pv.length, "controles:", pv.map(x => x.querySelector("[role='slider']")?.getAttribute("aria-label") || x.querySelector("[aria-label^='Volume de']")?.getAttribute("aria-label")).join(", "));
      const th = pv[pv.length - 1]?.querySelector("[role='slider']") as HTMLElement | null;
      const before = get().watch!.lives.map(l => l.vol.toFixed(2)).join("/");
      th?.focus(); for (let i = 0; i < 20; i++) th?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })); await sleep(400);
      log("MULTILIVE volumes antes:", before, "depois de mexer na última tela:", get().watch!.lives.map(l => `${l.nick}=${l.vol.toFixed(2)}`).join(" "));
      document.querySelectorAll<HTMLElement>("[data-hud]").forEach(x => (x.style.opacity = "1")); wiggle(); await sleep(300); await T.shot("multilive-volume-telas");
      const pvPos = () => [...document.querySelectorAll<HTMLElement>("[data-slot='person-volume']")].map(x => { const r = x.getBoundingClientRect(); return `${Math.round(r.right)},${Math.round(r.bottom)}`; }).join(" ");
      log("MULTILIVE volume nas telas, canto:", pvPos(), "barra:", [...document.querySelectorAll("[data-slot='media-player-controls']")].map(x => Math.round(x.getBoundingClientRect().top)).join(","));
      set({ theater: true }); await sleep(1200); th?.focus();
      document.querySelectorAll<HTMLElement>("[data-hud]").forEach(x => (x.style.opacity = "1")); wiggle(); await sleep(300); await T.shot("multilive-volume-teatro");
      log("MULTILIVE volume no teatro, canto:", pvPos()); set({ theater: false }); await sleep(800); th?.blur();
      document.querySelectorAll<HTMLElement>("[data-hud]").forEach(x => (x.style.opacity = ""));
      wiggle(); log("HUD multilive, mexeu no centro:", hud()); await sleep(1000); log("HUD multilive, centro 1 s parado:", hud());
      wiggle(0.25); log("HUD multilive, mexeu numa tela:", hud()); await sleep(1000); log("HUD multilive, 1 s parado:", hud()); await sleep(2800); log("HUD multilive, 3,8 s parado:", hud()); await T.shot("multilive-parado");
      // a outra pessoa para de transmitir com o volume da primeira em 0% (bug: ficava muda e sem controle na tela)
      const [first, other] = w.lives;
      const som = () => [...document.querySelectorAll<HTMLAudioElement>("[data-slot='person-audio']")].map(x => x.volume.toFixed(2)).join(" ");
      const canais = () => [...document.querySelectorAll("[data-slot='mixer-strip']")].map(x => x.getAttribute("title")).join(", ") || "nenhum";
      const controles = () => `mixer: ${canais()} | volume nas telas: ${document.querySelectorAll("[data-slot='person-volume']").length}`;
      setPersonVolume(first.liveId, 0, true);
      wiggle(); await sleep(300); (document.querySelector("[data-slot='mixer-toggle']") as HTMLElement | null)?.click(); await sleep(800);
      log("MULTILIVE", first.nick, "em 0%: som", som(), "|", controles()); await T.shot("multilive-mixer");
      conn.emit("liveEnded", { liveId: other.liveId, reason: "encerrado" }); await sleep(1500);   // o mesmo aviso que o servidor manda
      wiggle(); await sleep(300);
      log("MULTILIVE depois que", other.nick, "parou:", get().watch!.lives.map(l => l.nick).join(", "), "| som", som(), "|", controles()); await T.shot("multilive-parou");
      // a outra volta: o volume baixo da primeira vale de novo, com o controle à vista
      const back = get().lives.find(l => l.nick === other.nick);
      if (back) { await watchLive(back, true); await sleep(5000); wiggle(); await sleep(300); log("MULTILIVE", other.nick, "voltou: som", som(), "|", controles()); await T.shot("multilive-voltou"); }
      (document.querySelector("[data-slot='mixer-toggle']") as HTMLElement | null)?.click(); await sleep(300);
      setPersonVolume(first.liveId, 0.3, true);
      closeLive(get().watch!.lives.find(l => l.nick === other.nick)?.liveId || other.liveId); await sleep(2500);
      log("MULTILIVE depois de fechar uma:", get().watch!.lives.map(l => l.nick).join(", "), "| som", som(), "| online:", JSON.stringify(get().users.map(u => [u.nick, (u as any).watchingAll])));
      await T.shot("multilive-uma");
    } else if (kind === "picker") {
      openPicker(); await sleep(2500); await T.shot("picker");
    } else if (kind === "livepicker") {
      const { screens: sc } = await screens();
      await startLive(sc[0]); await sleep(2500); openPicker(); await sleep(2500); await T.shot("livepicker");
    } else if (kind === "mixer") {
      // Filtro do mixer: desmarca o primeiro app, liga "Esconder os desativados" e confere quantos cartões sobram
      const { screens: sc } = await screens();
      await startLive(sc[0]); await sleep(4000);
      const cards = () => document.querySelectorAll("[data-meter]").length;
      const btn = () => document.querySelector<HTMLElement>("[aria-label='Esconder os desativados'], [aria-label^='Mostrar os desativados']");
      if (S().mixerHideOff) { btn()?.click(); await sleep(500); }
      const first = document.querySelector<HTMLElement>("[data-meter]")?.parentElement?.parentElement?.querySelector<HTMLElement>("[role='checkbox']");
      if (first?.getAttribute("aria-checked") === "true") { first.click(); await sleep(500); }
      const antes = cards(); await T.shot("mixer-todos");
      btn()?.click(); await sleep(800);
      log("MIXER cartões:", antes, "→ com filtro:", cards(), "| botão:", btn()?.getAttribute("aria-label"));
      await T.shot("mixer-filtro");
      btn()?.click(); await sleep(800);
      log("MIXER sem filtro de novo:", cards());
    } else if (kind === "kick") {
      // Dono da sala (conectado pelo próprio PC, servidor com OWNER_LOCAL): espera alguém que não é dono e tira
      while (!get().users.some(u => !u.owner)) await sleep(500);
      await sleep(1500);
      const btn = document.querySelector<HTMLElement>('[aria-label^="Tirar "]');
      log("KICK botão:", btn?.getAttribute("aria-label") || "não achei");
      if (btn) btn.style.opacity = "1";   // o botão só aparece com o mouse em cima: mostra para o print
      await T.shot("kick-lista");
      const alvo = get().users.find(u => !u.owner)!;
      log("KICK dono:", amOwner(), "| tirando", alvo.nick);
      log("KICK resultado:", await kickUser(alvo, false));
      await sleep(2500);
      log("KICK online depois:", get().users.map(u => u.nick + (u.owner ? "(dono)" : "")).join(", "));
      await sleep(8000);
      log("KICK online 10 s depois:", get().users.map(u => u.nick).join(", "));
    } else if (kind === "kicktry") {
      // Quem não é dono: tenta tirar o dono (precisa falhar), depois espera ser tirado
      while (!get().users.some(u => u.owner)) await sleep(500);
      const dono = get().users.find(u => u.owner)!;
      log("KICKTRY sou dono:", amOwner());
      try { await conn.req("kick", { id: dono.id }); log("KICKTRY ERRO: conseguiu tirar o dono"); } catch (e: any) { log("KICKTRY recusado:", e.message); }
      while (get().screen === "app") await sleep(300);
      log("KICKTRY saiu da sala:", get().loginError);
      await sleep(1000); await T.shot("kick-tirado");
      try { await doLogin(get().appInfo.autotestServer, get().appInfo.autotestPassword, "kicktry-volta", false); } catch {}
      log("KICKTRY tentou voltar:", get().screen, "|", get().loginError);
    } else if (kind === "loginsettings") {
      // Configurações abertas na tela inicial (sem entrar numa sala): sem a seção da transmissão
      await sleep(1500); await T.shot("login");
      set({ settingsOpen: true }); await sleep(1200); await T.shot("login-settings");
      const titles = [...document.querySelectorAll("section")].map(s => s.textContent?.trim().slice(0, 20));
      log("LOGINSETTINGS seções:", titles.join(" | "));
    } else if (kind === "autostart") {
      // Clica no "Abrir junto com o Windows" (liga se estiver desligado e vice-versa); usar com --profile de teste
      log("AUTOSTART antes:", JSON.stringify(await T.autostartGet()), "janela visível:", document.visibilityState);
      set({ settingsOpen: true }); await sleep(1500);
      const row = [...document.querySelectorAll("section")].find(s => s.textContent?.trim().startsWith("Janela"));
      row?.scrollIntoView({ block: "center" }); await sleep(600);
      const sw = [...(row?.querySelectorAll("[role='switch']") || [])][1] as HTMLElement | undefined;
      sw?.click(); await sleep(1200);
      log("AUTOSTART depois:", JSON.stringify(await T.autostartGet()), "interruptor:", sw?.getAttribute("aria-checked"));
      await T.shot("autostart");
    } else if (kind === "settings") {
      set({ settingsOpen: true }); await sleep(1500); await T.shot("settings");
      [...document.querySelectorAll("section")].find(s => s.textContent?.trim().startsWith("Sons de aviso"))?.scrollIntoView({ block: "center" });
      await sleep(600); await T.shot("settings-sons");
      [...document.querySelectorAll("section")].find(s => s.textContent?.trim().startsWith("Atualizações"))?.scrollIntoView({ block: "center" });
      await sleep(600); await T.shot("settings-update");
    } else if (kind === "soundszip") {
      // Exportar e importar sons (.zip em TRANSMITADA_SOUNDS_ZIP no lugar da janela de arquivo): clica nos botões
      set({ settingsOpen: true }); await sleep(1500);
      const sec = [...document.querySelectorAll("section")].find(s => s.textContent?.trim().startsWith("Sons de aviso"));
      sec?.scrollIntoView({ block: "center" });
      const btn = (t: string) => [...(sec?.querySelectorAll("button") || [])].find(b => b.textContent?.includes(t)) as HTMLButtonElement | undefined;
      const msg = () => sec?.querySelector("p.break-all")?.textContent || "(sem mensagem)";
      btn("Exportar .zip")?.click(); await sleep(1500); log("SONS exportar:", msg());
      btn("Importar .zip")?.click(); await sleep(1500); log("SONS importar:", msg());
      await T.shot("sons-zip");
      for (const x of ["entrou", "saiu", "alguem-transmitindo"] as const) { await playSound(x, true); await sleep(300); }
    } else if (kind === "themeedit") {
      set({ themeEditorOpen: true }); await sleep(1500); await T.shot("themeedit");
      (document.querySelectorAll("[data-slot='color-picker-trigger']")[8] as HTMLElement)?.click();
      await sleep(1200); await T.shot("colorpicker");
      log("SETTINGS tema:", S().theme, S().custom?.name, S().custom?.go);
    } else if (kind === "home") {
      await sleep(2500); await T.shot("home");
    } else if (kind === "update") {
      // Atualização sem baixar sozinha (TRANSMITADA_UPDATE_URL): aparece "disponível", nada baixa até clicar em
      // "Baixar"; o "Baixar" procura de novo e baixa a mais recente (o feed de teste pode trocar de versão)
      for (let i = 0; i < 60 && get().update.state !== "available"; i++) await sleep(500);
      log("UPDATE aviso:", get().update.state, get().update.version);
      await sleep(4000); await T.shot("update-available");
      log("UPDATE depois de 4s sem clicar:", get().update.state, get().update.version);
      // o aviso some sozinho em 12 s, mas dá para fechar antes pelo X
      const upToast = () => [...document.querySelectorAll("[data-sonner-toast]")].find(t => t.textContent?.includes("disponível"));
      log("UPDATE aviso antes do X:", upToast() ? "na tela" : "sumiu", "| tem X:", !!upToast()?.querySelector("[data-close-button]"));
      (upToast()?.querySelector("[data-close-button]") as HTMLElement | null)?.click(); await sleep(800);
      log("UPDATE aviso depois do X:", upToast() ? "na tela" : "fechado");
      // som só na busca feita pela pessoa: "Procurar agora" (o aviso automático acima não toca)
      { const { checkUpdate } = await import("./session"); await checkUpdate(); log("UPDATE procurou de novo:", get().update.state); }
      const btn = [...document.querySelectorAll("button")].find(b => b.textContent?.trim() === "Baixar") as HTMLElement | undefined;
      log("UPDATE botão Baixar:", !!btn); btn?.click();
      for (let i = 0; i < 60 && get().update.state !== "ready"; i++) await sleep(500);
      log("UPDATE baixada:", get().update.state, get().update.version);
      await sleep(800); await T.shot("update-ready");
    } else if (kind === "hostpass") {
      // Trocar a senha do servidor hospedado (rodar um "viewer" com a senha antiga junto: ele precisa cair)
      await sleep(6000);
      const old = get().host?.password;
      log("HOSTPASS antes:", get().host?.port, "usuários", get().users.length);
      (document.querySelector("[title='Mudar a senha do servidor']") as HTMLElement | null)?.click();
      await sleep(900); await T.shot("hostpass-popover");
      const ok = await changeHostPassword("senha-nova-" + Math.random().toString(36).slice(2, 6));
      log("HOSTPASS trocou:", ok, "senha mudou:", get().host?.password !== old, "conectado:", get().connected, "porta", get().host?.port);
      await sleep(8000);
      log("HOSTPASS depois:", "usuários", get().users.length, JSON.stringify(get().users.map((u: any) => u.nick || u)));
      await T.shot("hostpass-after");
    } else if (kind === "rooms") {
      // Seletor de salas + novidades. Começa na tela inicial (sem entrar). Salas: TRANSMITADA_SERVER (ativa),
      // a mesma porta + 100 (ativa, rodar um 2º servidor) e + 200 (desligada). Depois testa a troca de sala.
      const [host, port] = String(get().appInfo.autotestServer).split(":"), pass = get().appInfo.autotestPassword;
      const mk = (p: number) => ({ server: `${host}:${p}`, password: pass, last: Date.now() });
      log("ROOMS salvas antes (perfil com settings.server da versão antiga):", JSON.stringify(savedRooms().map(r => r.server)));
      await saveSettings({ nick: "salas-" + Math.random().toString(36).slice(2, 5), rooms: [mk(+port), mk(+port + 100), mk(+port + 200), { ...mk(+port + 100), server: `localhost:${+port + 100}`, password: "errada" }] });
      set({ screen: "loading" }); await sleep(50); set({ screen: "login" });
      await sleep(5500);
      log("ROOMS tela inicial:", get().rooms.map(r => `${r.server}=${r.status}${r.users ? `(${r.users.length} online)` : ""}${r.needPass ? "(senha)" : ""}`).join(" "));
      await T.shot("rooms-login");
      log("NOTES atual:", JSON.stringify(get().currentNotes));
      openNotes("current"); await sleep(900); await T.shot("notes-current"); openNotes(null);
      log("NOTES vistas:", S().notesSeen);
      await doLogin(get().rooms[0].server, pass, S().nick, true);
      await sleep(3000);
      (document.querySelector("[aria-label='Trocar de sala']") as HTMLElement | null)?.click();
      await sleep(2500); await T.shot("rooms-switcher");
      log("ROOMS no app:", document.querySelectorAll("[data-slot='popover-content'] [role='button']").length, "outra(s) sala(s) ativa(s);",
        "sala atual no topo:", document.querySelector("[data-slot='popover-content']")?.textContent?.includes("conectado"));
      const other = get().rooms.find(r => r.status === "on" && r.server.endsWith(":" + (+port + 100)) && !r.needPass);
      if (other) { await switchRoom(other); await sleep(2500); log("ROOMS trocou para", conn.url, "conectado:", get().connected); }
      // novidades de uma atualização baixada (TRANSMITADA_UPDATE_URL com um latest.yml de teste)
      for (let i = 0; i < 40 && !get().update.notes?.length; i++) await sleep(500);
      log("NOTES atualização:", get().update.state, get().update.version, JSON.stringify(get().update.notes));
      openNotes("update"); await sleep(900); await T.shot("notes-update");
    }
  } catch (e: any) { log("ERRO autotest", kind, e.message); }
}

// arrasta uma divisória (eventos de ponteiro sintéticos) até a fração `frac` do grupo dela
const rectMid = (el: HTMLElement) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
const sizes = () => ([...document.querySelectorAll("[data-panel]")] as HTMLElement[]).map(p => `${p.id}=${p.offsetWidth}x${p.offsetHeight}`).join(" ");
function dragSep(el: HTMLElement, frac: number) {
  const g = el.parentElement!.getBoundingClientRect(), m = rectMid(el);
  const vertLine = el.getAttribute("aria-orientation") === "vertical";   // divisória em pé: arrasta na horizontal
  const to = vertLine ? { x: g.left + g.width * frac, y: m.y } : { x: m.x, y: g.top + g.height * frac };
  const ev = (type: string, p: { x: number; y: number }, buttons: number) =>
    el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0, buttons, clientX: p.x, clientY: p.y }));
  ev("pointerdown", m, 1);
  for (let i = 1; i <= 8; i++) ev("pointermove", { x: m.x + (to.x - m.x) * i / 8, y: m.y + (to.y - m.y) * i / 8 }, 1);
  ev("pointerup", to, 0);
}

// controles visíveis? e o cursor em cima do vídeo
function hud() {
  const p = document.querySelector("[data-slot='media-player']") as HTMLElement | null;
  const v = p?.querySelector("video") as HTMLElement | null;
  const bars = [...document.querySelectorAll("[data-slot='media-player-controls']")].map(b => getComputedStyle(b).opacity).join("/");
  return `${p?.hasAttribute("data-controls-visible") ? "visível" : "escondido"} (opacidade ${bars}, cursor ${v ? getComputedStyle(v).cursor : "?"})`;
}

// "mexe o mouse" em cima do player para a barra de controles (que se esconde sozinha) aparecer no print
function wiggle(fx = 0.5) {
  const el = document.querySelector("[data-slot='media-player']") as HTMLElement; if (!el) return;
  const r = el.getBoundingClientRect();
  for (const dx of [0, 6, 12]) el.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: r.left + r.width * fx + dx, clientY: r.top + r.height / 2 }));
  el.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: r.left + r.width * fx, clientY: r.top + r.height / 2 }));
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
