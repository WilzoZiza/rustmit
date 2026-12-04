// Estado da interface (zustand). A lógica (core/*) escreve aqui; os componentes React só leem e chamam ações.
import { create } from "zustand";

export type Panel = "home" | "live" | "watch";
export type LiveItem = { id: string; nick: string; title?: string; viewers: number; width?: number; height?: number; fps?: number; codec?: string; sources?: number };
export type User = { id: string; nick: string; avatar?: string | null; live: boolean; watching?: string | null; owner?: boolean };
export type Source = { id: string; name: string; type: "screen" | "window"; thumb?: string | null; icon?: string | null; width?: number | null; height?: number | null; refresh?: number | null };
export type AudioApp = { exe: string; path: string; name: string; title: string; pids: number[]; audio: boolean; playing: boolean; self: boolean; icon?: string | null };
export type HostInfo = { running: boolean; publicIp?: string | null; lanIp?: string; port?: number; rtcPort?: number; password?: string; upnp?: boolean; firewall?: boolean; address?: string;
  /** rede: "direct" (ok), "cgnat" (operadora divide o IP), "double" (modem + roteador), "unknown" */
  nat?: "direct" | "cgnat" | "double" | "unknown"; wanIp?: string; gateway?: string | null; natWhy?: string };
// Tela recebida: `key` = "<liveId>:<espaço>" (quem assiste pode estar em várias transmissões ao mesmo tempo)
export type Tile = { key: string; liveId: string; slot: string; label: string; on: boolean; stream: MediaStream; trackId: string; consumerId: string };
export type Overlay = { text: string; spinner?: boolean; back?: boolean };
// Uma transmissão assistida (pessoa): telas, som, volume próprio e a sala
export type WatchLive = { liveId: string; nick: string; title: string; tiles: Tile[]; audio: MediaStream | null; apps: AppAudio[]; overlay: Overlay | null; room: Room | null; vol: number; muted: boolean };
// Som de um app de quem transmite (faixa própria, servidor/app 1.3.12+): volume só de quem assiste, salvo pelo apelido + exe
export type AppAudio = { slot: string; exe: string; name: string; icon: string | null; stream: MediaStream; vol: number; muted: boolean };
export type HostSource = { slot: string; id: string; name: string; stream: MediaStream; main: boolean; native?: boolean };
export type Room = { owner: { nick: string }; viewers: Viewer[] };
// pad = número do controle virtual de quem foi liberado para jogar junto (null = só assiste)
// input = liberado para usar mouse e teclado no PC de quem transmite
export type Viewer = { id: string; nick: string; pad?: number | null; input?: boolean };
// Jogar junto: driver = situação dos controles virtuais deste PC (quem transmite), asks = pedidos para jogar,
// mine = você foi liberado numa transmissão, device = nome do controle encontrado neste PC (quem joga)
// Quem transmite: xi = quem ocupa cada número do XInput neste PC ("-" vazio, "p" controle deste PC, "<n>" nosso controle n),
// real = número do XInput que cada controle virtual ganhou, reserved = lugar guardado para quem caiu (volta sozinho)
export type PadState = { driver: "" | "ok" | "missing"; asks: { id: string; nick: string }[]; mine: null | { liveId: string; slot: number }; device: string; odd: boolean;
  xi: string[]; real: Record<number, number>; reserved: { slot: number; nick: string }[];
  input: string | null };   // input = transmissão (liveId) em que você pode usar mouse e teclado
// Salas (servidores) em que você já entrou e o que a espiada de cada uma achou
export type SavedRoom = { server: string; password: string; last: number };
export type RoomStatus = SavedRoom & { url: string; status: "checking" | "on" | "off"; users?: string[]; lives?: { nick: string; title: string }[]; needPass?: boolean };
// Novidades: tópicos das notas de cada versão (título + detalhe)
export type NoteList = { version: string; items: { t: string; d: string }[] }[];
export type UpdateState = { state: string; version?: string; percent?: number; error?: string; notes?: NoteList };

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
  live: null | { liveId: string | null; sources: HostSource[]; viewers: Viewer[]; stats: string; codec?: string };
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
  updateDismissed: string;   // versão disponível que a pessoa mandou esperar ("Agora não"), só nesta sessão
  // novidades da versão atual (depois de atualizar) e qual painel de novidades está aberto
  currentNotes: { version: string; list: NoteList } | null;
  rooms: RoomStatus[];
  notesOpen: null | "current" | "update";
  pad: PadState;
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
  updateDismissed: "",
  currentNotes: null,
  rooms: [],
  notesOpen: null,
  pad: { driver: "", asks: [], mine: null, device: "", odd: false, xi: [], real: {}, reserved: [], input: null },
}));

export const get = () => useApp.getState();
export const set = (p: Partial<State> | ((s: State) => Partial<State>)) => useApp.setState(p as any);

// Atualizações parciais de objetos aninhados
export const setWatch = (p: Partial<NonNullable<State["watch"]>>) => set(s => (s.watch ? { watch: { ...s.watch, ...p } } : {}));
export const setWL = (liveId: string, p: Partial<WatchLive>) =>
  set(s => (s.watch ? { watch: { ...s.watch, lives: s.watch.lives.map(x => (x.liveId === liveId ? { ...x, ...p } : x)) } } : {}));
export const allTiles = (w: State["watch"]) => (w ? w.lives.flatMap(x => (x.overlay ? [] : x.tiles)) : []);
export const setLive = (p: Partial<NonNullable<State["live"]>>) => set(s => (s.live ? { live: { ...s.live, ...p } } : {}));
export const setPad = (p: Partial<State["pad"]>) => set(s => ({ pad: { ...s.pad, ...p } }));
export const setPicker = (p: Partial<State["picker"]>) => set(s => ({ picker: { ...s.picker, ...p } }));
