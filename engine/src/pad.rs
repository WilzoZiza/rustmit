// Controles virtuais (jogar junto): cada pessoa liberada por quem transmite vira um controle de Xbox 360 neste PC.
// Precisa do driver ViGEmBus. Protocolo (uma linha por comando no stdin):
//
//   on <n>                                  liga o controle n (0..3)
//   off <n>                                 desliga o controle n
//   s <n> <botões> <lt> <rt> <lx> <ly> <rx> <ry>   estado no formato do XInput (botões u16, gatilhos 0..255, eixos i16)
//
// stdout: `ready` (driver ok) ou `nodriver`; `on <n> <índice do XInput>`, `off <n>`, `erro <n> <mensagem>` e
// `rumble <n> <motor grande> <motor pequeno>` (vibração pedida pelo jogo, volta para quem está jogando).
// Segurança: sem estado novo por 1,5 s o controle solta tudo (a internet caiu com um botão apertado). Fechar o stdin
// desliga todos os controles.
use std::io::{BufRead, Write};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use vigem_client::{Client, TargetId, XButtons, XGamepad, Xbox360Wired};

const SLOTS: usize = 4;
const STALE: Duration = Duration::from_millis(1500);

fn out(line: &str) {
    let mut o = std::io::stdout().lock();
    let _ = writeln!(o, "{line}");
    let _ = o.flush();
}

/// Linha `s ...` → (controle, estado)
pub fn parse_state(parts: &[&str]) -> Option<(usize, XGamepad)> {
    if parts.len() != 9 || parts[0] != "s" {
        return None;
    }
    let n: usize = parts[1].parse().ok().filter(|&n| n < SLOTS)?;
    let g = XGamepad {
        buttons: XButtons(parts[2].parse().ok()?),
        left_trigger: parts[3].parse().ok()?,
        right_trigger: parts[4].parse().ok()?,
        thumb_lx: parts[5].parse().ok()?,
        thumb_ly: parts[6].parse().ok()?,
        thumb_rx: parts[7].parse().ok()?,
        thumb_ry: parts[8].parse().ok()?,
    };
    Some((n, g))
}

struct Slot<'a> {
    pad: Xbox360Wired<&'a Client>,
    last: Instant,
    held: bool,
}

/// `pad --fake` (testes automáticos, sem driver): finge os controles, escreve `got <n> <botões>` quando os botões
/// mudam e devolve uma vibração quando o A é apertado (testa o caminho de volta).
fn fake() -> Result<(), String> {
    out("ready");
    let mut last = [(u16::MAX, 0u8, 0u8); SLOTS];
    let mut on = [false; SLOTS];
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let parts: Vec<&str> = line.split_whitespace().collect();
        match parts.first().copied() {
            Some("on") | Some("off") => {
                if let Some(n) = parts.get(1).and_then(|v| v.parse::<usize>().ok()).filter(|&n| n < SLOTS) {
                    on[n] = parts[0] == "on";
                    out(&if on[n] { format!("on {n} {n}") } else { format!("off {n}") });
                }
            }
            _ => {
                if let Some((n, g)) = parse_state(&parts) {
                    let b = u16::from(g.buttons);
                    // gatilhos em 4 níveis para não encher o log
                    let cur = (b, g.left_trigger / 64, g.right_trigger / 64);
                    if on[n] && cur != last[n] {
                        out(&format!("got {n} {b} lt={} rt={} lx={} ly={}", g.left_trigger, g.right_trigger, g.thumb_lx, g.thumb_ly));
                        if b & XButtons::A != 0 && last[n].0 & XButtons::A == 0 {
                            out(&format!("rumble {n} 255 64"));
                        }
                        last[n] = cur;
                    }
                }
            }
        }
    }
    Ok(())
}

pub fn run(args: &[String]) -> Result<(), String> {
    if args.iter().any(|a| a == "--fake") {
        return fake();
    }
    let client = match Client::connect() {
        Ok(c) => c,
        Err(e) => {
            out("nodriver");
            return Err(format!("driver ViGEmBus não encontrado ({e:?})"));
        }
    };
    out("ready");

    let (tx, rx) = mpsc::channel::<String>();
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines() {
            let Ok(line) = line else { break };
            if tx.send(line).is_err() {
                break;
            }
        }
    });

    let mut slots: Vec<Option<Slot>> = (0..SLOTS).map(|_| None).collect();
    loop {
        match rx.recv_timeout(Duration::from_millis(250)) {
            Ok(line) => {
                let parts: Vec<&str> = line.split_whitespace().collect();
                match parts.first().copied() {
                    Some("s") => {
                        if let Some((n, g)) = parse_state(&parts) {
                            if let Some(s) = slots[n].as_mut() {
                                if let Err(e) = s.pad.update(&g) {
                                    out(&format!("erro {n} {e:?}"));
                                }
                                s.last = Instant::now();
                                s.held = g != XGamepad::default();
                            }
                        }
                    }
                    Some("on") => {
                        let Some(n) = parts.get(1).and_then(|v| v.parse::<usize>().ok()).filter(|&n| n < SLOTS) else { continue };
                        if slots[n].is_some() {
                            continue;
                        }
                        let mut pad = Xbox360Wired::new(&client, TargetId::XBOX360_WIRED);
                        let r = pad.plugin().and_then(|_| pad.wait_ready());
                        match r {
                            Ok(()) => {
                                let idx = pad.get_user_index().map(|i| i as i64).unwrap_or(-1);
                                if let Ok(req) = pad.request_notification() {
                                    req.spawn_thread(move |_, x| out(&format!("rumble {n} {} {}", x.large_motor, x.small_motor)));
                                }
                                slots[n] = Some(Slot { pad, last: Instant::now(), held: false });
                                out(&format!("on {n} {idx}"));
                            }
                            Err(e) => out(&format!("erro {n} {e:?}")),
                        }
                    }
                    Some("off") => {
                        let Some(n) = parts.get(1).and_then(|v| v.parse::<usize>().ok()).filter(|&n| n < SLOTS) else { continue };
                        if let Some(mut s) = slots[n].take() {
                            let _ = s.pad.unplug();
                            out(&format!("off {n}"));
                        }
                    }
                    _ => {}
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
        // Solta os botões de quem parou de mandar (conexão caiu no meio de um comando)
        for (n, s) in slots.iter_mut().enumerate() {
            if let Some(s) = s.as_mut() {
                if s.held && s.last.elapsed() > STALE {
                    let _ = s.pad.update(&XGamepad::default());
                    s.held = false;
                    out(&format!("solto {n}"));
                }
            }
        }
    }
    for s in slots.iter_mut() {
        if let Some(s) = s.as_mut() {
            let _ = s.pad.unplug();
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse() {
        let l = "s 2 4097 255 0 -32768 32767 0 -1";
        let p: Vec<&str> = l.split_whitespace().collect();
        let (n, g) = parse_state(&p).unwrap();
        assert_eq!(n, 2);
        assert_eq!(u16::from(g.buttons), 0x1001);
        assert_eq!((g.left_trigger, g.right_trigger), (255, 0));
        assert_eq!((g.thumb_lx, g.thumb_ly, g.thumb_rx, g.thumb_ry), (-32768, 32767, 0, -1));
        assert!(parse_state(&"s 4 0 0 0 0 0 0 0".split_whitespace().collect::<Vec<_>>()).is_none());
        assert!(parse_state(&"s 0 70000 0 0 0 0 0 0".split_whitespace().collect::<Vec<_>>()).is_none());
    }
}
