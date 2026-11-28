// Abrir portas no roteador e descobrir que tipo de rede a pessoa tem.
// 1) UPnP falando direto com o roteador (SSDP + SOAP), sem depender dos serviços do Windows
// 2) NAT-PMP (roteadores Apple, alguns TP-Link/Asus, OpenWrt)
// O IP que o roteador recebe da internet ("WAN") comparado com o IP público diz se há CGNAT
// (operadora divide o IP) ou dois roteadores em sequência (modem da operadora + roteador próprio).
const dgram = require("dgram");

const LEASE = 2 * 60 * 60;   // quando o roteador não aceita mapeamento permanente
const log = (...a) => console.log("[nat]", ...a);

function ipNum(ip) { return ip.split(".").reduce((a, n) => a * 256 + (+n), 0); }
function inRange(ip, base, bits) { const m = bits ? (0xffffffff << (32 - bits)) >>> 0 : 0; return ((ipNum(ip) & m) >>> 0) === ((ipNum(base) & m) >>> 0); }
const isPrivate = (ip) => inRange(ip, "10.0.0.0", 8) || inRange(ip, "172.16.0.0", 12) || inRange(ip, "192.168.0.0", 16) || inRange(ip, "169.254.0.0", 16);
const isCgnat = (ip) => inRange(ip, "100.64.0.0", 10);
const isIpv4 = (s) => /^\d+\.\d+\.\d+\.\d+$/.test(String(s || ""));

// "direct" | "cgnat" | "double" | "unknown"
function classify(wanIp, publicIp) {
  if (!isIpv4(wanIp) || wanIp === "0.0.0.0") return "unknown";
  if (isCgnat(wanIp)) return "cgnat";
  if (isPrivate(wanIp)) return "double";
  if (publicIp && wanIp !== publicIp) return "cgnat";
  return "direct";
}

// ------------------------------------------------------------------ UPnP
const SERVICE_RE = /urn:schemas-upnp-org:service:(WANIPConnection|WANPPPConnection):\d/;

function ssdpSearch(lan, ms = 2500) {
  return new Promise((resolve) => {
    const found = new Set();
    const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
    const done = () => { try { sock.close(); } catch {} resolve([...found]); };
    sock.on("error", (e) => { log("SSDP erro:", e.message); done(); });
    sock.on("message", (buf) => {
      const m = /^location:\s*(\S+)/im.exec(buf.toString());
      if (m) found.add(m[1]);
    });
    sock.bind(0, lan, () => {
      const sts = ["urn:schemas-upnp-org:device:InternetGatewayDevice:1", "urn:schemas-upnp-org:device:InternetGatewayDevice:2",
        "urn:schemas-upnp-org:service:WANIPConnection:1", "urn:schemas-upnp-org:service:WANPPPConnection:1"];
      const send = () => { for (const st of sts) {
        const msg = Buffer.from(`M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ${st}\r\n\r\n`);
        sock.send(msg, 1900, "239.255.255.250", () => {});
      } };
      send(); setTimeout(send, 700);
      setTimeout(done, ms);
    });
  });
}

async function describe(location) {
  const r = await fetch(location, { signal: AbortSignal.timeout(4000) });
  const xml = await r.text();
  const base = (/<URLBase>\s*([^<\s]+)\s*<\/URLBase>/i.exec(xml) || [])[1] || location;
  const services = [];
  for (const m of xml.matchAll(/<service>([\s\S]*?)<\/service>/gi)) {
    const type = (/<serviceType>\s*([^<\s]+)\s*<\/serviceType>/i.exec(m[1]) || [])[1];
    const ctrl = (/<controlURL>\s*([^<\s]+)\s*<\/controlURL>/i.exec(m[1]) || [])[1];
    if (type && ctrl && SERVICE_RE.test(type)) services.push({ type, url: new URL(ctrl, base).href });
  }
  return services;
}

async function soap(svc, action, args = {}) {
  const body = `<?xml version="1.0"?>\r\n<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>` +
    `<u:${action} xmlns:u="${svc.type}">${Object.entries(args).map(([k, v]) => `<${k}>${v}</${k}>`).join("")}</u:${action}></s:Body></s:Envelope>`;
  const r = await fetch(svc.url, { method: "POST", body, signal: AbortSignal.timeout(5000),
    headers: { "Content-Type": 'text/xml; charset="utf-8"', SOAPAction: `"${svc.type}#${action}"` } });
  const text = await r.text();
  if (!r.ok) {
    const code = (/<errorCode>\s*(\d+)/i.exec(text) || [])[1];
    const desc = (/<errorDescription>\s*([^<]*)/i.exec(text) || [])[1];
    const e = new Error(`${action}: HTTP ${r.status}${code ? " erro " + code : ""}${desc ? " " + desc : ""}`); e.code = code; throw e;
  }
  return text;
}

// Acha o serviço do roteador. Prefere o que está no gateway e o que responde com um IP externo.
async function findIgd(lan, gateway) {
  const locs = await ssdpSearch(lan);
  if (!locs.length) return { svc: null, why: "nenhum roteador respondeu ao UPnP" };
  locs.sort((a, b) => (gateway && b.includes(`//${gateway}:`) ? 1 : 0) - (gateway && a.includes(`//${gateway}:`) ? 1 : 0));
  let why = "roteador sem serviço de portas", fallback = null;
  for (const loc of locs) {
    let svcs = [];
    try { svcs = await describe(loc); } catch (e) { why = "descrição do roteador falhou: " + e.message; continue; }
    // WANIPConnection antes do PPP; dos dois, o que der um IP externo válido
    svcs.sort((a, b) => (/WANIP/.test(b.type) ? 1 : 0) - (/WANIP/.test(a.type) ? 1 : 0));
    for (const svc of svcs) {
      let wanIp = null;
      try { wanIp = (/<NewExternalIPAddress>\s*([^<\s]*)/i.exec(await soap(svc, "GetExternalIPAddress")) || [])[1] || null; } catch (e) { why = e.message; }
      if (isIpv4(wanIp) && wanIp !== "0.0.0.0") return { svc, wanIp, location: loc };
      fallback = fallback || { svc, wanIp: null, location: loc };
    }
  }
  return fallback || { svc: null, why };
}

async function upnpAdd(svc, lan, proto, port, desc) {
  const args = (lease) => ({ NewRemoteHost: "", NewExternalPort: port, NewProtocol: proto, NewInternalPort: port,
    NewInternalClient: lan, NewEnabled: 1, NewPortMappingDescription: desc, NewLeaseDuration: lease });
  try { await soap(svc, "AddPortMapping", args(0)); return 0; }
  catch (e) {
    // 718 = já existe (de outro PC ou de uma sessão antiga): apaga e tenta de novo
    if (e.code === "718") { try { await soap(svc, "DeletePortMapping", { NewRemoteHost: "", NewExternalPort: port, NewProtocol: proto }); } catch {}
      try { await soap(svc, "AddPortMapping", args(0)); return 0; } catch {} }
    // alguns roteadores não aceitam mapeamento permanente (725 é o contrário: só permanente)
    if (e.code !== "725") { await soap(svc, "AddPortMapping", args(LEASE)); return LEASE; }
    throw e;
  }
}

// ------------------------------------------------------------------ NAT-PMP
function pmp(gateway, lan, req, size) {
  return new Promise((resolve) => {
    const sock = dgram.createSocket("udp4");
    let tries = 0, timer;
    const done = (v) => { clearTimeout(timer); try { sock.close(); } catch {} resolve(v); };
    sock.on("error", () => done(null));
    sock.on("message", (buf) => { if (buf.length >= size && buf[1] === req[1] + 128) done(buf); });
    const send = () => { if (tries++ >= 3) return done(null); sock.send(req, 5351, gateway, () => {}); timer = setTimeout(send, 250 * 2 ** tries); };
    sock.bind(0, lan, send);
  });
}
async function pmpExternal(gateway, lan) {
  const r = await pmp(gateway, lan, Buffer.from([0, 0]), 12);
  if (!r || r.readUInt16BE(2) !== 0) return null;
  return `${r[8]}.${r[9]}.${r[10]}.${r[11]}`;
}
async function pmpMap(gateway, lan, proto, port, lifetime) {
  const b = Buffer.alloc(12);
  b[0] = 0; b[1] = proto === "UDP" ? 1 : 2;
  b.writeUInt16BE(port, 4); b.writeUInt16BE(lifetime ? port : 0, 6); b.writeUInt32BE(lifetime, 8);
  const r = await pmp(gateway, lan, b, 16);
  if (!r) throw new Error("NAT-PMP sem resposta");
  if (r.readUInt16BE(2) !== 0) throw new Error("NAT-PMP recusou (código " + r.readUInt16BE(2) + ")");
  return r.readUInt16BE(10);   // porta externa que o roteador deu
}

// ------------------------------------------------------------------ abrir / fechar
// ports: [["TCP", 7000], ["TCP", 40000], ["UDP", 40000]]
// Resultado: { ok, method, wanIp, nat, why, close() }
async function openPorts({ lan, gateway, publicIp, ports, desc = "Transmitada", windowsFallback }) {
  const res = { ok: false, method: null, wanIp: null, nat: "unknown", why: "", gateway, close: async () => {} };
  let renew = null;

  // 1) UPnP
  const igd = await findIgd(lan, gateway).catch(e => ({ svc: null, why: e.message }));
  if (igd.wanIp) res.wanIp = igd.wanIp;
  if (igd.svc) {
    log("UPnP:", igd.location, igd.svc.type.split(":").slice(-2).join(":"));
    try {
      let lease = 0;
      for (const [p, n] of ports) lease = Math.max(lease, await upnpAdd(igd.svc, lan, p, n, desc));
      res.ok = true; res.method = "upnp";
      if (lease) renew = setInterval(() => { for (const [p, n] of ports) upnpAdd(igd.svc, lan, p, n, desc).catch(e => log("renovar UPnP:", e.message)); }, (lease / 2) * 1000);
      res.close = async () => { clearInterval(renew);
        for (const [p, n] of ports) await soap(igd.svc, "DeletePortMapping", { NewRemoteHost: "", NewExternalPort: n, NewProtocol: p }).catch(() => {}); };
    } catch (e) { res.why = "o roteador recusou abrir as portas (" + e.message + ")"; log("UPnP falhou:", e.message); }
  } else { res.why = igd.why; log("UPnP:", igd.why); }

  // 2) NAT-PMP
  if (gateway && (!res.ok || !res.wanIp)) {
    const ext = await pmpExternal(gateway, lan).catch(() => null);
    if (ext) {
      res.wanIp = res.wanIp || ext;
      log("NAT-PMP respondeu");
      if (!res.ok) {
        try {
          for (const [p, n] of ports) { const got = await pmpMap(gateway, lan, p, n, LEASE); if (got !== n) throw new Error(`o roteador deu a porta ${got} no lugar da ${n}`); }
          res.ok = true; res.method = "natpmp"; res.why = "";
          renew = setInterval(() => { for (const [p, n] of ports) pmpMap(gateway, lan, p, n, LEASE).catch(e => log("renovar NAT-PMP:", e.message)); }, (LEASE / 2) * 1000);
          res.close = async () => { clearInterval(renew); for (const [p, n] of ports) await pmpMap(gateway, lan, p, n, 0).catch(() => {}); };
        } catch (e) { log("NAT-PMP falhou:", e.message); if (!res.why) res.why = e.message; }
      }
    }
  }

  // 3) componente do Windows (o jeito antigo), por garantia
  if (!res.ok && windowsFallback) {
    const w = await windowsFallback().catch(() => null);
    if (w) { res.ok = true; res.method = "windows"; res.why = ""; res.close = w.close; }
  }

  res.nat = classify(res.wanIp, publicIp);
  // IP público não vai para o log (ele é compartilhado para pedir ajuda); IP privado/CGNAT pode
  const wanTxt = !res.wanIp ? "?" : isPrivate(res.wanIp) || isCgnat(res.wanIp) ? res.wanIp : res.wanIp === publicIp ? "= público" : "público diferente";
  log("portas", res.ok ? `abertas (${res.method})` : "NÃO abertas", "| rede:", res.nat, "| WAN", wanTxt, res.why ? "| " + res.why : "");
  return res;
}

module.exports = { openPorts, classify, ssdpSearch, findIgd, pmpExternal };
