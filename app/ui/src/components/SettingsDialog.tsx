import * as React from "react";
import { Keyboard, Palette, ArrowCircleUp, AppWindow, PencilSimple, Eraser, CircleNotch, CheckCircle, UserCircle, Cursor, ImageSquare, Trash, SpeakerHigh, Play, FolderOpen, GithubLogo, DownloadSimple, Export, CloudArrowDown } from "@phosphor-icons/react";
import { useApp, set } from "@/core/store";
import { saveSettings, S, editTheme, selectTheme } from "@/core/settings";
import { applyShortcutSetting, checkUpdate, installUpdate, downloadUpdate } from "@/core/session";
import { THEMES, DEFAULT_THEME, ACCENTS, CORNERS, currentTheme, applyAppearance } from "@/core/theme";
import { T } from "@/core/util";
import { chooseAvatar, setAvatar } from "@/core/avatar";
import { SOUNDS, playSound, soundVolume } from "@/core/sounds";
import { Avatar } from "./bits";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ColorSwatch } from "@/components/ui/color-swatch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

export function Section({ icon: I, title, children }: { icon: any; title: string; children: React.ReactNode }) {
  return (
    <section className="chamfer flex flex-col gap-3 rounded-xl border bg-card/60 p-4">
      <div className="flex items-center gap-2 font-semibold"><I size={18} className="text-primary" /> {title}</div>
      {children}
    </section>
  );
}
export function Row({ label, children }: { label: React.ReactNode; children: React.ReactNode }) {
  return <div className="flex items-center gap-3"><span className="flex-1 text-sm text-muted-foreground">{label}</span>{children}</div>;
}

export function SettingsDialog() {
  const open = useApp(s => s.settingsOpen);
  const inRoom = useApp(s => s.screen === "app");   // fora de uma sala, as opções da transmissão ficam escondidas
  return (
    <Dialog open={open} onOpenChange={(o) => set({ settingsOpen: o })}>
      <DialogContent className="chamfer glass flex max-h-[90vh] w-[min(600px,94vw)] max-w-none flex-col gap-4 sm:max-w-none">
        <DialogHeader>
          <DialogTitle>Configurações</DialogTitle>
          <DialogDescription>Preferências deste computador.</DialogDescription>
        </DialogHeader>
        <div className="-mr-2 flex min-h-0 flex-col gap-4 overflow-y-auto pr-2">
          <ProfileSection />
          <WindowSection />
          {inRoom && <StreamSection />}
          <SoundSection />
          <ShortcutSection />
          <AppearanceSection />
          <UpdateSection />
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---------- janela / bandeja ----------
// ---------- ícone do usuário ----------
function ProfileSection() {
  const nick = useApp(s => s.nick || s.settings.nick || "?"), avatar = useApp(s => s.settings.avatar);
  return (
    <Section icon={UserCircle} title="Seu ícone">
      <div className="flex items-center gap-4">
        <Avatar nick={nick} size={56} />
        <div className="flex flex-1 flex-col gap-2">
          <p className="text-xs text-muted-foreground">Aparece para todo o grupo no lugar da letra. A imagem é cortada em quadrado pelo centro.</p>
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" className="chamfer-sm" onClick={chooseAvatar}><ImageSquare /> Escolher imagem</Button>
            {avatar && <Button size="sm" variant="ghost" className="chamfer-sm" onClick={() => setAvatar(null)}><Trash /> Remover</Button>}
          </div>
        </div>
      </div>
    </Section>
  );
}

// ---------- transmissão ----------
function StreamSection() {
  const s = useApp(st => st.settings);
  return (
    <Section icon={Cursor} title="Cursor na transmissão">
      <Row label="Esconder a seta quando um jogo esconde o cursor"><Switch checked={s.hideGameCursor !== false} onCheckedChange={v => saveSettings({ hideGameCursor: v })} /></Row>
      <p className="text-xs text-muted-foreground">Sem isso, quem assiste vê uma seta parada no meio da tela do jogo. Quando o jogo some com o cursor, a seta do Windows fica transparente e a tela é recapturada (quem assiste vê um tranquinho rápido). A seta volta assim que o cursor aparece de novo.</p>
    </Section>
  );
}

// ---------- sons de aviso ----------
function SoundSection() {
  const s = useApp(st => st.settings);
  const on = s.sounds !== false, vol = soundVolume();
  const [msg, setMsg] = React.useState<{ t: string; err?: boolean } | null>(null);
  const [packBusy, setPackBusy] = React.useState(false);
  return (
    <Section icon={SpeakerHigh} title="Sons de aviso">
      <Row label={"Tocar um som quando alguém começar a transmitir, quando você entrar ou sair do ar e quando “Procurar agora” achar versão nova"}><Switch checked={on} onCheckedChange={v => saveSettings({ sounds: v })} /></Row>
      <Row label="Também quando alguém entrar ou sair da sala"><Switch disabled={!on} checked={s.soundsPresence !== false} onCheckedChange={v => saveSettings({ soundsPresence: v })} /></Row>
      <Row label={`Volume: ${Math.round(vol * 100)}%`}>
        <Slider className="w-[180px]" disabled={!on} min={0} max={1} step={0.01} value={[vol]} onValueChange={v => saveSettings({ soundVol: v[0] })} />
      </Row>
      <div className="flex flex-wrap gap-1.5">
        {SOUNDS.map(x => <Button key={x.id} size="sm" variant="ghost" className="chamfer-sm h-7 px-2 text-xs" onClick={() => playSound(x.id, true)}><Play weight="fill" /> {x.label}</Button>)}
      </div>
      <p className="text-xs text-muted-foreground">Para usar os seus, coloque arquivos com os mesmos nomes na pasta de sons próprios (lá tem um LEIA-ME com a lista). Para passar para os amigos, use <b>Exportar</b>: sai um .zip que eles abrem no <b>Importar</b> do app deles (troca só os sons que estiverem no .zip).</p>
      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" variant="secondary" className="chamfer-sm" onClick={async () => { const r = await T.soundsFolder(); setMsg(r?.ok ? null : { err: true, t: "Não consegui abrir a pasta: " + (r?.error || "erro") }); }}><FolderOpen /> Abrir pasta</Button>
        <Button size="sm" variant="secondary" className="chamfer-sm" onClick={async () => {
          const r = await T.soundsImport(); if (r?.canceled) return;
          setMsg(r?.ok ? { t: `${r.count === 1 ? "1 som importado" : `${r.count} sons importados`}. Já estão valendo.` } : { err: true, t: r?.error || "Não consegui importar" });
        }}><DownloadSimple /> Importar .zip</Button>
        <Button size="sm" variant="secondary" className="chamfer-sm" onClick={async () => {
          const r = await T.soundsExport(); if (r?.canceled) return;
          setMsg(r?.ok ? { t: `${r.count === 1 ? "1 som exportado" : `${r.count} sons exportados`} em ${r.file}` } : { err: true, t: r?.error || "Não consegui exportar" });
        }}><Export /> Exportar .zip</Button>
      </div>
      <Row label="Pacote de sons opcional (do criador do app), baixado do GitHub. Troca os sons atuais pelos do pacote.">
        <Button size="sm" variant="secondary" className="chamfer-sm" data-slot="sounds-pack" disabled={packBusy} onClick={async () => {
          setPackBusy(true); setMsg({ t: "Baixando o pacote de sons…" });
          const r = await T.soundsPack().catch((e: any) => ({ ok: false, error: e.message }));
          setPackBusy(false);
          setMsg(r?.ok ? { t: `Pacote instalado: ${r.count === 1 ? "1 som trocado" : `${r.count} sons trocados`}. Para voltar aos sons padrão, apague os arquivos na pasta de sons.` } : { err: true, t: r?.error || "Não consegui baixar o pacote" });
        }}>{packBusy ? <CircleNotch className="animate-spin" /> : <CloudArrowDown />} Baixar pacote</Button>
      </Row>
      {msg && <p className={cn("text-xs break-all", msg.err ? "text-destructive" : "text-muted-foreground")}>{msg.t}</p>}
    </Section>
  );
}

function WindowSection() {
  const s = useApp(st => st.settings);
  // Estado real da entrada de inicialização do Windows (pode ter sido desligada pelo Gerenciador de Tarefas)
  const [auto, setAuto] = React.useState<{ on: boolean; blocked: boolean } | null>(null);
  React.useEffect(() => { T.autostartGet?.().then(setAuto).catch(() => {}); }, []);
  const toggleAuto = async (v: boolean) => { setAuto(a => ({ on: v, blocked: !!a?.blocked && v })); setAuto(await T.autostartSet(v)); };
  const tray = s.closeToTray !== false;
  return (
    <Section icon={AppWindow} title="Janela">
      <Row label="Ao fechar a janela, continuar aberto na bandeja do Windows"><Switch checked={tray} onCheckedChange={v => saveSettings({ closeToTray: v })} /></Row>
      <p className="text-xs text-muted-foreground">A transmissão, o servidor e o player continuam funcionando. Para abrir de novo, clique no ícone perto do relógio; para fechar de vez, clique com o botão direito nele e escolha Sair.</p>
      <Row label="Abrir junto com o Windows"><Switch disabled={!auto} checked={!!auto?.on} onCheckedChange={toggleAuto} /></Row>
      <p className="text-xs text-muted-foreground">
        {tray ? "Abre escondido na bandeja" : "Abre a janela"}{s.autoLogin ? (s.hostEnabled ? " e já liga o seu servidor." : " e já entra na última sala.") : ". Para entrar sozinho na sala, marque “Lembrar” ao entrar."}
      </p>
      {auto?.blocked && <p className="text-xs text-destructive">Está desativado no Gerenciador de Tarefas (Aplicativos de inicialização). Desligue e ligue aqui para ativar de novo.</p>}
    </Section>
  );
}

// ---------- atalho global ----------
const KEYNAMES: Record<string, string> = { Space: "Space", Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown", Insert: "Insert", Delete: "Delete",
  Pause: "Pause", ScrollLock: "Scrolllock", PrintScreen: "PrintScreen", Backquote: "`", Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]",
  Semicolon: ";", Quote: "'", Comma: ",", Period: ".", Slash: "/", Backslash: "\\", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right",
  NumpadAdd: "numadd", NumpadSubtract: "numsub", NumpadMultiply: "nummult", NumpadDivide: "numdiv", NumpadDecimal: "numdec" };
function accelFromEvent(e: React.KeyboardEvent) {
  const mods: string[] = [];
  if (e.ctrlKey) mods.push("Ctrl"); if (e.altKey) mods.push("Alt"); if (e.shiftKey) mods.push("Shift"); if (e.metaKey) mods.push("Super");
  const c = e.code; let k: string | null = null;
  if (/^Key[A-Z]$/.test(c)) k = c.slice(3);
  else if (/^Digit\d$/.test(c)) k = c.slice(5);
  else if (/^F\d{1,2}$/.test(c)) k = c;
  else if (/^Numpad\d$/.test(c)) k = "num" + c.slice(6);
  else k = KEYNAMES[c] || null;
  if (!k) return { partial: mods };
  const solo = /^F\d+$/.test(k) || ["Pause", "Scrolllock", "Insert", "PrintScreen"].includes(k);
  if (!mods.length && !solo) return { error: "Use Ctrl, Alt ou Shift junto com a tecla (ou uma tecla F1–F24 sozinha)." };
  return { accel: [...mods, k].join("+") };
}
const Keys = ({ accel }: { accel: string }) => <KbdGroup>{accel.split("+").map((k, i) => <React.Fragment key={i}>{i > 0 && <span className="text-muted-foreground">+</span>}<Kbd>{k}</Kbd></React.Fragment>)}</KbdGroup>;

function ShortcutSection() {
  const s = useApp(st => st.settings);
  const [rec, setRec] = React.useState(false), [partial, setPartial] = React.useState<string[]>([]);
  const [msg, setMsg] = React.useState<{ ok?: boolean; text: string } | null>(null);
  const check = async () => {
    const r = await applyShortcutSetting(true);
    setMsg(!r.on ? { text: S().shortcut ? "Atalho desligado." : "Nenhuma tecla escolhida." }
      : r.ok ? { ok: true, text: `Ativo: aperte ${S().shortcut} para começar ou encerrar a transmissão.` } : { ok: false, text: "Outro programa já usa essa combinação. Escolha outra." });
  };
  React.useEffect(() => { check(); }, []);
  return (
    <Section icon={Keyboard} title="Atalho global">
      <p className="text-xs text-muted-foreground">Funciona de qualquer lugar, até com um jogo em tela cheia. Se você não está ao vivo, começa uma transmissão nova (com a última tela que você usou e suas configurações); se já está ao vivo, encerra.</p>
      <Row label="Ativar atalho global"><Switch checked={!!s.shortcutOn} onCheckedChange={async v => { await saveSettings({ shortcutOn: v }); if (v && !S().shortcut) setRec(true); check(); }} /></Row>
      <div className="flex items-center gap-2">
        <button type="button" onFocus={() => { setRec(true); setPartial([]); T.setShortcut(null); }} onBlur={() => { setRec(false); check(); }}
          onKeyDown={async (e) => {
            e.preventDefault(); e.stopPropagation();
            if (e.key === "Escape") return (e.target as HTMLElement).blur();
            const r = accelFromEvent(e);
            if (r.partial) return setPartial(r.partial);
            if (r.error) return setMsg({ ok: false, text: r.error });
            await saveSettings({ shortcut: r.accel, shortcutOn: true });
            (e.target as HTMLElement).blur();
          }}
          className={cn("chamfer-sm flex h-11 flex-1 items-center justify-center rounded-lg border bg-background/60 px-3 outline-none", rec && "border-warning ring-2 ring-warning/30")}>
          {rec ? (partial.length ? <Keys accel={partial.join("+") + "+…"} /> : <span className="text-sm text-muted-foreground">Aperte a combinação… (Esc cancela)</span>)
            : s.shortcut ? <Keys accel={s.shortcut} /> : <span className="text-sm text-muted-foreground">Clique aqui e aperte as teclas</span>}
        </button>
        <Button variant="ghost" size="sm" onClick={async () => { await saveSettings({ shortcut: "", shortcutOn: false }); check(); }}><Eraser /> Limpar</Button>
      </div>
      {msg && <p className={cn("text-xs", msg.ok === true ? "text-success" : msg.ok === false ? "text-destructive" : "text-muted-foreground")}>{msg.text}</p>}
      <Row label="Mostrar aviso do Windows ao usar o atalho"><Switch checked={s.shortcutNotify !== false} onCheckedChange={v => saveSettings({ shortcutNotify: v })} /></Row>
    </Section>
  );
}

// ---------- aparência ----------
export const setLook = editTheme;
function AppearanceSection() {
  const s = useApp(st => st.settings);
  const t = currentTheme(s);
  const all: [string, any][] = [...Object.entries(THEMES), ...(s.custom ? [["custom", { ...THEMES[DEFAULT_THEME], ...s.custom, name: s.custom.name || "Personalizado" }] as [string, any]] : [])];
  return (
    <Section icon={Palette} title="Aparência">
      <div className="grid grid-cols-4 gap-2">
        {all.map(([id, th]) => (
          <button key={id} onClick={() => selectTheme(id)}
            className={cn("chamfer-sm relative h-16 overflow-hidden rounded-lg border-2 text-xs font-semibold", (s.theme || DEFAULT_THEME) === id ? "border-primary" : "border-transparent")}
            style={{ background: th.bg, color: th.text }}>
            <span className="absolute inset-x-1.5 top-1.5 h-3.5 rounded-sm" style={{ background: th.panel }} />
            <span className="absolute top-1.5 left-1.5 h-3.5 w-6 rounded-sm" style={{ background: th.go }} />
            <span className="absolute inset-x-1 bottom-1.5 truncate">{th.name}</span>
          </button>
        ))}
      </div>
      <Row label="Cor de destaque">
        <div className="flex gap-1.5">{ACCENTS.map(c => (
          <button key={c} onClick={() => setLook({ go: c })} className={cn("rounded-full ring-offset-2 ring-offset-card", t.go === c && "ring-2 ring-foreground")}>
            <ColorSwatch color={c} className="size-6 rounded-full" />
          </button>
        ))}</div>
      </Row>
      <Row label="Cantos">
        <ToggleGroup type="single" variant="outline" size="sm" value={t.corners} onValueChange={v => v && setLook({ corners: v })}>
          {CORNERS.map(c => <ToggleGroupItem key={c.id} value={c.id} className="px-3">{c.label}</ToggleGroupItem>)}
        </ToggleGroup>
      </Row>
      <Row label={`Intensidade dos cantos: ${Math.round(t.radius * 100)}%`}>
        <Slider className="w-[180px]" min={0} max={2.5} step={0.1} value={[t.radius]} onValueChange={v => setLook({ radius: v[0] })} />
      </Row>
      <Row label="Densidade">
        <Select value={s.density || "normal"} onValueChange={v => { saveSettings({ density: v }); setTimeout(() => applyAppearance(), 0); }}>
          <SelectTrigger className="w-[150px]"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="normal">Normal</SelectItem><SelectItem value="compact">Compacta</SelectItem></SelectContent>
        </Select>
      </Row>
      <Row label="Barra lateral">
        <Select value={s.side || "left"} onValueChange={v => saveSettings({ side: v })}>
          <SelectTrigger className="w-[150px]"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="left">À esquerda</SelectItem><SelectItem value="right">À direita</SelectItem></SelectContent>
        </Select>
      </Row>
      <Row label="Abrir transmissões direto no modo teatro"><Switch checked={!!s.theaterAuto} onCheckedChange={v => saveSettings({ theaterAuto: v })} /></Row>
      <Row label="Mostrar estatísticas no player por padrão"><Switch checked={!!s.statsAuto} onCheckedChange={v => saveSettings({ statsAuto: v })} /></Row>
      <Button variant="secondary" className="chamfer-sm self-start" onClick={() => set({ settingsOpen: false, themeEditorOpen: true })}><PencilSimple /> Editar tema: todas as cores, fundo, fonte…</Button>
    </Section>
  );
}

// ---------- atualizações ----------
const REPO_URL = "https://github.com/WilzoZiza/transmitada";
function UpdateSection() {
  const u = useApp(s => s.update), v = useApp(s => s.appInfo.version);
  const msg: Record<string, string> = {
    dev: "Atualização automática desligada nesta versão de teste.", checking: "Procurando atualização…",
    uptodate: `Você está na versão mais nova (${v}).`, downloading: `Baixando a versão ${u.version || ""}… ${u.percent || 0}%`,
    available: `Versão ${u.version} disponível.`, ready: `Versão ${u.version} baixada: reinicie para atualizar.`, error: `Não consegui verificar agora (${u.error || "erro"}).`, idle: `Versão ${v}.`, installing: "Instalando…",
  };
  return (
    <Section icon={ArrowCircleUp} title="Atualizações">
      <div className="flex items-center gap-2 text-sm">
        {u.state === "uptodate" ? <CheckCircle className="text-success" weight="fill" /> : u.state === "checking" || u.state === "downloading" ? <CircleNotch className="animate-spin" /> : null}
        <span className="flex-1">{msg[u.state] || ""}</span>
        {u.state === "ready" ? <Button size="sm" onClick={installUpdate}>Reiniciar e atualizar</Button>
          : u.state === "available" ? <Button size="sm" onClick={downloadUpdate}>Baixar a {u.version}</Button>
          : <Button size="sm" variant="secondary" disabled={u.state === "checking" || u.state === "downloading" || u.state === "installing"} onClick={checkUpdate}>Procurar agora</Button>}
      </div>
      <div className="flex items-center gap-3">
        <p className="flex-1 text-xs text-muted-foreground">Página do Rustmit no GitHub: o instalador mais novo, todas as versões e as novidades. Se a atualização der problema, baixe por lá.</p>
        <Button size="sm" variant="secondary" className="chamfer-sm" onClick={() => window.open(REPO_URL)}><GithubLogo /> Abrir no GitHub</Button>
      </div>
    </Section>
  );
}
