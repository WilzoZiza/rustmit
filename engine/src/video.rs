// AudioHelper video — transmissão de um monitor sem passar pela CPU:
//   DXGI Desktop Duplication → cursor (shader) → VideoProcessor BGRA→NV12 → H.264 da placa (MFT) → RTP → mediasoup
//
//   AudioHelper video (--rect x,y,w,h | --monitor N) [--size WxH] [--fps 60] [--kbps 12000]
//                     [--dest ip:porta --ssrc N --pt N] [--out arquivo.h264] [--secs N] [--no-cursor]
//
// stdin (uma linha por comando): "key" (quadro-chave), "kbps N", "cursor 0|1". Fechar o stdin encerra (menos com --secs).
// stdout: "ready {json}" ao começar e "stats {json}" a cada segundo.
use std::io::Write;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::{Duration, Instant};

use serde_json::json;
use windows::Win32::Foundation::WAIT_OBJECT_0;
use windows::Win32::System::Com::{COINIT_MULTITHREADED, CoInitializeEx};
use windows::Win32::System::Threading::WaitForSingleObject;
use windows::Win32::UI::HiDpi::{DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, SetProcessDpiAwarenessContext};

use crate::convert::Converter;
use crate::dup::{Dup, Target};
use crate::encoder::{Encoder, Packet};
use crate::rtp::{RtpSender, nal_types};
use crate::util::watch_stdin;

struct Args {
    target: Target,
    size: Option<(u32, u32)>,
    fps: u32,
    kbps: u32,
    dest: Option<String>,
    ssrc: u32,
    pt: u8,
    out: Option<String>,
    secs: Option<f64>,
    cursor: bool,
}

fn parse(args: &[String]) -> Result<Args, String> {
    let mut a = Args {
        target: Target { rect: None, index: 0 },
        size: None,
        fps: 60,
        kbps: 12000,
        dest: None,
        ssrc: 0x5452_4e53,
        pt: 102,
        out: None,
        secs: None,
        cursor: true,
    };
    let mut i = 1;
    let val = |i: usize| args.get(i + 1).cloned().ok_or_else(|| format!("falta o valor de {}", args[i]));
    while i < args.len() {
        match args[i].as_str() {
            "--rect" => {
                let v: Vec<i32> = val(i)?.split(',').filter_map(|x| x.trim().parse().ok()).collect();
                if v.len() != 4 {
                    return Err("--rect x,y,w,h".into());
                }
                a.target.rect = Some([v[0], v[1], v[2], v[3]]);
                i += 1;
            }
            "--monitor" => {
                a.target.index = val(i)?.parse().map_err(|_| "--monitor N")?;
                i += 1;
            }
            "--size" => {
                let v = val(i)?;
                let (w, h) = v.split_once('x').ok_or("--size LxA")?;
                a.size = Some((w.parse().map_err(|_| "--size")?, h.parse().map_err(|_| "--size")?));
                i += 1;
            }
            "--fps" => {
                a.fps = val(i)?.parse::<u32>().map_err(|_| "--fps")?.clamp(1, 240);
                i += 1;
            }
            "--kbps" => {
                a.kbps = val(i)?.parse::<u32>().map_err(|_| "--kbps")?.clamp(100, 200_000);
                i += 1;
            }
            "--dest" => {
                a.dest = Some(val(i)?);
                i += 1;
            }
            "--ssrc" => {
                a.ssrc = val(i)?.parse().map_err(|_| "--ssrc")?;
                i += 1;
            }
            "--pt" => {
                a.pt = val(i)?.parse().map_err(|_| "--pt")?;
                i += 1;
            }
            "--out" => {
                a.out = Some(val(i)?);
                i += 1;
            }
            "--secs" => {
                a.secs = Some(val(i)?.parse().map_err(|_| "--secs")?);
                i += 1;
            }
            "--no-cursor" => a.cursor = false,
            x => return Err(format!("opção desconhecida: {x}")),
        }
        i += 1;
    }
    Ok(a)
}

fn say(kind: &str, v: serde_json::Value) {
    let mut o = std::io::stdout().lock();
    let _ = writeln!(o, "{kind} {v}");
    let _ = o.flush();
}

/// Tamanho de saída: o pedido (par, como o NV12 exige) ou o do monitor
fn even(x: u32) -> u32 {
    (x & !1).max(2)
}

pub fn run(args: &[String]) -> Result<(), String> {
    let a = parse(args)?;
    unsafe {
        // pixels físicos (o DuplicateOutput1 exige) e prioridade de "jogo" para não perder o ritmo
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        CoInitializeEx(None, COINIT_MULTITHREADED).ok().map_err(|e| e.to_string())?;
        set_priority();
    }
    let mut dup = Dup::new(&a.target)?;
    dup.draw_cursor = a.cursor;
    let (ow, oh) = a.size.map(|(w, h)| (even(w), even(h))).unwrap_or((even(dup.width), even(dup.height)));
    let mut conv = Converter::new(&dup.device, &dup.ctx, &dup.frame, dup.width, dup.height, ow, oh, a.fps)?;
    let mut enc = Encoder::new(&dup.device, dup.luid, ow, oh, a.fps, a.kbps)?;
    let mut rtp = match &a.dest {
        Some(d) => Some(RtpSender::new(d, a.ssrc, a.pt).map_err(|e| format!("UDP {d}: {e}"))?),
        None => None,
    };
    let mut file = match &a.out {
        Some(p) => Some(std::fs::File::create(p).map_err(|e| format!("{p}: {e}"))?),
        None => None,
    };
    let monitor = format!("{},{},{},{}", dup.rect.left, dup.rect.top, dup.width, dup.height);
    eprintln!("vídeo: monitor {monitor} → {ow}x{oh} @ {} fps, {} kbps, {} ({}) em {}", a.fps, a.kbps, enc.name, enc.profile, dup.adapter_name);
    say("ready", json!({ "encoder": enc.name, "profile": enc.profile, "width": ow, "height": oh, "fps": a.fps, "monitor": monitor, "gpu": dup.adapter_name }));

    // comandos do app
    let want_key = Arc::new(AtomicBool::new(true));
    let new_kbps = Arc::new(AtomicU32::new(0));
    let cursor_cmd = Arc::new(AtomicU32::new(0)); // 0 = sem mudança, 1 = desliga, 2 = liga
    let (wk, nk, cc) = (want_key.clone(), new_kbps.clone(), cursor_cmd.clone());
    let stop = watch_stdin(Some(Box::new(move |l: &str| {
        let mut it = l.split_whitespace();
        match (it.next(), it.next()) {
            (Some("key"), _) => wk.store(true, Ordering::SeqCst),
            (Some("kbps"), Some(v)) => {
                if let Ok(v) = v.parse::<u32>() {
                    nk.store(v.clamp(100, 200_000), Ordering::SeqCst)
                }
            }
            (Some("cursor"), Some(v)) => cc.store(if v == "0" { 1 } else { 2 }, Ordering::SeqCst),
            _ => {}
        }
    })));

    let t0 = Instant::now();
    let period = Duration::from_secs_f64(1.0 / a.fps as f64);
    let frame_hns = 10_000_000 / a.fps as i64;
    let rtp_base: u32 = (t0.elapsed().as_nanos() as u32).wrapping_mul(2654435761);
    let ts90 = |hns: i64| rtp_base.wrapping_add((hns as i128 * 9 / 1000) as u32);
    let mut next = t0;
    let mut n_tick: u64 = 0;
    let mut composed = false;
    let mut last_key_req = t0 - Duration::from_secs(10);
    let mut out: Vec<Packet> = Vec::new();
    // estatísticas do último segundo
    let (mut s_frames, mut s_bytes, mut s_drops, mut s_keys, mut s_changed) = (0u32, 0u64, 0u32, 0u32, 0u32);
    let mut s_enc_us: u64 = 0;
    let mut last_stats = t0;
    let mut pending: std::collections::VecDeque<(i64, Instant)> = Default::default();
    let mut total_frames: u64 = 0;
    let mut warned_sps = false;

    loop {
        if a.secs.is_none() && unsafe { WaitForSingleObject(stop.event, 0) } == WAIT_OBJECT_0 {
            break;
        }
        if let Some(s) = a.secs {
            if t0.elapsed().as_secs_f64() >= s {
                break;
            }
        }
        // ---- um quadro por "tique"
        let now = Instant::now();
        if now >= next {
            n_tick += 1;
            next += period;
            if now > next + period * 4 {
                next = now + period; // atrasou muito (PC travou): não tenta compensar de uma vez
            }
            let kb = new_kbps.swap(0, Ordering::SeqCst);
            if kb != 0 {
                enc.set_bitrate(kb);
            }
            match cursor_cmd.swap(0, Ordering::SeqCst) {
                1 => dup.draw_cursor = false,
                2 => dup.draw_cursor = true,
                _ => {}
            }
            enc.poll(&mut out)?;
            let changed = dup.acquire()?;
            if changed {
                s_changed += 1;
            }
            if enc.ready() {
                if changed || !composed {
                    dup.compose();
                    composed = true;
                }
                let nv12 = conv.convert()?;
                let hns = t0.elapsed().as_nanos() as i64 / 100;
                let key = want_key.swap(false, Ordering::SeqCst);
                if enc.encode(&nv12, hns, frame_hns, key)? {
                    pending.push_back((hns, Instant::now()));
                    if pending.len() > 64 {
                        pending.pop_front();
                    }
                }
            } else {
                s_drops += 1;
            }
        }
        // ---- o que o codificador terminou vai na hora
        enc.poll(&mut out)?;
        for mut p in out.drain(..) {
            if let Some(i) = pending.iter().position(|(h, _)| *h == p.time) {
                s_enc_us += pending[i].1.elapsed().as_micros() as u64;
                pending.drain(..=i);
            }
            if p.key {
                s_keys += 1;
                // SPS/PPS na frente do quadro-chave (quem entra depois precisa deles)
                let types = nal_types(&p.data);
                if !types.contains(&7) && !enc.seq_header.is_empty() {
                    let mut d = enc.seq_header.clone();
                    d.extend_from_slice(&p.data);
                    p.data = d;
                } else if !types.contains(&7) && !warned_sps {
                    warned_sps = true;
                    eprintln!("aviso: quadro-chave sem SPS/PPS");
                }
            }
            s_frames += 1;
            total_frames += 1;
            s_bytes += useful_len(&p.data) as u64;
            if let Some(r) = rtp.as_mut() {
                r.send_frame(&p.data, ts90(p.time));
            }
            if let Some(f) = file.as_mut() {
                let _ = f.write_all(&p.data);
            }
        }
        // ---- RTCP do servidor
        if let Some(r) = rtp.as_mut() {
            let rin = r.poll_rtcp();
            if rin.keyframe && last_key_req.elapsed() > Duration::from_millis(300) {
                last_key_req = Instant::now();
                want_key.store(true, Ordering::SeqCst);
            }
            if !rin.nacks.is_empty() {
                r.resend(&rin.nacks);
            }
        }
        // ---- uma vez por segundo
        if last_stats.elapsed() >= Duration::from_secs(1) {
            let el = last_stats.elapsed().as_secs_f64();
            last_stats = Instant::now();
            if let Some(r) = rtp.as_mut() {
                r.send_sr(ts90(t0.elapsed().as_nanos() as i64 / 100));
            }
            say(
                "stats",
                json!({
                    "fps": (s_frames as f64 / el * 10.0).round() / 10.0,
                    "kbps": (s_bytes as f64 * 8.0 / el / 1000.0).round(),
                    "drops": s_drops, "keys": s_keys, "changed": s_changed,
                    "encMs": if s_frames > 0 { (s_enc_us as f64 / s_frames as f64 / 100.0).round() / 10.0 } else { 0.0 },
                    "resent": rtp.as_ref().map_or(0, |r| r.resent), "lost": dup.lost,
                    "width": ow, "height": oh, "frames": total_frames, "ticks": n_tick,
                }),
            );
            s_frames = 0;
            s_bytes = 0;
            s_drops = 0;
            s_keys = 0;
            s_changed = 0;
            s_enc_us = 0;
        }
        // ---- espera: com quadro no codificador, acorda a cada 1 ms para mandar assim que ficar pronto (~4 ms);
        // sem nada pendente, dorme até o próximo tique (antes acordava 1000 vezes/s à toa)
        let until_tick = next.saturating_duration_since(Instant::now());
        let wait = if pending.is_empty() { until_tick } else { until_tick.min(Duration::from_millis(1)) };
        if !wait.is_zero() {
            std::thread::sleep(wait);
        }
    }
    enc.stop();
    eprintln!("vídeo: fim ({total_frames} quadros)");
    Ok(())
}

/// Bytes que vão de verdade pela rede (sem enchimento nem delimitador)
fn useful_len(annexb: &[u8]) -> usize {
    crate::rtp::split_annexb(annexb).filter(|n| !n.is_empty() && !matches!(n[0] & 0x1f, 9 | 12)).map(|n| n.len()).sum()
}

unsafe fn set_priority() {
    use windows::Win32::System::Threading::{ABOVE_NORMAL_PRIORITY_CLASS, GetCurrentProcess, SetPriorityClass};
    unsafe {
        let _ = SetPriorityClass(GetCurrentProcess(), ABOVE_NORMAL_PRIORITY_CLASS);
    }
}
