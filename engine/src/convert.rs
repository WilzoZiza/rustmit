// BGRA → NV12 (e redimensionamento) no processador de vídeo da placa (ID3D11VideoProcessor).
// O resultado vai para um anel de texturas NV12: o codificador pode estar lendo a anterior enquanto a próxima é feita.
use windows::Win32::Foundation::RECT;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::{
    DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709, DXGI_COLOR_SPACE_YCBCR_STUDIO_G22_LEFT_P709, DXGI_FORMAT_NV12, DXGI_RATIONAL,
    DXGI_SAMPLE_DESC,
};
use windows::core::Interface;

pub const RING: usize = 6;

pub struct Converter {
    vctx: ID3D11VideoContext,
    vp: ID3D11VideoProcessor,
    input: ID3D11VideoProcessorInputView,
    outs: Vec<(ID3D11Texture2D, ID3D11VideoProcessorOutputView)>,
    next: usize,
}

impl Converter {
    pub fn new(dev: &ID3D11Device, ctx: &ID3D11DeviceContext, src: &ID3D11Texture2D, sw: u32, sh: u32, ow: u32, oh: u32, fps: u32) -> Result<Self, String> {
        unsafe {
            let vdev: ID3D11VideoDevice = dev.cast().map_err(|e| format!("sem processador de vídeo: {e}"))?;
            let vctx: ID3D11VideoContext = ctx.cast().map_err(|e| e.to_string())?;
            let cd = D3D11_VIDEO_PROCESSOR_CONTENT_DESC {
                InputFrameFormat: D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,
                InputFrameRate: DXGI_RATIONAL { Numerator: fps, Denominator: 1 },
                InputWidth: sw,
                InputHeight: sh,
                OutputFrameRate: DXGI_RATIONAL { Numerator: fps, Denominator: 1 },
                OutputWidth: ow,
                OutputHeight: oh,
                Usage: D3D11_VIDEO_USAGE_OPTIMAL_SPEED,
            };
            let en = vdev.CreateVideoProcessorEnumerator(&cd).map_err(|e| format!("VideoProcessorEnumerator: {e}"))?;
            let vp = vdev.CreateVideoProcessor(&en, 0).map_err(|e| format!("VideoProcessor: {e}"))?;
            let ivd = D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC {
                FourCC: 0,
                ViewDimension: D3D11_VPIV_DIMENSION_TEXTURE2D,
                Anonymous: D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC_0 { Texture2D: D3D11_TEX2D_VPIV { MipSlice: 0, ArraySlice: 0 } },
            };
            let mut input = None;
            vdev.CreateVideoProcessorInputView(src, &en, &ivd, Some(&mut input)).map_err(|e| format!("entrada: {e}"))?;
            let mut outs = Vec::new();
            for _ in 0..RING {
                let d = D3D11_TEXTURE2D_DESC {
                    Width: ow,
                    Height: oh,
                    MipLevels: 1,
                    ArraySize: 1,
                    Format: DXGI_FORMAT_NV12,
                    SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                    Usage: D3D11_USAGE_DEFAULT,
                    BindFlags: (D3D11_BIND_RENDER_TARGET.0 | D3D11_BIND_VIDEO_ENCODER.0) as u32,
                    ..Default::default()
                };
                let mut t = None;
                if dev.CreateTexture2D(&d, None, Some(&mut t)).is_err() {
                    // alguns drivers não aceitam BIND_VIDEO_ENCODER: só render target
                    let d2 = D3D11_TEXTURE2D_DESC { BindFlags: D3D11_BIND_RENDER_TARGET.0 as u32, ..d };
                    dev.CreateTexture2D(&d2, None, Some(&mut t)).map_err(|e| format!("textura NV12: {e}"))?;
                }
                let t = t.unwrap();
                let ovd = D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC {
                    ViewDimension: D3D11_VPOV_DIMENSION_TEXTURE2D,
                    Anonymous: D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC_0 { Texture2D: D3D11_TEX2D_VPOV { MipSlice: 0 } },
                };
                let mut ov = None;
                vdev.CreateVideoProcessorOutputView(&t, &en, &ovd, Some(&mut ov)).map_err(|e| format!("saída: {e}"))?;
                outs.push((t, ov.unwrap()));
            }
            // cores: RGB cheio → YCbCr BT.709 de estúdio (16–235), o que o H.264 anuncia no VUI
            if let Ok(v1) = vctx.cast::<ID3D11VideoContext1>() {
                v1.VideoProcessorSetStreamColorSpace1(&vp, 0, DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709);
                v1.VideoProcessorSetOutputColorSpace1(&vp, DXGI_COLOR_SPACE_YCBCR_STUDIO_G22_LEFT_P709);
            } else {
                // Usage 0 = playback, RGB_Range 0 = cheio, YCbCr_Matrix 1 = BT.709, Nominal_Range 1 = 16–235
                let sc = D3D11_VIDEO_PROCESSOR_COLOR_SPACE { _bitfield: 0b0_0_1_0_0 };
                let oc = D3D11_VIDEO_PROCESSOR_COLOR_SPACE { _bitfield: (1 << 2) | (1 << 4) };
                vctx.VideoProcessorSetStreamColorSpace(&vp, 0, &sc);
                vctx.VideoProcessorSetOutputColorSpace(&vp, &oc);
            }
            vctx.VideoProcessorSetStreamFrameFormat(&vp, 0, D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE);
            vctx.VideoProcessorSetStreamAutoProcessingMode(&vp, 0, false);
            // mantém a proporção: faixas pretas se o tamanho de saída tiver outra proporção
            let (dw, dh) = if (ow as u64) * (sh as u64) > (oh as u64) * (sw as u64) {
                ((sw as u64 * oh as u64 / sh as u64) as i32, oh as i32)
            } else {
                (ow as i32, (sh as u64 * ow as u64 / sw as u64) as i32)
            };
            let dst = RECT { left: (ow as i32 - dw) / 2, top: (oh as i32 - dh) / 2, right: (ow as i32 + dw) / 2, bottom: (oh as i32 + dh) / 2 };
            vctx.VideoProcessorSetStreamDestRect(&vp, 0, true, Some(&dst));
            vctx.VideoProcessorSetOutputTargetRect(&vp, true, Some(&RECT { left: 0, top: 0, right: ow as i32, bottom: oh as i32 }));
            Ok(Self { vctx, vp, input: input.unwrap(), outs, next: 0 })
        }
    }

    pub fn convert(&mut self) -> Result<ID3D11Texture2D, String> {
        let (tex, ov) = &self.outs[self.next];
        self.next = (self.next + 1) % self.outs.len();
        unsafe {
            let stream = D3D11_VIDEO_PROCESSOR_STREAM {
                Enable: true.into(),
                pInputSurface: std::mem::ManuallyDrop::new(Some(self.input.clone())),
                ..Default::default()
            };
            let streams = [stream];
            let r = self.vctx.VideoProcessorBlt(&self.vp, ov, 0, &streams);
            let [mut s] = streams;
            std::mem::ManuallyDrop::drop(&mut s.pInputSurface);
            r.map_err(|e| format!("VideoProcessorBlt: {e}"))?;
        }
        Ok(tex.clone())
    }
}
