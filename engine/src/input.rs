// Mouse e teclado de quem assiste (jogar junto, jogos simples). Cada pessoa liberada ganha uma seta própria na cor
// dela (sem nome), desenhada por cima de tudo neste PC (janelinha "layered" que não pega clique e fica FORA da captura: quem
// assiste desenha as setas por cima do vídeo, sem atraso). A seta não mexe na seta de verdade do Windows; só quando a
// pessoa clica (ou rola) a seta real pula para o ponto, o clique acontece e depois ela volta para onde estava.
// O teclado vai para a janela em primeiro plano (scancodes, como um teclado de verdade).
//
// Protocolo (uma linha por comando no stdin; <id> = número da pessoa, 0..15):
//   who <id> <rrggbb> <apelido...>         cria/atualiza a seta da pessoa (cor; o apelido fica só no estado)
//   m <id> <alvo> <x> <y>                  seta no ponto x,y (0..1) do alvo: r:<x>,<y>,<w>,<h> (monitor, pixels
//                                          físicos) ou w:<hwnd> (janela). Com botão apertado, a seta real vai junto.
//   hide <id>                              esconde a seta (o mouse da pessoa saiu do vídeo)
//   b <id> <botão 0|1|2> <0|1>             solta/aperta esquerdo, do meio ou direito no ponto da seta
//   wh <id> <delta>                        roda do mouse (120 = um "clique" da roda)
//   k <id> <scancode> <estendida 0|1> <0|1>   solta/aperta uma tecla
//   ping <id>                              "ainda estou aqui" (quem segura uma tecla manda a cada 1 s)
//   off <id>                               solta tudo da pessoa e tira a seta
//   cut                                    solta tudo de todo mundo e esconde as setas
//   hookmode <0|1>                         mouse separado: em vez de mexer na seta do Windows, entra no jogo que está no
//                                          ponto (rustmit_hook.dll, ver gamehook.rs) e manda o mouse e o teclado direto
//                                          para ele; quem transmite continua com o mouse e o foco livres. Fora de um
//                                          jogo que aceite, o clique/tecla é ignorado (nunca rouba a seta nem o teclado).
// `AudioHelper input --capture` deixa as setas aparecerem na captura (prints dos testes).
// stdout: `ready`, `hookmode <0|1>`, `hook ok <pid> <exe>` (entrou no jogo), `hook erro <exe> <motivo>` (vale avisar:
// anticheat, 32 bits, não deixou entrar), `hook pula <exe> <motivo>` (não é jogo, só registro), `hook fim <pid> <exe>`
// (o jogo fechou). Segurança: sem nada de uma pessoa por 3 s, o que ela segurava é solto (a internet caiu com uma tecla
// apertada); a tecla Windows é ignorada. Fechar o stdin solta tudo e sai (a DLL sai do jogo sozinha).
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, Write};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use windows::Win32::Foundation::{COLORREF, HWND, POINT, RECT, SIZE};
use windows::Win32::Graphics::Dwm::{DWMWA_EXTENDED_FRAME_BOUNDS, DwmGetWindowAttribute};
use windows::Win32::Graphics::Gdi::{
    AC_SRC_ALPHA, AC_SRC_OVER, BI_RGB, BITMAPINFO, BITMAPINFOHEADER, BLENDFUNCTION, CreateCompatibleDC,
    CreateDIBSection, CreatePen, CreateSolidBrush, DIB_RGB_COLORS, DeleteDC, DeleteObject, HBITMAP, HDC, HGDIOBJ,
    MONITOR_DEFAULTTONEAREST, MonitorFromPoint, PS_SOLID, Polygon, SelectObject,
};
use windows::Win32::UI::HiDpi::{
    DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, GetDpiForMonitor, MDT_EFFECTIVE_DPI, SetProcessDpiAwarenessContext,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBD_EVENT_FLAGS, KEYBDINPUT, KEYEVENTF_EXTENDEDKEY,
    KEYEVENTF_KEYUP, KEYEVENTF_SCANCODE, MOUSE_EVENT_FLAGS, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_LEFTDOWN,
    MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTDOWN,
    MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_VIRTUALDESK, MOUSEEVENTF_WHEEL, MOUSEINPUT, SendInput,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CS_HREDRAW, CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetCursorPos, GetSystemMetrics,
    HWND_TOPMOST, IsWindow, MSG, PM_REMOVE, PeekMessageW, RegisterClassW, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN,
    SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, SW_HIDE, SWP_NOACTIVATE, SWP_NOSIZE, SWP_SHOWWINDOW, SetCursorPos,
    SetWindowDisplayAffinity, SetWindowPos, ShowWindow, TranslateMessage, ULW_ALPHA, UpdateLayeredWindow,
    WDA_EXCLUDEFROMCAPTURE, WNDCLASSW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
    WS_EX_TRANSPARENT, WS_POPUP,
};
use windows::core::w;

use crate::gamehook;

const MAX_ID: u32 = 16;
const STALE: Duration = Duration::from_secs(3);
const IDLE_HIDE: Duration = Duration::from_secs(60);
const RESTORE_AFTER: Duration = Duration::from_millis(150);

fn out(line: &str) {
    let mut o = std::io::stdout().lock();
    let _ = writeln!(o, "{line}");
    let _ = o.flush();
}

// ------------------------------------------------------------------ partes puras (testadas)
#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Target {
    Rect([i32; 4]),
    Win(isize),
}

pub fn parse_target(tok: &str) -> Option<Target> {
    if let Some(h) = tok.strip_prefix("w:") {
        return h.parse::<i64>().ok().filter(|&h| h != 0).map(|h| Target::Win(h as isize));
    }
    let r = tok.strip_prefix("r:")?;
    let p: Vec<i32> = r.split(',').map(|x| x.parse().ok()).collect::<Option<_>>()?;
    (p.len() == 4 && p[2] > 0 && p[3] > 0).then(|| Target::Rect([p[0], p[1], p[2], p[3]]))
}

/// Ponto (0..1) dentro do retângulo → pixel físico (fica dentro do retângulo)
pub fn map_point(r: [i32; 4], nx: f64, ny: f64) -> (i32, i32) {
    let nx = nx.clamp(0.0, 1.0);
    let ny = ny.clamp(0.0, 1.0);
    let x = r[0] + ((nx * r[2] as f64) as i32).min(r[2] - 1);
    let y = r[1] + ((ny * r[3] as f64) as i32).min(r[3] - 1);
    (x, y)
}

/// Pixel físico → coordenada 0..65535 do SendInput absoluto sobre a área de trabalho virtual
pub fn abs_coord(p: i32, origin: i32, size: i32) -> i32 {
    if size <= 1 {
        return 0;
    }
    (((p - origin) as i64 * 65535 + (size as i64 - 1) / 2) / (size as i64 - 1)).clamp(0, 65535) as i32
}

/// "rrggbb" → COLORREF (0x00bbggrr)
pub fn parse_color(s: &str) -> Option<u32> {
    let v = u32::from_str_radix(s.trim_start_matches('#'), 16).ok().filter(|_| s.trim_start_matches('#').len() == 6)?;
    Some(((v & 0xff) << 16) | (v & 0xff00) | ((v >> 16) & 0xff))
}

/// Tecla bloqueada (Windows esquerda/direita: abriria o Iniciar no PC de quem transmite)
pub fn blocked_key(scan: u16, ext: bool) -> bool {
    ext && (scan == 0x5B || scan == 0x5C)
}

// ------------------------------------------------------------------ seta desenhada (janela layered)
const SS: i32 = 3;

/// Reduz `k` vezes (média de k×k): pixel com cor = opaco, preto puro = transparente. Sai em BGRA pré-multiplicado.
pub fn downsample(src: &[u32], w: usize, h: usize, k: usize) -> Vec<u32> {
    let (ow, oh, n) = (w / k, h / k, (k * k) as u32);
    let mut out = vec![0u32; ow * oh];
    for y in 0..oh {
        for x in 0..ow {
            let (mut a, mut r, mut g, mut b) = (0u32, 0u32, 0u32, 0u32);
            for dy in 0..k {
                for dx in 0..k {
                    let p = src[(y * k + dy) * w + x * k + dx];
                    if p & 0x00ff_ffff != 0 {
                        a += 255;
                        r += (p >> 16) & 0xff;
                        g += (p >> 8) & 0xff;
                        b += p & 0xff;
                    }
                }
            }
            out[y * ow + x] = ((a / n) << 24) | ((r / n) << 16) | ((g / n) << 8) | (b / n);
        }
    }
    out
}

struct Overlay {
    hwnd: HWND,
    w: i32,
    h: i32,
    scale: f64,
    shown: bool,
}

/// Desenha a seta na cor da pessoa (sem nome, a pedido do usuário: quem é quem vai pela cor) num bitmap 32 bits e
/// põe na janela (alfa 0 fora do desenho)
fn paint(hwnd: HWND, color: u32, scale: f64, at: (i32, i32)) -> (i32, i32) {
    // desenha 3x maior e reduz (bordas suaves: o GDI não tem antisserrilhado em polígono)
    let s = |v: f64| (v * scale * SS as f64 * 1.35).round() as i32;
    unsafe {
        let dc: HDC = CreateCompatibleDC(None);
        let w = (s(13.0) + SS * 3 + SS - 1) / SS * SS;
        let h = (s(19.6) + SS * 3 + SS - 1) / SS * SS;
        let bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -h,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
        let Ok(bmp): Result<HBITMAP, _> = CreateDIBSection(Some(dc), &bmi, DIB_RGB_COLORS, &mut bits, None, 0) else {
            let _ = DeleteDC(dc);
            return (0, 0);
        };
        let old_bmp = SelectObject(dc, HGDIOBJ(bmp.0));
        // seta na cor da pessoa com borda branca; ponta em (1,1) = o ponto apontado
        let fill = CreateSolidBrush(COLORREF(color));
        let pen = CreatePen(PS_SOLID, s(1.5).max(1), COLORREF(0x00ffffff));
        let ob = SelectObject(dc, HGDIOBJ(fill.0));
        let op = SelectObject(dc, HGDIOBJ(pen.0));
        let arrow: Vec<POINT> = [(0.0, 0.0), (0.0, 16.0), (4.2, 12.4), (7.0, 18.6), (9.6, 17.4), (6.9, 11.4), (12.0, 11.4)]
            .iter().map(|&(x, y)| POINT { x: SS + s(x), y: SS + s(y) }).collect();
        let _ = Polygon(dc, &arrow);
        // reduz 3x: tudo o que o GDI pintou conta como opaco, o resto (preto puro) como transparente
        let big = std::slice::from_raw_parts(bits as *const u32, (w * h) as usize);
        let small = downsample(big, w as usize, h as usize, SS as usize);
        let (w, h) = (w / SS, h / SS);
        let bmi2 = BITMAPINFO { bmiHeader: BITMAPINFOHEADER { biWidth: w, biHeight: -h, ..bmi.bmiHeader }, ..Default::default() };
        let mut bits2: *mut core::ffi::c_void = std::ptr::null_mut();
        let Ok(bmp2) = CreateDIBSection(Some(dc), &bmi2, DIB_RGB_COLORS, &mut bits2, None, 0) else {
            SelectObject(dc, old_bmp);
            let _ = DeleteObject(HGDIOBJ(bmp.0));
            let _ = DeleteDC(dc);
            return (0, 0);
        };
        std::ptr::copy_nonoverlapping(small.as_ptr(), bits2 as *mut u32, small.len());
        SelectObject(dc, HGDIOBJ(bmp2.0));
        let blend = BLENDFUNCTION { BlendOp: AC_SRC_OVER as u8, BlendFlags: 0, SourceConstantAlpha: 255, AlphaFormat: AC_SRC_ALPHA as u8 };
        let dst = POINT { x: at.0, y: at.1 };
        let size = SIZE { cx: w, cy: h };
        let src = POINT::default();
        let _ = UpdateLayeredWindow(hwnd, None, Some(&dst), Some(&size), Some(dc), Some(&src), COLORREF(0), Some(&blend), ULW_ALPHA);
        SelectObject(dc, ob);
        SelectObject(dc, op);
        let _ = DeleteObject(HGDIOBJ(fill.0));
        let _ = DeleteObject(HGDIOBJ(pen.0));
        SelectObject(dc, old_bmp);
        let _ = DeleteObject(HGDIOBJ(bmp.0));
        let _ = DeleteObject(HGDIOBJ(bmp2.0));
        let _ = DeleteDC(dc);
        (w, h)
    }
}

fn dpi_scale_at(p: (i32, i32)) -> f64 {
    unsafe {
        let m = MonitorFromPoint(POINT { x: p.0, y: p.1 }, MONITOR_DEFAULTTONEAREST);
        let (mut x, mut y) = (96u32, 96u32);
        if GetDpiForMonitor(m, MDT_EFFECTIVE_DPI, &mut x, &mut y).is_err() {
            return 1.0;
        }
        (x as f64 / 96.0).max(1.0)
    }
}

fn new_window(capture: bool) -> Option<HWND> {
    unsafe {
        let ex = WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_NOACTIVATE;
        let hwnd = CreateWindowExW(ex, w!("RustmitSeta"), w!("Rustmit seta"), WS_POPUP, 0, 0, 1, 1, None, None, None, None).ok()?;
        // fora da captura: quem assiste já desenha as setas por cima do vídeo (`--capture` deixa aparecer, para prints)
        if !capture {
            let _ = SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE);
        }
        Some(hwnd)
    }
}

// ------------------------------------------------------------------ entrada (SendInput)
fn send(inputs: &[INPUT]) {
    unsafe {
        SendInput(inputs, std::mem::size_of::<INPUT>() as i32);
    }
}

fn mouse(flags: MOUSE_EVENT_FLAGS, at: Option<(i32, i32)>, data: i32) -> INPUT {
    let (mut dx, mut dy, mut f) = (0, 0, flags);
    if let Some((x, y)) = at {
        unsafe {
            let (vx, vy) = (GetSystemMetrics(SM_XVIRTUALSCREEN), GetSystemMetrics(SM_YVIRTUALSCREEN));
            let (vw, vh) = (GetSystemMetrics(SM_CXVIRTUALSCREEN), GetSystemMetrics(SM_CYVIRTUALSCREEN));
            dx = abs_coord(x, vx, vw);
            dy = abs_coord(y, vy, vh);
        }
        f |= MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
    }
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 { mi: MOUSEINPUT { dx, dy, mouseData: data as u32, dwFlags: f, time: 0, dwExtraInfo: 0 } },
    }
}

fn key(scan: u16, ext: bool, down: bool) -> INPUT {
    let mut f: KEYBD_EVENT_FLAGS = KEYEVENTF_SCANCODE;
    if ext {
        f |= KEYEVENTF_EXTENDEDKEY;
    }
    if !down {
        f |= KEYEVENTF_KEYUP;
    }
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: Default::default(), wScan: scan, dwFlags: f, time: 0, dwExtraInfo: 0 } },
    }
}

const BTN_DOWN: [MOUSE_EVENT_FLAGS; 3] = [MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_RIGHTDOWN];
const BTN_UP: [MOUSE_EVENT_FLAGS; 3] = [MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_RIGHTUP];

fn target_rect(t: Target) -> Option<[i32; 4]> {
    match t {
        Target::Rect(r) => Some(r),
        Target::Win(h) => unsafe {
            let hwnd = HWND(h as *mut _);
            if !IsWindow(Some(hwnd)).as_bool() {
                return None;
            }
            let mut r = RECT::default();
            DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, &mut r as *mut _ as *mut _, std::mem::size_of::<RECT>() as u32).ok()?;
            (r.right > r.left && r.bottom > r.top).then(|| [r.left, r.top, r.right - r.left, r.bottom - r.top])
        },
    }
}

// ------------------------------------------------------------------ estado
struct Who {
    nick: String,
    color: u32,
    win: Option<Overlay>,
    pos: Option<(i32, i32)>,
    buttons: u8,
    keys: HashSet<(u16, bool)>,
    last: Instant,
    game: Option<u32>, // mouse separado: pid do jogo em que a seta da pessoa está
}

impl Who {
    fn new() -> Self {
        Who { nick: String::new(), color: 0x00d4a03a, win: None, pos: None, buttons: 0, keys: HashSet::new(), last: Instant::now(), game: None }
    }
    fn holding(&self) -> bool {
        self.buttons != 0 || !self.keys.is_empty()
    }
}

#[derive(Default)]
struct St {
    capture: bool,
    who: HashMap<u32, Who>,
    saved: Option<POINT>,              // onde a seta real estava antes de um clique de alguém
    restore_at: Option<Instant>,
    hook_on: bool,                     // mouse separado (dentro do jogo)
    games: HashMap<u32, gamehook::Game>, // jogos com a DLL dentro (pid → pipe)
    bad: HashSet<u32>,                 // programas em que não dá para entrar (não tenta de novo)
}

impl St {
    /// Mouse separado: o jogo no ponto (o alvo, se ele for uma janela e o ponto estiver nela; senão a janela de cima no
    /// ponto), entrando nele na primeira vez. None = não é jogo / não deixou entrar.
    fn game_at(&mut self, t: Target, at: (i32, i32)) -> Option<u32> {
        let (h, pid) = match t {
            Target::Win(h) if target_rect(t).is_some_and(|r| gamehook::inside(r, at)) => {
                let mut pid = 0u32;
                unsafe {
                    windows::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId(HWND(h as *mut _), Some(&mut pid));
                }
                (h, pid)
            }
            _ => gamehook::window_at(at.0, at.1).map(|(h, pid)| (h.0 as isize, pid))?,
        };
        if pid == 0 || self.bad.contains(&pid) {
            return None;
        }
        if self.games.contains_key(&pid) {
            return Some(pid);
        }
        match gamehook::attach(pid, h) {
            Ok(g) => {
                out(&format!("hook ok {pid} {}", g.exe));
                self.games.insert(pid, g);
                Some(pid)
            }
            Err(f) => {
                out(&format!("hook {} {} {}", if f.quiet { "pula" } else { "erro" }, f.exe, f.why));
                self.bad.insert(pid);
                None
            }
        }
    }
    /// Manda uma linha para a DLL do jogo; se o jogo fechou, esquece ele
    fn to_game(&mut self, pid: u32, line: &str) -> bool {
        let Some(g) = self.games.get_mut(&pid) else { return false };
        if g.send(line) {
            return true;
        }
        out(&format!("hook fim {pid} {}", g.exe));
        self.games.remove(&pid);
        for w in self.who.values_mut() {
            if w.game == Some(pid) {
                w.game = None;
                w.buttons = 0;
                w.keys.clear();
            }
        }
        false
    }
    fn set_hook_mode(&mut self, on: bool) {
        if on != self.hook_on {
            // solta o que estava apertado pelo caminho antigo antes de trocar
            let ids: Vec<u32> = self.who.keys().copied().collect();
            for id in ids {
                self.release_all(id);
            }
            self.hook_on = on;
            for w in self.who.values_mut() {
                w.game = None;
            }
            if !on {
                self.games.clear(); // fecha os pipes: a DLL sai de cada jogo
            }
        }
        self.bad.clear();
        out(&format!("hookmode {}", on as u8));
    }

    fn grabbing(&self) -> bool {
        self.who.values().any(|w| w.buttons != 0)
    }
    /// A seta real vai ser usada por alguém: guarda onde ela estava (uma vez) e cancela a volta pendente
    fn grab(&mut self) {
        self.restore_at = None;
        if self.saved.is_none() {
            let mut p = POINT::default();
            if unsafe { GetCursorPos(&mut p) }.is_ok() {
                self.saved = Some(p);
            }
        }
    }
    fn release_later(&mut self, after: Duration) {
        if !self.grabbing() && self.saved.is_some() {
            self.restore_at = Some(Instant::now() + after);
        }
    }
    fn release_all(&mut self, id: u32) {
        let Some(w) = self.who.get_mut(&id) else { return };
        if self.hook_on {
            // mouse separado: o que a pessoa segura está dentro do jogo (fora de jogo nada é apertado)
            let (x, y) = w.pos.unwrap_or((0, 0));
            let mut lines: Vec<String> = (0..3).filter(|b| w.buttons & (1 << b) != 0).map(|b| format!("b {b} 0 {x} {y}")).collect();
            lines.extend(w.keys.iter().map(|&(sc, ext)| format!("k {sc} {} 0", ext as u8)));
            w.buttons = 0;
            w.keys.clear();
            if let Some(pid) = w.game {
                for l in lines {
                    self.to_game(pid, &l);
                }
            }
            return;
        }
        let mut ins = Vec::new();
        for b in 0..3 {
            if w.buttons & (1 << b) != 0 {
                ins.push(mouse(BTN_UP[b], w.pos, 0));
            }
        }
        for &(sc, ext) in &w.keys {
            ins.push(key(sc, ext, false));
        }
        if !ins.is_empty() {
            send(&ins);
        }
        w.buttons = 0;
        w.keys.clear();
        self.release_later(RESTORE_AFTER);
    }
    fn hide(&mut self, id: u32) {
        if let Some(o) = self.who.get_mut(&id).and_then(|w| w.win.as_mut()) {
            if o.shown {
                unsafe {
                    let _ = ShowWindow(o.hwnd, SW_HIDE);
                }
                o.shown = false;
            }
        }
    }
    fn drop_who(&mut self, id: u32) {
        self.release_all(id);
        if let Some(w) = self.who.remove(&id) {
            if let Some(o) = w.win {
                unsafe {
                    let _ = DestroyWindow(o.hwnd);
                }
            }
        }
    }

    fn handle(&mut self, line: &str) {
        let p: Vec<&str> = line.split_whitespace().collect();
        if p.first() == Some(&"cut") {
            let ids: Vec<u32> = self.who.keys().copied().collect();
            for id in ids {
                self.release_all(id);
                self.hide(id);
            }
            return;
        }
        if p.first() == Some(&"hookmode") {
            self.set_hook_mode(p.get(1) == Some(&"1"));
            return;
        }
        let Some(id) = p.get(1).and_then(|x| x.parse::<u32>().ok()).filter(|&i| i < MAX_ID) else { return };
        self.who.entry(id).or_insert_with(Who::new).last = Instant::now();
        if self.hook_on && self.handle_hook(id, &p) {
            return;
        }
        let Some(w) = self.who.get_mut(&id) else { return };
        match (p[0], p.len()) {
            ("who", n) if n >= 4 => {
                if let Some(c) = parse_color(p[2]) {
                    w.color = c;
                }
                w.nick = p[3..].join(" ").chars().take(24).collect();
                if let (Some(o), Some(at)) = (w.win.as_mut(), w.pos) {
                    let (ww, hh) = paint(o.hwnd, w.color, o.scale, at);
                    o.w = ww;
                    o.h = hh;
                }
            }
            ("m", 5) => {
                let (Some(t), Ok(nx), Ok(ny)) = (parse_target(p[2]), p[3].parse::<f64>(), p[4].parse::<f64>()) else { return };
                if !nx.is_finite() || !ny.is_finite() {
                    return;
                }
                let Some(r) = target_rect(t) else { return };
                let at = map_point(r, nx, ny);
                w.pos = Some(at);
                let scale = dpi_scale_at(at);
                if w.win.is_none() {
                    if let Some(hwnd) = new_window(self.capture) {
                        w.win = Some(Overlay { hwnd, w: 0, h: 0, scale: 0.0, shown: false });
                    }
                }
                if let Some(o) = w.win.as_mut() {
                    if (o.scale - scale).abs() > 0.01 || o.w == 0 {
                        o.scale = scale;
                        let (ww, hh) = paint(o.hwnd, w.color, scale, at);
                        o.w = ww;
                        o.h = hh;
                    }
                    unsafe {
                        let _ = SetWindowPos(o.hwnd, Some(HWND_TOPMOST), at.0 - 1, at.1 - 1, 0, 0, SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW);
                    }
                    o.shown = true;
                }
                if w.buttons != 0 && !self.hook_on {
                    send(&[mouse(MOUSE_EVENT_FLAGS(0), Some(at), 0)]);
                }
            }
            ("hide", _) => self.hide(id),
            ("b", 4) => {
                let (Ok(b), Ok(d)) = (p[2].parse::<usize>(), p[3].parse::<u8>()) else { return };
                if b > 2 || w.pos.is_none() {
                    return;
                }
                let (at, bit) = (w.pos, 1u8 << b);
                if d == 1 {
                    if w.buttons & bit != 0 {
                        return;
                    }
                    w.buttons |= bit;
                    self.grab();
                    send(&[mouse(BTN_DOWN[b], at, 0)]);
                } else {
                    if w.buttons & bit == 0 {
                        return;
                    }
                    w.buttons &= !bit;
                    send(&[mouse(BTN_UP[b], at, 0)]);
                    self.release_later(RESTORE_AFTER);
                }
            }
            ("wh", 3) => {
                let Ok(d) = p[2].parse::<i32>() else { return };
                let Some(at) = w.pos else { return };
                self.grab();
                send(&[mouse(MOUSEEVENTF_WHEEL, Some(at), d.clamp(-1200, 1200))]);
                self.release_later(Duration::from_millis(300));
            }
            ("k", 5) => {
                let (Ok(sc), Ok(ext), Ok(d)) = (p[2].parse::<u16>(), p[3].parse::<u8>(), p[4].parse::<u8>()) else { return };
                let ext = ext == 1;
                if sc == 0 || sc > 0xff || blocked_key(sc, ext) {
                    return;
                }
                if d == 1 {
                    w.keys.insert((sc, ext));
                } else if !w.keys.remove(&(sc, ext)) {
                    return;
                }
                send(&[key(sc, ext, d == 1)]);
            }
            ("ping", _) => {}
            ("off", _) => self.drop_who(id),
            _ => {}
        }
    }

    /// Mouse separado: m/b/wh/k vão para a DLL do jogo em que a seta da pessoa está (true = já tratado; o "m" continua
    /// no caminho normal só para desenhar a seta). Fora de um jogo, clique, roda e tecla são ignorados.
    fn handle_hook(&mut self, id: u32, p: &[&str]) -> bool {
        match (p[0], p.len()) {
            ("m", 5) => {
                let (Some(t), Ok(nx), Ok(ny)) = (parse_target(p[2]), p[3].parse::<f64>(), p[4].parse::<f64>()) else { return true };
                if !nx.is_finite() || !ny.is_finite() {
                    return true;
                }
                let Some(r) = target_rect(t) else { return true };
                let at = map_point(r, nx, ny);
                let game = self.game_at(t, at);
                let Some(w) = self.who.get(&id) else { return true };
                if w.game != game && w.holding() {
                    self.release_all(id); // saiu do jogo segurando algo: solta lá
                }
                if let Some(w) = self.who.get_mut(&id) {
                    w.game = game;
                }
                if let Some(pid) = game {
                    self.to_game(pid, &format!("m {} {}", at.0, at.1));
                }
                false
            }
            ("b", 4) => {
                let (Ok(b), Ok(d)) = (p[2].parse::<usize>(), p[3].parse::<u8>()) else { return true };
                let Some(w) = self.who.get_mut(&id) else { return true };
                let (Some(pid), Some((x, y))) = (w.game, w.pos) else { return true };
                if b > 2 {
                    return true;
                }
                let bit = 1u8 << b;
                if (d == 1) == (w.buttons & bit != 0) {
                    return true; // já estava assim
                }
                w.buttons ^= bit;
                self.to_game(pid, &format!("b {b} {} {x} {y}", (d == 1) as u8));
                true
            }
            ("wh", 3) => {
                let Ok(d) = p[2].parse::<i32>() else { return true };
                let Some(w) = self.who.get(&id) else { return true };
                let (Some(pid), Some((x, y))) = (w.game, w.pos) else { return true };
                self.to_game(pid, &format!("wh {} {x} {y}", d.clamp(-1200, 1200)));
                true
            }
            ("k", 5) => {
                let (Ok(sc), Ok(ext), Ok(d)) = (p[2].parse::<u16>(), p[3].parse::<u8>(), p[4].parse::<u8>()) else { return true };
                let ext = ext == 1;
                if sc == 0 || sc > 0xff || blocked_key(sc, ext) {
                    return true;
                }
                let Some(w) = self.who.get_mut(&id) else { return true };
                let Some(pid) = w.game else { return true };
                if d == 1 {
                    w.keys.insert((sc, ext));
                } else if !w.keys.remove(&(sc, ext)) {
                    return true;
                }
                self.to_game(pid, &format!("k {sc} {} {}", ext as u8, (d == 1) as u8));
                true
            }
            _ => false,
        }
    }

    fn tick(&mut self) {
        let now = Instant::now();
        let ids: Vec<u32> = self.who.keys().copied().collect();
        for id in ids {
            let w = &self.who[&id];
            let idle = now.duration_since(w.last);
            if w.holding() && idle > STALE {
                out(&format!("solto {id}"));
                self.release_all(id);
            }
            if idle > IDLE_HIDE {
                self.hide(id);
            }
        }
        if let Some(t) = self.restore_at {
            if now >= t && !self.grabbing() {
                if let Some(p) = self.saved.take() {
                    unsafe {
                        let _ = SetCursorPos(p.x, p.y);
                    }
                }
                self.restore_at = None;
            }
        }
    }

    /// Jogos em tela cheia também ficam "por cima de tudo": reafirma as setas visíveis no topo
    fn keep_on_top(&self) {
        for w in self.who.values() {
            if let Some(o) = w.win.as_ref().filter(|o| o.shown) {
                unsafe {
                    let _ = SetWindowPos(o.hwnd, Some(HWND_TOPMOST), 0, 0, 0, 0, SWP_NOSIZE | SWP_NOACTIVATE | windows::Win32::UI::WindowsAndMessaging::SWP_NOMOVE);
                }
            }
        }
    }
}

unsafe extern "system" fn wndproc(h: HWND, m: u32, w: windows::Win32::Foundation::WPARAM, l: windows::Win32::Foundation::LPARAM) -> windows::Win32::Foundation::LRESULT {
    unsafe { DefWindowProcW(h, m, w, l) }
}

pub fn run(args: &[String]) -> Result<(), String> {
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let wc = WNDCLASSW { style: CS_HREDRAW, lpfnWndProc: Some(wndproc), lpszClassName: w!("RustmitSeta"), ..Default::default() };
        if RegisterClassW(&wc) == 0 {
            return Err("RegisterClassW falhou".into());
        }
    }
    let (tx, rx) = mpsc::channel::<String>();
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines() {
            let Ok(line) = line else { break };
            if tx.send(line).is_err() {
                break;
            }
        }
    });
    gamehook::clean_temp();
    out("ready");
    let mut st = St { capture: args.iter().any(|a| a == "--capture"), ..Default::default() };
    let mut last_top = Instant::now();
    loop {
        match rx.recv_timeout(Duration::from_millis(15)) {
            Ok(l) => {
                st.handle(l.trim());
                while let Ok(l) = rx.try_recv() {
                    st.handle(l.trim());
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
        st.tick();
        if last_top.elapsed() > Duration::from_secs(1) {
            st.keep_on_top();
            last_top = Instant::now();
        }
        unsafe {
            let mut msg = MSG::default();
            while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
    }
    let ids: Vec<u32> = st.who.keys().copied().collect();
    for id in ids {
        st.drop_who(id);
    }
    st.restore_at = Some(Instant::now());
    st.tick();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn targets() {
        assert_eq!(parse_target("r:0,0,1920,1080"), Some(Target::Rect([0, 0, 1920, 1080])));
        assert_eq!(parse_target("r:-1920,0,1920,1080"), Some(Target::Rect([-1920, 0, 1920, 1080])));
        assert_eq!(parse_target("r:0,0,0,1080"), None);
        assert_eq!(parse_target("r:1,2,3"), None);
        assert_eq!(parse_target("w:1234"), Some(Target::Win(1234)));
        assert_eq!(parse_target("w:0"), None);
        assert_eq!(parse_target("x:1"), None);
    }

    #[test]
    fn points() {
        let r = [-1920, 0, 1920, 1080];
        assert_eq!(map_point(r, 0.0, 0.0), (-1920, 0));
        assert_eq!(map_point(r, 1.0, 1.0), (-1, 1079));
        assert_eq!(map_point(r, 0.5, 0.5), (-960, 540));
        assert_eq!(map_point(r, -3.0, 9.0), (-1920, 1079));
    }

    #[test]
    fn absolute() {
        assert_eq!(abs_coord(0, 0, 1920), 0);
        assert_eq!(abs_coord(1919, 0, 1920), 65535);
        assert_eq!(abs_coord(-1920, -1920, 3840), 0);
        assert_eq!(abs_coord(1919, -1920, 3840), 65535);
        assert_eq!(abs_coord(5000, 0, 1920), 65535);
    }

    #[test]
    fn reduce() {
        // 2x2 → 1: metade pintada de branco = meio transparente, cor pré-multiplicada
        let o = downsample(&[0x00ffffff, 0, 0x00ffffff, 0], 2, 2, 2);
        assert_eq!(o, vec![0x7f7f7f7f]);
        let o = downsample(&[0x00102030; 9], 3, 3, 3);
        assert_eq!(o, vec![0xff102030]);
    }

    #[test]
    fn colors_and_keys() {
        assert_eq!(parse_color("ff8000"), Some(0x000080ff));
        assert_eq!(parse_color("#00ff00"), Some(0x0000ff00));
        assert_eq!(parse_color("fff"), None);
        assert!(blocked_key(0x5B, true));
        assert!(!blocked_key(0x5B, false));
        assert!(!blocked_key(0x1E, false));
    }
}
