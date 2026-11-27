// Estado da interface (zustand). A lógica (core/*) escreve aqui; os componentes React só leem e chamam ações.
import { create } from "zustand";

export type Panel = "home" | "live" | "watch";
export type LiveItem = { id: string; nick: string; title?: string; viewers: number; width?: number; height?: number; fps?: number; codec?: string; sources?: number };
export type User = { id: string; nick: string; avatar?: string | null; live: boolean; watching?: string | null };
export type Source = { id: string; name: string; type: "screen" | "window"; thumb?: string | null; icon?: string | null; width?: number | null; height?: number | null; refresh?: number | null };
export type AudioApp = { exe: string; path: string; name: string; title: string; pids: number[]; audio: boolean; playing: boolean; self: boolean; icon?: string | null };
export type HostInfo = { running: boolean; publicIp?: string | null; lanIp?: string; port?: number; rtcPort?: number; password?: string; upnp?: boolean; firewall?: boolean;
  mode?: "will" | "bapo"; ipv6?: string | null; nat?: "aberto" | "cgnat" | "duplo" | "desconhecido"; wanIp?: string | null; address?: string;
  duck?: { domain: string; ok: boolean; ipv6?: boolean; error?: string | null } | null };
// Tela recebida: `key` = "<liveId>:<espaço>" (quem assiste pode estar em várias transmissões ao mesmo tempo)
export type Tile = { key: string; liveId: string; slot: string; label: string; on: boolean; stream: MediaStream; trackId: string; consumerId: string };
export type Overlay = { text: string; spinner?: boolean; back?: boolean };
// Uma transmissão assistida (pessoa): telas, som, volume próprio e a sala
export type WatchLive = { liveId: string; nick: string; title: string; tiles: Tile[]; audio: MediaStream | null; overlay: Overlay | null; room: Room | null; vol: number; muted: boolean };
export type HostSource = { slot: string; name: string; stream: MediaStream; main: boolean };
export type Room = { owner: { nick: string }; viewers: { id: string; nick: string }[] };
export type UpdateState = { state: string; version?: string; percent?: number; error?: string };

export type State = {
  appInfo: any;
  settings: any;
  screen: "loading" | "login" | "app";
  loginBusy: "" | "login" | "host";
  loginError: string;
  connected: boolean;
  nick: string;
  host: HostInfo | null;

  panel: Panel;
  lives: LiveItem[];
  users: User[];

  // transmitindo
  live: null | { liveId: string | null; sources: HostSource[]; viewers: { id: string; nick: string }[]; stats: string; codec?: string };
  audioApps: AudioApp[];
  audioEnabled: boolean;

  // assistindo
  watch: null | { lives: WatchLive[]; solo: string | null; stats: string };
  theater: boolean;
  roomOpen: boolean;
  statsOpen: boolean;

  // seletor
  picker: { open: boolean; mode: "start" | "change" | "add"; tab: "screen" | "window"; sources: Source[]; sel: Source | null; loading: boolean; error: string | null };

  settingsOpen: boolean;
  themeEditorOpen: boolean;
  update: UpdateState;
};

export const useApp = create<State>(() => ({
  appInfo: {},
  settings: {},
  screen: "loading",
  loginBusy: "",
  loginError: "",
  connected: false,
  nick: "",
  host: null,
  panel: "home",
  lives: [],
  users: [],
  live: null,
  audioApps: [],
  audioEnabled: true,
  watch: null,
  theater: false,
  roomOpen: false,
  statsOpen: false,
  picker: { open: false, mode: "start", tab: "screen", sources: [], sel: null, loading: false, error: null },
  settingsOpen: false,
  themeEditorOpen: false,
  update: { state: "idle" },
}));

export const get = () => useApp.getState();
export const set = (p: Partial<State> | ((s: State) => Partial<State>)) => useApp.setState(p as any);

// Atualizações parciais de objetos aninhados
export const setWatch = (p: Partial<NonNullable<State["watch"]>>) => set(s => (s.watch ? { watch: { ...s.watch, ...p } } : {}));
export const setWL = (liveId: string, p: Partial<WatchLive>) =>
  set(s => (s.watch ? { watch: { ...s.watch, lives: s.watch.lives.map(x => (x.liveId === liveId ? { ...x, ...p } : x)) } } : {}));
export const allTiles = (w: State["watch"]) => (w ? w.lives.flatMap(x => (x.overlay ? [] : x.tiles)) : []);
export const setLive = (p: Partial<NonNullable<State["live"]>>) => set(s => (s.live ? { live: { ...s.live, ...p } } : {}));
export const setPicker = (p: Partial<State["picker"]>) => set(s => ({ picker: { ...s.picker, ...p } }));
