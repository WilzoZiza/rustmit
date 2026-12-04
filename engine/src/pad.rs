// Controles virtuais (jogar junto): cada pessoa liberada por quem transmite vira um controle de Xbox 360 neste PC.
// Precisa do driver ViGEmBus. Protocolo (uma linha por comando no stdin):
//
//   on <n>                                  liga o controle n (0..3) tentando que ele seja o jogador n+1 do XInput
//   off <n>                                 desliga o controle n
//   s <n> <botões> <lt> <rt> <lx> <ly> <rx> <ry>   estado no formato do XInput (botões u16, gatilhos 0..255, eixos i16)
//
// stdout: `ready` (driver ok) ou `nodriver`; `on <n> <índice do XInput>`, `off <n>`, `erro <n> <mensagem>`,
// `rumble <n> <motor grande> <motor pequeno>` (vibração pedida pelo jogo, volta para quem está jogando) e
// `xi a b c d` quando muda quem ocupa cada índice do XInput: `-` vazio, `p` outro controle (deste PC) ou o nosso n.
//
// O Windows dá a um controle novo o menor índice livre do XInput (o "jogador N" dos jogos). Para o controle n cair no
// índice n, os índices livres antes dele são ocupados por controles temporários durante a ligação (saem logo depois).
// O índice que ele ganhou de verdade é descoberto por uma "assinatura" no analógico direito (dentro da zona morta),
// lida pelo XInputGetState: o `get_user_index` do ViGEm respondia 0 para todos.
// Segurança: sem estado novo por 1,5 s o controle solta tudo (a internet caiu com um botão apertado). Fechar o stdin
// desliga todos os controles.
use std::io::{BufRead, Write};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use vigem_client::{Client, TargetId, XButtons, XGamepad, Xbox360Wired};
use windows::Win32::UI::Input::XboxController::{XInputGetState, XINPUT_STATE};

const SLOTS: usize = 4;
const STALE: Duration = Duration::from_millis(1500);
const SIG: i16 = 4321;

/// Quais índices do XInput têm controle agora
fn connected() -> [bool; SLOTS] {
    std::array::from_fn(|i| {
        let mut st = XINPUT_STATE::default();
        unsafe { XInputGetState(i as u32, &mut st) == 0 }
    })
}

/// Espera (até `ms`) uma condição sobre o XInput
fn wait_until(ms: u64, mut f: impl FnMut() -> bool) -> bool {
    let t = Instant::now();
    loop {
        if f() {
            return true;
        }
        if t.elapsed() > Duration::from_millis(ms) {
            return false;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// Linha `xi a b c d`: `-` vazio, `p` outro controle, ou o nosso controle n
pub fn xi_line(conn: &[bool; SLOTS], ours: &[Option<usize>; SLOTS]) -> String {
    let mut l = String::from("xi");
    for i in 0..SLOTS {
        l.push(' ');
        match (ours[i], conn[i]) {
            (Some(n), _) => l.push_str(&n.to_string()),
            (None, true) => l.push('p'),
            (None, false) => l.push('-'),
        }
    }
    l
}

/// Quantos índices livres antes de `n` precisam de um controle temporário para o próximo cair no `n`
/// (nenhum se o próprio `n` já está ocupado: aí ele fica com o menor livre)
pub fn gaps_before(conn: &[bool; SLOTS], n: usize) -> usize {
    if conn[n] { 0 } else { (0..n).filter(|&i| !conn[i]).count() }
}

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
    idx: Option<usize>,
}

fn new_pad(client: &Client) -> Result<Xbox360Wired<&Client>, String> {
    let mut p = Xbox360Wired::new(client, TargetId::XBOX360_WIRED);
    p.plugin().and_then(|_| p.wait_ready()).map_err(|e| format!("{e:?}"))?;
    Ok(p)
}

/// Liga o controle n tentando que ele fique com o índice n do XInput. Devolve o controle e o índice que ele ganhou.
fn plug(client: &Client, n: usize) -> Result<(Xbox360Wired<&Client>, Option<usize>), String> {
    let before = connected();
    let mut temps = Vec::new();
    for _ in 0..gaps_before(&before, n) {
        let want = connected().iter().filter(|&&c| c).count() + 1;
        match new_pad(client) {
            Ok(p) => temps.push(p),
            Err(_) => break,
        }
        wait_until(1000, || connected().iter().filter(|&&c| c).count() >= want);
    }
    let r = new_pad(client).map(|mut pad| {
        // assinatura no analógico direito (dentro da zona morta de qualquer jogo) para achar o índice dele
        let sig = XGamepad { thumb_rx: SIG + n as i16, thumb_ry: -SIG, ..Default::default() };
        let mut idx = None;
        let mut tries = 0;
        {
            // reenvia a assinatura: logo depois de ligar o driver ainda pode descartar o estado
            wait_until(3000, || {
                if tries % 20 == 0 {
                    let _ = pad.update(&sig);
                }
                tries += 1;
                idx = (0..SLOTS).find(|&i| {
                    let mut st = XINPUT_STATE::default();
                    let ok = unsafe { XInputGetState(i as u32, &mut st) } == 0;
                    ok && st.Gamepad.sThumbRX == sig.thumb_rx && st.Gamepad.sThumbRY == sig.thumb_ry
                });
                idx.is_some()
            });
        }
        let _ = pad.update(&XGamepad::default());
        (pad, idx)
    });
    // tira os temporários e espera o Windows soltar os índices deles (senão aparecem como "outro controle")
    let k = temps.len();
    let now = connected().iter().filter(|&&c| c).count();
    for mut t in temps {
        let _ = t.unplug();
    }
    if k > 0 {
        wait_until(1500, || connected().iter().filter(|&&c| c).count() + k <= now);
    }
    r
}

/// `pad --fake` (testes automáticos, sem driver): finge os controles, escreve `got <n> <botões>` quando os botões
/// mudam e devolve uma vibração quando o A é apertado (testa o caminho de volta).
fn fake(args: &[String]) -> Result<(), String> {
    out("ready");
    // `p<i>` nos argumentos finge um controle deste PC no índice i (ex.: `pad --fake p0`)
    let mut phys = [false; SLOTS];
    for a in args {
        if let Some(i) = a.strip_prefix('p').and_then(|v| v.parse::<usize>().ok()).filter(|&i| i < SLOTS) {
            phys[i] = true;
        }
    }
    let mut last = [(u16::MAX, 0u8, 0u8); SLOTS];
    let mut on = [false; SLOTS];
    // índice do XInput de cada controle ligado (mesma regra do Windows: o menor livre, com os temporários)
    let mut idx: [Option<usize>; SLOTS] = [None; SLOTS];
    let report = |idx: &[Option<usize>; SLOTS]| {
        let mut ours = [None; SLOTS];
        for (n, i) in idx.iter().enumerate() {
            if let Some(i) = *i {
                ours[i] = Some(n);
            }
        }
        out(&xi_line(&phys, &ours));
    };
    report(&idx);
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let parts: Vec<&str> = line.split_whitespace().collect();
        match parts.first().copied() {
            Some("on") | Some("off") => {
                if let Some(n) = parts.get(1).and_then(|v| v.parse::<usize>().ok()).filter(|&n| n < SLOTS) {
                    on[n] = parts[0] == "on";
                    if on[n] {
                        let mut used = phys;
                        for i in idx.iter().flatten() {
                            used[*i] = true;
                        }
                        let i = if used[n] { (0..SLOTS).find(|&i| !used[i]) } else { Some(n) };
                        idx[n] = i;
                        out(&format!("on {n} {}", i.map(|i| i as i64).unwrap_or(-1)));
                    } else {
                        idx[n] = None;
                        out(&format!("off {n}"));
                    }
                    report(&idx);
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
        return fake(args);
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
    let mut last_xi = String::new();
    let mut xi_at = Instant::now() - Duration::from_secs(10);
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
                        match plug(&client, n) {
                            Ok((mut pad, idx)) => {
                                if let Ok(req) = pad.request_notification() {
                                    req.spawn_thread(move |_, x| out(&format!("rumble {n} {} {}", x.large_motor, x.small_motor)));
                                }
                                slots[n] = Some(Slot { pad, last: Instant::now(), held: false, idx });
                                out(&format!("on {n} {}", idx.map(|i| i as i64).unwrap_or(-1)));
                                xi_at = Instant::now() - Duration::from_secs(10);
                            }
                            Err(e) => out(&format!("erro {n} {e}")),
                        }
                    }
                    Some("off") => {
                        let Some(n) = parts.get(1).and_then(|v| v.parse::<usize>().ok()).filter(|&n| n < SLOTS) else { continue };
                        if let Some(mut s) = slots[n].take() {
                            let _ = s.pad.unplug();
                            if let Some(i) = s.idx {
                                wait_until(1000, || !connected()[i]);
                            }
                            out(&format!("off {n}"));
                            xi_at = Instant::now() - Duration::from_secs(10);
                        }
                    }
                    _ => {}
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
        // Quem ocupa cada índice do XInput (controles deste PC aparecem como "p"). XInputGetState num índice vazio
        // custa um pouco: só a cada 1 s (e logo depois de ligar/desligar).
        if xi_at.elapsed() > Duration::from_secs(1) {
            xi_at = Instant::now();
            let conn = connected();
            let mut ours = [None; SLOTS];
            for (n, s) in slots.iter().enumerate() {
                if let Some(i) = s.as_ref().and_then(|s| s.idx) {
                    ours[i] = Some(n);
                }
            }
            let l = xi_line(&conn, &ours);
            if l != last_xi {
                out(&l);
                last_xi = l;
            }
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

    #[test]
    fn gaps() {
        // ninguém ligado: o jogador 3 precisa de 2 temporários
        assert_eq!(gaps_before(&[false; 4], 2), 2);
        // controle deste PC no 0: o jogador 2 entra direto
        assert_eq!(gaps_before(&[true, false, false, false], 1), 0);
        assert_eq!(gaps_before(&[true, false, false, false], 3), 2);
        // índice já ocupado: liga no menor livre, sem temporários
        assert_eq!(gaps_before(&[true, false, false, false], 0), 0);
        assert_eq!(xi_line(&[true, true, false, false], &[None, Some(2), None, None]), "xi p 2 - -");
    }
}
