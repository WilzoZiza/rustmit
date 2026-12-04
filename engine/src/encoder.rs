// Codificador H.264 da placa de vídeo pelo Media Foundation (MFT de hardware, assíncrono), recebendo texturas D3D11.
// AMD (AMF), NVIDIA (NVENC) e Intel (Quick Sync) aparecem como MFT; nada passa pela CPU além dos bytes já codificados.
use windows::Win32::Graphics::Direct3D11::{ID3D11Device, ID3D11Texture2D};
use windows::Win32::Media::MediaFoundation::*;
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::System::Variant::{VARIANT, VT_BOOL, VT_UI4};
use windows::core::{GUID, Interface, PWSTR};

pub struct Encoder {
    mft: IMFTransform,
    events: IMFMediaEventGenerator,
    codec: Option<ICodecAPI>,
    _manager: IMFDXGIDeviceManager,
    need: u32,
    provides: bool,
    out_size: u32,
    pub seq_header: Vec<u8>,
    pub name: String,
    pub profile: &'static str,
    pub kbps: u32,
}

pub struct Packet {
    pub data: Vec<u8>,
    pub key: bool,
    pub time: i64,
}

fn var_u32(v: u32) -> VARIANT {
    let mut x = VARIANT::default();
    unsafe {
        (*x.Anonymous.Anonymous).vt = VT_UI4;
        (*x.Anonymous.Anonymous).Anonymous.ulVal = v;
    }
    x
}
fn var_bool(v: bool) -> VARIANT {
    let mut x = VARIANT::default();
    unsafe {
        (*x.Anonymous.Anonymous).vt = VT_BOOL;
        (*x.Anonymous.Anonymous).Anonymous.boolVal = windows::Win32::Foundation::VARIANT_BOOL(if v { -1 } else { 0 });
    }
    x
}
fn pack(a: u32, b: u32) -> u64 {
    ((a as u64) << 32) | b as u64
}

impl Encoder {
    pub fn new(device: &ID3D11Device, luid: u64, w: u32, h: u32, fps: u32, kbps: u32) -> Result<Self, String> {
        unsafe {
            MFStartup(MF_VERSION, MFSTARTUP_LITE).map_err(|e| format!("MFStartup: {e}"))?;
            let input = MFT_REGISTER_TYPE_INFO { guidMajorType: MFMediaType_Video, guidSubtype: MFVideoFormat_NV12 };
            let output = MFT_REGISTER_TYPE_INFO { guidMajorType: MFMediaType_Video, guidSubtype: MFVideoFormat_H264 };
            let mut attrs: Option<IMFAttributes> = None;
            MFCreateAttributes(&mut attrs, 1).map_err(|e| e.to_string())?;
            let attrs = attrs.unwrap();
            attrs.SetUINT64(&MFT_ENUM_ADAPTER_LUID, luid).map_err(|e| e.to_string())?;
            let mut arr: *mut Option<IMFActivate> = std::ptr::null_mut();
            let mut n = 0u32;
            MFTEnum2(
                MFT_CATEGORY_VIDEO_ENCODER,
                MFT_ENUM_FLAG(MFT_ENUM_FLAG_HARDWARE.0 | MFT_ENUM_FLAG_SORTANDFILTER.0),
                Some(&input),
                Some(&output),
                &attrs,
                &mut arr,
                &mut n,
            )
            .map_err(|e| format!("MFTEnum2: {e}"))?;
            let list: Vec<IMFActivate> = (0..n as usize).filter_map(|i| (*arr.add(i)).take()).collect();
            CoTaskMemFree(Some(arr as *const _));
            let Some(act) = list.into_iter().next() else {
                return Err("nenhum codificador H.264 na placa de vídeo".into());
            };
            let mut name = String::from("?");
            let mut p = PWSTR::null();
            let mut len = 0;
            if act.GetAllocatedString(&MFT_FRIENDLY_NAME_Attribute, &mut p, &mut len).is_ok() {
                name = p.to_string().unwrap_or_default();
                CoTaskMemFree(Some(p.0 as *const _));
            }
            let mft: IMFTransform = act.ActivateObject().map_err(|e| format!("ativar {name}: {e}"))?;
            if let Ok(a) = mft.GetAttributes() {
                let _ = a.SetUINT32(&MF_TRANSFORM_ASYNC_UNLOCK, 1);
                let _ = a.SetUINT32(&MF_LOW_LATENCY, 1);
            }
            let mut token = 0u32;
            let mut mgr: Option<IMFDXGIDeviceManager> = None;
            MFCreateDXGIDeviceManager(&mut token, &mut mgr).map_err(|e| e.to_string())?;
            let mgr = mgr.unwrap();
            mgr.ResetDevice(device, token).map_err(|e| format!("ResetDevice: {e}"))?;
            mft.ProcessMessage(MFT_MESSAGE_SET_D3D_MANAGER, mgr.as_raw() as usize).map_err(|e| format!("{name} sem D3D11: {e}"))?;

            let codec = mft.cast::<ICodecAPI>().ok();
            if let Some(c) = &codec {
                // antes dos tipos: alguns codificadores só aceitam o modo de taxa antes de começar
                let _ = c.SetValue(&CODECAPI_AVEncCommonRateControlMode, &var_u32(eAVEncCommonRateControlMode_CBR.0 as u32));
                let _ = c.SetValue(&CODECAPI_AVLowLatencyMode, &var_bool(true));
            }

            let mut chosen = "";
            let mut last_err = String::new();
            for (prof, name_p) in [(eAVEncH264VProfile_High.0, "640034"), (eAVEncH264VProfile_Main.0, "4d0034"), (66, "42e034")] {
                let t = MFCreateMediaType().map_err(|e| e.to_string())?;
                let _ = t.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video);
                let _ = t.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_H264);
                let _ = t.SetUINT32(&MF_MT_AVG_BITRATE, kbps * 1000);
                let _ = t.SetUINT64(&MF_MT_FRAME_SIZE, pack(w, h));
                let _ = t.SetUINT64(&MF_MT_FRAME_RATE, pack(fps, 1));
                let _ = t.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, pack(1, 1));
                let _ = t.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32);
                let _ = t.SetUINT32(&MF_MT_MPEG2_PROFILE, prof as u32);
                let _ = t.SetUINT32(&MF_MT_VIDEO_PRIMARIES, MFVideoPrimaries_BT709.0 as u32);
                let _ = t.SetUINT32(&MF_MT_TRANSFER_FUNCTION, MFVideoTransFunc_709.0 as u32);
                let _ = t.SetUINT32(&MF_MT_YUV_MATRIX, MFVideoTransferMatrix_BT709.0 as u32);
                let _ = t.SetUINT32(&MF_MT_VIDEO_NOMINAL_RANGE, MFNominalRange_16_235.0 as u32);
                match mft.SetOutputType(0, &t, 0) {
                    Ok(()) => {
                        chosen = if prof == 66 { "42e034" } else { name_p };
                        break;
                    }
                    Err(e) => last_err = e.to_string(),
                }
            }
            if chosen.is_empty() {
                return Err(format!("{name} recusou o formato de saída: {last_err}"));
            }
            // entrada: NV12 do mesmo tamanho
            let mut ok_in = false;
            for i in 0..32 {
                let Ok(t) = mft.GetInputAvailableType(0, i) else { break };
                if t.GetGUID(&MF_MT_SUBTYPE).ok() != Some(MFVideoFormat_NV12) {
                    continue;
                }
                let _ = t.SetUINT64(&MF_MT_FRAME_SIZE, pack(w, h));
                let _ = t.SetUINT64(&MF_MT_FRAME_RATE, pack(fps, 1));
                if mft.SetInputType(0, &t, 0).is_ok() {
                    ok_in = true;
                    break;
                }
            }
            if !ok_in {
                let t = MFCreateMediaType().map_err(|e| e.to_string())?;
                let _ = t.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video);
                let _ = t.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_NV12);
                let _ = t.SetUINT64(&MF_MT_FRAME_SIZE, pack(w, h));
                let _ = t.SetUINT64(&MF_MT_FRAME_RATE, pack(fps, 1));
                let _ = t.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32);
                mft.SetInputType(0, &t, 0).map_err(|e| format!("{name} recusou NV12 {w}x{h}: {e}"))?;
            }
            if let Some(c) = &codec {
                let _ = c.SetValue(&CODECAPI_AVEncCommonMeanBitRate, &var_u32(kbps * 1000));
                let _ = c.SetValue(&CODECAPI_AVEncMPVDefaultBPictureCount, &var_u32(0));
                // quadro-chave a cada 10 s (e sempre que alguém entra: PLI do servidor)
                let _ = c.SetValue(&CODECAPI_AVEncMPVGOPSize, &var_u32(fps * 10));
                let _ = c.SetValue(&CODECAPI_AVEncCommonQualityVsSpeed, &var_u32(50));
            }
            let info = mft.GetOutputStreamInfo(0).map_err(|e| e.to_string())?;
            let provides = info.dwFlags & (MFT_OUTPUT_STREAM_PROVIDES_SAMPLES.0 as u32 | MFT_OUTPUT_STREAM_CAN_PROVIDE_SAMPLES.0 as u32) != 0;
            let events: IMFMediaEventGenerator = mft.cast().map_err(|e| format!("{name} não é assíncrono: {e}"))?;
            mft.ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0).map_err(|e| e.to_string())?;
            mft.ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0).map_err(|e| e.to_string())?;
            let mut me = Self {
                mft,
                events,
                codec,
                _manager: mgr,
                need: 0,
                provides,
                out_size: info.cbSize.max(1 << 20),
                seq_header: Vec::new(),
                name,
                profile: chosen,
                kbps,
            };
            me.read_seq_header();
            Ok(me)
        }
    }

    fn read_seq_header(&mut self) {
        unsafe {
            if let Ok(t) = self.mft.GetOutputCurrentType(0) {
                if let Ok(n) = t.GetBlobSize(&MF_MT_MPEG_SEQUENCE_HEADER) {
                    let mut b = vec![0u8; n as usize];
                    if t.GetBlob(&MF_MT_MPEG_SEQUENCE_HEADER, &mut b, None).is_ok() {
                        self.seq_header = b;
                    }
                }
            }
        }
    }

    pub fn set_bitrate(&mut self, kbps: u32) {
        self.kbps = kbps;
        if let Some(c) = &self.codec {
            unsafe {
                let _ = c.SetValue(&CODECAPI_AVEncCommonMeanBitRate, &var_u32(kbps * 1000));
            }
        }
    }

    pub fn ready(&self) -> bool {
        self.need > 0
    }

    /// Lê os eventos do codificador (sem esperar). Devolve os pacotes prontos.
    pub fn poll(&mut self, out: &mut Vec<Packet>) -> Result<(), String> {
        loop {
            let ev = match unsafe { self.events.GetEvent(MF_EVENT_FLAG_NO_WAIT) } {
                Ok(e) => e,
                Err(e) if e.code() == MF_E_NO_EVENTS_AVAILABLE => return Ok(()),
                Err(e) => return Err(format!("evento do codificador: {e}")),
            };
            let typ = unsafe { ev.GetType() }.unwrap_or(0);
            if typ == METransformNeedInput.0 as u32 {
                self.need += 1;
            } else if typ == METransformHaveOutput.0 as u32 {
                if let Some(p) = self.output()? {
                    out.push(p);
                }
            }
        }
    }

    fn output(&mut self) -> Result<Option<Packet>, String> {
        unsafe {
            let sample = if self.provides {
                None
            } else {
                let s = MFCreateSample().map_err(|e| e.to_string())?;
                let b = MFCreateMemoryBuffer(self.out_size).map_err(|e| e.to_string())?;
                s.AddBuffer(&b).map_err(|e| e.to_string())?;
                Some(s)
            };
            let mut buf = [MFT_OUTPUT_DATA_BUFFER {
                dwStreamID: 0,
                pSample: std::mem::ManuallyDrop::new(sample),
                dwStatus: 0,
                pEvents: std::mem::ManuallyDrop::new(None),
            }];
            let mut status = 0u32;
            let r = self.mft.ProcessOutput(0, &mut buf, &mut status);
            let sample = std::mem::ManuallyDrop::take(&mut buf[0].pSample);
            drop(std::mem::ManuallyDrop::take(&mut buf[0].pEvents));
            match r {
                Ok(()) => {}
                Err(e) if e.code() == MF_E_TRANSFORM_STREAM_CHANGE => {
                    if let Ok(t) = self.mft.GetOutputAvailableType(0, 0) {
                        let _ = self.mft.SetOutputType(0, &t, 0);
                        self.read_seq_header();
                    }
                    return Ok(None);
                }
                Err(e) if e.code() == MF_E_TRANSFORM_NEED_MORE_INPUT => return Ok(None),
                Err(e) => return Err(format!("ProcessOutput: {e}")),
            }
            let Some(s) = sample else { return Ok(None) };
            let key = s.GetUINT32(&MFSampleExtension_CleanPoint).unwrap_or(0) != 0;
            let time = s.GetSampleTime().unwrap_or(0);
            let b = s.ConvertToContiguousBuffer().map_err(|e| e.to_string())?;
            let mut p: *mut u8 = std::ptr::null_mut();
            let mut len = 0u32;
            b.Lock(&mut p, None, Some(&mut len)).map_err(|e| e.to_string())?;
            let data = std::slice::from_raw_parts(p, len as usize).to_vec();
            let _ = b.Unlock();
            Ok(Some(Packet { data, key, time }))
        }
    }

    /// Manda uma textura NV12 para codificar. false = o codificador ainda não pediu entrada (quadro descartado).
    pub fn encode(&mut self, tex: &ID3D11Texture2D, time_hns: i64, dur_hns: i64, key: bool) -> Result<bool, String> {
        if self.need == 0 {
            return Ok(false);
        }
        unsafe {
            let buf = MFCreateDXGISurfaceBuffer(&ID3D11Texture2D::IID, tex, 0, false).map_err(|e| format!("buffer DXGI: {e}"))?;
            if let Ok(b2) = buf.cast::<IMF2DBuffer>() {
                if let Ok(n) = b2.GetContiguousLength() {
                    let _ = buf.SetCurrentLength(n);
                }
            }
            let s = MFCreateSample().map_err(|e| e.to_string())?;
            s.AddBuffer(&buf).map_err(|e| e.to_string())?;
            let _ = s.SetSampleTime(time_hns);
            let _ = s.SetSampleDuration(dur_hns);
            if key {
                if let Some(c) = &self.codec {
                    let _ = c.SetValue(&CODECAPI_AVEncVideoForceKeyFrame, &var_u32(1));
                }
            }
            self.mft.ProcessInput(0, &s, 0).map_err(|e| format!("ProcessInput: {e}"))?;
            self.need -= 1;
        }
        Ok(true)
    }

    pub fn stop(&mut self) {
        unsafe {
            let _ = self.mft.ProcessMessage(MFT_MESSAGE_NOTIFY_END_OF_STREAM, 0);
            let _ = self.mft.ProcessMessage(MFT_MESSAGE_COMMAND_FLUSH, 0);
        }
    }
}

#[allow(dead_code)]
const _: GUID = GUID::zeroed();
