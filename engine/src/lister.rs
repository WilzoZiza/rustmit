// Lista de apps: processos com janela visível + processos com sessão de áudio, agrupados por executável.
use std::collections::{BTreeSet, HashMap, HashSet};
use std::io::Write;

use serde_json::json;
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, WAIT_OBJECT_0};
use windows::Win32::Globalization::{CSTR_LESS_THAN, CSTR_GREATER_THAN, CompareStringEx, NORM_IGNORECASE};
use windows::Win32::Media::Audio::{
    AudioSessionStateActive, DEVICE_STATE_ACTIVE, IAudioSessionControl2, IAudioSessionManager2, IMMDeviceEnumerator,
    MMDeviceEnumerator, eRender,
};
use windows::Win32::Storage::FileSystem::{GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW};
use windows::Win32::System::Com::{CLSCTX_ALL, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::Threading::{
    OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW, WaitForSingleObject,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GW_OWNER, GWL_EXSTYLE, GetWindow, GetWindowLongW, GetWindowTextLengthW, GetWindowTextW,
    GetWindowThreadProcessId, IsWindowVisible, WS_EX_TOOLWINDOW,
};
use windows::core::{BOOL, Interface, PCWSTR, PWSTR};

use crate::util::{from_wide, watch_stdin, wide};

struct Proc {
    pid: u32,
    parent: u32,
    exe: String,
}

const IGNORE: &[&str] = &[
    "explorer.exe", "TextInputHost.exe", "ApplicationFrameHost.exe", "SystemSettings.exe", "ShellExperienceHost.exe",
    "SearchHost.exe", "StartMenuExperienceHost.exe", "LockApp.exe", "audiodg.exe", "svchost.exe",
    "PickerHost.exe", "AudioHelper.exe", "msiexec.exe", "ctfmon.exe", "conhost.exe", "dwm.exe", "csrss.exe",
    "golive-audiocap.exe", "SystemSettingsBroker.exe", "RuntimeBroker.exe", "ShellHost.exe", "Widgets.exe",
];

fn self_arg(args: &[String]) -> u32 {
    args.windows(2).filter(|w| w[0] == "--self").filter_map(|w| w[1].parse().ok()).last().unwrap_or(0)
}

pub fn run(args: &[String]) -> Result<(), String> {
    unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok().map_err(|e| e.to_string())? };
    let mut l = Lister::default();
    println!("{}", l.build(self_arg(args)));
    Ok(())
}

pub fn watch(args: &[String]) -> Result<(), String> {
    unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok().map_err(|e| e.to_string())? };
    let me = self_arg(args);
    let stop = watch_stdin(None);
    let mut l = Lister::default();
    let mut last = String::new();
    let out = std::io::stdout();
    loop {
        let now = l.build(me);
        if now != last {
            let mut o = out.lock();
            if writeln!(o, "{now}").and_then(|_| o.flush()).is_err() {
                return Ok(()); // o app fechou o pipe
            }
            last = now;
        }
        if unsafe { WaitForSingleObject(stop.event, 2000) } == WAIT_OBJECT_0 {
            return Ok(());
        }
    }
}

#[derive(Default)]
struct Lister {
    /// nome amigável (descrição do .exe) por caminho: ler a versão do arquivo a cada 2 s seria desperdício
    names: HashMap<String, String>,
}

struct Group {
    exe: String,
    path: String,
    name: String,
    title: String,
    pids: BTreeSet<u32>,
    audio: bool,
    playing: bool,
    is_self: bool,
}

impl Lister {
    fn build(&mut self, me: u32) -> String {
        let procs = snapshot();
        let by_pid: HashMap<u32, &Proc> = procs.iter().map(|p| (p.pid, p)).collect();

        // sobe na árvore enquanto o pai tiver o mesmo executável (ex.: processos filhos do Chrome/Discord)
        let root = |mut pid: u32| {
            for _ in 0..64 {
                let Some(p) = by_pid.get(&pid) else { break };
                let Some(parent) = by_pid.get(&p.parent) else { break };
                if parent.pid == p.pid || !parent.exe.eq_ignore_ascii_case(&p.exe) {
                    break;
                }
                pid = parent.pid;
            }
            pid
        };
        // árvore do próprio app (para marcar "sempre sem som")
        let mut self_tree = HashSet::new();
        if me != 0 {
            self_tree.insert(me);
            loop {
                let before = self_tree.len();
                for p in &procs {
                    if !self_tree.contains(&p.pid) && self_tree.contains(&p.parent) {
                        self_tree.insert(p.pid);
                    }
                }
                if self_tree.len() == before {
                    break;
                }
            }
        }

        let audio = audio_sessions();
        let windowed = visible_windows();

        let mut groups: Vec<Group> = Vec::new();
        let mut index: HashMap<String, usize> = HashMap::new();
        let mut add = |pid: u32, title: Option<&str>, has_audio: bool, playing: bool| {
            let Some(p) = by_pid.get(&pid) else { return };
            if IGNORE.iter().any(|i| i.eq_ignore_ascii_case(&p.exe)) {
                return;
            }
            let r = root(pid);
            let key = p.exe.to_lowercase();
            let gi = match index.get(&key) {
                Some(&i) => i,
                None => {
                    let path = image_path(r).or_else(|| image_path(pid)).unwrap_or_default();
                    let ck = format!("{path}|{}", p.exe);
                    let name = self
                        .names
                        .entry(ck)
                        .or_insert_with(|| {
                            file_description(&path).unwrap_or_else(|| std::path::Path::new(&p.exe).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| p.exe.clone()))
                        })
                        .clone();
                    groups.push(Group {
                        exe: p.exe.clone(),
                        path,
                        name,
                        title: String::new(),
                        pids: BTreeSet::new(),
                        audio: false,
                        playing: false,
                        is_self: self_tree.contains(&pid),
                    });
                    index.insert(key, groups.len() - 1);
                    groups.len() - 1
                }
            };
            let g = &mut groups[gi];
            g.pids.insert(r);
            if let Some(t) = title {
                if !t.is_empty() && g.title.is_empty() {
                    g.title = t.to_string();
                }
            }
            g.audio |= has_audio;
            g.playing |= playing;
            g.is_self |= self_tree.contains(&pid);
        };
        for (pid, title) in &windowed {
            add(*pid, Some(title), audio.iter().any(|(p, _)| p == pid), false);
        }
        for (pid, playing) in &audio {
            add(*pid, None, true, *playing);
        }

        // ordem: o próprio app, os que tocam agora, depois por nome (como o Windows compara, sem caixa)
        groups.sort_by(|a, b| {
            b.is_self
                .cmp(&a.is_self)
                .then(b.playing.cmp(&a.playing))
                .then_with(|| compare_names(&a.name, &b.name))
        });
        let list: Vec<_> = groups
            .iter()
            .map(|g| {
                json!({
                    "exe": g.exe, "path": g.path, "name": g.name, "title": g.title,
                    "pids": g.pids.iter().collect::<Vec<_>>(), "audio": g.audio, "playing": g.playing, "self": g.is_self,
                })
            })
            .collect();
        serde_json::to_string(&list).unwrap_or_else(|_| "[]".into())
    }
}

fn compare_names(a: &str, b: &str) -> std::cmp::Ordering {
    let (wa, wb): (Vec<u16>, Vec<u16>) = (a.encode_utf16().collect(), b.encode_utf16().collect());
    let r = unsafe { CompareStringEx(PCWSTR::null(), NORM_IGNORECASE, &wa, &wb, None, None, None) };
    if r == CSTR_LESS_THAN {
        std::cmp::Ordering::Less
    } else if r == CSTR_GREATER_THAN {
        std::cmp::Ordering::Greater
    } else {
        std::cmp::Ordering::Equal
    }
}

fn snapshot() -> Vec<Proc> {
    let mut list = Vec::new();
    unsafe {
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return list };
        let mut e = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        if Process32FirstW(snap, &mut e).is_ok() {
            loop {
                list.push(Proc { pid: e.th32ProcessID, parent: e.th32ParentProcessID, exe: from_wide(&e.szExeFile) });
                if Process32NextW(snap, &mut e).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snap);
    }
    list
}

fn image_path(pid: u32) -> Option<String> {
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = vec![0u16; 1024];
        let mut n = buf.len() as u32;
        let r = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut n);
        let _ = CloseHandle(h);
        r.ok()?;
        Some(String::from_utf16_lossy(&buf[..n as usize]))
    }
}

/// Descrição do arquivo (FileDescription) da primeira tradução do recurso de versão, como o FileVersionInfo do .NET.
fn file_description(path: &str) -> Option<String> {
    if path.is_empty() {
        return None;
    }
    unsafe {
        let wp = wide(path);
        let size = GetFileVersionInfoSizeW(PCWSTR(wp.as_ptr()), None);
        if size == 0 {
            return None;
        }
        let mut data = vec![0u8; size as usize];
        GetFileVersionInfoW(PCWSTR(wp.as_ptr()), None, size, data.as_mut_ptr().cast()).ok()?;
        let mut langs: Vec<String> = Vec::new();
        let mut p: *mut core::ffi::c_void = std::ptr::null_mut();
        let mut len = 0u32;
        let tr = wide("\\VarFileInfo\\Translation");
        if VerQueryValueW(data.as_ptr().cast(), PCWSTR(tr.as_ptr()), &mut p, &mut len).as_bool() && len >= 4 {
            let pair = std::slice::from_raw_parts(p as *const u16, (len / 2) as usize);
            for c in pair.chunks(2).filter(|c| c.len() == 2) {
                langs.push(format!("{:04x}{:04x}", c[0], c[1]));
            }
        }
        langs.extend(["040904b0", "040904e4", "04090000"].map(String::from));
        for l in langs {
            let q = wide(&format!("\\StringFileInfo\\{l}\\FileDescription"));
            let mut p: *mut core::ffi::c_void = std::ptr::null_mut();
            let mut len = 0u32;
            if VerQueryValueW(data.as_ptr().cast(), PCWSTR(q.as_ptr()), &mut p, &mut len).as_bool() && len > 0 {
                let s = from_wide(std::slice::from_raw_parts(p as *const u16, len as usize));
                let s = s.trim();
                if !s.is_empty() {
                    return Some(s.to_string());
                }
                return None; // a tradução existe mas a descrição está vazia: usa o nome do .exe
            }
        }
        None
    }
}

/// pid -> tocando agora, em todos os dispositivos de saída. A ordem é a de chegada (como o Dictionary do .NET).
fn audio_sessions() -> Vec<(u32, bool)> {
    let mut out: Vec<(u32, bool)> = Vec::new();
    unsafe {
        let Ok(en) = CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL) else { return out };
        let Ok(devs) = en.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE) else { return out };
        for i in 0..devs.GetCount().unwrap_or(0) {
            let Ok(dev) = devs.Item(i) else { continue };
            let Ok(mgr) = dev.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) else { continue };
            let Ok(sessions) = mgr.GetSessionEnumerator() else { continue };
            for j in 0..sessions.GetCount().unwrap_or(0) {
                let Ok(s) = sessions.GetSession(j) else { continue };
                let Ok(s2) = s.cast::<IAudioSessionControl2>() else { continue };
                let pid = s2.GetProcessId().unwrap_or(0);
                if pid == 0 {
                    continue;
                }
                let playing = s.GetState().map(|st| st == AudioSessionStateActive).unwrap_or(false);
                match out.iter_mut().find(|(p, _)| *p == pid) {
                    Some(e) => e.1 |= playing,
                    None => out.push((pid, playing)),
                }
            }
        }
    }
    out
}

/// Processos com janela visível (sem dono, com título, sem ser janela de ferramenta) -> título da primeira.
fn visible_windows() -> Vec<(u32, String)> {
    unsafe extern "system" fn cb(h: HWND, l: LPARAM) -> BOOL {
        unsafe {
            let out = &mut *(l.0 as *mut Vec<(u32, String)>);
            if !IsWindowVisible(h).as_bool() {
                return true.into();
            }
            if let Ok(o) = GetWindow(h, GW_OWNER) {
                if !o.is_invalid() {
                    return true.into();
                }
            }
            let len = GetWindowTextLengthW(h);
            if len == 0 {
                return true.into();
            }
            if (GetWindowLongW(h, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW.0) != 0 {
                return true.into();
            }
            let mut buf = vec![0u16; len as usize + 1];
            let n = GetWindowTextW(h, &mut buf);
            let mut pid = 0u32;
            GetWindowThreadProcessId(h, Some(&mut pid));
            if !out.iter().any(|(p, _)| *p == pid) {
                out.push((pid, String::from_utf16_lossy(&buf[..n.max(0) as usize])));
            }
            true.into()
        }
    }
    let mut out: Vec<(u32, String)> = Vec::new();
    unsafe {
        let _ = EnumWindows(Some(cb), LPARAM(&mut out as *mut _ as isize));
    }
    out
}
