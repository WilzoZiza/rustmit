// Cursor escondido por jogos. Enquanto transmite: quando um jogo esconde o cursor, a captura do Chromium desenha a
// seta padrão no lugar (fica parada no meio da tela). Aqui a seta do sistema vira transparente enquanto o cursor está
// escondido e volta ao aparecer. Escreve "hidden" (recapturar) e "shown" ("shown-arrow" quando volta como a seta
// padrão). Só age quando a janela em primeiro plano é o que está sendo transmitido: o app manda pelo stdin
// "targets w:<hwnd> r:<x>,<y>,<w>,<h>" (vazio = qualquer janela). Termina (e devolve a seta) quando o stdin fecha.
use std::io::Write;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use windows::Win32::Foundation::WAIT_OBJECT_0;
use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromWindow};
use windows::Win32::System::Threading::WaitForSingleObject;
use windows::Win32::UI::HiDpi::{DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, SetProcessDpiAwarenessContext};
use windows::Win32::UI::WindowsAndMessaging::{
    CURSORINFO, CreateCursor, GA_ROOT, GetAncestor, GetCursorInfo, GetForegroundWindow, IDC_ARROW, LoadCursorW,
    OCR_NORMAL, SPI_SETCURSORS, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS, SetSystemCursor, SystemParametersInfoW,
};

use crate::util::watch_stdin;

#[derive(Default, Debug, PartialEq)]
pub struct Targets {
    pub wins: Vec<isize>,
    pub rects: Vec<[i32; 4]>,
}

pub fn parse_targets(line: &str) -> Targets {
    let mut t = Targets::default();
    for tok in line.split_whitespace().skip(1) {
        if let Some(h) = tok.strip_prefix("w:") {
            if let Ok(h) = h.parse::<i64>() {
                t.wins.push(h as isize);
            }
        } else if let Some(r) = tok.strip_prefix("r:") {
            let p: Vec<i32> = r.split(',').filter_map(|x| x.parse().ok()).collect();
            if p.len() == 4 && r.split(',').count() == 4 {
                t.rects.push([p[0], p[1], p[2], p[3]]);
            }
        }
    }
    t
}

fn foreground_is_target(t: &Targets) -> bool {
    if t.wins.is_empty() && t.rects.is_empty() {
        return true;
    }
    unsafe {
        let fg = GetForegroundWindow();
        if fg.is_invalid() {
            return false;
        }
        let mut root = GetAncestor(fg, GA_ROOT);
        if root.is_invalid() {
            root = fg;
        }
        if t.wins.iter().any(|&h| h == root.0 as isize || h == fg.0 as isize) {
            return true;
        }
        if t.rects.is_empty() {
            return false;
        }
        let mut mi = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
        if !GetMonitorInfoW(MonitorFromWindow(root, MONITOR_DEFAULTTONEAREST), &mut mi).as_bool() {
            return true;
        }
        let cx = (mi.rcMonitor.left + mi.rcMonitor.right) / 2;
        let cy = (mi.rcMonitor.top + mi.rcMonitor.bottom) / 2;
        t.rects.iter().any(|b| cx >= b[0] && cx < b[0] + b[2] && cy >= b[1] && cy < b[1] + b[3])
    }
}

/// Seta 32x32 toda transparente (máscara AND = 1, XOR = 0). O SetSystemCursor destrói o handle recebido.
fn blank() -> bool {
    let and = [0xFFu8; 128];
    let xor = [0u8; 128];
    unsafe {
        match CreateCursor(None, 0, 0, 32, 32, and.as_ptr().cast(), xor.as_ptr().cast()) {
            Ok(h) if !h.is_invalid() => SetSystemCursor(h, OCR_NORMAL).is_ok(),
            _ => false,
        }
    }
}

/// Recarrega o esquema de cursores do usuário (o do Painel de Controle)
fn restore() {
    unsafe {
        let _ = SystemParametersInfoW(SPI_SETCURSORS, 0, None, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0));
    }
}

fn say(s: &str) {
    let mut o = std::io::stdout().lock();
    let _ = writeln!(o, "{s}");
    let _ = o.flush();
}

pub fn run(restore_only: bool) -> Result<(), String> {
    if restore_only {
        restore();
        return Ok(());
    }
    // pixels físicos nas coordenadas dos monitores (as mesmas que o app manda)
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
    let targets = Arc::new(Mutex::new(Targets::default()));
    let tg = targets.clone();
    let stop = watch_stdin(Some(Box::new(move |line: &str| {
        if line.starts_with("targets") {
            let t = parse_targets(line);
            eprintln!("alvos: {} janela(s), {} monitor(es)", t.wins.len(), t.rects.len());
            *tg.lock().unwrap() = t;
        }
    })));
    let arrow = unsafe { LoadCursorW(None, IDC_ARROW) }.ok();
    let mut blanked = false;
    let mut hidden_since: Option<Instant> = None;
    while unsafe { WaitForSingleObject(stop.event, 50) } != WAIT_OBJECT_0 {
        let mut ci = CURSORINFO { cbSize: std::mem::size_of::<CURSORINFO>() as u32, ..Default::default() };
        if unsafe { GetCursorInfo(&mut ci) }.is_err() {
            continue;
        }
        // flags 0 = escondido (ShowCursor(false)); hCursor nulo = SetCursor(NULL). Os dois deixam a seta no vídeo.
        let mut hidden = ci.flags.0 == 0 || ci.hCursor.is_invalid();
        // escondido por um jogo que não está no que é transmitido: não mexe na seta de ninguém
        if hidden && !foreground_is_target(&targets.lock().unwrap()) {
            hidden = false;
        }
        if !hidden {
            hidden_since = None;
            if blanked {
                restore();
                blanked = false;
                say(if Some(ci.hCursor) == arrow { "shown-arrow" } else { "shown" });
            }
            continue;
        }
        let since = *hidden_since.get_or_insert_with(Instant::now);
        // espera um pouco: esconder por instantes (ex.: ao digitar) não vale uma recaptura
        if !blanked && since.elapsed().as_millis() >= 700 && blank() {
            blanked = true;
            say("hidden");
        }
    }
    if blanked {
        restore();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn targets() {
        let t = parse_targets("targets w:1234 r:0,0,1920,1080 r:-1920,0,1920,1080 r:1,2,3 w:x");
        assert_eq!(t.wins, vec![1234]);
        assert_eq!(t.rects, vec![[0, 0, 1920, 1080], [-1920, 0, 1920, 1080]]);
        assert_eq!(parse_targets("targets"), Targets::default());
    }
}
