import * as React from "react";
import { SignIn, HardDrives, CircleNotch, Lock, User, Globe, GearSix } from "@phosphor-icons/react";
import { useApp, set } from "@/core/store";
import { doLogin, doHost } from "@/core/session";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Separator } from "@/components/ui/separator";
import { VersionNotes } from "./Notes";
import { LoginRooms } from "./Rooms";
import { IconBtn } from "./bits";
import type { RoomStatus } from "@/core/store";

export function Login() {
  const settings = useApp(s => s.settings), appInfo = useApp(s => s.appInfo);
  const busy = useApp(s => s.loginBusy), error = useApp(s => s.loginError);
  const [server, setServer] = React.useState(settings.server || appInfo.autotestServer || "");
  const [pass, setPass] = React.useState(settings.password || appInfo.autotestPassword || "");
  const [nick, setNick] = React.useState(settings.nick || "");
  const [remember, setRemember] = React.useState(true);
  const nickRef = React.useRef<HTMLInputElement>(null), passRef = React.useRef<HTMLInputElement>(null);

  // Sala escolhida na lista: com senha salva e apelido, entra direto; senão preenche e pede o que falta
  const pickRoom = (r: RoomStatus) => {
    setServer(r.server);
    if (!r.password || r.needPass) { setPass(""); passRef.current?.focus(); return; }
    setPass(r.password);
    if (!nick.trim()) { nickRef.current?.focus(); useApp.setState({ loginError: "Escolha um apelido para entrar." }); return; }
    doLogin(r.server, r.password, nick, remember);
  };

  // Colar um convite no campo "Servidor" preenche servidor e senha
  const onPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const t = e.clipboardData.getData("text");
    const s = t.match(/Servidor:\s*(\S+)/i), p = t.match(/Senha:\s*(\S+)/i);
    if (s) { e.preventDefault(); setServer(s[1]); if (p) setPass(p[1]); nickRef.current?.focus(); }
  };

  return (
    <div className="app-bg grid h-full place-items-center p-6">
      <form onSubmit={(e) => { e.preventDefault(); doLogin(server, pass, nick, remember); }}
        className="chamfer glass flex w-[400px] flex-col gap-4 rounded-xl border p-7 shadow-2xl">
        <div className="flex items-center gap-3">
          <img src="logo-lucy.png" className="chamfer-sm size-11 rounded-lg object-cover shadow-[0_0_18px_color-mix(in_srgb,var(--primary)_60%,transparent)]" />
          <div className="flex-1">
            <div className="flex items-baseline gap-2 text-xl font-bold leading-tight">Transmitada <VersionNotes className="font-normal" /></div>
            <div className="text-xs text-muted-foreground">Entre no servidor do seu grupo</div>
          </div>
          {/* configurações gerais (ícone, sons, aparência, atalho...) já antes de entrar numa sala */}
          <IconBtn icon={GearSix} label="Configurações" className="self-start" onClick={() => set({ settingsOpen: true })} />
        </div>


        <LoginRooms onPick={pickRoom} />

        <div className="grid gap-1.5">
          <Label htmlFor="srv" className="text-muted-foreground"><Globe size={14} /> Servidor</Label>
          <Input id="srv" value={server} onChange={e => setServer(e.target.value)} onPaste={onPaste} placeholder="ex.: 123.45.67.89:7000 (ou cole o convite)" />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="pw" className="text-muted-foreground"><Lock size={14} /> Senha do grupo</Label>
          <Input id="pw" ref={passRef} type="password" value={pass} onChange={e => setPass(e.target.value)} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="nk" className="text-muted-foreground"><User size={14} /> Seu apelido</Label>
          <Input id="nk" ref={nickRef} value={nick} maxLength={24} onChange={e => setNick(e.target.value)} />
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <Checkbox checked={remember} onCheckedChange={v => setRemember(!!v)} /> Lembrar e entrar automaticamente
        </label>

        <Button type="submit" size="lg" className="chamfer-sm gradient-primary glow font-semibold" disabled={!!busy}>
          {busy === "login" ? <CircleNotch className="animate-spin" /> : <SignIn weight="bold" />} {busy === "login" ? "Entrando…" : "Entrar"}
        </Button>
        {error && <p className="text-sm text-destructive">{error}</p>}

        <div className="flex items-center gap-3 text-xs text-muted-foreground"><Separator className="flex-1" />ou<Separator className="flex-1" /></div>
        <Button type="button" variant="secondary" size="lg" className="chamfer-sm" disabled={!!busy} onClick={() => doHost(nick)}>
          {busy === "host" ? <CircleNotch className="animate-spin" /> : <HardDrives />} {busy === "host" ? "Ligando servidor… (o Windows pode pedir permissão)" : "Hospedar servidor neste PC"}
        </Button>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {"Seu PC vira o servidor do grupo: o app abre as portas no roteador e te dá um convite para mandar aos amigos."}
        </p>
      </form>
    </div>
  );
}

