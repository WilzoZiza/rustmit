// Mouse separado (dentro do jogo): o "AudioHelper input" põe a rustmit_hook.dll no jogo e manda os eventos de quem joga
// junto por um pipe, em vez de mexer na seta do Windows de quem transmite (ver hook/src/lib.rs). Ideia e técnica do hook
// do Bapsec (feito por um amigo do usuário para o Mewgenics).
//
// Só entra em jogo de 64 bits, do mesmo usuário, que desenha com OpenGL/Direct3D/Vulkan, fora da lista de apps que não
// são jogo e SEM anticheat: injetar DLL em jogo com anticheat pode dar banimento, então qualquer sinal de anticheat
// (módulo carregado ou pasta ao lado do .exe) faz recusar.
use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use windows::Win32::Foundation::{CloseHandle, HANDLE, HWND, RECT};
use windows::Win32::Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute};
use windows::Win32::System::Diagnostics::Debug::WriteProcessMemory;
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, MODULEENTRY32W, Module32FirstW, Module32NextW, TH32CS_SNAPMODULE,
};
use windows::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress};
use windows::Win32::System::Memory::{MEM_COMMIT, MEM_RELEASE, MEM_RESERVE, PAGE_READWRITE, VirtualAllocEx, VirtualFreeEx};
use windows::Win32::System::SystemInformation::IMAGE_FILE_MACHINE_UNKNOWN;
use windows::Win32::System::Threading::{
    CreateRemoteThread, GetCurrentProcessId, GetExitCodeThread, IsWow64Process2, OpenProcess, PROCESS_CREATE_THREAD,
    PROCESS_NAME_WIN32, PROCESS_QUERY_INFORMATION, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_VM_OPERATION,
    PROCESS_VM_READ, PROCESS_VM_WRITE, QueryFullProcessImageNameW, WaitForSingleObject,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GWL_EXSTYLE, GW_HWNDNEXT, GetTopWindow, GetWindow, GetWindowLongW, GetWindowRect, GetWindowThreadProcessId,
    IsIconic, IsWindowVisible, WS_EX_TRANSPARENT,
};
use windows::core::{PWSTR, s, w};

/// Apps que não são jogo (navegadores, Discord, Steam, o próprio Rustmit/Transmit...): nunca entra neles
const NOT_GAMES: &[&str] = &[
    "explorer.exe", "dwm.exe", "discord.exe", "discordptb.exe", "discordcanary.exe", "chrome.exe", "msedge.exe",
    "msedgewebview2.exe", "firefox.exe", "opera.exe", "opera_gx.exe", "brave.exe", "vivaldi.exe", "steam.exe",
    "steamwebhelper.exe", "epicgameslauncher.exe", "rustmit.exe", "transmitada.exe", "transmit.exe", "electron.exe",
    "code.exe", "obs64.exe", "obs32.exe", "spotify.exe", "whatsapp.exe", "telegram.exe", "claude.exe",
    "applicationframehost.exe", "searchhost.exe", "shellexperiencehost.exe", "startmenuexperiencehost.exe",
    "textinputhost.exe", "lockapp.exe", "taskmgr.exe", "systemsettings.exe", "mmc.exe", "notepad.exe",
    "windowsterminal.exe", "cmd.exe", "powershell.exe", "pwsh.exe", "conhost.exe", "audiohelper.exe",
];
/// Começo do nome de módulos de anticheat (EAC, BattlEye, Vanguard, XIGNCODE, nProtect, FACEIT, ESEA, miHoYo, ACE...)
const ANTICHEAT_START: &[&str] = &[
    "easyanticheat", "eac", "beclient", "bedaisy", "battleye", "vgk", "vgc", "xigncode", "x3.xem", "npgg", "gameguard",
    "faceit", "esea", "mhyprot", "ace-", "atvi-", "equ8", "pbcl", "pbsv", "ehsvc", "nprotect", "hackshield",
];
const ANTICHEAT_ANY: &[&str] = &["anticheat", "anti-cheat", "battleye"];
const GRAPHICS: &[&str] = &["opengl32.dll", "d3d9.dll", "d3d11.dll", "d3d12.dll", "vulkan-1.dll", "d3d8.dll", "ddraw.dll"];

pub fn is_anticheat(name: &str) -> bool {
    let n = name.to_lowercase();
    ANTICHEAT_START.iter().any(|a| n.starts_with(a)) || ANTICHEAT_ANY.iter().any(|a| n.contains(a))
}

/// Motivo para NÃO entrar no programa. `quiet` = não é jogo (Discord, barra de tarefas...): quem joga junto só passou a
/// seta por cima, não vale aviso.
pub struct Refuse {
    pub why: &'static str,
    pub quiet: bool,
}

/// None = pode entrar (olha o nome do .exe, os módulos carregados e a pasta do jogo)
pub fn refuse(exe_path: &str, modules: &[String], folder: &[String], windir: &str) -> Option<Refuse> {
    let path = exe_path.to_lowercase();
    let name = path.rsplit('\\').next().unwrap_or(&path);
    if NOT_GAMES.contains(&name) {
        return Some(Refuse { why: "não é um jogo", quiet: true });
    }
    let win = windir.to_lowercase();
    let win = win.trim_end_matches('\\');
    if !win.is_empty() && path.starts_with(&format!("{win}\\")) {
        return Some(Refuse { why: "é um programa do Windows", quiet: true });
    }
    if modules.iter().chain(folder.iter()).any(|m| is_anticheat(m)) {
        return Some(Refuse { why: "tem anticheat (injetar a DLL pode dar banimento)", quiet: false });
    }
    if !modules.iter().any(|m| GRAPHICS.contains(&m.to_lowercase().as_str())) {
        return Some(Refuse { why: "não parece um jogo (não desenha com OpenGL/Direct3D/Vulkan)", quiet: true });
    }
    None
}

fn wide(s: &[u16]) -> String {
    let n = s.iter().position(|&c| c == 0).unwrap_or(s.len());
    String::from_utf16_lossy(&s[..n])
}

struct Handle(HANDLE);
impl Drop for Handle {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

fn exe_path(pid: u32) -> Result<String, String> {
    unsafe {
        let h = Handle(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).map_err(|_| "sem acesso ao programa (está como administrador?)")?);
        let mut buf = [0u16; 1024];
        let mut n = buf.len() as u32;
        QueryFullProcessImageNameW(h.0, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut n).map_err(|e| format!("caminho do programa: {e}"))?;
        Ok(String::from_utf16_lossy(&buf[..n as usize]))
    }
}

fn is_32bit(pid: u32) -> bool {
    unsafe {
        let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return false };
        let h = Handle(h);
        let mut m = IMAGE_FILE_MACHINE_UNKNOWN;
        IsWow64Process2(h.0, &mut m, None).is_ok() && m != IMAGE_FILE_MACHINE_UNKNOWN
    }
}

fn modules(pid: u32) -> Vec<String> {
    let mut out = Vec::new();
    unsafe {
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPMODULE, pid) else { return out };
        let snap = Handle(snap);
        let mut me = MODULEENTRY32W { dwSize: std::mem::size_of::<MODULEENTRY32W>() as u32, ..Default::default() };
        let mut ok = Module32FirstW(snap.0, &mut me).is_ok();
        while ok {
            out.push(wide(&me.szModule).to_lowercase());
            ok = Module32NextW(snap.0, &mut me).is_ok();
        }
    }
    out
}

fn folder_names(exe: &str) -> Vec<String> {
    let Some(dir) = Path::new(exe).parent() else { return Vec::new() };
    std::fs::read_dir(dir).map(|r| r.flatten().map(|e| e.file_name().to_string_lossy().to_lowercase()).collect()).unwrap_or_default()
}

fn dll_path() -> Result<PathBuf, String> {
    let p = std::env::current_exe().map_err(|e| e.to_string())?.with_file_name("rustmit_hook.dll");
    if p.exists() { Ok(p) } else { Err("rustmit_hook.dll não encontrada ao lado do AudioHelper".into()) }
}

/// Apaga as cópias antigas da DLL na pasta temporária (as que ainda estão dentro de um jogo ficam: o Windows não deixa)
pub fn clean_temp() {
    if let Ok(r) = std::fs::read_dir(std::env::temp_dir()) {
        for e in r.flatten() {
            let n = e.file_name().to_string_lossy().to_lowercase();
            if n.starts_with("rustmit_hook_") && n.ends_with(".dll") {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
}

/// LoadLibraryW dentro do jogo (CreateRemoteThread). Usa uma cópia com nome único: dá para recompilar/injetar de novo
/// sem o arquivo ficar travado.
fn inject(pid: u32) -> Result<(), String> {
    let src = dll_path()?;
    let ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let copy = std::env::temp_dir().join(format!("rustmit_hook_{pid}_{ms}.dll"));
    std::fs::copy(&src, &copy).map_err(|e| format!("não copiou a DLL: {e}"))?;
    let path: Vec<u16> = copy.as_os_str().to_string_lossy().encode_utf16().chain(Some(0)).collect();
    unsafe {
        let access = PROCESS_CREATE_THREAD | PROCESS_QUERY_INFORMATION | PROCESS_VM_OPERATION | PROCESS_VM_WRITE | PROCESS_VM_READ;
        let proc = Handle(OpenProcess(access, false, pid).map_err(|_| "sem acesso ao jogo (está como administrador?)")?);
        let bytes = path.len() * 2;
        let remote = VirtualAllocEx(proc.0, None, bytes, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
        if remote.is_null() {
            return Err("não reservou memória no jogo".into());
        }
        let free = || {
            let _ = VirtualFreeEx(proc.0, remote, 0, MEM_RELEASE);
        };
        if WriteProcessMemory(proc.0, remote, path.as_ptr() as *const _, bytes, None).is_err() {
            free();
            return Err("não escreveu no jogo".into());
        }
        let Ok(k32) = GetModuleHandleW(w!("kernel32.dll")) else {
            free();
            return Err("kernel32 não encontrada".into());
        };
        let Some(load) = GetProcAddress(k32, s!("LoadLibraryW")) else {
            free();
            return Err("LoadLibraryW não encontrada".into());
        };
        let start: unsafe extern "system" fn(*mut core::ffi::c_void) -> u32 = std::mem::transmute(load);
        let th = match CreateRemoteThread(proc.0, None, 0, Some(start), Some(remote), 0, None) {
            Ok(t) => Handle(t),
            Err(e) => {
                free();
                return Err(format!("o jogo não deixou entrar ({e})"));
            }
        };
        WaitForSingleObject(th.0, 5000);
        let mut code = 0u32;
        let _ = GetExitCodeThread(th.0, &mut code);
        free();
        if code == 0 {
            return Err("o jogo recusou a DLL".into());
        }
    }
    Ok(())
}

pub struct Game {
    pub exe: String,
    pipe: File,
}

impl Game {
    /// false = o jogo fechou (ou a DLL saiu)
    pub fn send(&mut self, line: &str) -> bool {
        self.pipe.write_all(format!("{line}\n").as_bytes()).is_ok()
    }
}

pub struct Fail {
    pub exe: String,
    pub why: String,
    pub quiet: bool,
}

/// Entra no jogo do processo `pid` (se ainda não estiver) e conecta no pipe da DLL; `hwnd` = janela do jogo
pub fn attach(pid: u32, hwnd: isize) -> Result<Game, Fail> {
    let path = exe_path(pid).map_err(|why| Fail { exe: format!("pid {pid}"), why, quiet: false })?;
    let exe = path.rsplit('\\').next().unwrap_or(&path).to_string();
    let err = |m: &str| Fail { exe: exe.clone(), why: m.to_string(), quiet: false };
    if pid == unsafe { GetCurrentProcessId() } {
        return Err(Fail { quiet: true, ..err("é o próprio helper") });
    }
    let mods = modules(pid);
    let windir = std::env::var("SystemRoot").or_else(|_| std::env::var("windir")).unwrap_or_default();
    if let Some(r) = refuse(&path, &mods, &folder_names(&path), &windir) {
        return Err(Fail { exe, why: r.why.into(), quiet: r.quiet });
    }
    if is_32bit(pid) {
        return Err(err("jogo de 32 bits (ainda não funciona)"));
    }
    if !mods.iter().any(|m| m.starts_with("rustmit_hook")) {
        inject(pid).map_err(|e| err(&e))?;
    }
    // a DLL abre o pipe logo depois de carregar
    let name = format!(r"\\.\pipe\rustmit-hook-{pid}");
    let t0 = Instant::now();
    let pipe = loop {
        match std::fs::OpenOptions::new().write(true).open(&name) {
            Ok(f) => break f,
            Err(_) if t0.elapsed() < Duration::from_secs(4) => std::thread::sleep(Duration::from_millis(50)),
            Err(e) => return Err(err(&format!("a DLL não respondeu ({e})"))),
        }
    };
    let mut g = Game { exe: exe.clone(), pipe };
    if !g.send(&format!("win {hwnd}")) {
        return Err(err("a DLL fechou o pipe"));
    }
    Ok(g)
}

/// Janela de cima (de outro programa) no ponto, em pixels físicos: pula as setas do próprio helper, janelas invisíveis,
/// minimizadas, "fantasmas" (cloaked) e as que não pegam clique
pub fn window_at(x: i32, y: i32) -> Option<(HWND, u32)> {
    let me = unsafe { GetCurrentProcessId() };
    unsafe {
        let mut h = GetTopWindow(None).ok()?;
        for _ in 0..4000 {
            let mut pid = 0u32;
            GetWindowThreadProcessId(h, Some(&mut pid));
            let mut r = RECT::default();
            if pid != me
                && IsWindowVisible(h).as_bool()
                && !IsIconic(h).as_bool()
                && GetWindowLongW(h, GWL_EXSTYLE) as u32 & WS_EX_TRANSPARENT.0 == 0
                && GetWindowRect(h, &mut r).is_ok()
                && x >= r.left && x < r.right && y >= r.top && y < r.bottom
            {
                let mut cloaked = 0u32;
                let _ = DwmGetWindowAttribute(h, DWMWA_CLOAKED, &mut cloaked as *mut _ as *mut _, 4);
                if cloaked == 0 {
                    return Some((h, pid));
                }
            }
            h = GetWindow(h, GW_HWNDNEXT).ok()?;
        }
    }
    None
}

/// O ponto está dentro do retângulo [x, y, w, h]?
pub fn inside(r: [i32; 4], p: (i32, i32)) -> bool {
    p.0 >= r[0] && p.0 < r[0] + r[2] && p.1 >= r[1] && p.1 < r[1] + r[3]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn m(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn refuses() {
        let win = r"C:\Windows";
        let gl = m(&["mewgenics.exe", "kernel32.dll", "opengl32.dll"]);
        assert!(refuse(r"D:\Steam\Mewgenics\Mewgenics.exe", &gl, &m(&["resources.gpak", "steam_api64.dll"]), win).is_none());
        assert!(refuse(r"C:\Program Files\Google\Chrome\chrome.exe", &gl, &[], win).unwrap().quiet);
        assert!(refuse(r"C:\Windows\explorer.exe", &gl, &[], win).unwrap().quiet);
        assert!(refuse(r"C:\Windows\System32\mspaint.exe", &gl, &[], win).unwrap().quiet);
        let ac = refuse(r"D:\Jogos\X\x.exe", &m(&["d3d11.dll", "easyanticheat_x64.dll"]), &[], win).unwrap();
        assert!(ac.why.contains("anticheat") && !ac.quiet);
        assert!(refuse(r"D:\Jogos\X\x.exe", &m(&["d3d11.dll"]), &m(&["battleye"]), win).unwrap().why.contains("anticheat"));
        assert!(refuse(r"D:\Jogos\X\x.exe", &m(&["d3d11.dll"]), &m(&["easyanticheat_eos"]), win).is_some());
        let ed = refuse(r"D:\Apps\editor.exe", &m(&["user32.dll"]), &[], win).unwrap();
        assert!(ed.why.contains("não parece") && ed.quiet);
        assert!(!is_anticheat("steam_api64.dll"));
        assert!(!is_anticheat("d3d11.dll"));
        assert!(!is_anticheat("unityplayer.dll"));
    }

    #[test]
    fn inside_rect() {
        assert!(inside([0, 0, 10, 10], (0, 0)));
        assert!(inside([0, 0, 10, 10], (9, 9)));
        assert!(!inside([0, 0, 10, 10], (10, 5)));
        assert!(inside([-1920, 0, 1920, 1080], (-1, 1079)));
    }
}
