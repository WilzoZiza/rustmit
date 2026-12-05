// Seletor de salas: servidores em que você já entrou (settings.rooms). Cada um é "espiado" de leve (abre o
// WebSocket, prova a senha com o pedido `peek` e fecha) e só os que respondem aparecem como ativos.
// Servidor antigo (sem `peek`) aparece como ativo, só sem a lista de quem está lá.
import { set, type SavedRoom, type RoomStatus } from "./store";
import { hmacProof, serverUrl } from "./conn";
import { S, saveSettings } from "./settings";

const MAX_ROOMS = 12;
const isLocal = (url: string) => /^wss?:\/\/(127\.0\.0\.1|localhost|\[::1\])[:/]/i.test(url);
export const roomUrl = (server: string) => serverUrl(server).toLowerCase();
// "ws://1.2.3.4:7000" → "1.2.3.4:7000" (como a pessoa digitou o endereço)
export const roomLabel = (r: { server: string }) => r.server.trim().replace(/^wss?:\/\//, "");

// Antes da 1.3.0 só existia o último servidor (settings.server): ele entra na lista até a primeira sala ser guardada
export const savedRooms = (): SavedRoom[] => {
  if (Array.isArray(S().rooms)) return S().rooms;
  const old = String(S().server || "").trim();
  return old && !isLocal(roomUrl(old)) ? [{ server: old, password: S().password || "", last: 0 }] : [];
};

// Depois de entrar num servidor: guarda (ou sobe para o topo) na lista. O servidor do próprio PC fica de fora.
export async function rememberRoom(server: string, password: string) {
  const url = roomUrl(server);
  if (isLocal(url)) return;
  const room: SavedRoom = { server: server.trim(), password, last: Date.now() };
  await saveSettings({ rooms: [room, ...savedRooms().filter(r => roomUrl(r.server) !== url)].slice(0, MAX_ROOMS) });
}
export async function forgetRoom(server: string) {
  const url = roomUrl(server);
  await saveSettings({ rooms: savedRooms().filter(r => roomUrl(r.server) !== url) });
  set(s => ({ rooms: s.rooms.filter(r => r.url !== url) }));
}

// Espia uma sala. Nunca entra: não aparece na lista de online de ninguém.
function peek(room: SavedRoom, timeout = 4500): Promise<Omit<RoomStatus, "url" | "server" | "password" | "last">> {
  return new Promise((resolve) => {
    let ws: WebSocket, done = false;
    const finish = (r: any) => { if (done) return; done = true; clearTimeout(t); try { ws.close(); } catch {} resolve(r); };
    const t = setTimeout(() => finish({ status: "off" }), timeout);
    try { ws = new WebSocket(serverUrl(room.server)); } catch { return finish({ status: "off" }); }
    ws.onerror = () => finish({ status: "off" });
    ws.onclose = () => finish({ status: "off" });
    ws.onmessage = async (ev) => {
      let m: any; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.notify === "challenge") {
        if (!room.password) return finish({ status: "on", needPass: true });
        ws.send(JSON.stringify({ id: 1, method: "peek", data: { proof: await hmacProof(room.password, m.data.nonce) } }));
      } else if (m.id === 1) {
        if (m.ok) finish({ status: "on", users: m.data.users || [], lives: m.data.lives || [] });
        else if (/senha/i.test(m.error || "")) finish({ status: "on", needPass: true });
        else finish({ status: "on" });   // servidor antigo: está de pé, mas não sabe espiar
      }
    };
  });
}

// Confere a senha de um servidor sem entrar nele (e quem está lá)
export const peekRoom = (server: string, password: string) => peek({ server, password, last: 0 });

let refreshing: Promise<void> | null = null;
export function refreshRooms() {
  if (refreshing) return refreshing;
  const list = savedRooms();
  // mantém o último resultado enquanto espia de novo (a lista não pisca)
  set(s => ({ rooms: list.map(r => ({ ...r, url: roomUrl(r.server), ...(s.rooms.find(x => x.url === roomUrl(r.server)) || { status: "checking" as const }) })) }));
  refreshing = Promise.all(list.map(async r => {
    const res = await peek(r);
    const url = roomUrl(r.server);
    set(s => ({ rooms: s.rooms.map(x => (x.url === url ? { ...x, ...r, url, users: undefined, lives: undefined, needPass: false, ...res } : x)) }));
  })).then(() => { refreshing = null; });
  return refreshing;
}

// Atualiza a lista de tempos em tempos enquanto alguém estiver olhando (tela inicial ou menu aberto)
let watchers = 0, timer: any = null;
export function watchRooms() {
  if (watchers++ === 0) { refreshRooms(); timer = setInterval(refreshRooms, 20000); }
  return () => { if (--watchers === 0) { clearInterval(timer); timer = null; } };
}

// Só as salas ativas, sem a que você está agora
export function activeRooms(rooms: RoomStatus[], currentUrl = "") {
  return rooms.filter(r => r.status === "on" && r.url !== currentUrl);
}
