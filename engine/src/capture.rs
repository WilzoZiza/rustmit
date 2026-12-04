// Captura de áudio por processo (WASAPI process loopback, Windows 10 2004+).
// PCM float32 estéreo 48 kHz intercalado no stdout, em blocos de ~20 ms; silêncio não é escrito.
use std::io::Write;

use windows::Win32::Foundation::{HANDLE, WAIT_OBJECT_0};
use windows::Win32::Media::Audio::{
    AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM,
    AUDCLNT_STREAMFLAGS_EVENTCALLBACK, AUDCLNT_STREAMFLAGS_LOOPBACK, AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
    AUDIOCLIENT_ACTIVATION_PARAMS, AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK, ActivateAudioInterfaceAsync,
    IActivateAudioInterfaceAsyncOperation, IActivateAudioInterfaceCompletionHandler,
    IActivateAudioInterfaceCompletionHandler_Impl, IAudioCaptureClient, IAudioClient,
    PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE, PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE,
    VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, WAVEFORMATEX,
};
use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
use windows::Win32::System::Com::{COINIT_MULTITHREADED, CoInitializeEx};
use windows::Win32::System::Threading::{CreateEventW, SetEvent, WaitForMultipleObjects, WaitForSingleObject};
use windows::core::{HRESULT, IUnknown, Interface, Ref, implement};

use crate::util::watch_stdin;

#[implement(IActivateAudioInterfaceCompletionHandler)]
struct Done(usize); // HANDLE do evento (como número: HANDLE não é Send/Sync)

impl IActivateAudioInterfaceCompletionHandler_Impl for Done_Impl {
    fn ActivateCompleted(&self, _op: Ref<IActivateAudioInterfaceAsyncOperation>) -> windows::core::Result<()> {
        unsafe { SetEvent(HANDLE(self.0 as *mut _)) }
    }
}

/// PROPVARIANT com VT_BLOB, montado à mão (o layout é fixo: vt em 0, cbSize em 8, ponteiro em 16)
#[repr(C)]
struct BlobVariant {
    vt: u16,
    r1: u16,
    r2: u16,
    r3: u16,
    cb: u32,
    _pad: u32,
    data: *const core::ffi::c_void,
}

fn activate(pid: u32, exclude: bool) -> Result<IAudioClient, String> {
    unsafe {
        let mut params = AUDIOCLIENT_ACTIVATION_PARAMS { ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK, ..Default::default() };
        params.Anonymous.ProcessLoopbackParams.TargetProcessId = pid;
        params.Anonymous.ProcessLoopbackParams.ProcessLoopbackMode = if exclude {
            PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE
        } else {
            PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE
        };
        let blob = BlobVariant {
            vt: 65, // VT_BLOB
            r1: 0,
            r2: 0,
            r3: 0,
            cb: std::mem::size_of::<AUDIOCLIENT_ACTIVATION_PARAMS>() as u32,
            _pad: 0,
            data: &params as *const _ as *const _,
        };
        let ev = CreateEventW(None, true, false, None).map_err(|e| e.to_string())?;
        let handler: IActivateAudioInterfaceCompletionHandler = Done(ev.0 as usize).into();
        let op = ActivateAudioInterfaceAsync(
            VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
            &IAudioClient::IID,
            Some(&blob as *const BlobVariant as *const PROPVARIANT),
            &handler,
        )
        .map_err(|e| format!("falha ao pedir a captura: {e}"))?;
        if WaitForSingleObject(ev, 5000) != WAIT_OBJECT_0 {
            return Err("tempo esgotado ativando a captura".into());
        }
        let mut hr = HRESULT(0);
        let mut obj: Option<IUnknown> = None;
        op.GetActivateResult(&mut hr, &mut obj).map_err(|e| e.to_string())?;
        if hr.is_err() {
            return Err(format!("falha ao ativar captura (0x{:08X}) — Windows 10 2004+ é necessário", hr.0 as u32));
        }
        obj.ok_or("ativação sem interface")?.cast::<IAudioClient>().map_err(|e| e.to_string())
    }
}

/// Dois floats por vez; -0.0 conta como zero (muitos apps mandam zeros em vez de marcar silêncio)
fn is_zero(b: &[u8]) -> bool {
    let (pre, mid, post) = unsafe { b.align_to::<u64>() };
    pre.iter().all(|&x| x == 0 || x == 0x80)
        && post.iter().all(|&x| x == 0 || x == 0x80)
        && mid.iter().all(|&x| x & 0x7FFF_FFFF_7FFF_FFFF == 0)
}

pub fn run(pid: u32, exclude: bool) -> Result<(), String> {
    unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok().map_err(|e| e.to_string())? };
    let client = activate(pid, exclude)?;
    unsafe {
        // formato fixo: float32 estéreo 48 kHz (o Windows converte o que for preciso)
        let fmt = WAVEFORMATEX {
            wFormatTag: 3,
            nChannels: 2,
            nSamplesPerSec: 48000,
            nAvgBytesPerSec: 48000 * 8,
            nBlockAlign: 8,
            wBitsPerSample: 32,
            cbSize: 0,
        };
        client
            .Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                AUDCLNT_STREAMFLAGS_LOOPBACK
                    | AUDCLNT_STREAMFLAGS_EVENTCALLBACK
                    | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
                    | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
                200_000, // 20 ms
                0,
                &fmt,
                None,
            )
            .map_err(|e| format!("Initialize: {e}"))?;
        let ev = CreateEventW(None, false, false, None).map_err(|e| e.to_string())?;
        client.SetEventHandle(ev).map_err(|e| e.to_string())?;
        let cap: IAudioCaptureClient = client.GetService().map_err(|e| format!("GetService: {e}"))?;

        let stop = watch_stdin(None);
        let out = std::io::stdout();
        let mut out = out.lock();
        // junta ~20 ms antes de escrever (o Windows entrega pacotes de 10 ms) e não escreve silêncio: cada pedaço
        // passa pelo processo principal e pela interface
        const BATCH: usize = 960 * 8;
        let mut buf: Vec<u8> = Vec::with_capacity(48000 * 8);
        let mut flush = |buf: &mut Vec<u8>| -> bool {
            if buf.is_empty() {
                return true;
            }
            let ok = out.write_all(buf).and_then(|_| out.flush()).is_ok();
            buf.clear();
            ok
        };
        client.Start().map_err(|e| format!("Start: {e}"))?;
        eprintln!("capturando pid {pid} ({} árvore)", if exclude { "exceto" } else { "somente" });
        let handles = [ev, stop.event];
        'outer: loop {
            let w = WaitForMultipleObjects(&handles, false, 200);
            if w.0 == WAIT_OBJECT_0.0 + 1 {
                break;
            }
            loop {
                let next = cap.GetNextPacketSize().unwrap_or(0);
                if next == 0 {
                    break;
                }
                let mut data: *mut u8 = std::ptr::null_mut();
                let (mut frames, mut flags) = (0u32, 0u32);
                if cap.GetBuffer(&mut data, &mut frames, &mut flags, None, None).is_err() {
                    break;
                }
                let bytes = frames as usize * 8;
                let mut silent = flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32) != 0 || frames == 0 || data.is_null();
                if !silent {
                    let s = std::slice::from_raw_parts(data, bytes);
                    silent = is_zero(s);
                    if !silent {
                        buf.extend_from_slice(s);
                    }
                }
                let _ = cap.ReleaseBuffer(frames);
                // no silêncio, entrega na hora o que sobrou do som
                if (silent || buf.len() >= BATCH) && !flush(&mut buf) {
                    break 'outer; // o app fechou o pipe
                }
            }
        }
        let _ = client.Stop();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::is_zero;
    #[test]
    fn zeros() {
        let z = [0u8; 64];
        assert!(is_zero(&z));
        let mut m = [0u8; 64];
        m[3] = 0x80; // -0.0
        m[7 + 8] = 0x80;
        assert!(is_zero(&m));
        let mut s = [0u8; 64];
        s[20] = 1;
        assert!(!is_zero(&s));
        assert!(!is_zero(&1.0f32.to_le_bytes().repeat(4)));
    }
}
