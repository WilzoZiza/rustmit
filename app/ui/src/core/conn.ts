// Conexão com o servidor do grupo (WebSocket): login com desafio HMAC, pedidos e notificações.
import { sleep } from "./util";
import { get } from "./store";

type Handler = (d: any) => void;

// Prova da senha: HMAC-SHA256 do desafio do servidor (a senha nunca vai pela rede)
export async function hmacProof(pass: string, nonce: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(nonce)));
  return [...sig].map(b => b.toString(16).padStart(2, "0")).join("");
}
// Endereço digitado/colado → URL do WebSocket (porta 7000 se faltar)
export function serverUrl(server: string) {
  let url = server.trim();
  if (!/^wss?:\/\//.test(url)) url = "ws://" + url;
  if (!/:\d+(\/|$)/.test(url.replace(/^wss?:\/\//, ""))) url += ":7000";
  return url;
}

export const conn = {
  ws: null as WebSocket | null, seq: 0, reqs: new Map<number, { res: Handler; rej: Handler }>(), handlers: {} as Record<string, Handler[]>,
  url: "", pass: "", nick: "", wanted: false, me: null as any, looping: false,
  // id desta instância do app: o servidor troca uma conexão antiga da mesma instância pela nova
  cid: Math.random().toString(36).slice(2) + Date.now().toString(36),
  on(n: string, f: Handler) { (this.handlers[n] ||= []).push(f); },
  emit(n: string, d?: any) { (this.handlers[n] || []).forEach(f => { try { f(d); } catch (e) { console.error(e); } }); },
  isOpen() { return !!this.ws && this.ws.readyState === 1; },
  req(method: string, data?: any, timeout = 15000): Promise<any> {
    return new Promise((res, rej) => {
      if (!this.ws || this.ws.readyState !== 1) return rej(new Error("Sem conexão com o servidor"));
      const id = ++this.seq;
      const t = setTimeout(() => { this.reqs.delete(id); rej(new Error("O servidor não respondeu")); }, timeout);
      this.reqs.set(id, { res: (d) => { clearTimeout(t); res(d); }, rej: (e) => { clearTimeout(t); rej(e); } });
      this.ws.send(JSON.stringify({ id, method, data }));
    });
  },
  // Mensagem sem resposta (comandos do controle de quem joga junto: dezenas por segundo)
  fire(method: string, data?: any) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify({ method, data })); },
  async open(server: string, pass: string, nick: string) {
    this.url = serverUrl(server); this.pass = pass; this.nick = nick;
    return this._connect();
  },
  _connect(): Promise<any> {
    return new Promise((resolve, reject) => {
      let ws: WebSocket;
      try { ws = new WebSocket(this.url); } catch { return reject(new Error("Endereço inválido")); }
      this.ws = ws;
      let done = false, authed = false;
      const fail = (msg: string) => { if (!done) { done = true; reject(new Error(msg)); } };
      const timer = setTimeout(() => { fail("Não foi possível conectar ao servidor"); try { ws.close(); } catch {} }, 8000);
      ws.onmessage = async (ev) => {
        const m = JSON.parse(ev.data);
        if (m.id) { const r = this.reqs.get(m.id); if (r) { this.reqs.delete(m.id); m.ok ? r.res(m.data) : r.rej(new Error(m.error)); } return; }
        if (m.notify === "challenge") {
          try {
            const proof = await hmacProof(this.pass, m.data.nonce);
            const r = await this.req("login", { nick: this.nick, proof, version: get().appInfo.version, cid: this.cid, avatar: get().settings?.avatar || null });
            if (done) { try { ws.close(); } catch {} return; }   // já desistiu desta tentativa (tempo esgotado)
            clearTimeout(timer); done = true; authed = true; this.me = r; this.wanted = true;
            resolve(r);
            this.emit("open", r);
          } catch (e: any) { clearTimeout(timer); fail(e.message); try { ws.close(); } catch {} }
          return;
        }
        if (m.notify) this.emit(m.notify, m.data);
      };
      ws.onerror = () => {};
      ws.onclose = () => {
        clearTimeout(timer);
        for (const r of this.reqs.values()) r.rej(new Error("Conexão perdida"));
        this.reqs.clear();
        if (!done) return fail("Não foi possível conectar ao servidor");
        // Só avisa queda de uma conexão que chegou a entrar. Antes, uma tentativa que esgotava o tempo também
        // avisava e abria outro ciclo de reconexão em paralelo: cada um deixava uma conexão viva (nome repetido).
        if (authed && this.ws === ws) this.emit("close");
      };
    });
  },
  async reconnectLoop() {
    if (this.looping) return;   // um ciclo de reconexão por vez
    this.looping = true;
    try {
      let wait = 1000;
      while (this.wanted) {
        await sleep(wait);
        if (!this.wanted) return;
        try { await this._connect(); this.emit("reconnected"); return; }
        catch (e: any) { if (/senha/i.test(e.message)) { this.wanted = false; this.emit("kicked", e.message); return; } }
        wait = Math.min(wait * 1.6, 8000);
      }
    } finally { this.looping = false; }
  },
  close() { this.wanted = false; try { this.ws?.close(); } catch {} },
};
