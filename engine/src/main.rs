// Transmit — motor nativo (Rust). Substitui o AudioHelper em C# (.NET) com a mesma linha de comando:
//
//   AudioHelper list [--self <pid>]                  apps abertos e os que tocam som (JSON)
//   AudioHelper watch [--self <pid>]                 igual ao list, aberto; uma linha JSON quando a lista muda
//   AudioHelper capture <pid> [include|exclude]      PCM float32 estéreo 48 kHz do processo (sem silêncio)
//   AudioHelper cursor [--restore]                   seta transparente quando um jogo esconde o cursor
//   AudioHelper video --rect x,y,w,h ...             tela pela placa de vídeo direto para o servidor (ver video.rs)
//   AudioHelper pad                                  controles virtuais de Xbox para quem joga junto (ver pad.rs)
//   AudioHelper input                                mouse (seta própria) e teclado de quem joga junto (ver input.rs;
//                                                    mouse separado: gamehook.rs + hook/ = rustmit_hook.dll)
//
// O executável continua se chamando AudioHelper.exe para o app antigo/novo não perceber a troca.
#![allow(clippy::missing_safety_doc)]

mod capture;
mod convert;
mod cursor;
mod dup;
mod encoder;
mod gamehook;
mod input;
mod lister;
mod pad;
mod rtp;
mod util;
mod video;

use std::process::ExitCode;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let a = |i: usize| args.get(i).map(String::as_str);
    let r = match (a(0), a(1)) {
        (Some("list"), _) => lister::run(&args),
        (Some("watch"), _) => lister::watch(&args),
        (Some("capture"), Some(pid)) => match pid.parse::<u32>() {
            Ok(pid) => capture::run(pid, a(2) == Some("exclude")),
            Err(_) => Err(format!("pid inválido: {pid}")),
        },
        (Some("cursor"), r) => cursor::run(r == Some("--restore")),
        (Some("video"), _) => video::run(&args),
        (Some("pad"), _) => pad::run(&args),
        (Some("input"), _) => input::run(&args),
        _ => {
            eprintln!("uso: AudioHelper list | watch | capture <pid> [include|exclude] | cursor [--restore] | video ... | pad | input");
            return ExitCode::from(2);
        }
    };
    match r {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("ERRO: {e}");
            ExitCode::from(1)
        }
    }
}
