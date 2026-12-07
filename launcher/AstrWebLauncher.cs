// AstrWeb 桌面启动器：内嵌静态 HTTP 服务（固定端口 8766，保持 IndexedDB 同源数据）+ 自动打开浏览器
using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Reflection;
using System.Threading;

class AstrWebLauncher
{
    const int PORT = 8766;
    static string Root;

    [STAThread]
    static void Main()
    {
        Root = Path.GetFullPath(Path.Combine(
            Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location), "app"));

        HttpListener listener;
        bool owns = TryBind(out listener);
        OpenBrowser();
        if (!owns) return; // 已有实例在服务，直接退出

        var t = new Thread(() => ServeLoop(listener));
        t.IsBackground = true;
        t.Start();
        Thread.Sleep(Timeout.Infinite); // 后台驻留提供服务
    }

    static bool TryBind(out HttpListener listener)
    {
        var l = new HttpListener();
        l.Prefixes.Add("http://127.0.0.1:" + PORT + "/");
        try { l.Start(); listener = l; return true; }
        catch { try { l.Close(); } catch { } listener = null; return false; }
    }

    static void OpenBrowser()
    {
        string url = "http://127.0.0.1:" + PORT + "/";
        /* 数据隔离：浏览器模式一律用 exe 旁独立档案目录，绝不读写用户的个人浏览器档案（防止 IndexedDB 数据散落） */
        string iso = Path.Combine(Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location), "browser-profile");
        try { Directory.CreateDirectory(iso); } catch { }
        string isoArg = " --user-data-dir=\"" + iso + "\"";
        // 优先用 Chrome/Edge 的 --app 独立窗口模式（无地址栏、无标签页，像原生应用）
        string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        string[] candidates = {
            Path.Combine(pf, @"Google\Chrome\Application\chrome.exe"),
            Path.Combine(pf86, @"Google\Chrome\Application\chrome.exe"),
            Path.Combine(local, @"Google\Chrome\Application\chrome.exe"),
            Path.Combine(pf86, @"Microsoft\Edge\Application\msedge.exe"),
            Path.Combine(pf, @"Microsoft\Edge\Application\msedge.exe"),
        };
        foreach (string exe in candidates)
        {
            if (File.Exists(exe))
            {
                try
                {
                    Process.Start(exe, "--app=" + url + " --window-size=1280,860" + isoArg);
                    return;
                }
                catch { }
            }
        }
        try { Process.Start(new ProcessStartInfo(url + isoArg) { UseShellExecute = true }); } catch { }
    }

    static void ServeLoop(HttpListener listener)
    {
        while (listener.IsListening)
        {
            HttpListenerContext ctx;
            try { ctx = listener.GetContext(); }
            catch { break; }
            try { Handle(ctx); }
            catch { try { ctx.Response.Abort(); } catch { } }
        }
    }

    static void Handle(HttpListenerContext ctx)
    {
        var res = ctx.Response;
        string path = Uri.UnescapeDataString(ctx.Request.Url.AbsolutePath);
        if (path == "/" || path == "") path = "/index.html";
        string rel = path.Substring(1).Replace('/', Path.DirectorySeparatorChar);
        string full = Path.GetFullPath(Path.Combine(Root, rel));
        // 防目录穿越 + 只允许 app 目录内文件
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
}
