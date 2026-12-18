using System.Buffers;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Windows.Automation;
using System.Windows.Forms;

namespace ChronoLens.Tracker;

internal static class Program
{
    private static volatile bool _screenshotsEnabled = false;
    private static volatile int _screenshotIntervalSec = 300;
    private static volatile int _screenshotQuality = 70;
    private static volatile string _screenshotDir = "";
    private static volatile bool _paused = false;

    private static IntPtr _lastUrlHwnd = IntPtr.Zero;
    private static string _lastUrlTitle = "";
    private static string? _cachedUrl = null;
    private static DateTime _lastUrlFetchUtc = DateTime.MinValue;
    private static Task<UrlRead>? _urlTask;
    private static IntPtr _urlTaskHwnd;
    private static string _urlTaskTitle = "";

    // Finding the address bar walks the browser's UI tree, so it is done once per window
    private static IntPtr _addressBarHwnd;
    private static AutomationElement? _addressBar;

    // Reading version info opens the .exe on disk: once per executable instead of every second
    private static readonly Dictionary<string, string> AppNameByPath = new(StringComparer.OrdinalIgnoreCase);

    private static readonly Stream StdOut = Console.OpenStandardOutput();
    private static readonly ArrayBufferWriter<byte> JsonBuffer = new(2048);

    /// <param name="Url">Address shown by the browser, if any.</param>
    /// <param name="Editing">The address bar has focus, so its text may be half-typed.</param>
    private readonly record struct UrlRead(string? Url, bool Editing);
    private static DateTime _lastScreenshotUtc = DateTime.MinValue;

    private static readonly HashSet<string> BrowserProcesses = new(StringComparer.OrdinalIgnoreCase)
    {
        "chrome.exe", "msedge.exe", "brave.exe", "opera.exe", "vivaldi.exe", "firefox.exe", "arc.exe", "zen.exe"
    };

    private static readonly Dictionary<string, string> FriendlyNames = new(StringComparer.OrdinalIgnoreCase)
    {
        ["chrome.exe"] = "Google Chrome",
        ["msedge.exe"] = "Microsoft Edge",
        ["brave.exe"] = "Brave",
        ["firefox.exe"] = "Firefox",
        ["explorer.exe"] = "File Explorer",
        ["Code.exe"] = "VS Code",
        ["WindowsTerminal.exe"] = "Windows Terminal",
        ["Telegram.exe"] = "Telegram",
        ["Discord.exe"] = "Discord",
        ["Spotify.exe"] = "Spotify",
        ["Notion.exe"] = "Notion",
        ["Obsidian.exe"] = "Obsidian",
        ["UnrealEditor.exe"] = "Unreal Engine",
        ["t3-code.exe"] = "T3 Code",
        ["T3 Code.exe"] = "T3 Code"
    };

    [STAThread]
    public static void Main(string[] args)
    {

        // Listen for stdin config commands on a background thread
        var stdinThread = new Thread(ReadStdinLoop) { IsBackground = true };
        stdinThread.Start();

        EmitJson(w =>
        {
            w.WriteString("type", "ready");
            w.WriteNumber("pid", Environment.ProcessId);
        });

        while (true)
        {
            try
            {
                if (!_paused)
                {
                    PollOnce();
                }
            }
            catch (Exception ex)
            {
                EmitJson(w =>
                {
                    w.WriteString("type", "error");
                    w.WriteString("message", ex.Message);
                });
            }

            Thread.Sleep(1000);
        }
    }

    private static void ReadStdinLoop()
    {
        try
        {
            using var stdin = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
            string? line;
            while ((line = stdin.ReadLine()) != null)
            {
                if (string.IsNullOrWhiteSpace(line)) continue;
                try
                {
                    using var doc = JsonDocument.Parse(line);
                    var root = doc.RootElement;
                    if (!root.TryGetProperty("cmd", out var cmdEl)) continue;
                    var cmd = cmdEl.GetString();
                    if (cmd == "config")
                    {
                        if (root.TryGetProperty("screenshotsEnabled", out var se))
                            _screenshotsEnabled = se.GetBoolean();
                        if (root.TryGetProperty("screenshotIntervalSec", out var si))
                            _screenshotIntervalSec = Math.Max(30, si.GetInt32());
                        if (root.TryGetProperty("screenshotQuality", out var sq))
                            _screenshotQuality = Math.Clamp(sq.GetInt32(), 30, 95);
                        if (root.TryGetProperty("screenshotDir", out var sd))
                            _screenshotDir = sd.GetString() ?? "";
                        if (root.TryGetProperty("paused", out var p))
                            _paused = p.GetBoolean();
                    }
                    else if (cmd == "quit")
                    {
                        Environment.Exit(0);
                    }
                }
                catch
                {
                    // ignore malformed command
                }
            }
        }
        catch
        {
            // broken pipe
        }
        // stdin closed -> parent died -> never keep running as an orphan (also while paused)
        Environment.Exit(0);
    }

    private static void PollOnce()
    {
        long ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        int idleSeconds = GetIdleSeconds();
        IntPtr hwnd = GetForegroundWindow();

        string windowTitle = "";
        string processName = "";
        string appName = "Desktop";
        string? url = null;

        if (hwnd != IntPtr.Zero)
        {
            windowTitle = GetWindowTitle(hwnd);
            GetWindowThreadProcessId(hwnd, out uint pid);
            if (pid > 0)
            {
                (processName, appName) = GetProcessInfo(pid);
            }

            if (BrowserProcesses.Contains(processName))
            {
                url = GetBrowserUrl(hwnd, windowTitle, processName);
            }
            else
            {
                _lastUrlHwnd = IntPtr.Zero;
                _lastUrlTitle = "";
                _cachedUrl = null;
            }
        }

        string? screenshotPath = null;
        if (_screenshotsEnabled && idleSeconds < 30 && !string.IsNullOrWhiteSpace(_screenshotDir))
        {
            if ((DateTime.UtcNow - _lastScreenshotUtc).TotalSeconds >= _screenshotIntervalSec)
            {
                _lastScreenshotUtc = DateTime.UtcNow;
                screenshotPath = TryCaptureScreenshot(_screenshotDir, _screenshotQuality);
            }
        }

        EmitJson(w =>
        {
            w.WriteString("type", "tick");
            w.WriteNumber("ts", ts);
            w.WriteString("processName", processName);
            w.WriteString("appName", appName);
            w.WriteString("windowTitle", windowTitle);
            w.WriteString("url", url);
            w.WriteNumber("idleSeconds", idleSeconds);
            w.WriteString("screenshotPath", screenshotPath);
        });
    }

    private static (string processName, string appName) GetProcessInfo(uint pid)
    {
        string processName = "";
        string? exePath = null;
        IntPtr hProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (hProc != IntPtr.Zero)
        {
            try
            {
                var sb = new StringBuilder(1024);
                int size = sb.Capacity;
                if (QueryFullProcessImageName(hProc, 0, sb, ref size))
                {
                    exePath = sb.ToString();
                    processName = Path.GetFileName(exePath);
                }
            }
            finally
            {
                CloseHandle(hProc);
            }
        }

        if (string.IsNullOrEmpty(processName))
        {
            try
            {
                using var proc = Process.GetProcessById((int)pid);
                processName = proc.ProcessName + ".exe";
            }
            catch
            {
                return ("unknown.exe", "Unknown");
            }
        }

        if (FriendlyNames.TryGetValue(processName, out var friendly))
        {
            return (processName, friendly);
        }
        if (exePath != null && AppNameByPath.TryGetValue(exePath, out var known))
        {
            return (processName, known);
        }

        string appName = Path.GetFileNameWithoutExtension(processName);
        if (!string.IsNullOrEmpty(exePath))
        {
            try
            {
                var vi = FileVersionInfo.GetVersionInfo(exePath);
                if (!string.IsNullOrWhiteSpace(vi.FileDescription))
                    appName = vi.FileDescription.Trim();
                else if (!string.IsNullOrWhiteSpace(vi.ProductName))
                    appName = vi.ProductName.Trim();
            }
            catch
            {
                // fallback to filename
            }
            if (AppNameByPath.Count >= 512) AppNameByPath.Clear();
            AppNameByPath[exePath] = appName;
        }

        return (processName, appName);
    }

    /// <summary>
    /// Returns the URL of the foreground browser window. UI Automation can stall, so the read runs on
    /// a worker with a short wait; a slow read is never duplicated and is picked up by a later tick.
    /// </summary>
    private static string? GetBrowserUrl(IntPtr hwnd, string title, string processName)
    {
        bool sameTitle = hwnd == _lastUrlHwnd && string.Equals(title, _lastUrlTitle, StringComparison.Ordinal);
        if (!sameTitle)
        {
            _lastUrlHwnd = hwnd;
            _lastUrlTitle = title;
            _lastUrlFetchUtc = DateTime.MinValue;
            _cachedUrl = null;
        }

        if (_urlTask == null)
        {
            if ((DateTime.UtcNow - _lastUrlFetchUtc).TotalSeconds < 5) return _cachedUrl;
            _urlTaskHwnd = hwnd;
            _urlTaskTitle = title;
            _urlTask = Task.Run(() => ReadBrowserUrl(hwnd, processName));
        }

        if (!_urlTask.Wait(350)) return _cachedUrl;

        var read = _urlTask.Result;
        bool current = _urlTaskHwnd == hwnd && string.Equals(_urlTaskTitle, title, StringComparison.Ordinal);
        _urlTask = null;
        if (current)
        {
            _lastUrlFetchUtc = DateTime.UtcNow;
            // While the user is typing a new address the page (and its title) is still the old one
            if (!(read.Editing && _cachedUrl != null)) _cachedUrl = read.Url;
        }
        return _cachedUrl;
    }

    private static UrlRead ReadBrowserUrl(IntPtr hwnd, string processName)
    {
        // A cached element goes stale when the window is rebuilt: look it up again once
        for (int attempt = 0; attempt < 2; attempt++)
        {
            try
            {
                if (_addressBar == null || _addressBarHwnd != hwnd)
                {
                    _addressBar = FindAddressBar(hwnd, processName);
                    _addressBarHwnd = hwnd;
                }
                if (_addressBar == null) return default;

                if (_addressBar.TryGetCurrentPattern(ValuePattern.Pattern, out object pattern) && pattern is ValuePattern vp)
                {
                    return new UrlRead(NormalizeUrl(vp.Current.Value), _addressBar.Current.HasKeyboardFocus);
                }
            }
            catch
            {
                // ElementNotAvailableException during tab switches, COM timeouts, ...
            }
            _addressBar = null;
        }
        return default;
    }

    private static string? NormalizeUrl(string? raw)
    {
        var val = raw?.Trim();
        // Spaces mean a search phrase, not an address
        if (string.IsNullOrEmpty(val) || val.Any(char.IsWhiteSpace)) return null;
        if (val.StartsWith("http://", StringComparison.OrdinalIgnoreCase) || val.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            return val;
        if (val.Contains("://")) return null; // chrome://, about:, file:// ...
        return val.Contains('.') || val.StartsWith("localhost", StringComparison.OrdinalIgnoreCase) ? "https://" + val : null;
    }

    /// <summary>
    /// Breadth-first search through the browser's own toolbar. Web page content (Document elements) is
    /// skipped: walking it is slow and makes the browser build accessibility trees for every page.
    /// </summary>
    private static AutomationElement? FindAddressBar(IntPtr hwnd, string processName)
    {
        bool anyEdit = processName.Equals("firefox.exe", StringComparison.OrdinalIgnoreCase)
            || processName.Equals("zen.exe", StringComparison.OrdinalIgnoreCase);

        var cache = new CacheRequest { TreeScope = TreeScope.Element };
        cache.Add(AutomationElement.ControlTypeProperty);
        cache.Add(AutomationElement.NameProperty);

        var queue = new Queue<AutomationElement>();
        queue.Enqueue(AutomationElement.FromHandle(hwnd));
        int visited = 0;
        while (queue.Count > 0 && visited < 1500)
        {
            AutomationElementCollection children;
            using (cache.Activate())
            {
                children = queue.Dequeue().FindAll(TreeScope.Children, Condition.TrueCondition);
            }
            foreach (AutomationElement child in children)
            {
                visited++;
                var type = child.Cached.ControlType;
                if (type == ControlType.Document) continue;
                if (type == ControlType.Edit && (anyEdit || LooksLikeAddressBar(child.Cached.Name))) return child;
                queue.Enqueue(child);
            }
        }
        return null;
    }

    private static bool LooksLikeAddressBar(string? name) =>
        name != null &&
        (name.Contains("Address", StringComparison.OrdinalIgnoreCase) ||
         name.Contains("Search", StringComparison.OrdinalIgnoreCase) ||
         name.Contains("URL", StringComparison.OrdinalIgnoreCase) ||
         name.Contains("Адрес", StringComparison.OrdinalIgnoreCase) ||
         name.Contains("Пошук", StringComparison.OrdinalIgnoreCase) ||
         name.Contains("Поиск", StringComparison.OrdinalIgnoreCase));

    private static string? TryCaptureScreenshot(string dir, int quality)
    {
        try
        {
            var dayDir = Path.Combine(dir, DateTime.Now.ToString("yyyy-MM-dd"));
            Directory.CreateDirectory(dayDir);
            var screen = Screen.PrimaryScreen;
            if (screen == null) return null;

            var bounds = screen.Bounds;
            using var bmp = new Bitmap(bounds.Width, bounds.Height);
            using (var g = Graphics.FromImage(bmp))
            {
                g.CopyFromScreen(bounds.Location, Point.Empty, bounds.Size);
            }

            // Downscale to max 1280px width to keep storage small
            int targetW = Math.Min(bounds.Width, 1280);
            int targetH = (int)(bounds.Height * ((double)targetW / bounds.Width));
            using var resized = new Bitmap(bmp, new Size(targetW, targetH));

            var filePath = Path.Combine(dayDir, DateTime.Now.ToString("HH-mm-ss") + ".jpg");
            var jpegEncoder = ImageCodecInfo.GetImageDecoders().FirstOrDefault(c => c.FormatID == ImageFormat.Jpeg.Guid);
            if (jpegEncoder != null)
            {
                using var encParams = new EncoderParameters(1);
                encParams.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)quality);
                resized.Save(filePath, jpegEncoder, encParams);
            }
            else
            {
                resized.Save(filePath, ImageFormat.Jpeg);
            }
            return filePath;
        }
        catch
        {
            return null;
        }
    }

    private static string GetWindowTitle(IntPtr hwnd)
    {
        int len = GetWindowTextLength(hwnd);
        if (len <= 0) return "";
        var sb = new StringBuilder(len + 1);
        GetWindowText(hwnd, sb, sb.Capacity);
        return sb.ToString();
    }

    private static int GetIdleSeconds()
    {
        var lii = new LASTINPUTINFO { cbSize = (uint)Marshal.SizeOf<LASTINPUTINFO>() };
        if (!GetLastInputInfo(ref lii)) return 0;
        uint tickCount = (uint)Environment.TickCount;
        uint diffMs = unchecked(tickCount - lii.dwTime);
        return (int)(diffMs / 1000);
    }

    private static void EmitJson(Action<Utf8JsonWriter> writeFields)
    {
        JsonBuffer.ResetWrittenCount();
        using (var writer = new Utf8JsonWriter(JsonBuffer))
        {
            writer.WriteStartObject();
            writeFields(writer);
            writer.WriteEndObject();
        }
        JsonBuffer.Write("\n"u8);
        StdOut.Write(JsonBuffer.WrittenSpan);
        StdOut.Flush();
    }

    private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

    [StructLayout(LayoutKind.Sequential)]
    private struct LASTINPUTINFO
    {
        public uint cbSize;
        public uint dwTime;
    }

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowTextLength(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    private static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint processAccess, bool bInheritHandle, uint processId);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr hObject);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool QueryFullProcessImageName(IntPtr hProcess, int dwFlags, StringBuilder lpExeName, ref int lpdwSize);
}
