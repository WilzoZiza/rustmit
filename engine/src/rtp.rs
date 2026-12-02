// RTP/RTCP mínimo para mandar H.264 a um PlainTransport do mediasoup (comedia + rtcp-mux).
// - H.264 modo de empacotamento 1 (RFC 6184): NAL único ou FU-A; marcador no último pacote do quadro.
// - Recebe RTCP do servidor: PLI/FIR pedem quadro-chave; NACK reenvia o pacote guardado.
// - Manda Sender Report a cada segundo (relógio NTP para sincronizar com o áudio do WebRTC).
use std::collections::VecDeque;
use std::net::UdpSocket;
use std::time::{SystemTime, UNIX_EPOCH};

pub const MTU_PAYLOAD: usize = 1180;
const HISTORY: usize = 4096;

pub struct RtpSender {
    sock: UdpSocket,
    pub ssrc: u32,
    pt: u8,
    seq: u16,
    history: VecDeque<(u16, Vec<u8>)>,
    pub packets: u32,
    pub octets: u32,
    pub resent: u32,
    last_ts: u32,
    burst: u32,
}

#[derive(Default)]
pub struct RtcpIn {
    pub keyframe: bool,
    pub nacks: Vec<u16>,
}

impl RtpSender {
    pub fn new(dest: &str, ssrc: u32, pt: u8) -> std::io::Result<Self> {
        let bind = if dest.starts_with('[') { "[::]:0" } else { "0.0.0.0:0" };
        let sock = UdpSocket::bind(bind)?;
        sock.connect(dest)?;
        sock.set_nonblocking(true)?;
        let _ = set_send_buffer(&sock, 4 << 20);
        Ok(Self { sock, ssrc, pt, seq: rand16(), history: VecDeque::with_capacity(HISTORY), packets: 0, octets: 0, resent: 0, last_ts: 0, burst: 0 })
    }

    fn header(&self, marker: bool, ts: u32) -> [u8; 12] {
        let mut h = [0u8; 12];
        h[0] = 0x80;
        h[1] = (if marker { 0x80 } else { 0 }) | (self.pt & 0x7f);
        h[2..4].copy_from_slice(&self.seq.to_be_bytes());
        h[4..8].copy_from_slice(&ts.to_be_bytes());
        h[8..12].copy_from_slice(&self.ssrc.to_be_bytes());
        h
    }

    fn push(&mut self, marker: bool, ts: u32, parts: &[&[u8]]) {
        let mut p = Vec::with_capacity(12 + parts.iter().map(|x| x.len()).sum::<usize>());
        p.extend_from_slice(&self.header(marker, ts));
        for x in parts {
            p.extend_from_slice(x);
        }
        // UDP local não costuma encher; se encher, tenta de novo um pouco (melhor atrasar que perder um quadro-chave)
        for _ in 0..50 {
            match self.sock.send(&p) {
                Ok(_) => break,
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => std::thread::sleep(std::time::Duration::from_micros(200)),
                Err(_) => break,
            }
        }
        self.packets = self.packets.wrapping_add(1);
        self.octets = self.octets.wrapping_add((p.len() - 12) as u32);
        if self.history.len() == HISTORY {
            self.history.pop_front();
        }
        self.history.push_back((self.seq, p));
        self.seq = self.seq.wrapping_add(1);
    }

    /// Manda um quadro (Annex B, com códigos de início) com o carimbo de tempo em 90 kHz.
    pub fn send_frame(&mut self, annexb: &[u8], ts: u32) {
        self.last_ts = ts;
        self.burst = 0;
        // sem delimitador (9) nem enchimento (12): o CBR do AMD enche o fluxo até a taxa pedida
        let nals: Vec<&[u8]> = split_annexb(annexb).filter(|n| !n.is_empty() && !matches!(n[0] & 0x1f, 9 | 12)).collect();
        for (i, nal) in nals.iter().enumerate() {
            let last = i + 1 == nals.len();
            if nal.is_empty() {
                continue;
            }
            if nal.len() <= MTU_PAYLOAD {
                self.push(last, ts, &[nal]);
                continue;
            }
            // FU-A
            let ind = (nal[0] & 0xE0) | 28;
            let typ = nal[0] & 0x1F;
            let body = &nal[1..];
            let chunks: Vec<&[u8]> = body.chunks(MTU_PAYLOAD - 2).collect();
            for (j, c) in chunks.iter().enumerate() {
                let (s, e) = (j == 0, j + 1 == chunks.len());
                let fu = [ind, typ | if s { 0x80 } else { 0 } | if e { 0x40 } else { 0 }];
                self.push(last && e, ts, &[&fu, c]);
                self.pace();
            }
        }
    }

    /// Quadro grande (quadro-chave tem ~150 pacotes): solta em blocos de 16 com uma pausa curta. De uma vez, o
    /// buffer de recepção do servidor enchia e ele pedia de volta (NACK) uns 20–200 pacotes a cada quadro-chave.
    fn pace(&mut self) {
        self.burst += 1;
        if self.burst % 16 == 0 {
            std::thread::sleep(std::time::Duration::from_micros(500));
        }
    }

    /// Lê o RTCP que chegou (sem bloquear).
    pub fn poll_rtcp(&mut self) -> RtcpIn {
        let mut out = RtcpIn::default();
        let mut buf = [0u8; 1500];
        while let Ok(n) = self.sock.recv(&mut buf) {
            parse_rtcp(&buf[..n], &mut out);
        }
        out
    }

    pub fn resend(&mut self, seqs: &[u16]) {
        for s in seqs {
            if let Some((_, p)) = self.history.iter().rev().find(|(q, _)| q == s) {
                let _ = self.sock.send(p);
                self.resent += 1;
            }
        }
    }

    /// Sender Report: liga o carimbo RTP ao relógio NTP (rtp_now = carimbo que corresponde a "agora").
    pub fn send_sr(&mut self, rtp_now: u32) {
        let d = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
        let secs = d.as_secs() + 2_208_988_800; // 1900 → 1970
        let frac = ((d.subsec_nanos() as u64) << 32) / 1_000_000_000;
        let mut p = Vec::with_capacity(28);
        p.extend_from_slice(&[0x80, 200, 0, 6]);
        p.extend_from_slice(&self.ssrc.to_be_bytes());
        p.extend_from_slice(&(secs as u32).to_be_bytes());
        p.extend_from_slice(&(frac as u32).to_be_bytes());
        p.extend_from_slice(&rtp_now.to_be_bytes());
        p.extend_from_slice(&self.packets.to_be_bytes());
        p.extend_from_slice(&self.octets.to_be_bytes());
        let _ = self.sock.send(&p);
    }
}

pub fn parse_rtcp(mut b: &[u8], out: &mut RtcpIn) {
    while b.len() >= 4 {
        let fmt = b[0] & 0x1f;
        let pt = b[1];
        let len = ((u16::from_be_bytes([b[2], b[3]]) as usize) + 1) * 4;
        if len > b.len() || b[0] >> 6 != 2 {
            break;
        }
        let pkt = &b[..len];
        match (pt, fmt) {
            (206, 1) | (206, 4) => out.keyframe = true, // PLI / FIR
            (205, 1) if pkt.len() >= 12 => {
                // NACK genérico: PID + BLP (os 16 seguintes)
                for f in pkt[12..].chunks_exact(4) {
                    let pid = u16::from_be_bytes([f[0], f[1]]);
                    let blp = u16::from_be_bytes([f[2], f[3]]);
                    out.nacks.push(pid);
                    for i in 0..16 {
                        if blp & (1 << i) != 0 {
                            out.nacks.push(pid.wrapping_add(i + 1));
                        }
                    }
                }
            }
            _ => {}
        }
        b = &b[len..];
    }
}

/// Divide um fluxo Annex B nas unidades NAL (sem os códigos de início 00 00 01 / 00 00 00 01).
pub fn split_annexb(b: &[u8]) -> impl Iterator<Item = &[u8]> {
    let mut starts = Vec::new(); // (início do código, início da NAL)
    let mut i = 0;
    while i + 3 <= b.len() {
        if b[i] == 0 && b[i + 1] == 0 && b[i + 2] == 1 {
            let sc = if i > 0 && b[i - 1] == 0 { i - 1 } else { i };
            starts.push((sc, i + 3));
            i += 3;
        } else {
            i += 1;
        }
    }
    let n = starts.len();
    (0..n).map(move |k| {
        let end = if k + 1 < n { starts[k + 1].0 } else { b.len() };
        &b[starts[k].1..end]
    })
}

pub fn nal_types(annexb: &[u8]) -> Vec<u8> {
    split_annexb(annexb).filter(|n| !n.is_empty()).map(|n| n[0] & 0x1f).collect()
}

fn rand16() -> u16 {
    let t = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().subsec_nanos();
    (t ^ (t >> 16)) as u16
}

fn set_send_buffer(s: &UdpSocket, bytes: i32) -> std::io::Result<()> {
    use std::os::windows::io::AsRawSocket;
    #[link(name = "ws2_32")]
    unsafe extern "system" {
        fn setsockopt(s: usize, level: i32, name: i32, val: *const i32, len: i32) -> i32;
    }
    const SOL_SOCKET: i32 = 0xffff;
    const SO_SNDBUF: i32 = 0x1001;
    let r = unsafe { setsockopt(s.as_raw_socket() as usize, SOL_SOCKET, SO_SNDBUF, &bytes, 4) };
    if r == 0 { Ok(()) } else { Err(std::io::Error::last_os_error()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn annexb() {
        let b = [0, 0, 0, 1, 0x67, 1, 2, 0, 0, 1, 0x68, 3, 0, 0, 0, 1, 0x65, 9, 9, 9];
        let n: Vec<&[u8]> = split_annexb(&b).collect();
        assert_eq!(n, vec![&[0x67, 1, 2][..], &[0x68, 3][..], &[0x65, 9, 9, 9][..]]);
        assert_eq!(nal_types(&b), vec![7, 8, 5]);
    }

    #[test]
    fn rtcp() {
        // PLI + NACK(pid 100, blp 0b101) num pacote composto
        let mut p = vec![0x81, 206, 0, 2, 0, 0, 0, 1, 0, 0, 0, 2];
        p.extend_from_slice(&[0x81, 205, 0, 3, 0, 0, 0, 1, 0, 0, 0, 2, 0, 100, 0, 5]);
        let mut o = RtcpIn::default();
        parse_rtcp(&p, &mut o);
        assert!(o.keyframe);
        assert_eq!(o.nacks, vec![100, 101, 103]);
    }

    #[test]
    fn fua() {
        let rx = UdpSocket::bind("127.0.0.1:0").unwrap();
        let mut s = RtpSender::new(&rx.local_addr().unwrap().to_string(), 7, 102).unwrap();
        let mut f = vec![0, 0, 0, 1, 0x65];
        f.extend((0..3000).map(|i| i as u8));
        s.send_frame(&f, 1234);
        let mut buf = [0u8; 2000];
        let mut got = Vec::new();
        let mut marks = 0;
        rx.set_read_timeout(Some(std::time::Duration::from_millis(300))).unwrap();
        while let Ok(n) = rx.recv(&mut buf) {
            let p = &buf[..n];
            assert_eq!(p[12] & 0x1f, 28);
            if p[1] & 0x80 != 0 {
                marks += 1;
            }
            if p[13] & 0x80 != 0 {
                got.push((p[12] & 0xE0) | (p[13] & 0x1f));
            }
            got.extend_from_slice(&p[14..]);
            if p[13] & 0x40 != 0 {
                break;
            }
        }
        assert_eq!(marks, 1);
        assert_eq!(got, f[4..].to_vec());
    }
}
