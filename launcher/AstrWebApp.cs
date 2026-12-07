// Chrome Heart 原生桌面应用：WinForms 窗口 + WebView2 内嵌页面 + 内嵌静态 HTTP 服务
// 首选端口 8766（8765 被系统内某机制盯杀——任何监听 8765 的进程都会被无痕击杀，实测 8766 稳定；保持与浏览器版同源）
// 8766 被别的程序占着时自动顺延到 8767、8768…（HttpListener 的前缀必须写明确端口，不能填 0）。
using System;
using System.Collections.Generic;
using System.Drawing.Drawing2D;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

class AstrWebApp
{
    // 首选端口。被别的程序占着就顺延（8767、8768…），最多试 PORT_TRIES 个。
    // HttpListener 走 http.sys，前缀里必须写明确端口，不能填 0 让系统随机分，
    // 所以「自动挑端口」在这里等价于「按顺序试到能起为止」。
    static int PORT = 8766;
    const int PORT_TRIES = 8;
    static bool BoundOk = false;                    // 真的绑上了才置 true
    static Mutex SingleInstance;                    // 进程级单实例锁（Local\ 作用域，同一登录会话内有效）
    static string URL = "http://127.0.0.1:8766/";   // TryBind 成功后更新为实际可用的本机地址
    static string Root;
    static string Puzzle;   // 插件目录：exe 旁 puzzle\，安装与手动复制的插件都放这里
    static string Pedicel;  // 内置插件目录：exe 旁 Pedicel\，默认启用（/pedicel/* 静态服务）
    static string Aegean;   // 第三方插件根：exe 旁 Aegeansea\（含 Python 插件本体，默认启用）
    static string Daily;    // 数据存储目录：exe 旁 daily\，前端镜像落盘 + 备份源（/daily/*）
    static HttpListener listener;

    static void LogStep(string msg)
    {
        try
        {
            string fp = Path.Combine(Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location), "boot.log");
            var lines = File.Exists(fp) ? new List<string>(File.ReadAllLines(fp)) : new List<string>();
            if (lines.Count > 99) lines = lines.GetRange(lines.Count - 99, 99);
            lines.Add(DateTime.Now.ToString("HH:mm:ss.fff") + " " + msg);
            File.WriteAllLines(fp, lines.ToArray(), Utf8NoBom);
        }
        catch { }
    }

    [STAThread]
    static void Main()
    {
        LogStep("Main enter");
        AppDomain.CurrentDomain.UnhandledException += (s, e) => LogStep("UNHANDLED: " + e.ExceptionObject);
        System.Windows.Forms.Application.ThreadException += (s, e) => LogStep("THREAD-EXC: " + e.Exception);
        AppDomain.CurrentDomain.ProcessExit += (s, e) => LogStep("ProcessExit");
        Root = Path.GetFullPath(Path.Combine(
            Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location), "app"));
        Puzzle = Path.GetFullPath(Path.Combine(
            Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location), "puzzle"));
        Pedicel = Path.GetFullPath(Path.Combine(
            Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location), "Pedicel"));
        Aegean = Path.GetFullPath(Path.Combine(
            Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location), "Aegeansea"));
        Daily = Path.GetFullPath(Path.Combine(
            Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location), "daily"));
        try { Directory.CreateDirectory(Puzzle); } catch { }
        try { Directory.CreateDirectory(Pedicel); } catch { }
        try { Directory.CreateDirectory(Aegean); } catch { }
        try { Directory.CreateDirectory(Daily); } catch { }

        // 单实例：http.sys 允许多个进程注册同一 URL 前缀（Start 不会失败），
        // 光靠「端口绑不上」判断不出第二个实例，必须用互斥体。
        // 用 WaitOne(0) 而不是构造函数形式：上一个进程崩死留下的废弃锁会抛
        // AbandonedMutexException，那种情况等于「前一个已经没了」，我们照常接管。
        bool owned = false;
        try
        {
            SingleInstance = new Mutex(false, "Local\\ChromeHeart_Single");
            owned = SingleInstance.WaitOne(0, true);
        }
        catch (AbandonedMutexException) { owned = true; }
        catch { owned = true; }   // 互斥体本身出问题不该拦着程序启动
        if (!owned)
        {
            LogStep("已有实例在跑（互斥体），激活它");
            ActivateExisting();
            return;
        }

        // 单实例确认之后，端口被别的程序占着就顺延（8767、8768…）
        if (!TryBind())
        {
            LogStep("TryBind false -> ActivateExisting");
            ActivateExisting();
            return;
        }
        var t = new Thread(ServeLoop) { IsBackground = true };
        t.Start();
        LogStep("ServeLoop started, bound=" + string.Join(",", listener.Prefixes));
        // 绑定成功不代表能服务：http.sys 残留的通配符 URLACL 会让所有请求直接 503
        if (!SelfTest())
        {
            LogStep("SelfTest 503 -> 清理残留 URLACL 并重建监听");
            ClearWildcardAcl();
            if (RebindCore()) LogStep("Rebind -> " + SelfTest());
        }
        AppDomain.CurrentDomain.ProcessExit += (s, e) => KillPyHosts();

        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        LogStep("Application.Run");
        Application.Run(new MainForm());
        LogStep("Application.Run returned (form closed)");
    }

    static bool TryBind()
    {
        int first = PORT;
        for (int i = 0; i < PORT_TRIES; i++)
        {
            int p = first + i;
            if (TryBindOn(p))
            {
                URL = "http://127.0.0.1:" + PORT + "/";
                BoundOk = true;
                if (i > 0) LogStep("port " + first + " 被别的程序占着，改用 " + PORT);
                return true;
            }
            // 注意：这里不再检查「是否已有窗口」——单实例由上面的互斥体负责。
            // 曾经在这里调 FindWindow 判重，实测会误判（窗口正在销毁/WebView2 残留句柄），
            // 结果是端口被普通程序占着时不去顺延，反而直接退出。
            if (i < PORT_TRIES - 1) LogStep("port " + p + " 不可用，试 " + (p + 1));
        }
        return false;
    }

    // 在指定端口上按「远程通配 -> localhost+127.0.0.1 -> 仅 127.0.0.1」三级降级尝试
    static bool TryBindOn(int port)
    {
        PORT = port;   // 先落到字段上，SelfTest / 返回给前端的端口号都跟着走
        listener = new HttpListener();
        // 仅本机：同时挂 localhost 与 127.0.0.1 两个等价前缀（不同浏览器/WebView2 可能用任一主机名访问），
        // 任一 Start 失败就整个退回单前缀重试，避免半绑定状态。
        // 残留的 http://+:8766/ URLACL 会让 http.sys 把请求全部判为 503，先清掉。
        ClearWildcardAcl();
        try
        {
            listener.Prefixes.Add("http://localhost:" + PORT + "/");
            listener.Prefixes.Add("http://127.0.0.1:" + PORT + "/");
            ApplyTimeouts(listener);
            listener.Start();
            return true;
        }
        catch { try { listener.Close(); } catch { } listener = new HttpListener(); }
        listener.Prefixes.Add("http://127.0.0.1:" + PORT + "/");
        ApplyTimeouts(listener);
        try { listener.Start(); return true; }
        catch { try { listener.Close(); } catch { } listener = null; return false; }
    }

    [System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
    static extern IntPtr FindWindow(string lpClassName, string lpWindowName);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool SetForegroundWindow(IntPtr hWnd);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool IsIconic(IntPtr hWnd);

    // 已有实例在运行：恢复并置顶其主窗口。找到窗口返回 true
    static bool ActivateExistingWindow()
    {
        try
        {
            IntPtr h = FindWindow(null, "Chrome Heart");
            if (h != IntPtr.Zero)
            {
                if (IsIconic(h)) ShowWindow(h, 9);   // SW_RESTORE
                SetForegroundWindow(h);
                return true;
            }
        }
        catch { }
        return false;
    }

    // 绑不上时：先试激活已有窗口；确实一个端口都没起来才打开浏览器（地址只有绑成功才可信）
    static void ActivateExisting()
    {
        if (ActivateExistingWindow()) return;
        if (!BoundOk) { LogStep("所有尝试的端口都不可用，不打开浏览器"); return; }
        try { Process.Start(new ProcessStartInfo(URL) { UseShellExecute = true }); }
        catch { }
    }

    static void ServeLoop()
    {
        while (true)
        {
            HttpListener l = listener;
            if (l == null) return;
            if (!l.IsListening)
            {
                LogStep("ServeLoop: listener 未监听，尝试重建");
                if (!RebindCore()) return;
                continue;
            }
            HttpListenerContext ctx;
            try { ctx = l.GetContext(); }
            catch (Exception ex)
            {
                // 旧逻辑在这里直接 break：端口仍被占着但没人取请求，之后所有访问都是 503
                LogStep("GetContext 异常: " + ex.Message);
                if (l != listener) continue;
                if (!RebindCore()) { Thread.Sleep(1000); continue; }
                continue;
            }
            // 并发处理：单线程同步 Handle 会让一条慢客户端（手机弱网写大响应）卡死整个服务，
            // 所有客户端包括本机页面一起超时。改丢线程池，慢连接只占它自己的线程。
            HttpListenerContext captured = ctx;
            if (!ThreadPool.QueueUserWorkItem(_ =>
            {
                try { Handle(captured); }
                catch { try { captured.Response.Abort(); } catch { } }
            }))
            {
                try { ctx.Response.Abort(); } catch { }
            }
        }
    }

    /* 慢客户端兜底：空闲连接 30s 即踢（手机弱网断连只剩半开 socket 时不会永久占线程/连接）。
       正常轮询间隔 1s，远小于此值，不受影响。必须在 Start() 前设置。 */
    static void ApplyTimeouts(HttpListener l)
    {
        try { l.TimeoutManager.IdleConnection = TimeSpan.FromSeconds(30); } catch { }
        try { l.TimeoutManager.HeaderWait = TimeSpan.FromSeconds(15); } catch { }
    }

    // 重建监听：关闭旧 listener 后重新绑定本机前缀（不改 URL，不影响已打开页面）
    static bool RebindCore()
    {
        try { listener.Close(); } catch { }
        ClearWildcardAcl();
        var l = new HttpListener();
        l.Prefixes.Add("http://localhost:" + PORT + "/");
        l.Prefixes.Add("http://127.0.0.1:" + PORT + "/");
        ApplyTimeouts(l);
        try
        {
            l.Start();
            listener = l;
            return true;
        }
        catch (Exception ex)
        {
            LogStep("Rebind fail: " + ex.Message);
            try { l.Close(); } catch { }
            return false;
        }
    }

    // http.sys 通配符授权（远程访问用）。远程关闭后它会残留，导致所有请求 503，启动时清掉
    static void ClearWildcardAcl()
    {
        try
        {
            var psi = new ProcessStartInfo("netsh", "http delete urlacl url=http://+:" + PORT + "/")
            {
                CreateNoWindow = true,
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };
            using (var p = Process.Start(psi))
            {
                try { p.WaitForExit(3000); } catch { }
            }
        }
        catch { }
    }

    // 自检：真正发一个本机请求，确认不是 http.sys 层 503
    static bool SelfTest()
    {
        try
        {
            var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + PORT + "/");
            req.Proxy = null;
            req.Timeout = 4000;
            req.ReadWriteTimeout = 4000;
            using (var resp = (HttpWebResponse)req.GetResponse())
                return (int)resp.StatusCode == 200;
        }
        catch (WebException we)
        {
            var r = we.Response as HttpWebResponse;
            LogStep("SelfTest: " + (r != null ? ((int)r.StatusCode).ToString() : we.Message));
            return false;
        }
        catch (Exception ex)
        {
            LogStep("SelfTest: " + ex.Message);
            return false;
        }
    }

    static void Handle(HttpListenerContext ctx)
    {
        var res = ctx.Response;
        string path = Uri.UnescapeDataString(ctx.Request.Url.AbsolutePath);
        if (path.StartsWith("/puzzle/", StringComparison.OrdinalIgnoreCase))
        {
            HandlePuzzle(ctx, path.Substring(8));
            return;
        }
        if (path.StartsWith("/local/", StringComparison.OrdinalIgnoreCase))
        {
            HandleLocal(ctx, path.Substring(7));
            return;
        }
        if (path.StartsWith("/mcp/", StringComparison.OrdinalIgnoreCase))
        {
            HandleMcp(ctx, path.Substring(5));
            return;
        }
        if (path.StartsWith("/wind/", StringComparison.OrdinalIgnoreCase))
        {
            HandleWind(ctx, path.Substring(6));
            return;
        }
        if (path.StartsWith("/py/", StringComparison.OrdinalIgnoreCase))
        {
            HandlePy(ctx, path.Substring(4));
            return;
        }
        if (path.StartsWith("/synapse/", StringComparison.OrdinalIgnoreCase))
        {
            HandleSynapse(ctx, path.Substring(9));
            return;
        }
        if (path.StartsWith("/pedicel/", StringComparison.OrdinalIgnoreCase))
        {
            HandlePedicel(ctx, path.Substring(9));
            return;
        }
        if (path.StartsWith("/daily/", StringComparison.OrdinalIgnoreCase))
        {
            HandleDaily(ctx, path.Substring(7));
            return;
        }
        if (path.StartsWith("/api/dev/", StringComparison.OrdinalIgnoreCase))
        {
            HandleDev(ctx, path.Substring(9));
            return;
        }
        if (path == "/" || path == "") path = "/index.html";
        string rel = path.Substring(1).Replace('/', Path.DirectorySeparatorChar);
        string full = Path.GetFullPath(Path.Combine(Root, rel));
        if (!full.StartsWith(Root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) || !File.Exists(full))
        {
            res.StatusCode = 404;
            res.Close();
            return;
        }
        res.ContentType = Mime(full);
        res.Headers.Add("Cache-Control", "no-cache");
        byte[] data = File.ReadAllBytes(full);
        res.ContentLength64 = data.Length;
        res.OutputStream.Write(data, 0, data.Length);
        res.Close();
    }

    /* ---- 插件目录 puzzle：扫描 / URL 安装 / 删除 / 静态服务 ---- */
    static void HandlePuzzle(HttpListenerContext ctx, string rest)
    {
        var res = ctx.Response;
        res.Headers.Add("Cache-Control", "no-cache");
        string method = ctx.Request.HttpMethod;
        if (rest == "api/list" && method == "GET")
        {
            WriteJson(res, ScanPuzzle());
            return;
        }
        if ((rest == "api/install" || rest == "api/remove") && method == "POST")
        {
            string body;
            using (var rd = new StreamReader(ctx.Request.InputStream, Encoding.UTF8)) body = rd.ReadToEnd();
            var kv = ParseFlatJson(body);
            string val;
            string json;
            try
            {
                if (rest == "api/install") { kv.TryGetValue("url", out val); json = InstallFromUrl(val ?? ""); }
                else { kv.TryGetValue("id", out val); json = RemovePlugin(val ?? ""); }
            }
            catch (Exception e) { json = "{\"ok\":false,\"error\":\"" + JsonEsc(e.Message) + "\"}"; }
            WriteJson(res, json);
            return;
        }
        /* 拖拽安装：请求体就是插件 JS 原文，文件名从 ?name= 取。
         * 这样前端不用另外开一个端口（以前那个 8086 旁路服务已经不需要了）。
         *   POST /puzzle/api/inspect?name=x.js   只看不写      -> {ok,id,name,version,exists,file}
         *   POST /puzzle/api/upload?name=x.js    落盘（同名先备份）-> {ok,id,name,version,file,backup}
         *   POST /puzzle/api/uninstall?id=x      挪到桌面卸载区 -> {ok,id,moved} */
        if ((rest == "api/inspect" || rest == "api/upload" || rest == "api/uninstall") && method == "POST")
        {
            string src;
            using (var rd = new StreamReader(ctx.Request.InputStream, Encoding.UTF8)) src = rd.ReadToEnd();
            string json;
            try
            {
                if (rest == "api/uninstall")
                {
                    string pid = ctx.Request.QueryString["id"];
                    if (string.IsNullOrEmpty(pid))
                    {
                        var kv = ParseFlatJson(src);
                        string v; if (kv.TryGetValue("id", out v)) pid = v;
                    }
                    json = UninstallPlugin(pid ?? "");
                }
                else
                {
                    string fname = ctx.Request.QueryString["name"];
                    json = rest == "api/inspect" ? InspectPluginSrc(src, fname ?? "") : UploadPluginSrc(src, fname ?? "");
                }
            }
            catch (Exception e) { json = "{\"ok\":false,\"error\":\"" + JsonEsc(e.Message) + "\"}"; }
            WriteJson(res, json);
            return;
        }
        /* 文件夹插件：一个接口搞定。请求体是文件原始字节，路径走 query（二进制不塞 JSON）。
         *   POST /puzzle/api/uploadfile?dir=<id>&path=a/b[&fresh=1]
         * fresh=1 表示这是这轮的第一个文件：先把同名旧目录挪到桌面卸载区，再写。
         */
        if (rest == "api/uploadfile" && method == "POST")
        {
            string json;
            try
            {
                string dir = ctx.Request.QueryString["dir"] ?? "";
                string relp = ctx.Request.QueryString["path"] ?? "";
                bool fresh = (ctx.Request.QueryString["fresh"] ?? "") == "1";
                byte[] buf;
                using (var ms = new MemoryStream())
                {
                    byte[] chunk = new byte[65536];
                    int n;
                    while ((n = ctx.Request.InputStream.Read(chunk, 0, chunk.Length)) > 0) ms.Write(chunk, 0, n);
                    buf = ms.ToArray();
                }
                json = WritePluginFile(dir, relp, buf, fresh);
            }
            catch (Exception e) { json = "{\"ok\":false,\"error\":\"" + JsonEsc(e.Message) + "\"}"; }
            WriteJson(res, json);
            return;
        }
        // 插件脚本与资源文件
        string rel = rest.Replace('/', Path.DirectorySeparatorChar);
        string full = Path.GetFullPath(Path.Combine(Puzzle, rel));
        if (!full.StartsWith(Puzzle + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) || !File.Exists(full))
        {
            res.StatusCode = 404;
            res.Close();
            return;
        }
        res.ContentType = Mime(full);
        byte[] data = File.ReadAllBytes(full);
        res.ContentLength64 = data.Length;
        res.OutputStream.Write(data, 0, data.Length);
        res.Close();
    }

    static void WriteJson(HttpListenerResponse res, string json)
    {
        byte[] b = Encoding.UTF8.GetBytes(json);
        res.ContentType = "application/json; charset=utf-8";
        res.OutputStream.Write(b, 0, b.Length);
        res.Close();
    }

    /* ---- 内置插件目录 Pedicel：静态服务（脚本与资源文件） ---- */
    static void HandlePedicel(HttpListenerContext ctx, string rest)
    {
        var res = ctx.Response;
        res.Headers.Add("Cache-Control", "no-cache");
        string rel = rest.Replace('/', Path.DirectorySeparatorChar);
        string full = Path.GetFullPath(Path.Combine(Pedicel, rel));
        if (!full.StartsWith(Pedicel + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) || !File.Exists(full))
        {
            res.StatusCode = 404;
            res.Close();
            return;
        }
        res.ContentType = Mime(full);
        byte[] data = File.ReadAllBytes(full);
        res.ContentLength64 = data.Length;
        res.OutputStream.Write(data, 0, data.Length);
        res.Close();
    }

    /* ================= daily：数据存储目录（前端镜像落盘 + 备份源） =================
     * 仅监听 127.0.0.1。键名清洗为 [A-Za-z0-9._-]，落盘为 daily\<k>.json（原子写）。
     * GET  /daily/keys              → 已存键名列表
     * GET  /daily/read?k=           → 原文
     * POST /daily/write?k=  body    → 覆盖写
     * POST /daily/del?k=            → 删除
     * GET  /daily/export            → 打包 {files:{k:base64}}
     * POST /daily/import  body      → 解包写回
     * POST /daily/backup  {destB64} → 镜像到第二盘（latest + 时间戳快照），记 backup-info
     * GET  /daily/backupstatus      → 最近备份信息 */
    static readonly Regex DailyKeyRx = new Regex("[^A-Za-z0-9._-]", RegexOptions.Compiled);
    static readonly UTF8Encoding Utf8NoBom = new UTF8Encoding(false);
    static string SafeKey(string k)
    {
        if (string.IsNullOrEmpty(k)) return "";
        k = DailyKeyRx.Replace(k, "");
        if (k.StartsWith(".")) k = k.TrimStart('.');
        return k.Length > 64 ? k.Substring(0, 64) : k;
    }

    static void HandleDaily(HttpListenerContext ctx, string rest)
    {
        var res = ctx.Response;
        res.Headers.Add("Cache-Control", "no-cache");
        string method = ctx.Request.HttpMethod;
        try
        {
            if (rest == "keys" && method == "GET")
            {
                var sb = new StringBuilder("[");
                bool first = true;
                foreach (string f in Directory.GetFiles(Daily, "*.json"))
                {
                    string nm = Path.GetFileNameWithoutExtension(f);
                    if (nm == "backup-info") continue;
                    if (!first) sb.Append(',');
                    first = false;
                    sb.Append("\"" + JsonEsc(nm) + "\"");
                }
                sb.Append(']');
                WriteJson(res, sb.ToString());
                return;
            }
            if (rest == "read" && method == "GET")
            {
                string k = SafeKey(ctx.Request.QueryString["k"]);
                string fp = Path.Combine(Daily, k + ".json");
                if (k.Length == 0 || !File.Exists(fp)) { WriteJson(res, "{\"ok\":true,\"exists\":false,\"data\":\"\"}"); return; }
                byte[] b = File.ReadAllBytes(fp);
                WriteJson(res, "{\"ok\":true,\"exists\":true,\"dataB64\":\"" + B64E(Encoding.UTF8.GetString(b).TrimStart('\uFEFF')) + "\"}");
                return;
            }
            if (rest == "write" && method == "POST")
            {
                string k = SafeKey(ctx.Request.QueryString["k"]);
                if (k.Length == 0) { WriteJson(res, "{\"ok\":false,\"error\":\"非法键名\"}"); return; }
                string body;
                using (var rd = new StreamReader(ctx.Request.InputStream, Encoding.UTF8)) body = rd.ReadToEnd();
                string fp = Path.Combine(Daily, k + ".json");
                string tmp = fp + ".tmp";
                File.WriteAllText(tmp, body, Utf8NoBom);
                if (File.Exists(fp)) File.Delete(fp);
                File.Move(tmp, fp);
                WriteJson(res, "{\"ok\":true,\"bytes\":" + Encoding.UTF8.GetByteCount(body) + "}");
                return;
            }
            if (rest == "del" && method == "POST")
            {
                string k = SafeKey(ctx.Request.QueryString["k"]);
                string fp = Path.Combine(Daily, k + ".json");
                if (k.Length > 0 && File.Exists(fp)) File.Delete(fp);
                WriteJson(res, "{\"ok\":true}");
                return;
            }
            if (rest == "export" && method == "GET")
            {
                var sb = new StringBuilder("{\"ok\":true,\"savedAt\":" + DateTime.Now.Ticks + ",\"files\":{");
                bool first = true;
                foreach (string f in Directory.GetFiles(Daily, "*.json"))
                {
                    string nm = Path.GetFileNameWithoutExtension(f);
                    if (nm == "backup-info") continue;
                    if (!first) sb.Append(',');
                    first = false;
                    sb.Append("\"" + JsonEsc(nm) + "\":\"");
                    sb.Append(B64E(File.ReadAllText(f).TrimStart('\uFEFF')));
                    sb.Append('"');
                }
                sb.Append("}}");
                WriteJson(res, sb.ToString());
                return;
            }
            if (rest == "import" && method == "POST")
            {
                string body;
                using (var rd = new StreamReader(ctx.Request.InputStream, Encoding.UTF8)) body = rd.ReadToEnd();
                int n = 0;
                foreach (Match m in Regex.Matches(body, "\"([A-Za-z0-9._-]+)\"\\s*:\\s*\"([^\"]*)\""))
                {
                    string k = SafeKey(m.Groups[1].Value);
                    if (k.Length == 0 || k == "savedAt") continue;
                    string txt = B64D(m.Groups[2].Value);
                    if (txt.Length == 0) continue;
                    File.WriteAllText(Path.Combine(Daily, k + ".json"), txt.TrimStart('\uFEFF'), Utf8NoBom);
                    n++;
                }
                Audit("daily", "import " + n + " files");
                WriteJson(res, "{\"ok\":true,\"files\":" + n + "}");
                return;
            }
            if (rest == "backup" && method == "POST")
            {
                string body;
                using (var rd = new StreamReader(ctx.Request.InputStream, Encoding.UTF8)) body = rd.ReadToEnd();
                var kv = ParseFlatJson(body);
                string dest = B64D(Kv(kv, "destB64"));
                if (dest.Length == 0 || !Path.IsPathRooted(dest))
                { WriteJson(res, "{\"ok\":false,\"error\":\"备份目标需为绝对路径\"}"); return; }
                string ts = DateTime.Now.ToString("yyyyMMdd-HHmmss");
                string latest = Path.Combine(dest, "ChromeHeart", "daily");
                string snap = Path.Combine(dest, "ChromeHeart", "daily-history", ts);
                try { Directory.CreateDirectory(latest); } catch (Exception e) { WriteJson(res, "{\"ok\":false,\"error\":\"无法创建目录：" + JsonEsc(e.Message) + "\"}"); return; }
                try { Directory.CreateDirectory(snap); } catch { }
                int n = 0;
                foreach (string f in Directory.GetFiles(Daily, "*.json"))
                {
                    string nm = Path.GetFileName(f);
                    try { File.Copy(f, Path.Combine(latest, nm), true); } catch { }
                    try { File.Copy(f, Path.Combine(snap, nm), true); } catch { }
                    n++;
                }
                /* 历史快照保留策略：keepB64 传入份数（默认 10，1..999），超出删最旧。
                   快照目录名 yyyyMMdd-HHmmss，名称序即时间序，排最前的即最旧 */
                int keep = ParseInt(B64D(Kv(kv, "keepB64")), 10);
                if (keep < 1) keep = 1;
                if (keep > 999) keep = 999;
                int pruned = 0;
                try
                {
                    string[] snaps = Directory.GetDirectories(Path.Combine(dest, "ChromeHeart", "daily-history"));
                    Array.Sort(snaps, StringComparer.Ordinal);
                    for (int si = 0; si < snaps.Length - keep; si++)
                    {
                        try { Directory.Delete(snaps[si], true); pruned++; } catch { }
                    }
                }
                catch { }
                string info = "{\"dest\":\"" + JsonEsc(dest) + "\",\"lastAt\":\"" + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "\",\"files\":" + n + "}";
                File.WriteAllText(Path.Combine(Daily, "backup-info.json"), info, Utf8NoBom);
                Audit("daily", "backup → " + dest + " (" + n + " files, keep " + keep + ", pruned " + pruned + ")");
                WriteJson(res, "{\"ok\":true,\"files\":" + n + ",\"dest\":\"" + JsonEsc(dest) + "\"}");
                return;
            }
            if (rest == "backupstatus" && method == "GET")
            {
                string fp = Path.Combine(Daily, "backup-info.json");
                if (File.Exists(fp)) { WriteJson(res, "{\"ok\":true,\"info\":" + File.ReadAllText(fp) + "}"); return; }
                WriteJson(res, "{\"ok\":true,\"info\":null}");
                return;
            }
            res.StatusCode = 404; res.Close();
        }
        catch (Exception ex)
        {
            WriteJson(res, "{\"ok\":false,\"error\":\"" + JsonEsc(ex.Message) + "\"}");
        }
    }

    static string ScanPuzzle()
    {
        var sb = new StringBuilder("[");
        bool first = true;
        var ids = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        // Register unified folder manifests first, so legacy formats never shadow them.
        foreach (string root in new[] { Puzzle, Pedicel, Aegean })
        {
            bool isBuiltin = root != Puzzle;
            foreach (string dir in Directory.GetDirectories(root))
            {
                if (root == Pedicel && string.Equals(Path.GetFileName(dir), "synapse-profile", StringComparison.OrdinalIgnoreCase)) continue;
                string manifest = Path.Combine(dir, "plugin.json");
                if (!File.Exists(manifest)) continue;
                var kv = ParseFlatJson(File.ReadAllText(manifest));
                string id = Kv(kv, "id"), display = Kv(kv, "name"), type = Kv(kv, "type"), entry = Kv(kv, "entry");
                if (id.Length == 0 || display.Length == 0 || entry.Length == 0 || ids.Contains(id)) continue;
                string full = Path.GetFullPath(Path.Combine(dir, entry.Replace('/', Path.DirectorySeparatorChar)));
                string dirFull = Path.GetFullPath(dir);
                if (!full.StartsWith(dirFull + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) || !File.Exists(full)) continue;
                string dirname = Path.GetFileName(dir.TrimEnd(Path.DirectorySeparatorChar));
                if (type == "js")
                {
                    string urlRoot = isBuiltin ? "/Pedicel/" : "/puzzle/";
                    ids.Add(id);
                    if (!first) sb.Append(',');
                    first = false;
                    sb.Append("{\"id\":\"" + JsonEsc(id) + "\",\"name\":\"" + JsonEsc(display) + "\",\"desc\":\"" + JsonEsc(Kv(kv, "desc"))
                        + "\",\"version\":\"" + JsonEsc(Kv(kv, "version")) + "\",\"kind\":\"dir\",\"entry\":\"" + JsonEsc(urlRoot + dirname + "/" + entry.Replace('\\', '/'))
                        + "\",\"mtime\":" + File.GetLastWriteTimeUtc(full).Ticks + (isBuiltin ? ",\"builtin\":true}" : "}"));
                }
                else if (type == "python" && entry == "main.py" && File.Exists(Path.Combine(dir, "metadata.yaml")))
                {
                    ids.Add(id);
                    if (!first) sb.Append(',');
                    first = false;
                    sb.Append("{\"id\":\"" + JsonEsc(id) + "\",\"name\":\"" + JsonEsc(display) + "\",\"desc\":\"" + JsonEsc(Kv(kv, "desc"))
                        + "\",\"version\":\"" + JsonEsc(Kv(kv, "version")) + "\",\"kind\":\"astrbot\",\"entry\":\"\"" + (isBuiltin ? ",\"builtin\":true}" : "}"));
                }
            }
        }
        // Legacy Puzzle folders still support plugin.json with the old "main" field.
        foreach (string dir in Directory.GetDirectories(Puzzle))
        {
            string manifest = Path.Combine(dir, "plugin.json");
            if (!File.Exists(manifest)) continue;
            var kv = ParseFlatJson(File.ReadAllText(manifest));
            if (Kv(kv, "type").Length > 0) continue;
            string dirname = Path.GetFileName(dir.TrimEnd(Path.DirectorySeparatorChar));
            string id = Kv(kv, "id"); if (id.Length == 0) id = dirname;
            string name = Kv(kv, "name"); if (name.Length == 0) name = dirname;
            string main = Kv(kv, "main"); if (main.Length == 0) main = "main.js";
            string entryFile = Path.Combine(dir, main.Replace('/', Path.DirectorySeparatorChar));
            if (!File.Exists(entryFile) || !ids.Add(id)) continue;
            if (!first) sb.Append(',');
            first = false;
            sb.Append("{\"id\":\"" + JsonEsc(id) + "\",\"name\":\"" + JsonEsc(name) + "\",\"desc\":\"" + JsonEsc(Kv(kv, "desc"))
                + "\",\"version\":\"" + JsonEsc(Kv(kv, "version")) + "\",\"kind\":\"dir\",\"entry\":\"/puzzle/"
                + JsonEsc(dirname + "/" + main) + "\",\"mtime\":" + File.GetLastWriteTimeUtc(entryFile).Ticks + "}");
        }
        // Synapse lives inside an Edge profile; inspect only its explicitly designated script.
        string synapse = Path.Combine(Pedicel, "synapse-profile", "synapse.js");
        if (File.Exists(synapse) && ids.Add("synapse"))
        {
            if (!first) sb.Append(',');
            first = false;
            sb.Append("{\"id\":\"synapse\",\"name\":\"synapse\",\"desc\":\"内置插件\",\"version\":\"\",\"kind\":\"file\",\"builtin\":true,\"entry\":\"/Pedicel/synapse-profile/synapse.js\",\"mtime\":" + File.GetLastWriteTimeUtc(synapse).Ticks + "}");
        }
        // 单文件插件：puzzle 根目录下的 *.js
        foreach (string f in Directory.GetFiles(Puzzle, "*.js"))
        {
            string fn = Path.GetFileName(f);
            string id = fn.Substring(0, fn.Length - 3);
            if (!ids.Add(id)) continue;
            if (!first) sb.Append(',');
            first = false;
            sb.Append("{\"id\":\"" + JsonEsc(id) + "\",\"name\":\"" + JsonEsc(id) + "\",\"desc\":\"\",\"version\":\"\",\"kind\":\"file\",\"entry\":\"/puzzle/"
                + JsonEsc(fn) + "\",\"mtime\":" + File.GetLastWriteTimeUtc(f).Ticks + "}");
        }
        // 内置插件：Pedicel 目录下的 *.js（默认启用，可手动停用）
        try
        {
            foreach (string f in Directory.GetFiles(Pedicel, "*.js"))
            {
                string fn = Path.GetFileName(f);
                string id = fn.Substring(0, fn.Length - 3);
                if (!ids.Add(id)) continue;
                if (!first) sb.Append(',');
                first = false;
                sb.Append("{\"id\":\"" + JsonEsc(id) + "\",\"name\":\"" + JsonEsc(id) + "\",\"desc\":\"内置插件\",\"version\":\"\",\"kind\":\"file\",\"builtin\":true,\"entry\":\"/Pedicel/"
                    + JsonEsc(fn) + "\",\"mtime\":" + File.GetLastWriteTimeUtc(f).Ticks + "}");
            }
        }
        catch { }
        // AstrBot Python 插件：目录内含 metadata.yaml（pyhost 宿主拉起，前端按需启停）
        // puzzle = 下载插件；Pedicel = 内置插件（builtin:true，默认启用）
        foreach (string root in new[] { Puzzle, Pedicel, Aegean })
        {
            bool isBuiltin = root != Puzzle;
            foreach (string dir in Directory.GetDirectories(root))
            {
                if (root == Pedicel && string.Equals(Path.GetFileName(dir), "synapse-profile", StringComparison.OrdinalIgnoreCase)) continue;
                string mf2 = Path.Combine(dir, "metadata.yaml");
                if (!File.Exists(mf2)) continue;
                string unified = Path.Combine(dir, "plugin.json");
                if (File.Exists(unified))
                {
                    var manifestData = ParseFlatJson(File.ReadAllText(unified));
                    if (Kv(manifestData, "type") == "python" && Kv(manifestData, "id").Length > 0 && Kv(manifestData, "name").Length > 0
                        && Kv(manifestData, "entry") == "main.py" && File.Exists(Path.Combine(dir, "main.py"))) continue;
                }
                string dirname = Path.GetFileName(dir.TrimEnd(Path.DirectorySeparatorChar));
                string name = dirname, disp = "", desc = "", version = "";
                try
                {
                    foreach (string line in File.ReadAllLines(mf2))
                    {
                        if (line.Length == 0 || line[0] == ' ' || line[0] == '\t' || line[0] == '#') continue;
                        int ci = line.IndexOf(':');
                        if (ci <= 0) continue;
                        string k = line.Substring(0, ci).Trim();
                        string v = line.Substring(ci + 1).Trim().Trim('"').Trim('\'');
                        if (k == "name" && v.Length > 0) name = v;
                        else if (k == "display_name" && v.Length > 0) disp = v;
                        else if (k == "desc") desc = v;
                        else if (k == "version") version = v;
                    }
                }
                catch { }
                if (disp.Length == 0) disp = name;
                if (ids.Contains(name)) continue;
                ids.Add(name);
                if (!first) sb.Append(',');
                first = false;
                sb.Append("{\"id\":\"" + JsonEsc(name) + "\",\"name\":\"" + JsonEsc(disp) + "\",\"desc\":\"" + JsonEsc(desc)
                    + "\",\"version\":\"" + JsonEsc(version) + "\",\"kind\":\"astrbot\",\"entry\":\"\"" + (isBuiltin ? ",\"builtin\":true" : "") + "}");
            }
        }
        sb.Append(']');
        return sb.ToString();
    }

    static string InstallFromUrl(string url)
    {
        if (string.IsNullOrEmpty(url)) return "{\"ok\":false,\"error\":\"缺少 url\"}";
        if (!url.StartsWith("http://", StringComparison.OrdinalIgnoreCase) && !url.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            return "{\"ok\":false,\"error\":\"仅支持 http(s) 地址\"}";
        string name;
        try { name = Path.GetFileName(new Uri(url).LocalPath); }
        catch { return "{\"ok\":false,\"error\":\"地址无法解析\"}"; }
        if (!name.EndsWith(".js", StringComparison.OrdinalIgnoreCase))
            return "{\"ok\":false,\"error\":\"仅支持 .js 插件文件\"}";
        if (name.Contains("..")) name = name.Replace("..", "_");
        using (var wc = new WebClient())
        {
            byte[] data = wc.DownloadData(url);
            File.WriteAllBytes(Path.Combine(Puzzle, name), data);
        }
        // 注册表：记住插件名称与下载地址（追加到 daily\plugins-registry.jsonl）
        try
        {
            string id = name.Substring(0, name.Length - 3);
            string line = "{\"id\":\"" + JsonEsc(id) + "\",\"name\":\"" + JsonEsc(name) + "\",\"url\":\"" + JsonEsc(url)
                + "\",\"at\":\"" + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "\"}\n";
            File.AppendAllText(Path.Combine(Daily, "plugins-registry.jsonl"), line, Encoding.UTF8);
        }
        catch { }
        return "{\"ok\":true,\"id\":\"" + JsonEsc(name.Substring(0, name.Length - 3)) + "\"}";
    }

    /* ===== 拖拽安装 / 卸载：直接吃文件原文，和页面同源同端口 =====
     * 之前为了这事多起了一个 8086 的 Python 旁路服务，等于凭空多一套端口要管。
     * 其实 exe 自己的 HttpListener 就在 8766，页面本来就从这儿加载，加三个接口就够。 */
    static string RegField(string src, string key)
    {
        if (string.IsNullOrEmpty(src)) return "";
        int at = src.IndexOf("CH.register", StringComparison.Ordinal);
        string scope = at >= 0 ? src.Substring(at) : src;
        var rx = new Regex("\\b" + key + "\\s*:\\s*['\"]([^'\"\\r\\n]{0,160})['\"]");
        var m = rx.Match(scope);
        return m.Success ? m.Groups[1].Value.Trim() : "";
    }

    /* id 只允许字母数字下划线连字符；插件里写成变量（id: ID）时退回文件名 */
    static string PluginIdOf(string src, string fname)
    {
        string id = RegField(src, "id");
        if (id.Length == 0 || !Regex.IsMatch(id, "^[A-Za-z0-9_\\-]{1,64}$"))
        {
            id = (fname ?? "").Replace("\\", "/");
            int s = id.LastIndexOf('/');
            if (s >= 0) id = id.Substring(s + 1);
            if (id.EndsWith(".js", StringComparison.OrdinalIgnoreCase)) id = id.Substring(0, id.Length - 3);
            if (!Regex.IsMatch(id, "^[A-Za-z0-9_\\-]{1,64}$")) id = "";
        }
        return id;
    }

    static string InspectPluginSrc(string src, string fname)
    {
        if (string.IsNullOrEmpty(src) || src.Trim().Length == 0)
            return "{\"ok\":false,\"error\":\"文件是空的\"}";
        if (src.IndexOf("CH.register", StringComparison.Ordinal) < 0
            && src.IndexOf(".register(", StringComparison.Ordinal) < 0)
            return "{\"ok\":false,\"error\":\"里面没有 CH.register，不是 ChromeHeart 插件\"}";
        string id = PluginIdOf(src, fname);
        if (id.Length == 0) return "{\"ok\":false,\"error\":\"取不到插件 id\"}";
        string name = RegField(src, "name"); if (name.Length == 0) name = id;
        string version = RegField(src, "version");
        string f = Path.Combine(Puzzle, id + ".js");
        string oldVer = "";
        if (File.Exists(f))
        {
            try { oldVer = RegField(File.ReadAllText(f, Encoding.UTF8), "version"); } catch { }
        }
        return "{\"ok\":true,\"id\":\"" + JsonEsc(id) + "\",\"name\":\"" + JsonEsc(name)
            + "\",\"version\":\"" + JsonEsc(version) + "\",\"exists\":" + (File.Exists(f) ? "true" : "false")
            + ",\"old_version\":\"" + JsonEsc(oldVer) + "\",\"file\":\"" + JsonEsc(f) + "\"}";
    }

    static string UploadPluginSrc(string src, string fname)
    {
        string ins = InspectPluginSrc(src, fname);
        if (ins.IndexOf("\"ok\":true") < 0) return ins;
        string id = PluginIdOf(src, fname);
        string name = RegField(src, "name"); if (name.Length == 0) name = id;
        string version = RegField(src, "version");
        string f = Path.Combine(Puzzle, id + ".js");
        string backup = "";
        if (File.Exists(f))
        {
            backup = f + ".bak_" + DateTime.Now.ToString("yyyyMMddHHmmss");
            try { File.Copy(f, backup, true); } catch { backup = ""; }
        }
        byte[] data = new UTF8Encoding(false).GetBytes(src);
        File.WriteAllBytes(f, data);
        return "{\"ok\":true,\"id\":\"" + JsonEsc(id) + "\",\"name\":\"" + JsonEsc(name)
            + "\",\"version\":\"" + JsonEsc(version) + "\",\"file\":\"" + JsonEsc(f)
            + "\",\"backup\":\"" + JsonEsc(backup) + "\",\"bytes\":" + data.Length + "}";
    }

    /* ---- 文件夹插件：一个接口写单个文件；fresh 表示这轮第一个文件，先腾位 ---- */
    static bool BadId(string id) { return string.IsNullOrEmpty(id) || !Regex.IsMatch(id, "^[A-Za-z0-9_\\-]{1,64}$"); }

    /* 把同名旧目录（或老的单文件版本）挪进 _removed_日期，然后建一个空目录。
       返回空串表示成功，否则是错误信息。 */
    static string ClearPluginDir(string id)
    {
        string dst = Path.Combine(Puzzle, id);
        string box = RemovedBox();
        try
        {
            if (Directory.Exists(dst))
            {
                if (!Directory.Exists(box)) Directory.CreateDirectory(box);
                string to = Path.Combine(box, id + "." + DateTime.Now.ToString("HHmmss"));
                if (Directory.Exists(to) || File.Exists(to)) to = to + "_" + Guid.NewGuid().ToString("N").Substring(0, 4);
                Directory.Move(dst, to);
            }
            else if (File.Exists(dst + ".js"))
            {
                /* 老的单文件版本，挪走，免得和同名目录插件互相盖 */
                if (!Directory.Exists(box)) Directory.CreateDirectory(box);
                File.Move(dst + ".js", Path.Combine(box, id + "." + DateTime.Now.ToString("HHmmss") + ".js"));
            }
            Directory.CreateDirectory(dst);
            return "";
        }
        catch (Exception e) { return e.Message; }
    }

    static string WritePluginFile(string id, string relp, byte[] data, bool fresh)
    {
        if (BadId(id)) return "{\"ok\":false,\"error\":\"非法插件 id\"}";
        relp = (relp ?? "").Replace('\\', '/').Trim('/');
        if (relp.Length == 0 || relp.Length > 240) return "{\"ok\":false,\"error\":\"路径为空或过长\"}";
        char[] bad = new char[] { ':', '*', '?', (char)34, '<', '>', '|', (char)0 };
        foreach (string seg in relp.Split('/'))
            if (seg.Length == 0 || seg == "." || seg == ".." || seg.IndexOfAny(bad) >= 0)
                return "{\"ok\":false,\"error\":\"非法路径\"}";
        if (data == null || data.Length > 4 * 1024 * 1024)
            return "{\"ok\":false,\"error\":\"单个文件超过 4MB\"}";
        string root = Path.GetFullPath(Path.Combine(Puzzle, id));
        string full = Path.GetFullPath(Path.Combine(root, relp.Replace('/', Path.DirectorySeparatorChar)));
        if (!full.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
            return "{\"ok\":false,\"error\":\"路径越界\"}";
        string backup = "";
        if (fresh)
        {
            string err = ClearPluginDir(id);
            if (err.Length > 0) return "{\"ok\":false,\"error\":\"" + JsonEsc(err) + "\"}";
        }
        string parent = Path.GetDirectoryName(full);
        if (!string.IsNullOrEmpty(parent)) Directory.CreateDirectory(parent);
        File.WriteAllBytes(full, data);
        return "{\"ok\":true,\"file\":\"" + JsonEsc(full) + "\",\"bytes\":" + data.Length
            + ",\"dir\":\"" + JsonEsc(root) + "\"}";
    }

    /* 卸载/覆盖前的旧插件不放程序目录，统一挪到桌面「ChromeHeart-卸载插件\<日期>\」。
       程序目录里不再留 _removed_* 垃圾，桌面上你也一眼能看见拿回来了什么。 */
    static string RemovedBox()
    {
        string desk = Environment.GetFolderPath(Environment.SpecialFolder.Desktop);
        if (string.IsNullOrEmpty(desk))
            desk = Path.GetDirectoryName(Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location));
        return Path.Combine(desk, "ChromeHeart-卸载插件", DateTime.Now.ToString("yyyyMMdd"));
    }

    /* 卸载不真删：挪到桌面，手滑了还能捡回来 */
    static string UninstallPlugin(string id)
    {
        if (string.IsNullOrEmpty(id) || !Regex.IsMatch(id, "^[A-Za-z0-9_\\-]{1,64}$"))
            return "{\"ok\":false,\"error\":\"非法插件 id\"}";
        string box = RemovedBox();
        string moved = "";
        string f = Path.Combine(Puzzle, id + ".js");
        string d = Path.Combine(Puzzle, id);
        try
        {
            if (File.Exists(f))
            {
                if (!Directory.Exists(box)) Directory.CreateDirectory(box);
                string to = Path.Combine(box, id + ".js");
                if (File.Exists(to)) to = Path.Combine(box, id + "." + DateTime.Now.ToString("HHmmss") + ".js");
                File.Move(f, to);
                moved = to;
            }
            else if (Directory.Exists(d))
            {
                if (!Directory.Exists(box)) Directory.CreateDirectory(box);
                string to = Path.Combine(box, id);
                if (Directory.Exists(to)) to = to + "." + DateTime.Now.ToString("HHmmss");
                Directory.Move(d, to);
                moved = to;
            }
            else return "{\"ok\":false,\"error\":\"未找到插件 " + JsonEsc(id) + "\"}";
        }
        catch (Exception e) { return "{\"ok\":false,\"error\":\"" + JsonEsc(e.Message) + "\"}"; }
        return "{\"ok\":true,\"id\":\"" + JsonEsc(id) + "\",\"moved\":\"" + JsonEsc(moved) + "\"}";
    }

    static string RemovePlugin(string id)
    {
        if (string.IsNullOrEmpty(id) || id.Contains("..") || id.Contains("/") || id.Contains("\\"))
            return "{\"ok\":false,\"error\":\"非法插件 id\"}";
        string f = Path.Combine(Puzzle, id + ".js");
        if (File.Exists(f)) { File.Delete(f); return "{\"ok\":true}"; }
        string d = Path.Combine(Puzzle, id);
        if (Directory.Exists(d)) { Directory.Delete(d, true); return "{\"ok\":true}"; }
        return "{\"ok\":false,\"error\":\"未找到插件\"}";
    }

    // 极简平铺 JSON 解析（仅顶层 键:字符串/数字/布尔），够读 plugin.json 与请求体
    static Dictionary<string, string> ParseFlatJson(string s)
    {
        var dict = new Dictionary<string, string>();
        if (string.IsNullOrEmpty(s)) return dict;
        var rx = new Regex("\"([^\"]+)\"\\s*:\\s*(?:\"([^\"]*)\"|(true|false|null|-?\\d+(?:\\.\\d+)?))");
        foreach (Match m in rx.Matches(s))
            dict[m.Groups[1].Value] = m.Groups[2].Success ? m.Groups[2].Value : m.Groups[3].Value;
        return dict;
    }

    static string JsonEsc(string s)
    {
        if (s == null) return "";
        return s.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", " ").Replace("\n", " ");
    }

    /* ---- 本地能力：模型驱动的 shell / 文件操作 ----
     * 仅监听 127.0.0.1；参数与输出走 base64 避免转义问题；
     * 安全三层：
     *   1) 文件路径上限 = local-roots.txt（配置中心保存时同步写入，用户可自行增删目录）；
     *   2) shell 危险命令黑名单（删除/格式化/注册表/进程/网络策略等一律拒绝）；
     *   3) 前端每会话首次执行需用户确认。全部操作（含拒绝）写 local-audit.log */
    /* 默认只开放「人用的目录」。日志（bootlog）和备份（…\boot、…\daily）由程序自己维护，
       绝不能进 AI 的可写白名单——角色往日志里写字，排查时就没法看真东西了 */
    static readonly string DefaultRoots =
        Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);   // 默认只开放当前用户的桌面
    static string RootsFile { get { return Path.Combine(Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location), "local-roots.txt"); } }
    static string GetMaxRoots()
    {
        try
        {
            if (!File.Exists(RootsFile)) { File.WriteAllText(RootsFile, DefaultRoots, Utf8NoBom); return DefaultRoots; }
            return FilterRoots(File.ReadAllText(RootsFile));
        }
        catch { return DefaultRoots; }
    }
    /* 日志 / 备份目录永远不进 AI 的可写范围。
       配置中心那边可能被填进来，而且旧值会随保存同步回来覆盖这个文件——
       所以服务端在这里做最后一道过滤：文件里写了也不算数。 */
    static readonly Regex SysDirRe = new Regex(@"(?i)chromeheart[\\/]+(bootlog|daily|boot)([\\/]|$)");
    static string FilterRoots(string txt)
    {
        var keep = new List<string>();
        foreach (string raw in (txt ?? "").Replace("\r", "").Split('\n'))
        {
            string p = raw.Trim();
            if (p.Length == 0) continue;
            if (SysDirRe.IsMatch(p)) continue;
            keep.Add(p);
        }
        return string.Join("\n", keep.ToArray());
    }
    static readonly Regex ShellDeny = new Regex(
        @"remove-item|\bdel\s|\berase\s|\brm\s|format\s+[a-z]:|diskpart|shutdown|restart-computer|stop-process|taskkill|\bkill\s|reg\s+(delete|add)|net\s+user|netsh|schtasks|invoke-expression|\biex\b|new-service|set-mppreference|vssadmin|cipher|certutil|bitstransfer|net\s+share|route\s+add|wmic.*delete",
        RegexOptions.IgnoreCase);

    static void HandleLocal(HttpListenerContext ctx, string rest)
    {
        var res = ctx.Response;
        res.Headers.Add("Cache-Control", "no-cache");
        // GET /local/roots：读取当前允许目录
        if (rest == "roots" && ctx.Request.HttpMethod == "GET")
        {
            WriteJson(res, "{\"ok\":true,\"rootsB64\":\"" + B64E(GetMaxRoots()) + "\"}");
            return;
        }
        if (ctx.Request.HttpMethod != "POST") { res.StatusCode = 405; res.Close(); return; }
        string body;
        using (var rd = new StreamReader(ctx.Request.InputStream, Encoding.UTF8)) body = rd.ReadToEnd();
        var kv = ParseFlatJson(body);
        // POST /local/roots：配置中心保存时同步允许目录上限
        if (rest == "roots")
        {
            try
            {
                string txt = B64D(Kv(kv, "roots"));
                File.WriteAllText(RootsFile, txt, Utf8NoBom);
                Audit("roots", "允许目录更新 → " + txt.Replace("\n", "；"));
                WriteJson(res, "{\"ok\":true}");
            }
            catch (Exception e) { WriteJson(res, "{\"ok\":false,\"error\":\"" + JsonEsc(e.Message) + "\"}"); }
            return;
        }
        try
        {
            if (rest == "shell") { LocalShell(res, B64D(Kv(kv, "command")), ParseInt(B64D(Kv(kv, "timeout")), 120)); return; }
            if (rest == "read") { LocalRead(res, B64D(Kv(kv, "path")), B64D(Kv(kv, "roots"))); return; }
            if (rest == "write") { LocalWrite(res, B64D(Kv(kv, "path")), B64D(Kv(kv, "content")), Kv(kv, "append").Length > 0, B64D(Kv(kv, "roots"))); return; }
            if (rest == "list") { LocalList(res, B64D(Kv(kv, "path")), B64D(Kv(kv, "roots"))); return; }
            if (rest == "py") { LocalPy(res, B64D(Kv(kv, "code")), ParseInt(B64D(Kv(kv, "timeout")), 120)); return; }
            WriteJson(res, "{\"ok\":false,\"error\":\"未知接口\"}");
        }
        catch (Exception e) { WriteJson(res, "{\"ok\":false,\"error\":\"" + JsonEsc(e.Message) + "\"}"); }
    }

    static string Kv(Dictionary<string, string> d, string k) { string v; return d.TryGetValue(k, out v) ? v : ""; }

    static string B64D(string s) { if (string.IsNullOrEmpty(s)) return ""; try { return Encoding.UTF8.GetString(Convert.FromBase64String(s)); } catch { return ""; } }
    static string B64E(string s) { try { return Convert.ToBase64String(Encoding.UTF8.GetBytes(s ?? "")); } catch { return ""; } }
    static int ParseInt(string s, int dft) { int v; return int.TryParse(s, out v) && v > 0 ? v : dft; }

    static void LocalShell(HttpListenerResponse res, string cmd, int timeoutSec)
    {
        if (string.IsNullOrEmpty(cmd)) { WriteJson(res, "{\"ok\":false,\"error\":\"命令为空\"}"); return; }
        if (ShellDeny.IsMatch(cmd))
        {
            Audit("shell-deny", cmd + "  → 命中危险命令黑名单");
            WriteJson(res, "{\"ok\":false,\"error\":\"该命令命中安全黑名单（删除/格式化/注册表/进程/下载执行类操作被禁止）\"}");
            return;
        }
        if (timeoutSec > 600) timeoutSec = 600;
        /* 用 -EncodedCommand（UTF-16LE Base64），不要把命令拼在 -Command 后面。
           拼参数时命令里只要出现双引号 / 换行 / 中文，Windows 的命令行解析就会把整条截断，
           PowerShell 只收到前半截——写文件就写成空白、或者莫名语法错误。
           EncodedCommand 是唯一不经过命令行解析的传参方式。
           前面顺手把控制台输出编码固定成 UTF-8，中文才不会变成乱码。 */
        string wrapped = "$ProgressPreference='SilentlyContinue';[Console]::OutputEncoding=[Text.Encoding]::UTF8;$OutputEncoding=[Console]::OutputEncoding;" + cmd;
        string enc = Convert.ToBase64String(Encoding.Unicode.GetBytes(wrapped));
        var psi = new ProcessStartInfo("powershell.exe",
            "-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand " + enc)
        {
            RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false,
            CreateNoWindow = true, StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
        };
        using (var p = new Process { StartInfo = psi })
        {
            p.Start();
            /* 先起异步读再等退出。原来先 ReadToEnd 再 WaitForExit，
               命令卡住时读线程会一直挂着，超时设置完全不起作用（整个请求线程也不回包）。 */
            var soT = p.StandardOutput.ReadToEndAsync();
            var seT = p.StandardError.ReadToEndAsync();
            bool exited = p.WaitForExit(timeoutSec * 1000);
            if (!exited) { try { p.Kill(); } catch { } }
            string so = "", se = "";
            try { so = soT.Result ?? ""; } catch { }
            try { se = seT.Result ?? ""; } catch { }
            int code = exited ? p.ExitCode : -1;
            if (!exited) { try { p.Kill(); } catch { } }
            Audit("shell", cmd + "  → exit " + code + (exited ? "" : "（超时终止）"));
            if (so.Length > 20000) so = so.Substring(0, 20000) + "\n…[输出截断]";
            if (se.Length > 8000) se = se.Substring(0, 8000) + "\n…[截断]";
            WriteJson(res, "{\"ok\":true,\"exit\":" + code + ",\"stdoutB64\":\"" + B64E(so) + "\",\"stderrB64\":\"" + B64E(se) + "\"}");
        }
    }

    static void LocalRead(HttpListenerResponse res, string path, string roots)
    {
        string full;
        if (!AllowedPath(path, roots, out full)) { Audit("denied-read", path); WriteJson(res, "{\"ok\":false,\"error\":\"" + JsonEsc(DenyMsg()) + "\"}"); return; }
        if (!File.Exists(full)) { WriteJson(res, "{\"ok\":false,\"error\":\"文件不存在\"}"); return; }
        var fi = new FileInfo(full);
        if (fi.Length > 2 * 1024 * 1024) { WriteJson(res, "{\"ok\":false,\"error\":\"文件超过 2MB 上限\"}"); return; }
        Audit("read", path);
        WriteJson(res, "{\"ok\":true,\"bytes\":" + fi.Length + ",\"contentB64\":\"" + B64E(File.ReadAllText(full)) + "\"}");
    }

    static void LocalWrite(HttpListenerResponse res, string path, string content, bool append, string roots)
    {
        string full;
        if (!AllowedPath(path, roots, out full)) { Audit("denied-write", path); WriteJson(res, "{\"ok\":false,\"error\":\"" + JsonEsc(DenyMsg()) + "\"}"); return; }
        if (content.Length > 5 * 1024 * 1024) { WriteJson(res, "{\"ok\":false,\"error\":\"内容超过 5MB 上限\"}"); return; }
        Directory.CreateDirectory(Path.GetDirectoryName(full));
        /* 必须用无 BOM 的 UTF-8：Encoding.UTF8 会在开头写 EF BB BF，
           记事本/编辑器/脚本读进去首字符就多一个不可见字符，看着像"内容坏了" */
        if (append) File.AppendAllText(full, content, Utf8NoBom);
        else File.WriteAllText(full, content, Utf8NoBom);
        Audit("write", path + (append ? "（追加）" : "") + "  " + content.Length + " 字符");
        WriteJson(res, "{\"ok\":true,\"bytes\":" + new FileInfo(full).Length + "}");
    }

    static void LocalList(HttpListenerResponse res, string path, string roots)
    {
        string full;
        if (!AllowedPath(path, roots, out full)) { Audit("denied-list", path); WriteJson(res, "{\"ok\":false,\"error\":\"" + JsonEsc(DenyMsg()) + "\"}"); return; }
        if (!Directory.Exists(full)) { WriteJson(res, "{\"ok\":false,\"error\":\"目录不存在\"}"); return; }
        var sb = new StringBuilder("[");
        bool first = true;
        foreach (string d in Directory.GetDirectories(full))
        {
            if (!first) sb.Append(',');
            first = false;
            sb.Append("{\"name\":\"" + JsonEsc(Path.GetFileName(d)) + "\",\"dir\":true,\"size\":0}");
        }
        foreach (string f in Directory.GetFiles(full))
        {
            if (!first) sb.Append(',');
            first = false;
            sb.Append("{\"name\":\"" + JsonEsc(Path.GetFileName(f)) + "\",\"dir\":false,\"size\":" + new FileInfo(f).Length + "}");
        }
        sb.Append(']');
        Audit("list", path);
        WriteJson(res, "{\"ok\":true,\"entriesB64\":\"" + B64E(sb.ToString()) + "\"}");
    }

    /* ---- Python：在既有 FindPython()（固定安装路径）之外，再探一次 PATH，确认是真 Python 3 ---- */
    static volatile string _pyPick;
    static readonly object _pyPickLock = new object();
    static string PickPython()
    {
        lock (_pyPickLock)
        {
            if (_pyPick != null) return _pyPick.Length == 0 ? null : _pyPick;
            var cands = new List<string>();
            try { cands.Add(FindPython()); } catch { }
            foreach (string c in new[] { "python", "python3", "py", "python.exe" })
                if (!cands.Contains(c)) cands.Add(c);
            foreach (string cand in cands)
            {
                try
                {
                    var psi = new ProcessStartInfo(cand, "-X utf8 -c \"import sys;sys.stdout.write(str(sys.version_info[0]))\"")
                    {
                        RedirectStandardOutput = true, RedirectStandardError = true,
                        UseShellExecute = false, CreateNoWindow = true,
                        StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
                    };
                    using (var p = Process.Start(psi))
                    {
                        string o = p.StandardOutput.ReadToEnd().Trim();
                        p.WaitForExit(5000);
                        if (o == "3") { _pyPick = cand; return cand; }
                    }
                }
                catch { }
            }
            _pyPick = "";
            return null;
        }
    }

    /* 跑一段 Python 3 代码：落成临时 .py（UTF-8 无 BOM）再执行。
       比在 shell_exec 里拼 python -c "..." 稳得多——多行中文和引号不会被命令行解析吃掉。
       工作目录优先用允许目录的第一条，脚本里写相对路径就落在那里。 */
    static void LocalPy(HttpListenerResponse res, string code, int timeoutSec)
    {
        if (string.IsNullOrEmpty(code)) { WriteJson(res, "{\"ok\":false,\"error\":\"代码为空\"}"); return; }
        if (code.Length > 400000) { WriteJson(res, "{\"ok\":false,\"error\":\"代码超过 40 万字符\"}"); return; }
        if (timeoutSec > 600) timeoutSec = 600;
        string exe = PickPython();
        if (exe == null)
        {
            WriteJson(res, "{\"ok\":false,\"error\":\"没找到 Python 3：请安装 Python 并把 python 加入 PATH\"}");
            return;
        }
        string dir = Path.Combine(Path.GetTempPath(), "chromeheart_py");
        string file = Path.Combine(dir, "run_" + Guid.NewGuid().ToString("N").Substring(0, 10) + ".py");
        try
        {
            Directory.CreateDirectory(dir);
            File.WriteAllText(file, code, Utf8NoBom);
        }
        catch (Exception e)
        {
            WriteJson(res, "{\"ok\":false,\"error\":\"" + JsonEsc("写临时脚本失败：" + e.Message) + "\"}");
            return;
        }
        string cwd = dir;
        try
        {
            string first = (GetMaxRoots() ?? "").Replace("\r", "").Split('\n')[0].Trim();
            if (first.Length > 0 && Directory.Exists(first)) cwd = first;
        }
        catch { }
        try
        {
            var psi = new ProcessStartInfo(exe, "-X utf8 \"" + file + "\"")
            {
                RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false,
                CreateNoWindow = true, WorkingDirectory = cwd,
                StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
            };
            using (var p = new Process { StartInfo = psi })
            {
                p.Start();
                /* 先起异步读再等退出：否则输出一多 ReadToEnd 会把线程挂住，超时形同虚设 */
                var soT = p.StandardOutput.ReadToEndAsync();
                var seT = p.StandardError.ReadToEndAsync();
                bool exited = p.WaitForExit(timeoutSec * 1000);
                if (!exited) { try { p.Kill(); } catch { } }
                string so = "", se = "";
                try { so = soT.Result ?? ""; } catch { }
                try { se = seT.Result ?? ""; } catch { }
                int code2 = exited ? p.ExitCode : -1;
                Audit("py", "exit " + code2 + "  " + code.Length + " 字符" + (exited ? "" : "（超时终止）"));
                if (so.Length > 20000) so = so.Substring(0, 20000) + "\n…[输出截断]";
                if (se.Length > 8000) se = se.Substring(0, 8000) + "\n…[截断]";
                WriteJson(res, "{\"ok\":true,\"exit\":" + code2 + ",\"stdoutB64\":\"" + B64E(so) + "\",\"stderrB64\":\"" + B64E(se) + "\"}");
            }
        }
        catch (Exception e)
        {
            WriteJson(res, "{\"ok\":false,\"error\":\"" + JsonEsc("启动 Python 失败：" + e.Message) + "\"}");
        }
        finally { try { File.Delete(file); } catch { } }
    }

    static bool AllowedPath(string path, string roots, out string full)
    {
        full = "";
        if (string.IsNullOrEmpty(path)) return false;
        // 容忍模型写 %USERPROFILE% 这类环境变量路径
        try { full = Path.GetFullPath(Environment.ExpandEnvironmentVariables(path)); } catch { return false; }
        // 前端 roots（配置中心）与服务端上限 local-roots.txt：
        // 两边都配了才取交集；只配了一边就按那一边走。
        // 原来的写法是「服务端必须命中」，只要 local-roots.txt 为空就一律拒绝，
        // 配置中心明明填了目录却永远提示"不在允许目录内"。
        string max = GetMaxRoots();
        bool hasFront = !string.IsNullOrWhiteSpace(roots);
        bool hasMax = !string.IsNullOrWhiteSpace(max);
        if (hasFront && hasMax) return InRoots(full, roots) && InRoots(full, max);
        if (hasFront) return InRoots(full, roots);
        if (hasMax) return InRoots(full, max);
        return false;
    }

    static string DenyMsg()
    {
        return "路径不在允许目录内。允许的目录：" + GetMaxRoots().Replace("\r", "").Replace("\n", "、") + "（请使用这些目录下的绝对路径）";
    }

    static bool InRoots(string full, string roots)
    {
        foreach (string line in (roots ?? "").Split('\n'))
        {
            string r = line.Trim();
            if (r.Length == 0) continue;
            try
            {
                string rr = Path.GetFullPath(r).TrimEnd(Path.DirectorySeparatorChar);
                if (full.Equals(rr, StringComparison.OrdinalIgnoreCase) ||
                    full.StartsWith(rr + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) return true;
            }
            catch { }
        }
        return false;
    }

    static void Audit(string op, string detail)
    {
        try
        {
            string log = Path.Combine(Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location), "local-audit.log");
            File.AppendAllText(log, "[" + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "] " + op + ": " + detail + "\n", Encoding.UTF8);
        }
        catch { }
    }

    /* ================= MCP stdio 桥 =================
     * 前端 POST /mcp/start {id, command, args} → exe 拉起 MCP 服务器进程（cmd /c），
     * 完成 initialize 握手后自动 tools/list，原始 JSON 响应透传给前端解析；
     * /mcp/call {id, tool, args} 转发 tools/call；/mcp/stop 关闭进程。 */
    static Dictionary<string, McpClient> mcpClients = new Dictionary<string, McpClient>();
    static object mcpLk = new object();

    static void HandleMcp(HttpListenerContext ctx, string rest)
    {
        var res = ctx.Response;
        res.Headers.Add("Cache-Control", "no-cache");
        if (rest == "status" && ctx.Request.HttpMethod == "GET")
        {
            var sb = new StringBuilder("{\"ok\":true,\"running\":[");
            bool first = true;
            lock (mcpLk)
                foreach (string k in mcpClients.Keys)
                { if (!first) sb.Append(','); first = false; sb.Append('"' + JsonEsc(k) + '"'); }
            sb.Append("]}");
            WriteJson(res, sb.ToString());
            return;
        }
        if (ctx.Request.HttpMethod != "POST") { res.StatusCode = 405; res.Close(); return; }
        string body;
        using (var rd = new StreamReader(ctx.Request.InputStream, Encoding.UTF8)) body = rd.ReadToEnd();
        var kv = ParseFlatJson(body);
        string id = Kv(kv, "id");
        try
        {
            if (rest == "start")
            {
                McpClient c = new McpClient(id, B64D(Kv(kv, "command")), B64D(Kv(kv, "args")));
                if (!c.Start()) { WriteJson(res, "{\"ok\":false,\"error\":\"MCP 服务器启动或握手失败（检查命令与参数）\"}"); return; }
                string raw = c.Request("tools/list", "{}", 20000);
                lock (mcpLk)
                {
                    McpClient old;
                    if (mcpClients.TryGetValue(id, out old)) { mcpClients.Remove(id); try { old.Stop(); } catch { } }
                    mcpClients[id] = c;
                }
                Audit("mcp", "start " + id + " → " + B64D(Kv(kv, "command")));
                WriteJson(res, raw != null ? "{\"ok\":true,\"raw\":" + raw + "}" : "{\"ok\":true,\"raw\":null}");
                return;
            }
            if (rest == "stop")
            {
                McpClient c;
                lock (mcpLk) { if (mcpClients.TryGetValue(id, out c)) mcpClients.Remove(id); }
                if (c != null) c.Stop();
                WriteJson(res, "{\"ok\":true}");
                return;
            }
            if (rest == "call")
            {
                McpClient c;
                lock (mcpLk) mcpClients.TryGetValue(id, out c);
                if (c == null) { WriteJson(res, "{\"ok\":false,\"error\":\"MCP 服务器未运行\"}"); return; }
                string tool = B64D(Kv(kv, "tool"));
                string args = B64D(Kv(kv, "args"));
                if (string.IsNullOrEmpty(args)) args = "{}";
                string paramsJson = "{\"name\":\"" + JsonEsc(tool) + "\",\"arguments\":" + args + "}";
                string raw = c.Request("tools/call", paramsJson, 120000);
                if (raw == null) { WriteJson(res, "{\"ok\":false,\"error\":\"MCP 调用超时\"}"); return; }
                Audit("mcp", "call " + id + "/" + tool);
                WriteJson(res, "{\"ok\":true,\"raw\":" + raw + "}");
                return;
            }
            WriteJson(res, "{\"ok\":false,\"error\":\"未知 MCP 接口\"}");
        }
        catch (Exception e) { WriteJson(res, "{\"ok\":false,\"error\":\"" + JsonEsc(e.Message) + "\"}"); }
    }

    /* ---- AstrBot Python 插件宿主（pyhost）：按需拉起 python host.py，浏览器直连其 HTTP ---- */
    class PyHost { public string Id; public Process Proc; public int Port; }
    static Dictionary<string, PyHost> pyHosts = new Dictionary<string, PyHost>();
    static object pyLk = new object();

    static int FreeTcpPort()
    {
        var l = new System.Net.Sockets.TcpListener(IPAddress.Loopback, 0);
        l.Start(); int p = ((IPEndPoint)l.LocalEndpoint).Port; l.Stop(); return p;
    }

    static string FindPython()
    {
        foreach (string c in new[] { @"E:\python\python.exe", @"C:\Python312\python.exe",
            @"C:\Program Files\Python312\python.exe", @"C:\Program Files\Python311\python.exe",
            @"C:\Python310\python.exe" })
            if (File.Exists(c)) return c;
        return "python.exe";
    }

    // 按 id 找 AstrBot 插件目录：puzzle（下载）与 Pedicel（内置）都查，id 匹配 metadata.yaml 的 name 或目录名
    static string FindPyPluginDir(string id)
    {
        foreach (string root in new[] { Puzzle, Pedicel, Aegean })
        {
            foreach (string dir in Directory.GetDirectories(root))
            {
                if (root == Pedicel && string.Equals(Path.GetFileName(dir), "synapse-profile", StringComparison.OrdinalIgnoreCase)) continue;
                string manifest = Path.Combine(dir, "plugin.json");
                if (!File.Exists(manifest)) continue;
                var kv = ParseFlatJson(File.ReadAllText(manifest));
                string type = Kv(kv, "type"), manifestId = Kv(kv, "id"), entry = Kv(kv, "entry");
                if (type == "python" && manifestId == id && entry == "main.py"
                    && File.Exists(Path.Combine(dir, entry)) && File.Exists(Path.Combine(dir, "metadata.yaml"))) return dir;
            }
        }
        foreach (string root in new[] { Puzzle, Pedicel, Aegean })
        {
            foreach (string dir in Directory.GetDirectories(root))
            {
                if (root == Pedicel && string.Equals(Path.GetFileName(dir), "synapse-profile", StringComparison.OrdinalIgnoreCase)) continue;
                string mf = Path.Combine(dir, "metadata.yaml");
                if (!File.Exists(mf)) continue;
                string name = Path.GetFileName(dir.TrimEnd(Path.DirectorySeparatorChar));
                try
                {
                    foreach (string line in File.ReadAllLines(mf))
                    {
                        if (line.Length == 0 || line[0] == ' ' || line[0] == '\t' || line[0] == '#') continue;
                        int ci = line.IndexOf(':');
                        if (ci <= 0) continue;
                        if (line.Substring(0, ci).Trim() == "name")
                        { string v = line.Substring(ci + 1).Trim().Trim('"').Trim('\''); if (v.Length > 0) name = v; break; }
                    }
                }
                catch { }
                string manifest = Path.Combine(dir, "plugin.json");
                if (File.Exists(manifest))
                {
                    var kv = ParseFlatJson(File.ReadAllText(manifest));
                    if (Kv(kv, "type") == "python" && Kv(kv, "id") == id && Kv(kv, "entry") == "main.py"
                        && File.Exists(Path.Combine(dir, "main.py"))) return dir;
                }
                if (name == id) return dir;
            }
        }
        return null;
    }

    /* ---- Windchimes：按需拉起本地点歌控制服务（HTTP 18770，不常驻） ---- */
    static void HandleWind(HttpListenerContext ctx, string rest)
    {
        var res = ctx.Response;
        res.Headers.Add("Cache-Control", "no-cache");
        rest = rest.TrimEnd('/');
        if (ctx.Request.HttpMethod != "POST") { res.StatusCode = 405; res.Close(); return; }
        if (rest != "start") { WriteJson(res, "{\"ok\":false,\"error\":\"未知 wind 接口\"}"); return; }
        bool up = false;
        try
        {
            using (var c = new System.Net.Sockets.TcpClient())
            {
                var ar = c.BeginConnect("127.0.0.1", 18770, null, null);
                up = ar.AsyncWaitHandle.WaitOne(300) && c.Connected;
            }
        }
        catch { }
        if (!up)
        {
            try
            {
                string script = Path.Combine(Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location),
                    "Windchimes", "providers", "qishui", "server.py");
                if (!File.Exists(script)) { WriteJson(res, "{\"ok\":false,\"error\":\"缺少 Windchimes 服务脚本\"}"); return; }
                var psi = new ProcessStartInfo(FindPython(), "\"" + script + "\" --http")
                { UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true, RedirectStandardOutput = true };
                Process.Start(psi);
                System.Threading.Thread.Sleep(1600);
            }
            catch (Exception e) { WriteJson(res, "{\"ok\":false,\"error\":\"" + JsonEsc(e.Message) + "\"}"); return; }
        }
        WriteJson(res, "{\"ok\":true}");
    }

    static void HandlePy(HttpListenerContext ctx, string rest)
    {
        var res = ctx.Response;
        res.Headers.Add("Cache-Control", "no-cache");
        rest = rest.TrimEnd('/');
        if (rest == "status" && ctx.Request.HttpMethod == "GET")
        {
            var sb = new StringBuilder("{\"ok\":true,\"running\":[");
            bool first = true;
            lock (pyLk)
                foreach (string k in pyHosts.Keys)
                { if (!first) sb.Append(','); first = false; sb.Append('"' + JsonEsc(k) + '"'); }
            sb.Append("]}");
            WriteJson(res, sb.ToString());
            return;
        }
        if (ctx.Request.HttpMethod != "POST") { res.StatusCode = 405; res.Close(); return; }
        string body;
        using (var rd = new StreamReader(ctx.Request.InputStream, Encoding.UTF8)) body = rd.ReadToEnd();
        var kv = ParseFlatJson(body);
        string id = Kv(kv, "id");
        try
        {
            if (rest == "start")
            {
                PyHost existing;
                lock (pyLk) pyHosts.TryGetValue(id, out existing);
                if (existing != null && !existing.Proc.HasExited)
                { WriteJson(res, "{\"ok\":true,\"port\":" + existing.Port + "}"); return; }
                string dir = FindPyPluginDir(id);
                if (dir == null) { WriteJson(res, "{\"ok\":false,\"error\":\"puzzle 目录下未找到该 AstrBot 插件\"}"); return; }
                string hostPy = Path.Combine(Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location), "app", "pyhost", "host.py");
                if (!File.Exists(hostPy)) { WriteJson(res, "{\"ok\":false,\"error\":\"缺少 app\\pyhost\\host.py\"}"); return; }
                int port = FreeTcpPort();
                var psi = new ProcessStartInfo(FindPython(), "\"" + hostPy + "\" \"" + dir + "\" --port " + port)
                { UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true, RedirectStandardOutput = true };
                var proc = Process.Start(psi);
                System.Threading.Thread.Sleep(1200);   // 等宿主完成插件加载
                if (proc.HasExited) { WriteJson(res, "{\"ok\":false,\"error\":\"pyhost 启动即退出（插件加载失败，见 stderr）\"}"); return; }
                var ph = new PyHost { Id = id, Proc = proc, Port = port };
                lock (pyLk) { PyHost old; if (pyHosts.TryGetValue(id, out old)) { try { old.Proc.Kill(); } catch { } } pyHosts[id] = ph; }
                Audit("py", "start " + id + " @" + port);
                WriteJson(res, "{\"ok\":true,\"port\":" + port + "}");
                return;
            }
            if (rest == "stop")
            {
                PyHost ph;
                lock (pyLk) { if (pyHosts.TryGetValue(id, out ph)) pyHosts.Remove(id); }
                if (ph != null) { try { if (!ph.Proc.HasExited) ph.Proc.Kill(); } catch { } }
                WriteJson(res, "{\"ok\":true}");
                return;
            }
            WriteJson(res, "{\"ok\":false,\"error\":\"未知 py 接口\"}");
        }
        catch (Exception e) { WriteJson(res, "{\"ok\":false,\"error\":\"" + JsonEsc(e.Message) + "\"}"); }
    }

    static void KillPyHosts()
    {
        lock (pyLk)
        {
            foreach (PyHost ph in pyHosts.Values)
            { try { if (!ph.Proc.HasExited) ph.Proc.Kill(); } catch { } }
            pyHosts.Clear();
        }
    }

    /* ---- 单个 MCP stdio 客户端：Content-Length 帧 + JSON-RPC ---- */
    class McpClient
    {
        public string Id, Command, Args;
        Process proc;
        Stream stdin, stdout;
        Thread reader;
        int nextId = 1;
        bool alive;
        object lk = new object();
        Dictionary<int, ManualResetEvent> waits = new Dictionary<int, ManualResetEvent>();
        Dictionary<int, string> responses = new Dictionary<int, string>();

        public McpClient(string id, string command, string args) { Id = id; Command = command; Args = args ?? ""; }

        public bool Start()
        {
            try
            {
                var psi = new ProcessStartInfo("cmd.exe", "/c " + Command + " " + Args)
                { RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false, CreateNoWindow = true };
                proc = Process.Start(psi);
                proc.BeginErrorReadLine();
                stdin = proc.StandardInput.BaseStream;
                stdout = proc.StandardOutput.BaseStream;
                alive = true;
                reader = new Thread(ReadLoop) { IsBackground = true };
                reader.Start();
                string r = Request("initialize", "{\"protocolVersion\":\"2024-11-05\",\"capabilities\":{},\"clientInfo\":{\"name\":\"ChromeHeart\",\"version\":\"1.0\"}}", 30000);
                if (r == null) return false;
                Notify("notifications/initialized");
                return true;
            }
            catch { return false; }
        }

        public void Stop()
        {
            alive = false;
            try { if (proc != null && !proc.HasExited) proc.Kill(); } catch { }
        }

        void ReadLoop()
        {
            try
            {
                while (alive)
                {
                    int len = 0;
                    while (true)
                    {
                        string line = ReadLine();
                        if (line == null) return;
                        if (line.Length == 0) break;
                        if (line.StartsWith("Content-Length:", StringComparison.OrdinalIgnoreCase))
                            int.TryParse(line.Substring(13).Trim(), out len);
                    }
                    if (len <= 0) continue;
                    byte[] buf = new byte[len];
                    int got = 0;
                    while (got < len)
                    {
                        int n = stdout.Read(buf, got, len - got);
                        if (n <= 0) return;
                        got += n;
                    }
                    Deliver(Encoding.UTF8.GetString(buf));
                }
            }
            catch { }
            alive = false;
        }

        string ReadLine()
        {
            var sb = new StringBuilder();
            int c;
            while ((c = stdout.ReadByte()) >= 0)
            {
                if (c == '\n') break;
                if (c != '\r') sb.Append((char)c);
            }
            if (c < 0 && sb.Length == 0) return null;
            return sb.ToString();
        }

        void Deliver(string msg)
        {
            Match m = Regex.Match(msg, "\"id\"\\s*:\\s*(\\d+)");
            if (!m.Success) return; // 通知类消息忽略
            int id = int.Parse(m.Groups[1].Value);
            ManualResetEvent e = null;
            lock (lk)
            {
                if (waits.TryGetValue(id, out e)) { responses[id] = msg; }
            }
            if (e != null) e.Set();
        }

        void Write(string body)
        {
            byte[] b = Encoding.UTF8.GetBytes(body);
            byte[] h = Encoding.ASCII.GetBytes("Content-Length: " + b.Length + "\r\n\r\n");
            lock (lk) { stdin.Write(h, 0, h.Length); stdin.Write(b, 0, b.Length); stdin.Flush(); }
        }

        public string Request(string method, string paramsJson, int timeoutMs)
        {
            if (!alive) return null;
            int id;
            ManualResetEvent e = new ManualResetEvent(false);
            lock (lk) { id = nextId++; waits[id] = e; }
            Write("{\"jsonrpc\":\"2.0\",\"id\":" + id + ",\"method\":\"" + method + "\",\"params\":" + paramsJson + "}");
            if (!e.WaitOne(timeoutMs)) { lock (lk) { waits.Remove(id); } return null; }
            lock (lk)
            {
                waits.Remove(id);
                string r;
                if (responses.TryGetValue(id, out r)) { responses.Remove(id); return r; }
            }
            return null;
        }

        public void Notify(string method)
        {
            try { Write("{\"jsonrpc\":\"2.0\",\"method\":\"" + method + "\",\"params\":{}}"); } catch { }
        }
    }

    /* ================= Synapse：Edge 浏览能力 CDP 桥（纯 API） =================
     * 只允许启动 msedge（写死路径查找，无任意命令）；调试端口 9333 仅本机监听。
     * API：POST /synapse/open|read|screenshot|back|close，GET /synapse/status
     * 内置插件脚本静态服务已迁至 /pedicel/* */
    const int SYN_PORT = 9333;
    static readonly string[] SynApi = { "open", "read", "screenshot", "back", "close", "status", "eval" };
    static string synLastId = null; // 最近一次 open 创建的标签页 id

    static void HandleSynapse(HttpListenerContext ctx, string rest)
    {
        var res = ctx.Response;
        res.Headers.Add("Cache-Control", "no-cache");
        string lower = rest.ToLower();
        if (Array.IndexOf(SynApi, lower) < 0)
        {
            res.StatusCode = 404; res.Close(); return;   // 仅 API；内置插件脚本走 /pedicel/
        }
        if (lower != "status" && ctx.Request.HttpMethod != "POST") { res.StatusCode = 405; res.Close(); return; }
        string body = "";
        if (ctx.Request.HttpMethod == "POST")
            using (var rd = new StreamReader(ctx.Request.InputStream, Encoding.UTF8)) body = rd.ReadToEnd();
        var kv = ParseFlatJson(body);
        try
        {
            if (lower == "open")
            {
                string url = Kv(kv, "url").Trim();
                if (!(url.StartsWith("http://", StringComparison.OrdinalIgnoreCase) || url.StartsWith("https://", StringComparison.OrdinalIgnoreCase)))
                { WriteJson(res, "{\"ok\":false,\"error\":\"仅允许 http/https 网址\"}"); return; }
                if (!EnsureEdge()) { WriteJson(res, "{\"ok\":false,\"error\":\"找不到 msedge.exe 或调试端口启动失败\"}"); return; }
                string enc = url;
                try { enc = Uri.EscapeDataString(url); } catch { }
                string created = null;
                try { created = HttpVerb("PUT", "http://127.0.0.1:" + SYN_PORT + "/json/new?url=" + enc, null); } catch { }
                if (created == null) { try { created = HttpVerb("GET", "http://127.0.0.1:" + SYN_PORT + "/json/new?url=" + enc, null); } catch { } }
                if (created == null || created.IndexOf("\"id\"") < 0) { WriteJson(res, "{\"ok\":false,\"error\":\"打开标签页失败\"}"); return; }
                var cim = Regex.Match(created, "\"id\"\\s*:\\s*\"([^\"]+)\"");
                if (cim.Success) synLastId = cim.Groups[1].Value;
                // /json/new 可能只建空白页，显式导航到目标网址
                if (synLastId != null)
                {
                    string wsUrl2 = TargetWsUrl(synLastId);
                    if (wsUrl2 != null)
                    {
                        string nav = CdpTo(wsUrl2, "Page.navigate", "{\"url\":" + JsonConvertStr(url) + "}");
                        if (nav == null) { try { Thread.Sleep(1200); } catch { } }
                    }
                }
                Audit("synapse", "open " + url);
                WriteJson(res, "{\"ok\":true,\"url\":\"" + JsonEsc(url) + "\"}");
                return;
            }
            if (lower == "read")
            {
                string r = Cdp("Runtime.evaluate", "{\"expression\":\"JSON.stringify({t:document.title,u:location.href,x:(document.body?document.body.innerText:'').slice(0,20000)})\",\"returnByValue\":true}");
                if (r == null) { WriteJson(res, "{\"ok\":false,\"error\":\"没有可读页面（先 browser_open）\"}"); return; }
                var vm = Regex.Match(r, "\"value\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"");
                WriteJson(res, "{\"ok\":true,\"data\":\"" + (vm.Success ? vm.Groups[1].Value : "") + "\"}");
                return;
            }
            if (lower == "screenshot")
            {
                string r = Cdp("Page.captureScreenshot", "{\"format\":\"png\"}");
                var dm = r == null ? Match.Empty : Regex.Match(r, "\"data\"\\s*:\\s*\"([A-Za-z0-9+/=]+)\"");
                if (!dm.Success)
                {
                    string diag = r == null ? ("无响应 [" + synDiag + "]") : r.Substring(0, Math.Min(300, r.Length));
                    WriteJson(res, "{\"ok\":false,\"error\":\"截图失败：" + JsonEsc(diag) + "\"}");
                    return;
                }
                string dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "Synapse");
                try { Directory.CreateDirectory(dir); } catch { }
                string file = Path.Combine(dir, "shot-" + DateTime.Now.ToString("yyyyMMdd-HHmmss") + ".png");
                File.WriteAllBytes(file, Convert.FromBase64String(dm.Groups[1].Value));
                Audit("synapse", "screenshot → " + file);
                WriteJson(res, "{\"ok\":true,\"path\":\"" + JsonEsc(file) + "\"}");
                return;
            }
            if (lower == "back")
            {
                string r = Cdp("Runtime.evaluate", "{\"expression\":\"history.back()\"}");
                WriteJson(res, r != null ? "{\"ok\":true}" : "{\"ok\":false,\"error\":\"没有页面\"}");
                return;
            }
            if (lower == "close")
            {
                string tid = ActiveTargetId();
                if (tid == null) { WriteJson(res, "{\"ok\":false,\"error\":\"没有活动标签页\"}"); return; }
                try { HttpVerb("GET", "http://127.0.0.1:" + SYN_PORT + "/json/close/" + tid, null); } catch { }
                if (tid == synLastId) synLastId = null;
                WriteJson(res, "{\"ok\":true}");
                return;
            }
            if (lower == "eval")
            {
                // 通用页面脚本通道（供 Synapse 插件实现点击/输入/滚动等，仅在专用 Edge 实例内执行）
                string expr = B64D(Kv(kv, "expr"));
                if (string.IsNullOrEmpty(expr)) { WriteJson(res, "{\"ok\":false,\"error\":\"空表达式\"}"); return; }
                string r = Cdp("Runtime.evaluate", "{\"expression\":" + JsonConvertStr(expr) + ",\"returnByValue\":true}");
                if (r == null) { WriteJson(res, "{\"ok\":false,\"error\":\"没有页面（先 browser_open）\"}"); return; }
                if (Regex.IsMatch(r, "\"exceptionDetails\"")) { WriteJson(res, "{\"ok\":false,\"error\":\"页面脚本执行异常\"}"); return; }
                var em2 = Regex.Match(r, "\"value\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"");
                if (!em2.Success)
                {
                    // 非字符串返回值（数字/布尔）：直接取 value 原样
                    var nm = Regex.Match(r, "\"value\"\\s*:\\s*([^,}]+)");
                    WriteJson(res, "{\"ok\":true,\"data\":\"" + JsonEsc(nm.Success ? nm.Groups[1].Value.Trim() : "") + "\"}");
                    return;
                }
                WriteJson(res, "{\"ok\":true,\"data\":\"" + em2.Groups[1].Value + "\"}");
                return;
            }
            // status
            bool run = false; string cur = "";
            try { using (var wc = new WebClient()) { wc.DownloadString("http://127.0.0.1:" + SYN_PORT + "/json/version"); run = true; } } catch { }
            if (run)
            {
                string tid = ActiveTargetId();
                if (tid != null)
                {
                    string r = Cdp("Runtime.evaluate", "{\"expression\":\"location.href\",\"returnByValue\":true}");
                    var vm = r == null ? Match.Empty : Regex.Match(r, "\"value\"\\s*:\\s*\"([^\"]*)\"");
                    if (vm.Success) cur = vm.Groups[1].Value;
                }
            }
            WriteJson(res, "{\"ok\":true,\"running\":" + (run ? "true" : "false") + ",\"url\":\"" + JsonEsc(cur) + "\"}");
            return;
        }
        catch (Exception e) { WriteJson(res, "{\"ok\":false,\"error\":\"" + JsonEsc(e.Message) + "\"}"); }
    }

    static string EdgeExePath()
    {
        string[] cands = {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Microsoft\Edge\Application\msedge.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Microsoft\Edge\Application\msedge.exe"),
        };
        foreach (string c in cands) if (File.Exists(c)) return c;
        return null;
    }

    static bool EdgePortAlive()
    {
        try { using (var wc = new WebClient()) { wc.DownloadString("http://127.0.0.1:" + SYN_PORT + "/json/version"); return true; } }
        catch { return false; }
    }

    static bool EnsureEdge()
    {
        if (EdgePortAlive()) return true;
        string edge = EdgeExePath();
        if (edge == null) return false;
        string profile = Path.Combine(Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location), "synapse-profile");
        try
        {
            Process.Start(new ProcessStartInfo(edge,
                "--remote-debugging-port=" + SYN_PORT + " --user-data-dir=\"" + profile + "\" --no-first-run --no-default-browser-check about:blank")
            { UseShellExecute = false });
        }
        catch { return false; }
        for (int i = 0; i < 40; i++)
        {
            Thread.Sleep(250);
            if (EdgePortAlive()) return true;
        }
        return false;
    }

    static string HttpVerb(string method, string url, string body)
    {
        try
        {
            var req = (HttpWebRequest)WebRequest.Create(url);
            req.Method = method;
            req.Timeout = 8000;
            if (body != null)
            {
                byte[] b = Encoding.UTF8.GetBytes(body);
                req.ContentType = "application/json";
                req.ContentLength = b.Length;
                using (var s = req.GetRequestStream()) s.Write(b, 0, b.Length);
            }
            using (var r = (HttpWebResponse)req.GetResponse())
            using (var rd = new StreamReader(r.GetResponseStream(), Encoding.UTF8))
                return rd.ReadToEnd();
        }
        catch (WebException we)
        {
            try { using (var rd = new StreamReader(we.Response.GetResponseStream(), Encoding.UTF8)) return rd.ReadToEnd(); }
            catch { return null; }
        }
        catch { return null; }
    }

    static string ActiveTargetJson()
    {
        try
        {
            using (var wc = new WebClient())
                return wc.DownloadString("http://127.0.0.1:" + SYN_PORT + "/json");
        }
        catch { return null; }
    }

    /* 把 JSON 数组按大括号深度切成对象串（URL 里可能含 {}，不能用简单正则） */
    static List<string> SplitJsonObjects(string arr)
    {
        var list = new List<string>();
        int depth = 0; var sb = new StringBuilder(); bool inStr = false, esc = false;
        foreach (char ch in arr)
        {
            if (inStr)
            {
                sb.Append(ch);
                if (esc) esc = false;
                else if (ch == '\\') esc = true;
                else if (ch == '"') inStr = false;
                continue;
            }
            if (ch == '"') { inStr = true; sb.Append(ch); continue; }
            if (ch == '{') { depth++; }
            if (depth > 0) sb.Append(ch);
            if (ch == '}')
            {
                depth--;
                if (depth == 0) { list.Add(sb.ToString()); sb = new StringBuilder(); }
            }
        }
        return list;
    }

    static string FindField(string obj, string key)
    {
        var m = Regex.Match(obj, "\"" + key + "\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"");
        return m.Success ? m.Groups[1].Value : null;
    }

    static string ActiveTargetId()
    {
        string list = ActiveTargetJson();
        if (list == null) return null;
        if (synLastId != null && list.Contains(synLastId)) return synLastId;
        string last = null, lastReal = null;
        foreach (string obj in SplitJsonObjects(list))
        {
            if (FindField(obj, "type") != "page") continue;
            string id = FindField(obj, "id");
            if (id == null) continue;
            last = id;
            string url = FindField(obj, "url") ?? "";
            if (!url.StartsWith("about:")) lastReal = id;
        }
        return lastReal ?? last;
    }

    static string TargetWsUrl(string id)
    {
        string list = ActiveTargetJson();
        if (list == null) return null;
        foreach (string obj in SplitJsonObjects(list))
        {
            if (FindField(obj, "id") == id) return FindField(obj, "webSocketDebuggerUrl");
        }
        return null;
    }

    /* 向活动标签页发一条 CDP 命令并等回包（同步阻塞，超时 30s） */
    static string Cdp(string method, string paramsJson)
    {
        string tid = ActiveTargetId();
        if (tid == null) return null;
        string wsUrl = TargetWsUrl(tid);
        if (wsUrl == null) return null;
        return CdpTo(wsUrl, method, paramsJson);
    }

    static string JsonConvertStr(string s)
    {
        return "\"" + (s ?? "").Replace("\\", "\\\\").Replace("\"", "\\\"") + "\"";
    }

    static string synDiag = "";
    static string CdpTo(string wsUrl, string method, string paramsJson)
    {
        try
        {
            using (var ws = new ClientWebSocket())
            {
                ws.ConnectAsync(new Uri(wsUrl), CancellationToken.None).Wait(5000);
                if (ws.State != WebSocketState.Open) return null;
                int id = 1;
                string req = "{\"id\":" + id + ",\"method\":\"" + method + "\",\"params\":" + paramsJson + "}";
                byte[] sb = Encoding.UTF8.GetBytes(req);
                ws.SendAsync(new ArraySegment<byte>(sb), WebSocketMessageType.Text, true, CancellationToken.None).Wait(5000);
                byte[] buf = new byte[262144];
                var acc = new StringBuilder();
                var cts = new CancellationTokenSource(30000);
                while (true)
                {
                    Task<WebSocketReceiveResult> rt;
                    try { rt = ws.ReceiveAsync(new ArraySegment<byte>(buf), cts.Token); rt.Wait(31000); }
                    catch { break; }
                    if (rt.IsFaulted || rt.IsCanceled) { synDiag = "recv faulted/canceled len=" + acc.Length; break; }
                    var rr = rt.Result;
                    acc.Append(Encoding.UTF8.GetString(buf, 0, rr.Count));
                    if (rr.MessageType == WebSocketMessageType.Close) { synDiag = "closed len=" + acc.Length; break; }
                    if (!rr.EndOfMessage) continue; // 大响应（截图）会分多帧，收完整条再看
                    string soFar = acc.ToString();
                    if (Regex.IsMatch(soFar, "\"id\"\\s*:\\s*" + id + "[,}]")) break;
                    if (acc.Length > 30000000) { synDiag = "too big"; break; }
                }
                string outp = ExtractJsonWithId(acc.ToString(), id);
                if (outp == null) synDiag = "extract null len=" + acc.Length + " head=" + acc.ToString().Substring(0, Math.Min(120, acc.Length));
                return outp;
            }
        }
        catch (Exception e) { synDiag = "exc: " + e.Message; return null; }
    }

    static string ExtractJsonWithId(string text, int id)
    {
        // 大括号配对扫描（忽略字符串内的花括号），取第一个含指定 id 的顶层对象
        int start = -1, depth = 0; bool inStr = false, esc = false;
        for (int i = 0; i < text.Length; i++)
        {
            char ch = text[i];
            if (inStr) { if (esc) esc = false; else if (ch == '\\') esc = true; else if (ch == '"') inStr = false; continue; }
            if (ch == '"') { inStr = true; continue; }
            if (ch == '{') { if (depth == 0) start = i; depth++; }
            else if (ch == '}')
            {
                if (depth > 0) depth--;
                if (depth == 0 && start >= 0)
                {
                    string obj = text.Substring(start, i - start + 1);
                    if (obj.IndexOf("\"id\":" + id + ",") >= 0 || obj.IndexOf("\"id\":" + id + "}") >= 0 || obj.IndexOf("\"id\": " + id + ",") >= 0) return obj;
                    start = -1;
                }
            }
        }
        return null;
    }

    static string Mime(string f)
    {
        switch (Path.GetExtension(f).ToLower())
        {
            case ".html": return "text/html; charset=utf-8";
            case ".js": return "application/javascript; charset=utf-8";
            case ".css": return "text/css; charset=utf-8";
            case ".json": return "application/json; charset=utf-8";
            case ".svg": return "image/svg+xml";
            case ".png": return "image/png";
            case ".jpg":
            case ".jpeg": return "image/jpeg";
            case ".gif": return "image/gif";
            case ".webp": return "image/webp";
            case ".ico": return "image/x-icon";
            case ".woff":
            case ".woff2": return "font/woff2";
            default: return "application/octet-stream";
        }
    }

    /* ---- 主窗口 ---- */
    class MainForm : Form
    {
        WebView2 web;
        bool closeSaveInProgress;
        bool allowClose;

        public MainForm()
        {
            Text = "Chrome Heart";
            /* 无边框：系统标题栏交给网页自绘的「甲板」，甲板颜色跟随角色主题色 */
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(1180, 800);
            MinimumSize = new Size(880, 600);
            try { Icon = MakeIcon(); } catch { }

            web = new WebView2 { Dock = DockStyle.Fill };
            ((System.ComponentModel.ISupportInitialize)web).BeginInit();
            Controls.Add(web);
            ((System.ComponentModel.ISupportInitialize)web).EndInit();
            FormClosing += OnFormClosing;
            Resize += (s, e) => ApplyWindowChrome();

            Shown += async (s, e) =>
            {
                LogStep("Form Shown, creating WebView2 env");
                try
                {
                    var env = await CoreWebView2Environment.CreateAsync(null,
                        Path.Combine(Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location), "wv2data"), null);
                    LogStep("WebView2 env created");
                    await web.EnsureCoreWebView2Async(env);
                    LogStep("WebView2 attached");
                    web.CoreWebView2.Settings.AreDefaultContextMenusEnabled = false;
                    web.CoreWebView2.Settings.IsStatusBarEnabled = false;
                    web.CoreWebView2.Settings.AreBrowserAcceleratorKeysEnabled = false;
                    /* 外部拖放：从资源管理器把 .js 拖进页面装插件，靠的就是这个。
                     * WebView2 的默认值随 SDK 版本摇摆，有版本是关的（表现：页面连 dragenter 都收不到，
                     * 拖上去毫无反应）。用反射开，老 SDK 没有 Controller 属性也不会编译失败。 */
                    try
                    {
                        var ctlProp = web.CoreWebView2.GetType().GetProperty("Controller");
                        var ctl = ctlProp != null ? ctlProp.GetValue(web.CoreWebView2, null) : null;
                        var dropProp = ctl != null ? ctl.GetType().GetProperty("AllowExternalDrop") : null;
                        if (dropProp != null && dropProp.CanWrite) { dropProp.SetValue(ctl, true, null); LogStep("AllowExternalDrop = true"); }
                        else LogStep("AllowExternalDrop: property not found (SDK too old?)");
                    }
                    catch (Exception exDrop) { LogStep("AllowExternalDrop set failed: " + exDrop.Message); }
                    /* 告诉网页「我是无边框宿主」：页面加载前注入，甲板才会渲染 */
                    await web.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync("window.__CH_FRAMELESS = true;");
                    web.CoreWebView2.WebMessageReceived += OnWebMessage;
                    ApplyWindowChrome();
                    web.CoreWebView2.Navigate(URL);
                    LogStep("Navigated " + URL);
                }
                catch (Exception ex)
                {
                    LogStep("WEBVIEW2 FAIL: " + ex.Message);
                    MessageBox.Show("WebView2 初始化失败：" + ex.Message, "Chrome Heart",
                        MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
            };
        }

        /* ---- 无边框窗口：甲板按钮 / 拖动 / 边缘缩放 / 最大化不压任务栏 / Win11 圆角 ---- */
        const int WM_NCHITTEST = 0x84;
        const int WM_NCLBUTTONDOWN = 0xA1;
        const int HTCLIENT = 1, HTCAPTION = 2;
        const int HTLEFT = 10, HTRIGHT = 11, HTTOP = 12, HTTOPLEFT = 13,
                  HTTOPRIGHT = 14, HTBOTTOM = 15, HTBOTTOMLEFT = 16, HTBOTTOMRIGHT = 17;

        [DllImport("user32.dll")] static extern bool ReleaseCapture();
        [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr hWnd, int msg, int wParam, IntPtr lParam);
        [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int val, int size);

        /* 网页甲板发来的消息：{t:'win',a:'min'|'max'|'close'} / {t:'drag'} / {t:'theme',c:'#RRGGBB'} */
        void OnWebMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            try
            {
                string raw = e.WebMessageAsJson;
                if (raw.IndexOf("\"t\":\"win\"", StringComparison.Ordinal) >= 0)
                {
                    if (raw.IndexOf("\"a\":\"min\"", StringComparison.Ordinal) >= 0)
                        WindowState = FormWindowState.Minimized;
                    else if (raw.IndexOf("\"a\":\"max\"", StringComparison.Ordinal) >= 0)
                        WindowState = WindowState == FormWindowState.Maximized
                            ? FormWindowState.Normal : FormWindowState.Maximized;
                    else if (raw.IndexOf("\"a\":\"close\"", StringComparison.Ordinal) >= 0)
                        Close();
                }
                else if (raw.IndexOf("\"t\":\"drag\"", StringComparison.Ordinal) >= 0)
                {
                    /* 交给 Windows 自己拖：顺带白送 Aero Snap 与「双击最大化」 */
                    ReleaseCapture();
                    SendMessage(Handle, WM_NCLBUTTONDOWN, HTCAPTION, IntPtr.Zero);
                }
                else if (raw.IndexOf("\"t\":\"theme\"", StringComparison.Ordinal) >= 0)
                {
                    /* 无边框后没有 caption 可着色：把窗体底色设成甲板色，缩放/阴影边缘不露白 */
                    var m = Regex.Match(raw, "#([0-9a-fA-F]{6})");
                    if (m.Success) BackColor = ColorTranslator.FromHtml("#" + m.Groups[1].Value);
                }
            }
            catch (Exception ex) { LogStep("WebMessage: " + ex.Message); }
        }

        /* 最大化只占工作区（不盖任务栏）；最大/还原切换时同步圆角 */
        void ApplyWindowChrome()
        {
            try
            {
                if (WindowState == FormWindowState.Normal)
                    MaximizedBounds = Screen.FromHandle(Handle).WorkingArea;
                int pref = WindowState == FormWindowState.Maximized ? 1 : 2;   // DONOTROUND / ROUND
                DwmSetWindowAttribute(Handle, 33, ref pref, 4);                // Win10 不支持则静默失败
            }
            catch { }
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_NCHITTEST)
            {
                base.WndProc(ref m);
                if ((int)m.Result == HTCLIENT && WindowState == FormWindowState.Normal)
                {
                    Point p = PointToClient(Cursor.Position);
                    int b = 6;                                   // 边缘 6px 内算边框
                    bool l = p.X <= b, r = p.X >= ClientSize.Width - b;
                    bool t = p.Y <= b, bo = p.Y >= ClientSize.Height - b;
                    if (t && l) m.Result = (IntPtr)HTTOPLEFT;
                    else if (t && r) m.Result = (IntPtr)HTTOPRIGHT;
                    else if (bo && l) m.Result = (IntPtr)HTBOTTOMLEFT;
                    else if (bo && r) m.Result = (IntPtr)HTBOTTOMRIGHT;
                    else if (l) m.Result = (IntPtr)HTLEFT;
                    else if (r) m.Result = (IntPtr)HTRIGHT;
                    else if (t) m.Result = (IntPtr)HTTOP;
                    else if (bo) m.Result = (IntPtr)HTBOTTOM;
                }
                return;
            }
            base.WndProc(ref m);
        }

        protected override CreateParams CreateParams
        {
            get
            {
                var cp = base.CreateParams;
                cp.ClassStyle |= 0x00020000;      // CS_DROPSHADOW：无边框后仍留一点窗口投影
                return cp;
            }
        }

        async void OnFormClosing(object sender, FormClosingEventArgs e)
        {
            if (allowClose) return;
            e.Cancel = true;
            if (closeSaveInProgress) return;
            closeSaveInProgress = true;
            Enabled = false;
            try
            {
                if (web == null || web.CoreWebView2 == null)
                    throw new InvalidOperationException("页面尚未完成初始化，无法确认数据已保存。");
                await web.CoreWebView2.ExecuteScriptAsync(
                    "window.__closeSaveResult='';" +
                    "(async function(){try{" +
                    "if(!window.__chromeHeartReady) throw new Error('应用仍在加载');" +
                    "if(window.__chatSaveFlushers){for(const f of Array.from(window.__chatSaveFlushers)) await f();}" +
                    "if(window.__flushIndexedDb) await window.__flushIndexedDb();" +
                    "var until=Date.now()+5000;while(!window.__flushDailyMirror&&Date.now()<until) await new Promise(function(r){setTimeout(r,100);});" +
                    "if(!window.__flushDailyMirror) throw new Error('Daily保存服务尚未就绪');" +
                    "var r=await window.__flushDailyMirror();" +
                    "if(!r||!r.ok) throw new Error('硬盘镜像未确认保存');" +
                    "window.__closeSaveResult='OK';" +
                    "}catch(e){window.__closeSaveResult='ERROR: '+String(e&&e.message||e);}})(); true;");
                string raw = null;
                DateTime deadline = DateTime.UtcNow.AddSeconds(15);
                while (DateTime.UtcNow < deadline)
                {
                    var poll = web.CoreWebView2.ExecuteScriptAsync("window.__closeSaveResult || ''");
                    var completed = await Task.WhenAny(poll, Task.Delay(500));
                    if (completed != poll) throw new TimeoutException("WebView2 保存状态查询超时。");
                    raw = await poll;
                    if (raw == "\"OK\"") break;
                    if (!string.IsNullOrEmpty(raw) && raw.StartsWith("\"ERROR:", StringComparison.Ordinal))
                        throw new IOException("页面报告保存失败：" + raw);
                    await Task.Delay(100);
                }
                if (string.IsNullOrEmpty(raw) || raw == "\"\"")
                    throw new TimeoutException("保存确认超过15秒，程序保持打开。");
                if (raw != "\"OK\"")
                    throw new IOException("页面未返回保存成功确认：" + raw);
                allowClose = true;
                LogStep("Close save acknowledged");
                BeginInvoke(new Action(Close));
            }
            catch (Exception ex)
            {
                LogStep("Close save failed: " + ex.Message);
                Enabled = true;
                closeSaveInProgress = false;
                MessageBox.Show(this, "数据未能确认保存，程序仍保持打开。\n\n" + ex.Message + "\n\n请检查磁盘空间和运行日志后重试关闭。", "Chrome Heart - 保存失败",
                    MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
        }

        // 图标：蓝底 + 白色 SiO2 硅氧四面体（透视拓扑：后棱虚线，中心硅原子 + 四顶点氧球）
        static Icon MakeIcon()
        {
            Point o1 = new Point(14, 4), o2 = new Point(4, 24), o3 = new Point(25, 28), o4 = new Point(27, 12);
            Point si = new Point(18, 17);
            using (var bmp = new Bitmap(32, 32))
            {
                using (var g = Graphics.FromImage(bmp))
                {
                    g.SmoothingMode = SmoothingMode.AntiAlias;
                    using (var path = new GraphicsPath())
                    {
                        path.AddArc(0, 0, 8, 8, 180, 90);
                        path.AddArc(24, 0, 8, 8, 270, 90);
                        path.AddArc(24, 24, 8, 8, 0, 90);
                        path.AddArc(0, 24, 8, 8, 90, 90);
                        path.CloseFigure();
                        using (var b = new SolidBrush(Color.FromArgb(91, 140, 255)))
                            g.FillPath(b, path);
                    }
                    using (var pen = new Pen(Color.White, 1.5f))
                    {
                        // 可见棱：顶点→三个底角 + 前底边 + 右底边
                        g.DrawLine(pen, o1, o2);
                        g.DrawLine(pen, o1, o3);
                        g.DrawLine(pen, o1, o4);
                        g.DrawLine(pen, o2, o3);
                        g.DrawLine(pen, o3, o4);
                    }
                    using (var dash = new Pen(Color.White, 1.3f))
                    {
                        dash.DashStyle = DashStyle.Dash;       // 被遮挡的后棱
                        g.DrawLine(dash, o2, o4);
                    }
                    using (var wb = new SolidBrush(Color.White))
                    {
                        Point[] os = { o1, o2, o3, o4 };
                        foreach (var p in os)
                            g.FillEllipse(wb, p.X - 2, p.Y - 2, 4, 4);
                        g.FillEllipse(wb, si.X - 3, si.Y - 3, 6, 6); // 中心硅原子
                    }
                }
                return Icon.FromHandle(bmp.GetHicon());
            }
        }
    }


    /* ---- 开发运维 API（仅 127.0.0.1，给 AI 助手/调试用） ----
     * GET  api/dev/status    → 进程/监听/线程/内存/启动日志摘要
     * GET  api/dev/bootlog   → boot.log 全文
     * GET  api/dev/procs     → ChromeHeart/WebView2/pyhost 相关进程列表
     * POST api/dev/killpy    → 清理残留 pyhost python 进程
     * POST api/dev/restart   → 重启自身（新进程 + 延迟退出）
     */
    static void HandleDev(HttpListenerContext ctx, string rest)
    {
        // 安全：仅允许本机回环访问
        var ip = ctx.Request.RemoteEndPoint.Address;
        if (!IPAddress.IsLoopback(ip)) { ctx.Response.StatusCode = 403; ctx.Response.Close(); return; }
        string method = ctx.Request.HttpMethod;
        try
        {
            switch (rest)
            {
                case "status":
                    {
                        var sb = new StringBuilder();
                        sb.Append("{\"port\":" + PORT);
                        sb.Append(",\"listening\":" + (listener != null && listener.IsListening ? "true" : "false"));
                        sb.Append(",\"pid\":" + Process.GetCurrentProcess().Id);
                        sb.Append(",\"threads\":" + Process.GetCurrentProcess().Threads.Count);
                        sb.Append(",\"memMB\":" + (GC.GetTotalMemory(false) / 1048576).ToString("F1"));
                        sb.Append(",\"uptimeSec\":" + (int)(DateTime.Now - System.Diagnostics.Process.GetCurrentProcess().StartTime).TotalSeconds);
                        sb.Append("}");
                        WriteJson(ctx.Response, sb.ToString());
                        break;
                    }
                case "bootlog":
                    {
                        string p = Path.Combine(Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location), "boot.log");
                        string txt = File.Exists(p) ? File.ReadAllText(p) : "(no boot.log)";
                        WriteJson(ctx.Response, "{\"log\":\"" + JsonEsc(txt) + "\"}");
                        break;
                    }
                case "procs":
                    {
                        var sb = new StringBuilder("[");
                        bool first = true;
                        foreach (var pr in Process.GetProcesses())
                        {
                            string n = pr.ProcessName;
                            if (n.IndexOf("ChromeHeart", StringComparison.OrdinalIgnoreCase) < 0 &&
                                n.IndexOf("msedgewebview2", StringComparison.OrdinalIgnoreCase) < 0 &&
                                n.IndexOf("pyhost", StringComparison.OrdinalIgnoreCase) < 0) continue;
                            if (!first) sb.Append(",");
                            first = false;
                            sb.Append("{\"pid\":" + pr.Id + ",\"name\":\"" + JsonEsc(n) + "\",\"title\":\"" + JsonEsc(pr.MainWindowTitle ?? "") + "\"}");
                            pr.Dispose();
                        }
                        // pyhost 是 python.exe：仅统计数量（命令行甄别交给 killpy 端点的外部调用方）
                        int pyCount = Process.GetProcessesByName("python").Length;
                        sb.Append("],\"pyhostCount\":" + pyCount + "}");
                        WriteJson(ctx.Response, sb.ToString());
                        break;
                    }
                case "killpy":
                    {
                        if (method != "POST") { ctx.Response.StatusCode = 405; ctx.Response.Close(); break; }
                        // 杀掉所有 python.exe（pyhost 宿主），返回杀掉的个数
                        int killed = 0;
                        foreach (var pr in Process.GetProcessesByName("python"))
                        {
                            try { pr.Kill(); killed++; } catch { }
                            pr.Dispose();
                        }
                        WriteJson(ctx.Response, "{\"ok\":true,\"killed\":" + killed + "}");
                        break;
                    }
                case "restart":
                    {
                        if (method != "POST") { ctx.Response.StatusCode = 405; ctx.Response.Close(); break; }
                        WriteJson(ctx.Response, "{\"ok\":true}");
                        var exe = Assembly.GetExecutingAssembly().Location;
                        Process.Start(new ProcessStartInfo(exe) { UseShellExecute = true });
                        // 给响应一点时间发出再退出
                        var th = new Thread(() => { Thread.Sleep(600); Application.Exit(); }) { IsBackground = true };
                        th.Start();
                        break;
                    }
                default:
                    ctx.Response.StatusCode = 404;
                    ctx.Response.Close();
                    break;
            }
        }
        catch (Exception ex)
        {
            try { WriteJson(ctx.Response, "{\"ok\":false,\"error\":\"" + JsonEsc(ex.Message) + "\"}"); } catch { }
        }
    }

}
