// rustmit_hook.dll: entra no jogo (o "AudioHelper input" injeta) e entrega o mouse e o teclado de quem joga junto direto
// na janela do jogo, sem mexer na seta nem no foco do Windows de quem transmite (ele continua usando o PC). Feito a partir
// do hook do Bapsec (código de um amigo do usuário, para o Mewgenics, que é SDL3):
//  1. Troca na IAT (do .exe e das DLLs da pasta do jogo) das funções do USER32 com que o jogo lê foco, seta e teclas: o
//     jogo acha que está sempre em foco e lê o estado "virtual" de quem joga junto (misturado com o real só quando o jogo
//     está de verdade em primeiro plano).
//  2. Subclasse da janela do jogo: os eventos viram WM_MOUSEMOVE/WM_LBUTTONDOWN/WM_KEYDOWN/WM_CHAR entregues direto à
//     window proc do jogo. Entrada real que chega com o jogo fora do primeiro plano (a seta de quem transmite passando por
//     cima) é descartada, e a perda de foco não chega ao jogo.
//  3. Pipe \\.\pipe\rustmit-hook-<pid> (só entrada; o helper escreve uma linha por evento):
//       win <hwnd>                 janela do jogo (0 = a maior janela visível do processo); vem primeiro
//       m <x> <y>                  seta virtual no ponto (pixels físicos da tela)
//       b <0|1|2> <0|1> <x> <y>    solta/aperta o botão esquerdo, do meio ou direito
//       wh <delta> <x> <y>         roda (120 = um "clique")
//       k <scan> <ext 0|1> <0|1>   tecla (scancode; o caractere sai pelo layout de teclado deste PC)
//       r                          solta tudo
//     O helper fechou o pipe → solta tudo, desfaz as trocas e a DLL sai do jogo.
// Log: %TEMP%\rustmit_hook.log. Só funciona em jogo que lê a entrada pelo USER32 (mensagens da janela, GetCursorPos,
// GetAsyncKeyState...): Raw Input, DirectInput e jogos com anticheat ficam de fora (o helper nem injeta nesses).
#![allow(non_snake_case)]

use std::ffi::c_void;
use std::io::{BufRead, BufReader, Write};
use std::os::windows::io::FromRawHandle;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU8, AtomicU64, AtomicUsize, Ordering::Relaxed};
use std::time::{Duration, Instant};

use windows::Win32::Foundation::{CloseHandle, ERROR_PIPE_CONNECTED, GetLastError, HMODULE, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{ClientToScreen, ScreenToClient};
use windows::Win32::Storage::FileSystem::PIPE_ACCESS_INBOUND;
use windows::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, MODULEENTRY32W, Module32FirstW, Module32NextW, TH32CS_SNAPMODULE};
use windows::Win32::System::LibraryLoader::{DisableThreadLibraryCalls, FreeLibraryAndExitThread, GetModuleFileNameW};
use windows::Win32::System::Memory::{PAGE_PROTECTION_FLAGS, PAGE_READWRITE, VirtualProtect};
use windows::Win32::System::Pipes::{ConnectNamedPipe, CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_TYPE_BYTE, PIPE_WAIT};
use windows::Win32::System::SystemInformation::GetTickCount64;
use windows::Win32::System::Threading::{CreateThread, GetCurrentProcessId, THREAD_CREATION_FLAGS};
use windows::Win32::UI::HiDpi::PhysicalToLogicalPointForPerMonitorDPI;
use windows::Win32::UI::Input::KeyboardAndMouse::{MAP_VIRTUAL_KEY_TYPE, MapVirtualKeyW, ToUnicode};
use windows::Win32::UI::WindowsAndMessaging::{
    CallWindowProcW, DefWindowProcW, EnumWindows, GWLP_WNDPROC, GetClientRect, GetWindow, GetWindowLongPtrW,
    GetWindowThreadProcessId, GW_OWNER, IsWindow, IsWindowVisible, PostMessageW, SMTO_BLOCK, SendMessageTimeoutW,
    SetWindowLongPtrW, WM_ACTIVATE, WM_ACTIVATEAPP, WM_APP, WM_CHAR, WM_INPUT, WM_KEYDOWN, WM_KEYUP, WM_KILLFOCUS,
    WM_LBUTTONDBLCLK, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MBUTTONDBLCLK, WM_MBUTTONDOWN, WM_MBUTTONUP,
    WM_MOUSEHWHEEL, WM_MOUSEMOVE, WM_MOUSEWHEEL, WM_NCACTIVATE, WM_RBUTTONDBLCLK, WM_RBUTTONDOWN,
    WM_RBUTTONUP, WM_SETFOCUS, WM_SYSKEYDOWN, WM_XBUTTONDBLCLK, WM_XBUTTONDOWN, WM_XBUTTONUP,
};
use windows::core::{BOOL, HSTRING};

const WM_EV: u32 = WM_APP + 0x4B5;
const WM_CTL: u32 = WM_APP + 0x4B6;
const WM_MOUSEHOVER: u32 = 0x02A1;
const WM_MOUSELEAVE: u32 = 0x02A3;
/// Enquanto quem joga junto mexe (e até 1 s depois, ou enquanto segura um botão), o mouse do jogo é dele
const LEASE_MS: u64 = 1000;

// VKs usados aqui
const VK_LBUTTON: usize = 0x01;
const VK_RBUTTON: usize = 0x02;
const VK_MBUTTON: usize = 0x04;
const VK_XBUTTON1: usize = 0x05;
const VK_XBUTTON2: usize = 0x06;
const VK_SHIFT: usize = 0x10;
const VK_CONTROL: usize = 0x11;
const VK_MENU: usize = 0x12;
const VK_CAPITAL: usize = 0x14;
const VK_LSHIFT: usize = 0xA0;
const VK_RSHIFT: usize = 0xA1;
const VK_LCONTROL: usize = 0xA2;
const VK_RCONTROL: usize = 0xA3;
const VK_LMENU: usize = 0xA4;
const VK_RMENU: usize = 0xA5;

// ------------------------------------------------------------------ estado
static SELF: AtomicUsize = AtomicUsize::new(0);
static GAME: AtomicUsize = AtomicUsize::new(0);
static ORIG: AtomicUsize = AtomicUsize::new(0);
static ACTIVE: AtomicBool = AtomicBool::new(false);
static RESTORED: AtomicBool = AtomicBool::new(false);
// seta e teclas virtuais (de quem joga junto); só mudam na thread do jogo
static VX: AtomicI32 = AtomicI32::new(0);
static VY: AtomicI32 = AtomicI32::new(0);
static VKEYS: [AtomicU8; 256] = [const { AtomicU8::new(0) }; 256];
static REMOTE_UNTIL: AtomicU64 = AtomicU64::new(0);
static LAST_REMOTE: AtomicBool = AtomicBool::new(false);
static PATCHED: Mutex<Vec<(usize, usize, usize)>> = Mutex::new(Vec::new()); // (slot, original, nosso)
static LOG: Mutex<Option<std::fs::File>> = Mutex::new(None);

fn log(msg: &str) {
    let Ok(mut g) = LOG.lock() else { return };
    if g.is_none() {
        let p = std::env::temp_dir().join("rustmit_hook.log");
        *g = std::fs::OpenOptions::new().create(true).append(true).open(p).ok();
    }
    if let Some(f) = g.as_mut() {
        let _ = writeln!(f, "{} [{}] {msg}", unsafe { GetTickCount64() }, unsafe { GetCurrentProcessId() });
    }
}

fn game() -> HWND {
    HWND(GAME.load(Relaxed) as *mut c_void)
}
fn vk(i: usize) -> bool {
    VKEYS[i & 0xff].load(Relaxed) & 0x80 != 0
}
fn now() -> u64 {
    unsafe { GetTickCount64() }
}

// ------------------------------------------------------------------ funções de verdade (o que estava na IAT)
mod sys {
    use windows::Win32::Foundation::{HWND, POINT, RECT};
    use windows::core::BOOL;
    #[link(name = "user32")]
    unsafe extern "system" {
        pub fn GetForegroundWindow() -> HWND;
        pub fn GetFocus() -> HWND;
        pub fn GetActiveWindow() -> HWND;
        pub fn GetCursorPos(p: *mut POINT) -> BOOL;
        pub fn SetCursorPos(x: i32, y: i32) -> BOOL;
        pub fn GetAsyncKeyState(vk: i32) -> i16;
        pub fn GetKeyState(vk: i32) -> i16;
        pub fn GetKeyboardState(k: *mut u8) -> BOOL;
        pub fn ClipCursor(r: *const RECT) -> BOOL;
        pub fn SetCapture(h: HWND) -> HWND;
        pub fn SetForegroundWindow(h: HWND) -> BOOL;
        pub fn SetFocus(h: HWND) -> HWND;
        pub fn SetActiveWindow(h: HWND) -> HWND;
    }
}
type FnW0 = unsafe extern "system" fn() -> HWND;
type FnPt = unsafe extern "system" fn(*mut POINT) -> BOOL;
type FnXY = unsafe extern "system" fn(i32, i32) -> BOOL;
type FnKey = unsafe extern "system" fn(i32) -> i16;
type FnKb = unsafe extern "system" fn(*mut u8) -> BOOL;
type FnClip = unsafe extern "system" fn(*const RECT) -> BOOL;
type FnW1 = unsafe extern "system" fn(HWND) -> HWND;
type FnB1 = unsafe extern "system" fn(HWND) -> BOOL;

static R_FG: AtomicUsize = AtomicUsize::new(0);
static R_FOCUS: AtomicUsize = AtomicUsize::new(0);
static R_ACTIVE: AtomicUsize = AtomicUsize::new(0);
static R_GETPOS: AtomicUsize = AtomicUsize::new(0);
static R_SETPOS: AtomicUsize = AtomicUsize::new(0);
static R_ASYNC: AtomicUsize = AtomicUsize::new(0);
static R_KEYSTATE: AtomicUsize = AtomicUsize::new(0);
static R_KEYBOARD: AtomicUsize = AtomicUsize::new(0);
static R_CLIP: AtomicUsize = AtomicUsize::new(0);
static R_CAPTURE: AtomicUsize = AtomicUsize::new(0);
static R_SETFG: AtomicUsize = AtomicUsize::new(0);
static R_SETFOCUS: AtomicUsize = AtomicUsize::new(0);
static R_SETACTIVE: AtomicUsize = AtomicUsize::new(0);

/// A função que o jogo usava (a da IAT, que pode ter outro hook antes, como o overlay da Steam) ou a do USER32
fn real<F: Copy>(slot: &AtomicUsize, fallback: F) -> F {
    let p = slot.load(Relaxed);
    if p == 0 { fallback } else { unsafe { std::mem::transmute_copy::<usize, F>(&p) } }
}
fn real_fg() -> HWND {
    unsafe { real::<FnW0>(&R_FG, sys::GetForegroundWindow)() }
}
fn really_fg() -> bool {
    let g = GAME.load(Relaxed);
    g != 0 && real_fg().0 as usize == g
}
fn remote_buttons() -> bool {
    [VK_LBUTTON, VK_RBUTTON, VK_MBUTTON, VK_XBUTTON1, VK_XBUTTON2].iter().any(|&b| vk(b))
}
fn remote_owns_mouse() -> bool {
    ACTIVE.load(Relaxed) && (now() < REMOTE_UNTIL.load(Relaxed) || remote_buttons())
}
fn use_virtual_cursor() -> bool {
    ACTIVE.load(Relaxed) && (!really_fg() || remote_owns_mouse() || LAST_REMOTE.load(Relaxed))
}
fn is_mouse_vk(v: i32) -> bool {
    matches!(v as usize, VK_LBUTTON | VK_RBUTTON | VK_MBUTTON | VK_XBUTTON1 | VK_XBUTTON2)
}

// ------------------------------------------------------------------ as trocas
unsafe extern "system" fn h_get_foreground_window() -> HWND {
    if ACTIVE.load(Relaxed) && GAME.load(Relaxed) != 0 {
        return game();
    }
    real_fg()
}
unsafe extern "system" fn h_get_focus() -> HWND {
    if ACTIVE.load(Relaxed) && GAME.load(Relaxed) != 0 {
        return game();
    }
    unsafe { real::<FnW0>(&R_FOCUS, sys::GetFocus)() }
}
unsafe extern "system" fn h_get_active_window() -> HWND {
    if ACTIVE.load(Relaxed) && GAME.load(Relaxed) != 0 {
        return game();
    }
    unsafe { real::<FnW0>(&R_ACTIVE, sys::GetActiveWindow)() }
}
unsafe extern "system" fn h_get_cursor_pos(p: *mut POINT) -> BOOL {
    if !p.is_null() && GAME.load(Relaxed) != 0 && use_virtual_cursor() {
        let mut pt = POINT { x: VX.load(Relaxed), y: VY.load(Relaxed) };
        unsafe {
            let _ = ClientToScreen(game(), &mut pt);
            *p = pt;
        }
        return BOOL(1);
    }
    unsafe { real::<FnPt>(&R_GETPOS, sys::GetCursorPos)(p) }
}
unsafe extern "system" fn h_set_cursor_pos(x: i32, y: i32) -> BOOL {
    if GAME.load(Relaxed) != 0 && use_virtual_cursor() {
        let mut pt = POINT { x, y };
        unsafe {
            let _ = ScreenToClient(game(), &mut pt);
        }
        VX.store(pt.x, Relaxed);
        VY.store(pt.y, Relaxed);
        return BOOL(1);
    }
    unsafe { real::<FnXY>(&R_SETPOS, sys::SetCursorPos)(x, y) }
}
unsafe extern "system" fn h_get_async_key_state(v: i32) -> i16 {
    if !ACTIVE.load(Relaxed) {
        return unsafe { real::<FnKey>(&R_ASYNC, sys::GetAsyncKeyState)(v) };
    }
    let mut r = 0i16;
    // os botões do mouse de quem transmite não se misturam com os de quem joga junto enquanto ele tem a posse
    if really_fg() && !(is_mouse_vk(v) && remote_owns_mouse()) {
        r = unsafe { real::<FnKey>(&R_ASYNC, sys::GetAsyncKeyState)(v) };
    }
    if (0..256).contains(&v) && vk(v as usize) {
        r |= 0x8000u16 as i16;
    }
    r
}
unsafe extern "system" fn h_get_key_state(v: i32) -> i16 {
    let real_v = unsafe { real::<FnKey>(&R_KEYSTATE, sys::GetKeyState)(v) };
    if !ACTIVE.load(Relaxed) {
        return real_v;
    }
    let mut r = if really_fg() { real_v } else { real_v & 1 }; // fora do foco: só o caps/num lock
    if (0..256).contains(&v) && vk(v as usize) {
        r |= 0x8000u16 as i16;
    }
    r
}
unsafe extern "system" fn h_get_keyboard_state(k: *mut u8) -> BOOL {
    let ok = unsafe { real::<FnKb>(&R_KEYBOARD, sys::GetKeyboardState)(k) };
    if !ACTIVE.load(Relaxed) || ok.0 == 0 || k.is_null() {
        return ok;
    }
    let fg = really_fg();
    let keys = unsafe { std::slice::from_raw_parts_mut(k, 256) };
    for (i, b) in keys.iter_mut().enumerate() {
        if !fg {
            *b &= 1;
        }
        *b |= VKEYS[i].load(Relaxed);
    }
    ok
}
unsafe extern "system" fn h_clip_cursor(r: *const RECT) -> BOOL {
    // nunca deixa o jogo prender a seta de verdade: se ele prendesse e depois perdesse o foco (que escondemos), a seta
    // de quem transmite ficaria presa
    if ACTIVE.load(Relaxed) {
        return BOOL(1);
    }
    unsafe { real::<FnClip>(&R_CLIP, sys::ClipCursor)(r) }
}
unsafe extern "system" fn h_set_capture(h: HWND) -> HWND {
    if ACTIVE.load(Relaxed) && !really_fg() {
        return HWND::default();
    }
    unsafe { real::<FnW1>(&R_CAPTURE, sys::SetCapture)(h) }
}
unsafe extern "system" fn h_set_foreground_window(h: HWND) -> BOOL {
    if ACTIVE.load(Relaxed) && !really_fg() {
        return BOOL(1); // não rouba o foco de quem transmite
    }
    unsafe { real::<FnB1>(&R_SETFG, sys::SetForegroundWindow)(h) }
}
unsafe extern "system" fn h_set_focus(h: HWND) -> HWND {
    if ACTIVE.load(Relaxed) && !really_fg() {
        return game();
    }
    unsafe { real::<FnW1>(&R_SETFOCUS, sys::SetFocus)(h) }
}
unsafe extern "system" fn h_set_active_window(h: HWND) -> HWND {
    if ACTIVE.load(Relaxed) && !really_fg() {
        return game();
    }
    unsafe { real::<FnW1>(&R_SETACTIVE, sys::SetActiveWindow)(h) }
}

struct Hook {
    name: &'static str,
    func: usize,
    real: &'static AtomicUsize,
}
fn hooks() -> [Hook; 13] {
    [
        Hook { name: "GetForegroundWindow", func: h_get_foreground_window as *const () as usize, real: &R_FG },
        Hook { name: "GetFocus", func: h_get_focus as *const () as usize, real: &R_FOCUS },
        Hook { name: "GetActiveWindow", func: h_get_active_window as *const () as usize, real: &R_ACTIVE },
        Hook { name: "GetCursorPos", func: h_get_cursor_pos as *const () as usize, real: &R_GETPOS },
        Hook { name: "SetCursorPos", func: h_set_cursor_pos as *const () as usize, real: &R_SETPOS },
        Hook { name: "GetAsyncKeyState", func: h_get_async_key_state as *const () as usize, real: &R_ASYNC },
        Hook { name: "GetKeyState", func: h_get_key_state as *const () as usize, real: &R_KEYSTATE },
        Hook { name: "GetKeyboardState", func: h_get_keyboard_state as *const () as usize, real: &R_KEYBOARD },
        Hook { name: "ClipCursor", func: h_clip_cursor as *const () as usize, real: &R_CLIP },
        Hook { name: "SetCapture", func: h_set_capture as *const () as usize, real: &R_CAPTURE },
        Hook { name: "SetForegroundWindow", func: h_set_foreground_window as *const () as usize, real: &R_SETFG },
        Hook { name: "SetFocus", func: h_set_focus as *const () as usize, real: &R_SETFOCUS },
        Hook { name: "SetActiveWindow", func: h_set_active_window as *const () as usize, real: &R_SETACTIVE },
    ]
}

// ------------------------------------------------------------------ IAT
unsafe fn rd16(p: *const u8) -> u16 {
    unsafe { (p as *const u16).read_unaligned() }
}
unsafe fn rd32(p: *const u8) -> u32 {
    unsafe { (p as *const u32).read_unaligned() }
}
unsafe fn cstr<'a>(p: *const u8) -> &'a [u8] {
    unsafe { std::ffi::CStr::from_ptr(p as *const i8).to_bytes() }
}
unsafe fn write_slot(slot: *mut usize, value: usize) -> bool {
    let mut old = PAGE_PROTECTION_FLAGS(0);
    unsafe {
        if VirtualProtect(slot as *const c_void, 8, PAGE_READWRITE, &mut old).is_err() {
            return false;
        }
        slot.write_volatile(value);
        let _ = VirtualProtect(slot as *const c_void, 8, old, &mut old);
    }
    true
}

/// Troca as importações do USER32 de um módulo (PE de 64 bits) pelas nossas; devolve quantas trocou
unsafe fn patch_module(base: *const u8, hooks: &[Hook]) -> usize {
    unsafe {
        if rd16(base) != 0x5A4D {
            return 0;
        }
        let nt = base.add(rd32(base.add(0x3C)) as usize);
        if rd32(nt) != 0x4550 || rd16(nt.add(24)) != 0x20B {
            return 0;
        }
        let imp = rd32(nt.add(24 + 112 + 8)) as usize; // DataDirectory[IMPORT]
        if imp == 0 {
            return 0;
        }
        let mut n = 0;
        let mut d = base.add(imp);
        loop {
            let (oft, name, ft) = (rd32(d) as usize, rd32(d.add(12)) as usize, rd32(d.add(16)) as usize);
            if name == 0 {
                break;
            }
            if cstr(base.add(name)).eq_ignore_ascii_case(b"user32.dll") && oft != 0 {
                let mut i = 0;
                loop {
                    let t = (base.add(oft + i * 8) as *const u64).read_unaligned();
                    if t == 0 {
                        break;
                    }
                    if t >> 63 == 0 {
                        let f = cstr(base.add((t as u32) as usize + 2));
                        if let Some(h) = hooks.iter().find(|h| h.name.as_bytes() == f) {
                            let slot = base.add(ft + i * 8) as *mut usize;
                            let cur = slot.read_volatile();
                            if cur != h.func {
                                if h.real.load(Relaxed) == 0 {
                                    h.real.store(cur, Relaxed);
                                }
                                if write_slot(slot, h.func) {
                                    if let Ok(mut p) = PATCHED.lock() {
                                        p.push((slot as usize, cur, h.func));
                                    }
                                    n += 1;
                                }
                            }
                        }
                    }
                    i += 1;
                }
            }
            d = d.add(20);
        }
        n
    }
}

fn wide_to_string(w: &[u16]) -> String {
    let n = w.iter().position(|&c| c == 0).unwrap_or(w.len());
    String::from_utf16_lossy(&w[..n])
}

/// O .exe do jogo e as DLLs da pasta dele (Unity: UnityPlayer.dll; SDL separado: SDL3.dll...). Nada do Windows.
fn patch_game_modules() {
    let hooks = hooks();
    let mut buf = [0u16; 1024];
    let len = unsafe { GetModuleFileNameW(None, &mut buf) } as usize;
    let exe = wide_to_string(&buf[..len.min(buf.len())]);
    let dir = exe.rsplit_once('\\').map(|(d, _)| d.to_lowercase() + "\\").unwrap_or_default();
    let Ok(snap) = (unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPMODULE, 0) }) else { return };
    let mut me = MODULEENTRY32W { dwSize: std::mem::size_of::<MODULEENTRY32W>() as u32, ..Default::default() };
    let mut ok = unsafe { Module32FirstW(snap, &mut me) }.is_ok();
    while ok {
        let path = wide_to_string(&me.szExePath).to_lowercase();
        if !dir.is_empty() && path.starts_with(&dir) {
            let n = unsafe { patch_module(me.modBaseAddr, &hooks) };
            log(&format!("IAT: {n} função(ões) trocada(s) em {}", wide_to_string(&me.szModule)));
        }
        ok = unsafe { Module32NextW(snap, &mut me) }.is_ok();
    }
    unsafe {
        let _ = CloseHandle(snap);
    }
}

fn unpatch() {
    let Ok(mut p) = PATCHED.lock() else { return };
    for &(slot, orig, ours) in p.iter() {
        let s = slot as *mut usize;
        if unsafe { s.read_volatile() } == ours {
            unsafe {
                write_slot(s, orig);
            }
        }
    }
    p.clear();
}

// ------------------------------------------------------------------ janela do jogo
enum Ev {
    Move(i32, i32),
    Btn(u8, bool, i32, i32),
    Wheel(i32, i32, i32),
    Key(u16, bool, bool),
    Release,
}

fn lparam_xy(x: i32, y: i32) -> LPARAM {
    LPARAM((((y as u16) as u32) << 16 | (x as u16) as u32) as isize)
}
fn call_orig(h: HWND, m: u32, w: usize, l: LPARAM) -> LRESULT {
    let p = ORIG.load(Relaxed);
    if p == 0 {
        return unsafe { DefWindowProcW(h, m, WPARAM(w), l) };
    }
    unsafe { CallWindowProcW(std::mem::transmute::<usize, _>(p), h, m, WPARAM(w), l) }
}
fn mouse_flags() -> usize {
    let mut w = 0;
    for (v, f) in [(VK_LBUTTON, 0x1), (VK_RBUTTON, 0x2), (VK_SHIFT, 0x4), (VK_CONTROL, 0x8), (VK_MBUTTON, 0x10), (VK_XBUTTON1, 0x20), (VK_XBUTTON2, 0x40)] {
        if vk(v) {
            w |= f;
        }
    }
    w
}
/// Ponto em pixels físicos da tela → área cliente do jogo (respeita o DPI do jogo); fica dentro da janela
fn set_virtual(h: HWND, x: i32, y: i32) {
    let mut p = POINT { x, y };
    unsafe {
        let _ = PhysicalToLogicalPointForPerMonitorDPI(Some(h), &mut p);
        let _ = ScreenToClient(h, &mut p);
        let mut r = RECT::default();
        if GetClientRect(h, &mut r).is_ok() && r.right > 0 && r.bottom > 0 {
            p.x = p.x.clamp(0, r.right - 1);
            p.y = p.y.clamp(0, r.bottom - 1);
        }
    }
    VX.store(p.x, Relaxed);
    VY.store(p.y, Relaxed);
}
fn set_vkey(v: usize, down: bool) {
    VKEYS[v & 0xff].store(if down { 0x80 } else { 0 }, Relaxed);
    let sync = |g: usize, l: usize, r: usize| VKEYS[g].store(if vk(l) || vk(r) { 0x80 } else { 0 }, Relaxed);
    match v {
        VK_LSHIFT | VK_RSHIFT => sync(VK_SHIFT, VK_LSHIFT, VK_RSHIFT),
        VK_LCONTROL | VK_RCONTROL => sync(VK_CONTROL, VK_LCONTROL, VK_RCONTROL),
        VK_LMENU | VK_RMENU => sync(VK_MENU, VK_LMENU, VK_RMENU),
        _ => {}
    }
}
/// WM_KEYDOWN de verdade usa o VK genérico (VK_SHIFT), não o do lado
fn generic_vk(v: usize) -> usize {
    match v {
        VK_LSHIFT | VK_RSHIFT => VK_SHIFT,
        VK_LCONTROL | VK_RCONTROL => VK_CONTROL,
        VK_LMENU | VK_RMENU => VK_MENU,
        _ => v,
    }
}
fn key_lparam(scan: u16, ext: bool, down: bool, repeat: bool) -> LPARAM {
    let mut l: u32 = 1 | ((scan as u32 & 0xff) << 16) | if ext { 1 << 24 } else { 0 };
    if !down {
        l |= (1 << 30) | (1 << 31);
    } else if repeat {
        l |= 1 << 30;
    }
    LPARAM(l as isize)
}
const BTNS: [(usize, u32, u32); 3] = [(VK_LBUTTON, WM_LBUTTONDOWN, WM_LBUTTONUP), (VK_MBUTTON, WM_MBUTTONDOWN, WM_MBUTTONUP), (VK_RBUTTON, WM_RBUTTONDOWN, WM_RBUTTONUP)];

fn release_all(h: HWND) {
    let (x, y) = (VX.load(Relaxed), VY.load(Relaxed));
    for &(v, _, up) in &BTNS {
        if vk(v) {
            set_vkey(v, false);
            call_orig(h, up, mouse_flags(), lparam_xy(x, y));
        }
    }
    for v in 8..256usize {
        if !vk(v) || v == VK_SHIFT || v == VK_CONTROL || v == VK_MENU {
            continue;
        }
        set_vkey(v, false);
        let sc = unsafe { MapVirtualKeyW(v as u32, MAP_VIRTUAL_KEY_TYPE(0)) } as u16; // MAPVK_VK_TO_VSC
        call_orig(h, WM_KEYUP, generic_vk(v), key_lparam(sc, false, false, false));
    }
    for k in VKEYS.iter() {
        k.store(0, Relaxed);
    }
}

fn handle(h: HWND, ev: Ev) {
    let lease = || {
        LAST_REMOTE.store(true, Relaxed);
        REMOTE_UNTIL.store(now() + LEASE_MS, Relaxed);
    };
    match ev {
        Ev::Move(x, y) => {
            lease();
            set_virtual(h, x, y);
            call_orig(h, WM_MOUSEMOVE, mouse_flags(), lparam_xy(VX.load(Relaxed), VY.load(Relaxed)));
        }
        Ev::Btn(b, down, x, y) => {
            let Some(&(v, dn, up)) = BTNS.get(b as usize) else { return };
            lease();
            set_virtual(h, x, y);
            let at = lparam_xy(VX.load(Relaxed), VY.load(Relaxed));
            call_orig(h, WM_MOUSEMOVE, mouse_flags(), at);
            set_vkey(v, down);
            call_orig(h, if down { dn } else { up }, mouse_flags(), at);
        }
        Ev::Wheel(d, x, y) => {
            lease();
            set_virtual(h, x, y);
            let mut pt = POINT { x: VX.load(Relaxed), y: VY.load(Relaxed) };
            unsafe {
                let _ = ClientToScreen(h, &mut pt);
            }
            let w = (mouse_flags() & 0xffff) | (((d as i16) as u16 as usize) << 16);
            call_orig(h, WM_MOUSEWHEEL, w, lparam_xy(pt.x, pt.y));
        }
        Ev::Key(scan, ext, down) => {
            LAST_REMOTE.store(true, Relaxed);
            let code = scan as u32 | if ext { 0xE000 } else { 0 };
            let v = unsafe { MapVirtualKeyW(code, MAP_VIRTUAL_KEY_TYPE(3)) } as usize; // MAPVK_VSC_TO_VK_EX
            if v == 0 || v > 255 {
                return;
            }
            let was = vk(v);
            if !down && !was {
                return;
            }
            set_vkey(v, down);
            // sempre WM_KEY* (nunca WM_SYSKEY*): o DefWindowProc não abre menu nem fecha o jogo com Alt+F4
            call_orig(h, if down { WM_KEYDOWN } else { WM_KEYUP }, generic_vk(v), key_lparam(scan, ext, down, was));
            if down {
                // o caractere (o TranslateMessage do jogo não vê esta tecla): pelo layout deste PC
                let mut ks = [0u8; 256];
                for (i, k) in ks.iter_mut().enumerate() {
                    *k = VKEYS[i].load(Relaxed);
                }
                ks[VK_CAPITAL] |= (unsafe { real::<FnKey>(&R_KEYSTATE, sys::GetKeyState)(VK_CAPITAL as i32) } & 1) as u8;
                let mut out = [0u16; 8];
                let n = unsafe { ToUnicode(v as u32, scan as u32, Some(&ks), &mut out, 4) }; // 4: não mexe no estado das teclas mortas
                for &c in out.iter().take(n.max(0) as usize) {
                    call_orig(h, WM_CHAR, c as usize, key_lparam(scan, ext, true, was));
                }
            }
        }
        Ev::Release => release_all(h),
    }
}

unsafe extern "system" fn hook_proc(h: HWND, m: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    if m == WM_EV {
        if l.0 != 0 {
            let ev = unsafe { Box::from_raw(l.0 as *mut Ev) };
            if ACTIVE.load(Relaxed) || matches!(*ev, Ev::Release) {
                handle(h, *ev);
            }
        }
        return LRESULT(0);
    }
    if m == WM_CTL {
        release_all(h);
        let ours = hook_proc as *const () as usize as isize;
        unsafe {
            if GetWindowLongPtrW(h, GWLP_WNDPROC) == ours {
                SetWindowLongPtrW(h, GWLP_WNDPROC, ORIG.load(Relaxed) as isize);
                RESTORED.store(true, Relaxed);
            }
        }
        return LRESULT(0);
    }
    if !ACTIVE.load(Relaxed) {
        return call_orig(h, m, w.0, l);
    }
    let fg = real_fg() == h;
    match m {
        // esconde a perda de foco do jogo (o Windows troca a janela ativa normalmente)
        WM_KILLFOCUS => return unsafe { DefWindowProcW(h, m, w, l) },
        WM_ACTIVATE if w.0 & 0xffff == 0 => return unsafe { DefWindowProcW(h, m, w, l) },
        WM_ACTIVATEAPP | WM_NCACTIVATE if w.0 == 0 => return unsafe { DefWindowProcW(h, m, w, l) },
        // a seta de quem transmite passando por cima do jogo fora do primeiro plano: ignora
        WM_MOUSEMOVE | WM_LBUTTONDOWN | WM_LBUTTONUP | WM_LBUTTONDBLCLK | WM_RBUTTONDOWN | WM_RBUTTONUP | WM_RBUTTONDBLCLK
        | WM_MBUTTONDOWN | WM_MBUTTONUP | WM_MBUTTONDBLCLK | WM_XBUTTONDOWN | WM_XBUTTONUP | WM_XBUTTONDBLCLK
        | WM_MOUSEWHEEL | WM_MOUSEHWHEEL | WM_MOUSELEAVE | WM_MOUSEHOVER => {
            if !fg || remote_owns_mouse() {
                return LRESULT(0);
            }
            if !matches!(m, WM_MOUSEMOVE | WM_MOUSELEAVE | WM_MOUSEHOVER) {
                // clique de quem transmite depois que quem joga junto parou: ele assume (o mouse do jogo vem para a seta dele)
                REMOTE_UNTIL.store(0, Relaxed);
                if LAST_REMOTE.load(Relaxed) {
                    let (mut x, mut y) = ((l.0 & 0xffff) as i16 as i32, ((l.0 >> 16) & 0xffff) as i16 as i32);
                    if matches!(m, WM_MOUSEWHEEL | WM_MOUSEHWHEEL) {
                        let mut p = POINT { x, y };
                        unsafe {
                            let _ = ScreenToClient(h, &mut p);
                        }
                        (x, y) = (p.x, p.y);
                    }
                    call_orig(h, WM_MOUSEMOVE, 0, lparam_xy(x, y));
                }
            }
            if m != WM_MOUSELEAVE {
                LAST_REMOTE.store(false, Relaxed);
            }
        }
        WM_KEYDOWN | WM_SYSKEYDOWN => {
            if !fg {
                return LRESULT(0);
            }
            LAST_REMOTE.store(false, Relaxed);
        }
        // Raw Input de verdade só vale com o jogo em primeiro plano
        WM_INPUT if !fg => return unsafe { DefWindowProcW(h, m, w, l) },
        _ => {}
    }
    call_orig(h, m, w.0, l)
}

// ------------------------------------------------------------------ ligar / desligar
unsafe extern "system" fn enum_proc(h: HWND, l: LPARAM) -> BOOL {
    let best = unsafe { &mut *(l.0 as *mut (HWND, i64)) };
    let mut pid = 0u32;
    unsafe {
        GetWindowThreadProcessId(h, Some(&mut pid));
        if pid != GetCurrentProcessId() || !IsWindowVisible(h).as_bool() || GetWindow(h, GW_OWNER).is_ok_and(|o| !o.is_invalid()) {
            return BOOL(1);
        }
        let mut r = RECT::default();
        let _ = GetClientRect(h, &mut r);
        let area = (r.right - r.left) as i64 * (r.bottom - r.top) as i64;
        if area > best.1 {
            *best = (h, area);
        }
    }
    BOOL(1)
}

fn attach(want: isize) -> bool {
    if GAME.load(Relaxed) != 0 {
        return true;
    }
    let mut h = HWND(want as *mut c_void);
    let mut pid = 0u32;
    unsafe {
        if want != 0 {
            GetWindowThreadProcessId(h, Some(&mut pid));
        }
        if want == 0 || !IsWindow(Some(h)).as_bool() || pid != GetCurrentProcessId() {
            let mut best = (HWND::default(), 0i64);
            let _ = EnumWindows(Some(enum_proc), LPARAM(&mut best as *mut _ as isize));
            h = best.0;
        }
    }
    if h.is_invalid() {
        log("janela do jogo não encontrada");
        return false;
    }
    GAME.store(h.0 as usize, Relaxed);
    patch_game_modules();
    unsafe {
        let old = SetWindowLongPtrW(h, GWLP_WNDPROC, hook_proc as *const () as usize as isize);
        ORIG.store(old as usize, Relaxed);
        ACTIVE.store(true, Relaxed);
        log(&format!("janela do jogo {:?}: subclasse ligada", h.0));
        // se o jogo já tinha perdido o foco antes, devolve o foco "de mentira"
        let _ = PostMessageW(Some(h), WM_SETFOCUS, WPARAM(0), LPARAM(0));
    }
    true
}

fn post(ev: Ev) {
    let h = game();
    if h.is_invalid() {
        return;
    }
    let p = Box::into_raw(Box::new(ev));
    if unsafe { PostMessageW(Some(h), WM_EV, WPARAM(0), LPARAM(p as isize)) }.is_err() {
        drop(unsafe { Box::from_raw(p) });
    }
}

/// Uma linha do helper → evento (None = linha desconhecida)
fn parse(line: &str) -> Option<Ev> {
    let p: Vec<&str> = line.split_whitespace().collect();
    let n = |i: usize| p.get(i).and_then(|x| x.parse::<i32>().ok());
    Some(match *p.first()? {
        "m" => Ev::Move(n(1)?, n(2)?),
        "b" => Ev::Btn(n(1)?.clamp(0, 2) as u8, n(2)? == 1, n(3)?, n(4)?),
        "wh" => Ev::Wheel(n(1)?.clamp(-1200, 1200), n(2)?, n(3)?),
        "k" => Ev::Key(n(1)?.clamp(0, 0xff) as u16, n(2)? == 1, n(3)? == 1),
        "r" => Ev::Release,
        _ => return None,
    })
}

fn unload() {
    ACTIVE.store(false, Relaxed);
    let h = game();
    if !h.is_invalid() && ORIG.load(Relaxed) != 0 {
        unsafe {
            let _ = SendMessageTimeoutW(h, WM_CTL, WPARAM(0), LPARAM(0), SMTO_BLOCK, 2000, None);
        }
    } else {
        RESTORED.store(true, Relaxed);
    }
    unpatch();
    if !RESTORED.load(Relaxed) {
        // outro programa trocou a window proc depois de nós: não dá para sair sem derrubar o jogo; fica sem fazer nada
        log("não deu para desfazer a subclasse: a DLL fica no jogo, desligada");
        return;
    }
    std::thread::sleep(Duration::from_millis(300)); // deixa chamadas em andamento saírem das trocas
    log("saindo do jogo");
    unsafe { FreeLibraryAndExitThread(HMODULE(SELF.load(Relaxed) as *mut c_void), 0) }
}

unsafe extern "system" fn main_thread(_: *mut c_void) -> u32 {
    let pid = unsafe { GetCurrentProcessId() };
    log("carregada");
    let name = HSTRING::from(format!(r"\\.\pipe\rustmit-hook-{pid}"));
    let pipe = unsafe { CreateNamedPipeW(&name, PIPE_ACCESS_INBOUND, PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT, 1, 0, 64 * 1024, 0, None) };
    if pipe.is_invalid() {
        log("não criou o pipe");
        unload();
        return 0;
    }
    let connected = unsafe { ConnectNamedPipe(pipe, None) }.is_ok() || unsafe { GetLastError() } == ERROR_PIPE_CONNECTED;
    if !connected {
        unsafe {
            let _ = CloseHandle(pipe);
        }
        unload();
        return 0;
    }
    log("helper conectado");
    let file = unsafe { std::fs::File::from_raw_handle(pipe.0) };
    let t0 = Instant::now();
    let mut events = 0u64;
    for line in BufReader::new(file).lines() {
        let Ok(line) = line else { break };
        if let Some(h) = line.strip_prefix("win ") {
            if !attach(h.trim().parse().unwrap_or(0)) {
                break;
            }
        } else if let Some(ev) = parse(&line) {
            events += 1;
            post(ev);
        }
    }
    log(&format!("helper saiu ({events} eventos em {} s)", t0.elapsed().as_secs()));
    post(Ev::Release);
    unload();
    0
}

#[unsafe(no_mangle)]
pub unsafe extern "system" fn DllMain(module: HMODULE, reason: u32, _: *mut c_void) -> BOOL {
    if reason == 1 {
        SELF.store(module.0 as usize, Relaxed);
        unsafe {
            let _ = DisableThreadLibraryCalls(module);
            if let Ok(t) = CreateThread(None, 0, Some(main_thread), None, THREAD_CREATION_FLAGS(0), None) {
                let _ = CloseHandle(t);
            }
        }
    }
    BOOL(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines() {
        assert!(matches!(parse("m 10 -20"), Some(Ev::Move(10, -20))));
        assert!(matches!(parse("b 2 1 5 6"), Some(Ev::Btn(2, true, 5, 6))));
        assert!(matches!(parse("b 9 0 5 6"), Some(Ev::Btn(2, false, 5, 6))));
        assert!(matches!(parse("wh -120 1 2"), Some(Ev::Wheel(-120, 1, 2))));
        assert!(matches!(parse("k 30 0 1"), Some(Ev::Key(30, false, true))));
        assert!(matches!(parse("r"), Some(Ev::Release)));
        assert!(parse("m 1").is_none());
        assert!(parse("x 1 2").is_none());
    }

    #[test]
    fn params() {
        assert_eq!(lparam_xy(3, 4).0, 0x0004_0003);
        assert_eq!(key_lparam(0x1e, false, true, false).0, 0x001e_0001);
        assert_eq!(key_lparam(0x48, true, false, true).0 as u32, 0xC148_0001);
        assert_eq!(generic_vk(VK_RSHIFT), VK_SHIFT);
    }
}
