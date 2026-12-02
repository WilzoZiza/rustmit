// Transmitada — helper de áudio por aplicativo (Windows 10 2004+ / Windows 11)
//
//   AudioHelper list [--self <pid>]
//       Lista (JSON) os apps abertos e os que estão tocando som.
//
//   AudioHelper watch [--self <pid>]
//       Igual ao list, mas fica aberto: confere a cada 2 s e escreve uma linha JSON só quando a lista muda
//       (abrir um processo .NET a cada consulta custava ~0,35 s de CPU). Termina quando o stdin fecha.
//
//   AudioHelper capture <pid> [include|exclude]
//       Captura o áudio do processo <pid> e de todos os filhos (include), ou de tudo MENOS
//       ele (exclude). Escreve PCM float32, estéreo, 48 kHz, intercalado, no stdout, em blocos de ~20 ms.
//       Silêncio não é escrito (app aberto sem tocar nada não custa nada; quem lê toca zeros quando falta som).
//       Termina quando o stdin fecha (o app pai morreu ou mandou parar).
//
//   AudioHelper cursor [--restore]
//       Enquanto transmite: quando um jogo esconde o cursor, a captura do Chromium desenha a seta padrão
//       no lugar (fica parada no meio da tela). Aqui a seta do sistema vira transparente enquanto o cursor
//       está escondido (ninguém a vê mesmo) e volta ao aparecer. Escreve "hidden" (recapturar) e "shown"
//       ("shown-arrow" quando o cursor volta como a seta padrão: a captura guardou a transparente, recapturar).
//       Só age quando a janela em primeiro plano é o que está sendo transmitido: o app manda pelo stdin
//       "targets w:<hwnd> r:<x>,<y>,<w>,<h>" (janelas e monitores capturados; vazio = qualquer janela).
//       Termina (e devolve a seta) quando o stdin fecha. --restore só devolve a seta e sai.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Threading;
using NAudio.CoreAudioApi;

static class Program
{
    static int Main(string[] args)
    {
        Console.OutputEncoding = Encoding.UTF8;
        try
        {
            if (args.Length >= 1 && args[0] == "list") return Lister.Run(args);
            if (args.Length >= 1 && args[0] == "watch") return Lister.Watch(args);
            if (args.Length >= 2 && args[0] == "capture")
            {
                uint pid = uint.Parse(args[1]);
                bool exclude = args.Length >= 3 && args[2] == "exclude";
                return Capture.Run(pid, exclude);
            }
            if (args.Length >= 1 && args[0] == "cursor") return CursorGuard.Run(args.Length >= 2 && args[1] == "--restore");
            Console.Error.WriteLine("uso: AudioHelper list | watch | capture <pid> [include|exclude] | cursor [--restore]");
            return 2;
        }
        catch (Exception e)
        {
            Console.Error.WriteLine("ERRO: " + e.Message);
            return 1;
        }
    }
}

// =====================================================================
//  Lista de apps
// =====================================================================
static class Lister
{
    record Proc(uint Pid, uint Parent, string Exe);

    static uint SelfArg(string[] args)
    {
        uint self = 0;
        for (int i = 0; i < args.Length - 1; i++) if (args[i] == "--self") self = uint.Parse(args[i + 1]);
        return self;
    }

    public static int Run(string[] args)
    {
        Console.WriteLine(Build(SelfArg(args)));
        return 0;
    }

    public static int Watch(string[] args)
    {
        uint self = SelfArg(args);
        var stop = new ManualResetEvent(false);
        new Thread(() => { try { var s = Console.OpenStandardInput(); var b = new byte[64]; while (s.Read(b, 0, b.Length) > 0) { } } catch { } stop.Set(); }) { IsBackground = true }.Start();
        string last = "";
        do
        {
            string now;
            try { now = Build(self); } catch (Exception e) { Console.Error.WriteLine("ERRO lista: " + e.Message); continue; }
            if (now == last) continue;
            last = now;
            Console.Out.WriteLine(now); Console.Out.Flush();
        } while (!stop.WaitOne(2000));
        return 0;
    }

    // nome amigável (descrição do .exe) por caminho: ler a versão do arquivo a cada 2 s no watch seria desperdício
    static readonly Dictionary<string, string> nameCache = new(StringComparer.OrdinalIgnoreCase);

    static string Build(uint self)
    {
        var procs = Snapshot();
        var byPid = procs.ToDictionary(p => p.Pid);

        // Sobe na árvore enquanto o pai tiver o mesmo executável (ex.: processos filhos do Chrome/Discord)
        uint Root(uint pid)
        {
            var guard = 0;
            while (byPid.TryGetValue(pid, out var p) && byPid.TryGetValue(p.Parent, out var parent)
                   && string.Equals(parent.Exe, p.Exe, StringComparison.OrdinalIgnoreCase) && guard++ < 64)
                pid = parent.Pid;
            return pid;
        }
        // Árvore do próprio app (para marcar "sempre sem som")
        var selfTree = new HashSet<uint>();
        if (self != 0)
        {
            selfTree.Add(self);
            bool grew = true;
            while (grew) { grew = false; foreach (var p in procs) if (!selfTree.Contains(p.Pid) && selfTree.Contains(p.Parent)) { selfTree.Add(p.Pid); grew = true; } }
        }

        // Sessões de áudio em todos os dispositivos de saída
        var audio = new Dictionary<uint, bool>(); // pid -> tocando agora
        try
        {
            using var en = new MMDeviceEnumerator();
            foreach (var dev in en.EnumerateAudioEndPoints(DataFlow.Render, DeviceState.Active))
            {
                try
                {
                    var sessions = dev.AudioSessionManager.Sessions;
                    for (int i = 0; i < sessions.Count; i++)
                    {
                        using var s = sessions[i];
                        uint pid = s.GetProcessID;
                        if (pid == 0) continue;
                        bool playing = s.State == NAudio.CoreAudioApi.Interfaces.AudioSessionState.AudioSessionStateActive;
                        audio[pid] = (audio.TryGetValue(pid, out var a) && a) || playing;
                    }
                }
                catch { }
                finally { dev.Dispose(); }   // no watch isto roda a cada 2 s: sem soltar, os objetos COM acumulam
            }
        }
        catch { }

        // Processos com janela visível
        var windowed = new Dictionary<uint, string>();
        EnumWindows((h, _) =>
        {
            if (!IsWindowVisible(h) || GetWindow(h, 4 /*GW_OWNER*/) != IntPtr.Zero) return true;
            int len = GetWindowTextLength(h); if (len == 0) return true;
            int ex = GetWindowLong(h, -20); if ((ex & 0x80) != 0) return true; // WS_EX_TOOLWINDOW
            var sb = new StringBuilder(len + 1); GetWindowText(h, sb, sb.Capacity);
            GetWindowThreadProcessId(h, out uint pid);
            if (!windowed.ContainsKey(pid)) windowed[pid] = sb.ToString();
            return true;
        }, IntPtr.Zero);

        var ignore = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
            "explorer.exe", "TextInputHost.exe", "ApplicationFrameHost.exe", "SystemSettings.exe", "ShellExperienceHost.exe",
            "SearchHost.exe", "StartMenuExperienceHost.exe", "LockApp.exe", "audiodg.exe", "svchost.exe",
            "PickerHost.exe", "AudioHelper.exe", "msiexec.exe", "ctfmon.exe", "conhost.exe", "dwm.exe", "csrss.exe",
            "golive-audiocap.exe", "SystemSettingsBroker.exe", "RuntimeBroker.exe", "ShellHost.exe", "Widgets.exe" };

        // Agrupa por executável
        var groups = new Dictionary<string, Dictionary<string, object>>(StringComparer.OrdinalIgnoreCase);
        void Add(uint pid, string? title, bool hasAudio, bool playing)
        {
            if (!byPid.TryGetValue(pid, out var p) || ignore.Contains(p.Exe)) return;
            uint root = Root(pid);
            if (!groups.TryGetValue(p.Exe, out var g))
            {
                string path = ImagePath(root) ?? ImagePath(pid) ?? "";
                if (!nameCache.TryGetValue(path + "|" + p.Exe, out var name))
                {
                    name = Path.GetFileNameWithoutExtension(p.Exe);
                    try { var fi = FileVersionInfo.GetVersionInfo(path); if (!string.IsNullOrWhiteSpace(fi.FileDescription)) name = fi.FileDescription!.Trim(); } catch { }
                    nameCache[path + "|" + p.Exe] = name;
                }
                g = new Dictionary<string, object> {
                    ["exe"] = p.Exe, ["path"] = path, ["name"] = name, ["title"] = "",
                    ["pids"] = new SortedSet<uint>(), ["audio"] = false, ["playing"] = false,
                    ["self"] = selfTree.Contains(pid),
                };
                groups[p.Exe] = g;
            }
            ((SortedSet<uint>)g["pids"]).Add(root);
            if (!string.IsNullOrEmpty(title) && (string)g["title"] == "") g["title"] = title!;
            if (hasAudio) g["audio"] = true;
            if (playing) g["playing"] = true;
            if (selfTree.Contains(pid)) g["self"] = true;
        }
        foreach (var (pid, title) in windowed) Add(pid, title, audio.ContainsKey(pid), false);
        foreach (var (pid, playing) in audio) Add(pid, null, true, playing);

        var list = groups.Values
            .OrderByDescending(g => (bool)g["self"]).ThenByDescending(g => (bool)g["playing"]).ThenBy(g => (string)g["name"], StringComparer.CurrentCultureIgnoreCase)
            .Select(g => { g["pids"] = ((SortedSet<uint>)g["pids"]).ToArray(); return g; });
        return JsonSerializer.Serialize(list);
    }

    static List<Proc> Snapshot()
    {
        var list = new List<Proc>();
        IntPtr snap = CreateToolhelp32Snapshot(2 /*TH32CS_SNAPPROCESS*/, 0);
        var e = new PROCESSENTRY32W { dwSize = (uint)Marshal.SizeOf<PROCESSENTRY32W>() };
        if (Process32FirstW(snap, ref e))
            do list.Add(new Proc(e.th32ProcessID, e.th32ParentProcessID, e.szExeFile)); while (Process32NextW(snap, ref e));
        CloseHandle(snap);
        return list;
    }
    static string? ImagePath(uint pid)
    {
        IntPtr h = OpenProcess(0x1000 /*QUERY_LIMITED_INFORMATION*/, false, pid);
        if (h == IntPtr.Zero) return null;
        try { var sb = new StringBuilder(1024); int n = sb.Capacity; return QueryFullProcessImageNameW(h, 0, sb, ref n) ? sb.ToString() : null; }
        finally { CloseHandle(h); }
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct PROCESSENTRY32W
    {
        public uint dwSize, cntUsage, th32ProcessID; public IntPtr th32DefaultHeapID; public uint th32ModuleID, cntThreads, th32ParentProcessID;
        public int pcPriClassBase; public uint dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile;
    }
    delegate bool EnumWindowsProc(IntPtr h, IntPtr l);
    [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr snap, ref PROCESSENTRY32W e);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr snap, ref PROCESSENTRY32W e);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageNameW(IntPtr h, int flags, StringBuilder sb, ref int size);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc cb, IntPtr l);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int idx);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextLength(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
}

// =====================================================================
//  Captura por processo (WASAPI process loopback)
// =====================================================================
static class Capture
{
    const string VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK = "VAD\\Process_Loopback";
    const uint AUDCLNT_STREAMFLAGS_LOOPBACK = 0x00020000, AUDCLNT_STREAMFLAGS_EVENTCALLBACK = 0x00040000,
               AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM = 0x80000000, AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY = 0x08000000;
    const uint AUDCLNT_BUFFERFLAGS_SILENT = 0x2;

    public static int Run(uint pid, bool exclude)
    {
        // 1) Ativa um IAudioClient virtual que só "ouve" o processo alvo
        var p = new AUDIOCLIENT_ACTIVATION_PARAMS { ActivationType = 1, TargetProcessId = pid, ProcessLoopbackMode = exclude ? 1 : 0 };
        IntPtr pParams = Marshal.AllocHGlobal(Marshal.SizeOf<AUDIOCLIENT_ACTIVATION_PARAMS>());
        Marshal.StructureToPtr(p, pParams, false);
        var pv = new PROPVARIANT { vt = 65 /*VT_BLOB*/, cbSize = Marshal.SizeOf<AUDIOCLIENT_ACTIVATION_PARAMS>(), pBlobData = pParams };
        IntPtr pPv = Marshal.AllocHGlobal(Marshal.SizeOf<PROPVARIANT>());
        Marshal.StructureToPtr(pv, pPv, false);

        var handler = new Completion();
        ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, typeof(IAudioClient).GUID, pPv, handler, out var op);
        if (!handler.Done.WaitOne(5000)) throw new Exception("tempo esgotado ativando a captura");
        op.GetActivateResult(out int hr, out object obj);
        if (hr != 0) throw new Exception($"falha ao ativar captura (0x{hr:X8}) — Windows 10 2004+ é necessário");
        var client = (IAudioClient)obj;

        // 2) Formato fixo: float32 estéreo 48 kHz (o Windows converte o que for preciso)
        var fmt = new WAVEFORMATEX { wFormatTag = 3, nChannels = 2, nSamplesPerSec = 48000, wBitsPerSample = 32, nBlockAlign = 8, nAvgBytesPerSec = 48000 * 8, cbSize = 0 };
        IntPtr pFmt = Marshal.AllocHGlobal(Marshal.SizeOf<WAVEFORMATEX>());
        Marshal.StructureToPtr(fmt, pFmt, false);
        client.Initialize(0 /*SHARED*/,
            AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
            200_000 /*20 ms*/, 0, pFmt, IntPtr.Zero);

        var ev = new AutoResetEvent(false);
        client.SetEventHandle(ev.SafeWaitHandle.DangerousGetHandle());
        var iid = typeof(IAudioCaptureClient).GUID;
        client.GetService(ref iid, out object capObj);
        var cap = (IAudioCaptureClient)capObj;

        // 3) Sai quando o stdin fechar
        var stop = new ManualResetEvent(false);
        new Thread(() => { try { var s = Console.OpenStandardInput(); var b = new byte[64]; while (s.Read(b, 0, b.Length) > 0) { } } catch { } stop.Set(); }) { IsBackground = true }.Start();

        var stdout = Console.OpenStandardOutput();
        // Junta ~20 ms antes de escrever (o Windows entrega pacotes de 10 ms: metade das mensagens até a interface)
        // e não escreve silêncio: cada pedaço passa pelo processo principal e pela interface, e isso custava ~20% de
        // um núcleo com 4 apps abertos, a maioria calada.
        const int BATCH = 960 * 8;
        byte[] buf = new byte[48000 * 8];
        int pending = 0;
        void Flush() { if (pending > 0) { stdout.Write(buf, 0, pending); stdout.Flush(); pending = 0; } }
        client.Start();
        Console.Error.WriteLine($"capturando pid {pid} ({(exclude ? "exceto" : "somente")} árvore)");
        var handles = new WaitHandle[] { ev, stop };
        try
        {
            while (true)
            {
                int w = WaitHandle.WaitAny(handles, 200);
                if (w == 1) break;
                while (true)
                {
                    cap.GetNextPacketSize(out uint next);
                    if (next == 0) break;
                    cap.GetBuffer(out IntPtr data, out uint frames, out uint flags, out _, out _);
                    int bytes = (int)frames * 8;
                    bool silent = (flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0 || frames == 0;
                    if (!silent)
                    {
                        if (pending + bytes > buf.Length) { Flush(); if (bytes > buf.Length) buf = new byte[bytes]; }
                        Marshal.Copy(data, buf, pending, bytes);
                        silent = IsZero(buf, pending, bytes);   // muitos apps mandam zeros em vez de marcar silêncio
                        if (!silent) pending += bytes;
                    }
                    cap.ReleaseBuffer(frames);
                    if (silent || pending >= BATCH) Flush();   // no silêncio, entrega na hora o que sobrou do som
                }
            }
        }
        catch (IOException) { /* pai fechou o pipe */ }
        client.Stop();
        return 0;
    }

    static bool IsZero(byte[] b, int off, int len)
    {
        var v = MemoryMarshal.Cast<byte, ulong>(b.AsSpan(off, len));
        foreach (var x in v) if ((x & 0x7FFFFFFF7FFFFFFFUL) != 0) return false;   // dois floats por vez, -0.0 conta como zero
        return true;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct AUDIOCLIENT_ACTIVATION_PARAMS { public int ActivationType; public uint TargetProcessId; public int ProcessLoopbackMode; }

    [StructLayout(LayoutKind.Explicit)]
    struct PROPVARIANT { [FieldOffset(0)] public ushort vt; [FieldOffset(8)] public int cbSize; [FieldOffset(16)] public IntPtr pBlobData; }

    [StructLayout(LayoutKind.Sequential, Pack = 2)]
    struct WAVEFORMATEX { public ushort wFormatTag, nChannels; public uint nSamplesPerSec, nAvgBytesPerSec; public ushort nBlockAlign, wBitsPerSample, cbSize; }

    [DllImport("Mmdevapi.dll", ExactSpelling = true, PreserveSig = false)]
    static extern void ActivateAudioInterfaceAsync([MarshalAs(UnmanagedType.LPWStr)] string path, [MarshalAs(UnmanagedType.LPStruct)] Guid riid,
        IntPtr activationParams, IActivateAudioInterfaceCompletionHandler handler, out IActivateAudioInterfaceAsyncOperation op);

    [ComImport, Guid("41D949AB-9862-444A-80F6-C261334DA5EB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IActivateAudioInterfaceCompletionHandler { void ActivateCompleted(IActivateAudioInterfaceAsyncOperation op); }

    [ComImport, Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IActivateAudioInterfaceAsyncOperation { void GetActivateResult(out int hr, [MarshalAs(UnmanagedType.IUnknown)] out object iface); }

    [ComImport, Guid("94ea2b94-e9cc-49e0-c0ff-ee64ca8f5b90"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAgileObject { }

    [ComVisible(true)]
    class Completion : IActivateAudioInterfaceCompletionHandler, IAgileObject
    {
        public readonly ManualResetEvent Done = new(false);
        public void ActivateCompleted(IActivateAudioInterfaceAsyncOperation op) => Done.Set();
    }

    [ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioClient
    {
        void Initialize(int shareMode, uint streamFlags, long hnsBufferDuration, long hnsPeriodicity, IntPtr pFormat, IntPtr sessionGuid);
        void GetBufferSize(out uint frames);
        void GetStreamLatency(out long latency);
        void GetCurrentPadding(out uint padding);
        [PreserveSig] int IsFormatSupported(int shareMode, IntPtr pFormat, out IntPtr closest);
        void GetMixFormat(out IntPtr pFormat);
        void GetDevicePeriod(out long def, out long min);
        void Start();
        void Stop();
        void Reset();
        void SetEventHandle(IntPtr h);
        void GetService(ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object service);
    }

    [ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioCaptureClient
    {
        void GetBuffer(out IntPtr data, out uint frames, out uint flags, out ulong devPos, out ulong qpcPos);
        void ReleaseBuffer(uint frames);
        void GetNextPacketSize(out uint frames);
    }
}

// =====================================================================
//  Cursor escondido por jogos
// =====================================================================
static class CursorGuard
{
    [StructLayout(LayoutKind.Sequential)]
    struct CURSORINFO { public int cbSize; public int flags; public IntPtr hCursor; public int x; public int y; }
    [DllImport("user32.dll")] static extern bool GetCursorInfo(ref CURSORINFO pci);
    [DllImport("user32.dll")] static extern IntPtr CreateCursor(IntPtr hInst, int x, int y, int w, int h, byte[] andMask, byte[] xorMask);
    [DllImport("user32.dll")] static extern bool SetSystemCursor(IntPtr hcur, uint id);
    [DllImport("user32.dll")] static extern bool SystemParametersInfo(uint action, uint param, IntPtr pv, uint winIni);
    [DllImport("user32.dll")] static extern IntPtr LoadCursor(IntPtr hInst, IntPtr id);
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int left, top, right, bottom; }
    [StructLayout(LayoutKind.Sequential)] struct MONITORINFO { public int cbSize; public RECT rcMonitor, rcWork; public int dwFlags; }
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr hmon, ref MONITORINFO mi);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
    const uint OCR_NORMAL = 32512, SPI_SETCURSORS = 0x57, GA_ROOT = 2, MONITOR_DEFAULTTONEAREST = 2;

    // O que está sendo transmitido (mandado pelo app no stdin: "targets w:<hwnd> r:<x>,<y>,<w>,<h>").
    // Só esconde a seta quando a janela em primeiro plano é uma janela transmitida ou está num monitor
    // transmitido. Lista vazia = qualquer janela (o app não soube dizer).
    static volatile long[] winTargets = new long[0];
    static volatile int[][] rectTargets = new int[0][];
    static void SetTargets(string line)
    {
        var w = new List<long>(); var r = new List<int[]>();
        foreach (var t in line.Split(' ', StringSplitOptions.RemoveEmptyEntries).Skip(1))
        {
            if (t.StartsWith("w:") && long.TryParse(t.Substring(2), out var h)) w.Add(h);
            else if (t.StartsWith("r:")) { var p = t.Substring(2).Split(','); if (p.Length == 4 && p.All(x => int.TryParse(x, out _))) r.Add(p.Select(int.Parse).ToArray()); }
        }
        winTargets = w.ToArray(); rectTargets = r.ToArray();
        Console.Error.WriteLine($"alvos: {w.Count} janela(s), {r.Count} monitor(es)");
    }
    static bool ForegroundIsTarget()
    {
        var wt = winTargets; var rt = rectTargets;
        if (wt.Length == 0 && rt.Length == 0) return true;
        var fg = GetForegroundWindow();
        if (fg == IntPtr.Zero) return false;
        var root = GetAncestor(fg, GA_ROOT); if (root == IntPtr.Zero) root = fg;
        foreach (var h in wt) if ((long)root == h || (long)fg == h) return true;
        if (rt.Length == 0) return false;
        var mi = new MONITORINFO { cbSize = Marshal.SizeOf<MONITORINFO>() };
        if (!GetMonitorInfo(MonitorFromWindow(root, MONITOR_DEFAULTTONEAREST), ref mi)) return true;
        int cx = (mi.rcMonitor.left + mi.rcMonitor.right) / 2, cy = (mi.rcMonitor.top + mi.rcMonitor.bottom) / 2;
        foreach (var b in rt) if (cx >= b[0] && cx < b[0] + b[2] && cy >= b[1] && cy < b[1] + b[3]) return true;
        return false;
    }

    // Seta 32x32 toda transparente (máscara AND = 1, XOR = 0). O SetSystemCursor destrói o handle recebido.
    static bool Blank()
    {
        var and = new byte[128]; for (int i = 0; i < and.Length; i++) and[i] = 0xFF;
        var h = CreateCursor(IntPtr.Zero, 0, 0, 32, 32, and, new byte[128]);
        return h != IntPtr.Zero && SetSystemCursor(h, OCR_NORMAL);
    }
    // Recarrega o esquema de cursores do usuário (o do Painel de Controle)
    static void Restore() => SystemParametersInfo(SPI_SETCURSORS, 0, IntPtr.Zero, 0);

    static void Say(string s) { Console.Out.WriteLine(s); Console.Out.Flush(); }

    public static int Run(bool restoreOnly)
    {
        if (restoreOnly) { Restore(); return 0; }
        // pixels físicos nas coordenadas dos monitores (as mesmas que o app manda)
        try { SetProcessDpiAwarenessContext((IntPtr)(-4)); } catch { }
        var stop = new ManualResetEvent(false);
        new Thread(() =>
        {
            try { string? l; while ((l = Console.In.ReadLine()) != null) if (l.StartsWith("targets")) SetTargets(l); } catch { }
            stop.Set();
        }) { IsBackground = true }.Start();
        bool blanked = false;
        var hiddenSince = DateTime.MaxValue;
        try
        {
            while (!stop.WaitOne(50))
            {
                var ci = new CURSORINFO { cbSize = Marshal.SizeOf<CURSORINFO>() };
                if (!GetCursorInfo(ref ci)) continue;
                // flags 0 = escondido (ShowCursor(false)); hCursor nulo = SetCursor(NULL). Os dois deixam a seta no vídeo.
                bool hidden = ci.flags == 0 || ci.hCursor == IntPtr.Zero;
                // escondido por um jogo que não está no que é transmitido: não mexe na seta de ninguém
                if (hidden && !ForegroundIsTarget()) hidden = false;
                if (!hidden)
                {
                    hiddenSince = DateTime.MaxValue;
                    if (blanked)
                    {
                        Restore(); blanked = false;
                        Say(ci.hCursor == LoadCursor(IntPtr.Zero, (IntPtr)OCR_NORMAL) ? "shown-arrow" : "shown");
                    }
                    continue;
                }
                if (hiddenSince == DateTime.MaxValue) hiddenSince = DateTime.UtcNow;
                // espera um pouco: esconder por instantes (ex.: ao digitar) não vale uma recaptura
                if (!blanked && (DateTime.UtcNow - hiddenSince).TotalMilliseconds >= 700)
                {
                    if (Blank()) { blanked = true; Say("hidden"); }
                }
            }
        }
        finally { if (blanked) Restore(); }
        return 0;
    }
}
