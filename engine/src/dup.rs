// Captura de um monitor com DXGI Desktop Duplication: o quadro fica na placa de vídeo (textura BGRA) do começo ao
// fim. O cursor não vem no quadro: é desenhado por cima com um shader. Quando um jogo esconde o cursor, a duplicação
// avisa que ele está invisível e nada é desenhado (sem a "seta parada no meio" do Chromium).
use windows::Win32::Foundation::{HMODULE, RECT};
use windows::Win32::Graphics::Direct3D::Fxc::D3DCompile;
use windows::Win32::Graphics::Direct3D::{D3D_DRIVER_TYPE_UNKNOWN, D3D_FEATURE_LEVEL_11_0, D3D_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP, ID3DBlob};
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_SAMPLE_DESC};
use windows::Win32::Graphics::Dxgi::{
    CreateDXGIFactory1, DXGI_ERROR_ACCESS_LOST, DXGI_ERROR_WAIT_TIMEOUT, DXGI_OUTDUPL_FRAME_INFO,
    DXGI_OUTDUPL_POINTER_SHAPE_INFO, DXGI_OUTDUPL_POINTER_SHAPE_TYPE_COLOR, DXGI_OUTDUPL_POINTER_SHAPE_TYPE_MASKED_COLOR,
    DXGI_OUTDUPL_POINTER_SHAPE_TYPE_MONOCHROME, IDXGIAdapter1, IDXGIFactory1, IDXGIOutput, IDXGIOutput1, IDXGIOutput5,
    IDXGIOutputDuplication, IDXGIResource,
};
use windows::core::{Interface, PCSTR, s};

pub struct Target {
    /// retângulo do monitor em pixels físicos (x, y, w, h), como o app manda para o cursor; ou o índice
    pub rect: Option<[i32; 4]>,
    pub index: usize,
}

pub struct Dup {
    pub device: ID3D11Device,
    pub ctx: ID3D11DeviceContext,
    pub luid: u64,
    pub adapter_name: String,
    output: IDXGIOutput1,
    dup: Option<IDXGIOutputDuplication>,
    pub width: u32,
    pub height: u32,
    pub rect: RECT,
    /// área de trabalho limpa (sem cursor, na orientação do painel) e o quadro final (com cursor, como o usuário vê)
    desk: ID3D11Texture2D,
    desk_srv: ID3D11ShaderResourceView,
    desk_w: u32,
    desk_h: u32,
    /// DXGI_MODE_ROTATION: 1 normal, 2 = 90°, 3 = 180°, 4 = 270° (monitor girado no Windows)
    rotation: i32,
    pub frame: ID3D11Texture2D,
    frame_rtv: ID3D11RenderTargetView,
    cursor: Cursor,
    pub draw_cursor: bool,
    pub lost: u32,
    logged: bool,
    resized: Option<(u32, u32)>,
}

struct Cursor {
    vs: ID3D11VertexShader,
    ps: ID3D11PixelShader,
    cb: ID3D11Buffer,
    sampler: ID3D11SamplerState,
    blend_alpha: ID3D11BlendState,
    blend_xor: ID3D11BlendState,
    color: Option<ID3D11ShaderResourceView>,
    xor: Option<ID3D11ShaderResourceView>,
    w: i32,
    h: i32,
    x: i32,
    y: i32,
    visible: bool,
    shape_buf: Vec<u8>,
}

// r = retângulo de destino (coordenadas de tela −1..1); m.x = rotação da amostra (0, 1 = 90°, 2 = 180°, 3 = 270°)
const SHADER: &str = r#"
cbuffer C : register(b0) { float4 r; float4 m; };
struct V { float4 p : SV_POSITION; float2 t : TEXCOORD0; };
V vs(uint id : SV_VertexID) {
  float2 t = float2(id & 1, id >> 1);
  V o; o.p = float4(lerp(r.x, r.z, t.x), lerp(r.y, r.w, t.y), 0, 1);
  float2 u = t;
  if (m.x > 0.5 && m.x < 1.5) u = float2(t.y, 1 - t.x);
  else if (m.x > 1.5 && m.x < 2.5) u = float2(1 - t.x, 1 - t.y);
  else if (m.x > 2.5) u = float2(1 - t.y, t.x);
  o.t = u; return o;
}
Texture2D tx : register(t0); SamplerState sm : register(s0);
float4 ps(V i) : SV_TARGET { return tx.Sample(sm, i.t); }
"#;

fn compile(entry: PCSTR, target: PCSTR) -> Result<ID3DBlob, String> {
    unsafe {
        let mut code: Option<ID3DBlob> = None;
        let mut err: Option<ID3DBlob> = None;
        let r = D3DCompile(SHADER.as_ptr().cast(), SHADER.len(), None, None, None, entry, target, 0, 0, &mut code, Some(&mut err));
        if let Err(e) = r {
            let msg = err
                .map(|b| String::from_utf8_lossy(std::slice::from_raw_parts(b.GetBufferPointer() as *const u8, b.GetBufferSize())).into_owned())
                .unwrap_or_default();
            return Err(format!("shader: {e} {msg}"));
        }
        code.ok_or_else(|| "shader vazio".into())
    }
}

fn blob(b: &ID3DBlob) -> &[u8] {
    unsafe { std::slice::from_raw_parts(b.GetBufferPointer() as *const u8, b.GetBufferSize()) }
}

fn find_output(t: &Target) -> Result<(IDXGIAdapter1, IDXGIOutput, RECT), String> {
    unsafe {
        let f: IDXGIFactory1 = CreateDXGIFactory1().map_err(|e| format!("DXGI: {e}"))?;
        let mut all = Vec::new();
        let mut a = 0;
        while let Ok(ad) = f.EnumAdapters1(a) {
            let mut o = 0;
            while let Ok(out) = ad.EnumOutputs(o) {
                if let Ok(d) = out.GetDesc() {
                    if d.AttachedToDesktop.as_bool() {
                        all.push((ad.clone(), out, d.DesktopCoordinates));
                    }
                }
                o += 1;
            }
            a += 1;
        }
        if all.is_empty() {
            return Err("nenhum monitor encontrado".into());
        }
        if let Some([x, y, w, h]) = t.rect {
            // o mais parecido: mesma origem e tamanho; senão o que contém o centro
            if let Some(i) = all.iter().position(|(_, _, r)| r.left == x && r.top == y && r.right - r.left == w && r.bottom - r.top == h) {
                return Ok(all.swap_remove(i));
            }
            let (cx, cy) = (x + w / 2, y + h / 2);
            if let Some(i) = all.iter().position(|(_, _, r)| cx >= r.left && cx < r.right && cy >= r.top && cy < r.bottom) {
                return Ok(all.swap_remove(i));
            }
            return Err(format!("monitor {x},{y},{w},{h} não encontrado"));
        }
        if t.index >= all.len() {
            return Err(format!("monitor {} não existe ({} encontrados)", t.index, all.len()));
        }
        Ok(all.swap_remove(t.index))
    }
}

impl Dup {
    pub fn new(t: &Target) -> Result<Self, String> {
        let (adapter, output, rect) = find_output(t)?;
        unsafe {
            let ad = adapter.GetDesc1().map_err(|e| e.to_string())?;
            let luid = ((ad.AdapterLuid.HighPart as u64) << 32) | ad.AdapterLuid.LowPart as u64;
            let adapter_name = crate::util::from_wide(&ad.Description);
            let mut device = None;
            let mut ctx = None;
            D3D11CreateDevice(
                &adapter,
                D3D_DRIVER_TYPE_UNKNOWN,
                HMODULE::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT,
                Some(&[D3D_FEATURE_LEVEL_11_0]),
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut ctx),
            )
            .map_err(|e| format!("D3D11: {e}"))?;
            let device: ID3D11Device = device.unwrap();
            let ctx: ID3D11DeviceContext = ctx.unwrap();
            // o Media Foundation usa o mesmo dispositivo em outras threads
            if let Ok(mt) = device.cast::<ID3D11Multithread>() {
                let _ = mt.SetMultithreadProtected(true);
            }
            let (width, height) = ((rect.right - rect.left) as u32, (rect.bottom - rect.top) as u32);
            let mk = |bind: D3D11_BIND_FLAG| -> Result<ID3D11Texture2D, String> {
                let d = D3D11_TEXTURE2D_DESC {
                    Width: width,
                    Height: height,
                    MipLevels: 1,
                    ArraySize: 1,
                    Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                    SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                    Usage: D3D11_USAGE_DEFAULT,
                    BindFlags: bind.0 as u32,
                    ..Default::default()
                };
                let mut t = None;
                device.CreateTexture2D(&d, None, Some(&mut t)).map_err(|e| format!("textura: {e}"))?;
                Ok(t.unwrap())
            };
            let desk = mk(D3D11_BIND_SHADER_RESOURCE)?;
            let mut desk_srv = None;
            device.CreateShaderResourceView(&desk, None, Some(&mut desk_srv)).map_err(|e| e.to_string())?;
            let frame = mk(D3D11_BIND_FLAG(D3D11_BIND_RENDER_TARGET.0 | D3D11_BIND_SHADER_RESOURCE.0))?;
            let mut rtv = None;
            device.CreateRenderTargetView(&frame, None, Some(&mut rtv)).map_err(|e| e.to_string())?;
            let cursor = Cursor::new(&device)?;
            let output: IDXGIOutput1 = output.cast().map_err(|e| e.to_string())?;
            let mut me = Self {
                device,
                ctx,
                luid,
                adapter_name,
                output,
                dup: None,
                width,
                height,
                rect,
                desk,
                desk_srv: desk_srv.unwrap(),
                desk_w: width,
                desk_h: height,
                rotation: 1,
                resized: None,
                frame,
                frame_rtv: rtv.unwrap(),
                cursor,
                draw_cursor: true,
                lost: 0,
                logged: false,
            };
            me.reopen()?;
            Ok(me)
        }
    }

    fn reopen(&mut self) -> Result<(), String> {
        self.dup = None;
        unsafe {
            // DuplicateOutput1 (Windows 10 1703+) entrega BGRA mesmo com HDR ligado; senão o antigo
            let d = match self.output.cast::<IDXGIOutput5>() {
                Ok(o5) => o5.DuplicateOutput1(&self.device, 0, &[DXGI_FORMAT_B8G8R8A8_UNORM]).or_else(|_| self.output.DuplicateOutput(&self.device)),
                Err(_) => self.output.DuplicateOutput(&self.device),
            };
            let d = d.map_err(|e| format!("DuplicateOutput: {e}"))?;
            // troca de resolução/orientação no meio da transmissão: quem chamou reinicia o motor com o tamanho novo
            let od = self.output.GetDesc().map_err(|e| e.to_string())?;
            let (w, h) = ((od.DesktopCoordinates.right - od.DesktopCoordinates.left) as u32, (od.DesktopCoordinates.bottom - od.DesktopCoordinates.top) as u32);
            if (w, h) != (self.width, self.height) {
                self.resized = Some((w, h));
                return Err(format!("tela mudou: {w}x{h}"));
            }
            let dd = d.GetDesc();
            eprintln!("duplicação: {}x{} rotação {} (área de trabalho {}x{})", dd.ModeDesc.Width, dd.ModeDesc.Height, dd.Rotation.0, self.width, self.height);
            self.rotation = dd.Rotation.0;
            self.dup = Some(d);
        }
        Ok(())
    }

    /// Pega o quadro mais recente (sem esperar). Devolve true se a tela ou o cursor mudaram.
    pub fn acquire(&mut self) -> Result<bool, String> {
        if self.dup.is_none() {
            // perdida (tela de UAC, troca de resolução): tenta reabrir de vez em quando
            if let Err(e) = self.reopen() {
                if self.resized.is_some() {
                    return Err(e);
                }
                return Ok(false);
            }
        }
        let dup = self.dup.clone().unwrap();
        unsafe {
            let mut info = DXGI_OUTDUPL_FRAME_INFO::default();
            let mut res: Option<IDXGIResource> = None;
            match dup.AcquireNextFrame(0, &mut info, &mut res) {
                Ok(()) => {}
                Err(e) if e.code() == DXGI_ERROR_WAIT_TIMEOUT => return Ok(false),
                Err(e) if e.code() == DXGI_ERROR_ACCESS_LOST => {
                    self.lost += 1;
                    self.dup = None;
                    return Ok(false);
                }
                Err(e) => return Err(format!("AcquireNextFrame: {e}")),
            }
            let mut changed = false;
            if info.LastPresentTime != 0 {
                if let Some(tex) = res.as_ref().and_then(|r| r.cast::<ID3D11Texture2D>().ok()) {
                    // monitor girado: o quadro vem na orientação do painel (ex.: 1920x1080 num monitor em pé)
                    let mut d = D3D11_TEXTURE2D_DESC::default();
                    tex.GetDesc(&mut d);
                    if d.Width != self.desk_w || d.Height != self.desk_h {
                        self.resize_desk(d.Width, d.Height)?;
                    }
                    if !self.logged {
                        self.logged = true;
                        eprintln!("quadro da duplicação: {}x{} formato {}", d.Width, d.Height, d.Format.0);
                    }
                    self.ctx.CopyResource(&self.desk, &tex);
                    changed = true;
                }
            }
            if info.LastMouseUpdateTime != 0 {
                let c = &mut self.cursor;
                let vis = info.PointerPosition.Visible.as_bool();
                if vis != c.visible || (vis && (c.x != info.PointerPosition.Position.x || c.y != info.PointerPosition.Position.y)) {
                    changed = true;
                }
                c.visible = vis;
                if vis {
                    c.x = info.PointerPosition.Position.x;
                    c.y = info.PointerPosition.Position.y;
                }
                if info.PointerShapeBufferSize > 0 {
                    let need = info.PointerShapeBufferSize as usize;
                    if c.shape_buf.len() < need {
                        c.shape_buf.resize(need, 0);
                    }
                    let mut req = 0u32;
                    let mut si = DXGI_OUTDUPL_POINTER_SHAPE_INFO::default();
                    if dup.GetFramePointerShape(need as u32, c.shape_buf.as_mut_ptr().cast(), &mut req, &mut si).is_ok() {
                        let buf = std::mem::take(&mut c.shape_buf);
                        c.set_shape(&self.device, &buf[..need], &si);
                        c.shape_buf = buf;
                        changed = true;
                    }
                }
            }
            let _ = dup.ReleaseFrame();
            Ok(changed)
        }
    }

    fn resize_desk(&mut self, w: u32, h: u32) -> Result<(), String> {
        unsafe {
            let d = D3D11_TEXTURE2D_DESC {
                Width: w,
                Height: h,
                MipLevels: 1,
                ArraySize: 1,
                Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                Usage: D3D11_USAGE_DEFAULT,
                BindFlags: D3D11_BIND_SHADER_RESOURCE.0 as u32,
                ..Default::default()
            };
            let mut t = None;
            self.device.CreateTexture2D(&d, None, Some(&mut t)).map_err(|e| format!("textura: {e}"))?;
            let t = t.unwrap();
            let mut v = None;
            self.device.CreateShaderResourceView(&t, None, Some(&mut v)).map_err(|e| e.to_string())?;
            self.desk = t;
            self.desk_srv = v.unwrap();
            self.desk_w = w;
            self.desk_h = h;
        }
        Ok(())
    }

    /// Monta o quadro final: área de trabalho (girada se o monitor estiver girado) + cursor.
    pub fn compose(&mut self) {
        unsafe {
            if self.desk_w == self.width && self.desk_h == self.height && self.rotation <= 1 {
                self.ctx.CopyResource(&self.frame, &self.desk);
            } else {
                // a rotação do Windows gira a imagem no sentido horário para o painel: aqui volta
                let mode = match self.rotation { 2 => 1.0, 3 => 2.0, 4 => 3.0, _ => 0.0 };
                self.cursor.quad(&self.ctx, &self.frame_rtv, &self.desk_srv, [-1.0, 1.0, 1.0, -1.0], mode, None, self.width as i32, self.height as i32);
            }
            if self.draw_cursor {
                self.cursor.draw(&self.ctx, &self.frame_rtv, self.width as i32, self.height as i32);
            }
        }
    }
}

impl Cursor {
    fn new(dev: &ID3D11Device) -> Result<Self, String> {
        unsafe {
            let vsb = compile(s!("vs"), s!("vs_4_0"))?;
            let psb = compile(s!("ps"), s!("ps_4_0"))?;
            let mut vs = None;
            let mut ps = None;
            dev.CreateVertexShader(blob(&vsb), None, Some(&mut vs)).map_err(|e| e.to_string())?;
            dev.CreatePixelShader(blob(&psb), None, Some(&mut ps)).map_err(|e| e.to_string())?;
            let mut cb = None;
            let bd = D3D11_BUFFER_DESC { ByteWidth: 32, Usage: D3D11_USAGE_DEFAULT, BindFlags: D3D11_BIND_CONSTANT_BUFFER.0 as u32, ..Default::default() };
            dev.CreateBuffer(&bd, None, Some(&mut cb)).map_err(|e| e.to_string())?;
            let sd = D3D11_SAMPLER_DESC {
                Filter: D3D11_FILTER_MIN_MAG_MIP_POINT,
                AddressU: D3D11_TEXTURE_ADDRESS_CLAMP,
                AddressV: D3D11_TEXTURE_ADDRESS_CLAMP,
                AddressW: D3D11_TEXTURE_ADDRESS_CLAMP,
                MaxLOD: f32::MAX,
                ..Default::default()
            };
            let mut sampler = None;
            dev.CreateSamplerState(&sd, Some(&mut sampler)).map_err(|e| e.to_string())?;
            let blend = |src: D3D11_BLEND, dst: D3D11_BLEND| -> Result<ID3D11BlendState, String> {
                let mut d = D3D11_BLEND_DESC::default();
                d.RenderTarget[0] = D3D11_RENDER_TARGET_BLEND_DESC {
                    BlendEnable: true.into(),
                    SrcBlend: src,
                    DestBlend: dst,
                    BlendOp: D3D11_BLEND_OP_ADD,
                    SrcBlendAlpha: D3D11_BLEND_ZERO,
                    DestBlendAlpha: D3D11_BLEND_ONE,
                    BlendOpAlpha: D3D11_BLEND_OP_ADD,
                    RenderTargetWriteMask: D3D11_COLOR_WRITE_ENABLE_ALL.0 as u8,
                };
                let mut b = None;
                dev.CreateBlendState(&d, Some(&mut b)).map_err(|e| e.to_string())?;
                Ok(b.unwrap())
            };
            Ok(Self {
                vs: vs.unwrap(),
                ps: ps.unwrap(),
                cb: cb.unwrap(),
                sampler: sampler.unwrap(),
                blend_alpha: blend(D3D11_BLEND_SRC_ALPHA, D3D11_BLEND_INV_SRC_ALPHA)?,
                // XOR (cursor de texto "invertido"): resultado = m·(1−d) + d·(1−m)
                blend_xor: blend(D3D11_BLEND_INV_DEST_COLOR, D3D11_BLEND_INV_SRC_COLOR)?,
                color: None,
                xor: None,
                w: 0,
                h: 0,
                x: 0,
                y: 0,
                visible: false,
                shape_buf: Vec::new(),
            })
        }
    }

    /// Converte o formato do cursor em duas imagens BGRA: cor (com alfa) e máscara de inversão.
    fn set_shape(&mut self, dev: &ID3D11Device, buf: &[u8], si: &DXGI_OUTDUPL_POINTER_SHAPE_INFO) {
        let (w, pitch) = (si.Width as usize, si.Pitch as usize);
        let mono = si.Type == DXGI_OUTDUPL_POINTER_SHAPE_TYPE_MONOCHROME.0 as u32;
        let h = if mono { si.Height as usize / 2 } else { si.Height as usize };
        if w == 0 || h == 0 {
            self.color = None;
            self.xor = None;
            return;
        }
        let mut color = vec![0u8; w * h * 4];
        let mut xor = vec![0u8; w * h * 4];
        let mut any_xor = false;
        for y in 0..h {
            for x in 0..w {
                let o = (y * w + x) * 4;
                if mono {
                    let bit = 0x80 >> (x % 8);
                    let and = buf.get(y * pitch + x / 8).map_or(1, |b| (b & bit != 0) as u8);
                    let xr = buf.get((y + h) * pitch + x / 8).map_or(0, |b| (b & bit != 0) as u8);
                    match (and, xr) {
                        (0, 0) => color[o..o + 4].copy_from_slice(&[0, 0, 0, 255]),
                        (0, 1) => color[o..o + 4].copy_from_slice(&[255, 255, 255, 255]),
                        (1, 1) => {
                            xor[o..o + 4].copy_from_slice(&[255, 255, 255, 255]);
                            any_xor = true;
                        }
                        _ => {}
                    }
                } else if si.Type == DXGI_OUTDUPL_POINTER_SHAPE_TYPE_COLOR.0 as u32 {
                    if let Some(px) = buf.get(y * pitch + x * 4..y * pitch + x * 4 + 4) {
                        color[o..o + 4].copy_from_slice(px);
                    }
                } else if si.Type == DXGI_OUTDUPL_POINTER_SHAPE_TYPE_MASKED_COLOR.0 as u32 {
                    if let Some(px) = buf.get(y * pitch + x * 4..y * pitch + x * 4 + 4) {
                        if px[3] == 0 {
                            color[o..o + 4].copy_from_slice(&[px[0], px[1], px[2], 255]);
                        } else if px[0] | px[1] | px[2] != 0 {
                            xor[o..o + 4].copy_from_slice(&[px[0], px[1], px[2], 255]);
                            any_xor = true;
                        }
                    }
                }
            }
        }
        self.w = w as i32;
        self.h = h as i32;
        self.color = make_srv(dev, &color, w as u32, h as u32);
        self.xor = if any_xor { make_srv(dev, &xor, w as u32, h as u32) } else { None };
    }

    unsafe fn draw(&self, ctx: &ID3D11DeviceContext, rtv: &ID3D11RenderTargetView, fw: i32, fh: i32) {
        if !self.visible || self.color.is_none() {
            return;
        }
        if self.x >= fw || self.y >= fh || self.x + self.w <= 0 || self.y + self.h <= 0 {
            return;
        }
        let nx = |x: i32| x as f32 / fw as f32 * 2.0 - 1.0;
        let ny = |y: i32| 1.0 - y as f32 / fh as f32 * 2.0;
        let r = [nx(self.x), ny(self.y), nx(self.x + self.w), ny(self.y + self.h)];
        unsafe {
            if let Some(c) = &self.color {
                self.quad(ctx, rtv, c, r, 0.0, Some(&self.blend_alpha), fw, fh);
            }
            if let Some(x) = &self.xor {
                self.quad(ctx, rtv, x, r, 0.0, Some(&self.blend_xor), fw, fh);
            }
        }
    }

    /// Desenha uma textura num retângulo do quadro (sem mistura = copia; com rotação para monitor girado)
    #[allow(clippy::too_many_arguments)]
    unsafe fn quad(&self, ctx: &ID3D11DeviceContext, rtv: &ID3D11RenderTargetView, srv: &ID3D11ShaderResourceView, r: [f32; 4], mode: f32,
                   blend: Option<&ID3D11BlendState>, fw: i32, fh: i32) {
        let cb = [r[0], r[1], r[2], r[3], mode, 0.0, 0.0, 0.0];
        unsafe {
            ctx.UpdateSubresource(&self.cb, 0, None, cb.as_ptr().cast(), 0, 0);
            let vp = D3D11_VIEWPORT { TopLeftX: 0.0, TopLeftY: 0.0, Width: fw as f32, Height: fh as f32, MinDepth: 0.0, MaxDepth: 1.0 };
            ctx.RSSetViewports(Some(&[vp]));
            ctx.OMSetRenderTargets(Some(&[Some(rtv.clone())]), None);
            ctx.IASetInputLayout(None);
            ctx.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP);
            ctx.VSSetShader(&self.vs, None);
            ctx.VSSetConstantBuffers(0, Some(&[Some(self.cb.clone())]));
            ctx.PSSetShader(&self.ps, None);
            ctx.PSSetSamplers(0, Some(&[Some(self.sampler.clone())]));
            ctx.PSSetShaderResources(0, Some(&[Some(srv.clone())]));
            match blend {
                Some(b) => ctx.OMSetBlendState(b, None, 0xffff_ffff),
                None => ctx.OMSetBlendState(None, None, 0xffff_ffff),
            }
            ctx.Draw(4, 0);
            ctx.PSSetShaderResources(0, Some(&[None]));
            ctx.OMSetRenderTargets(None, None);
        }
    }
}

fn make_srv(dev: &ID3D11Device, px: &[u8], w: u32, h: u32) -> Option<ID3D11ShaderResourceView> {
    unsafe {
        let d = D3D11_TEXTURE2D_DESC {
            Width: w,
            Height: h,
            MipLevels: 1,
            ArraySize: 1,
            Format: DXGI_FORMAT_B8G8R8A8_UNORM,
            SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
            Usage: D3D11_USAGE_IMMUTABLE,
            BindFlags: D3D11_BIND_SHADER_RESOURCE.0 as u32,
            ..Default::default()
        };
        let init = D3D11_SUBRESOURCE_DATA { pSysMem: px.as_ptr().cast(), SysMemPitch: w * 4, SysMemSlicePitch: 0 };
        let mut t = None;
        dev.CreateTexture2D(&d, Some(&init), Some(&mut t)).ok()?;
        let mut v = None;
        dev.CreateShaderResourceView(&t.unwrap(), None, Some(&mut v)).ok()?;
        v
    }
}
