use std::io::Read;

use windows::Win32::Foundation::HANDLE;
use windows::Win32::System::Threading::{CreateEventW, SetEvent};

/// Evento do Windows que fica sinalizado quando o stdin fecha (o app pai morreu ou mandou parar).
pub struct StdinClosed {
    pub event: HANDLE,
}

/// Lê o stdin até fechar numa thread; `on_line` recebe cada linha (para o "targets" do cursor).
pub fn watch_stdin(mut on_line: Option<Box<dyn FnMut(&str) + Send>>) -> StdinClosed {
    let event = unsafe { CreateEventW(None, true, false, None) }.expect("CreateEventW");
    let ev = event.0 as usize;
    std::thread::spawn(move || {
        let mut stdin = std::io::stdin().lock();
        let mut buf = [0u8; 4096];
        let mut line = Vec::<u8>::new();
        loop {
            match stdin.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if let Some(f) = on_line.as_mut() {
                        for &b in &buf[..n] {
                            if b == b'\n' {
                                let s = String::from_utf8_lossy(&line);
                                f(s.trim_end_matches('\r'));
                                line.clear();
                            } else {
                                line.push(b);
                            }
                        }
                    }
                }
            }
        }
        unsafe {
            let _ = SetEvent(HANDLE(ev as *mut _));
        }
    });
    StdinClosed { event }
}

pub fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

pub fn from_wide(buf: &[u16]) -> String {
    let n = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..n])
}
