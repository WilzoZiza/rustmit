// Jogo falso para testar o mouse separado sem um jogo de verdade: uma janela "por cima de tudo" no meio do monitor
// principal que NÃO pega o foco (simula quem transmite usando outro programa), carrega o opengl32 (o helper só entra
// em programas que desenham) e registra num arquivo o que chega pela window proc, mais o que ela "vê" pelas funções
// trocadas (GetCursorPos, GetForegroundWindow) e a seta de verdade (GetPhysicalCursorPos, que a DLL não troca).
//
//   fakegame.exe <arquivo de log> <segundos>
use std::io::Write;
use std::sync::Mutex;

use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM};
use windows::Win32::System::LibraryLoader::LoadLibraryW;
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::w;

static LOG: Mutex<Option<std::fs::File>> = Mutex::new(None);
static MOVES: Mutex<u32> = Mutex::new(0);

fn log(s: &str) {
    if let Ok(mut g) = LOG.lock() {
        if let Some(f) = g.as_mut() {
            let _ = writeln!(f, "{s}");
        }
    }
}

fn seen(h: HWND) -> String {
    unsafe {
        let mut v = POINT::default();
        let _ = GetCursorPos(&mut v);
        let mut real = POINT::default();
        let _ = GetPhysicalCursorPos(&mut real);
        let fg = GetForegroundWindow() == h;
        format!("jogo vê seta={},{} foco={} | seta real={},{}", v.x, v.y, fg as u8, real.x, real.y)
    }
}

unsafe extern "system" fn proc(h: HWND, m: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    let (x, y) = ((l.0 & 0xffff) as i16, ((l.0 >> 16) & 0xffff) as i16);
    match m {
        WM_MOUSEMOVE => {
            let mut n = MOVES.lock().unwrap();
            *n += 1;
            if *n % 20 == 1 {
                log(&format!("MOVE {x},{y} (#{n}) | {}", seen(h)));
            }
        }
        WM_LBUTTONDOWN | WM_LBUTTONUP | WM_RBUTTONDOWN | WM_RBUTTONUP | WM_MBUTTONDOWN | WM_MBUTTONUP => {
            let n = match m {
                WM_LBUTTONDOWN => "ESQ↓",
                WM_LBUTTONUP => "ESQ↑",
                WM_RBUTTONDOWN => "DIR↓",
                WM_RBUTTONUP => "DIR↑",
                WM_MBUTTONDOWN => "MEIO↓",
                _ => "MEIO↑",
            };
            log(&format!("{n} {x},{y} | {}", seen(h)));
        }
        WM_MOUSEWHEEL => log(&format!("RODA {} | {}", (w.0 >> 16) as i16, seen(h))),
        WM_KEYDOWN => log(&format!("TECLA↓ vk={:#x} scan={:#x}", w.0, (l.0 >> 16) & 0xff)),
        WM_KEYUP => log(&format!("TECLA↑ vk={:#x}", w.0)),
        WM_CHAR => log(&format!("CHAR {:?}", char::from_u32(w.0 as u32).unwrap_or('?'))),
        WM_KILLFOCUS => log("KILLFOCUS (não devia chegar com a DLL)"),
        WM_DESTROY => unsafe { PostQuitMessage(0) },
        _ => {}
    }
    unsafe { DefWindowProcW(h, m, w, l) }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let path = args.get(1).cloned().unwrap_or_else(|| "fakegame.log".into());
    let secs: u32 = args.get(2).and_then(|s| s.parse().ok()).unwrap_or(60);
    *LOG.lock().unwrap() = std::fs::File::create(&path).ok();
    unsafe {
        let _ = LoadLibraryW(w!("opengl32.dll"));
        let wc = WNDCLASSW { lpfnWndProc: Some(proc), lpszClassName: w!("JogoFalso"), hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(), ..Default::default() };
        RegisterClassW(&wc);
        let (sw, sh) = (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN));
        let (ww, wh) = (640, 400);
        let h = CreateWindowExW(WS_EX_TOPMOST | WS_EX_NOACTIVATE, w!("JogoFalso"), w!("Jogo falso (teste do mouse separado)"), WS_OVERLAPPEDWINDOW,
            (sw - ww) / 2, (sh - wh) / 2, ww, wh, None, None, None, None).unwrap();
        let _ = ShowWindow(h, SW_SHOWNOACTIVATE);
        log(&format!("pronto: janela {:?} | {}", h.0, seen(h)));
        SetTimer(Some(h), 1, secs * 1000, None);
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            if msg.message == WM_TIMER {
                break;
            }
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        log(&format!("fim | {}", seen(h)));
    }
}
