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
        Console.OutputEncoding = Encoding.UTF8;
        Console.InputEncoding = Encoding.UTF8;

        // Listen for stdin config commands on a background thread
        var stdinThread = new Thread(ReadStdinLoop) { IsBackground = true };
        stdinThread.Start();

        EmitJson(new { type = "ready", pid = Environment.ProcessId });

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
                EmitJson(new { type = "error", message = ex.Message });
            }

            Thread.Sleep(1000);
        }
    }

    private static void ReadStdinLoop()
    {
        try
        {
            string? line;
            while ((line = Console.ReadLine()) != null)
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
            // stdin closed -> parent died -> exit cleanly
            Environment.Exit(0);
        }
    }

    private static void PollOnce()
    {
        long ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        int idleSeconds = GetIdleSeconds();
        IntPtr hwnd = GetForegroundWindow();

        string windowTitle = "";
        string processName = "";
        string appName = "Desktop";
        string? exePath = null;
        string? url = null;

        if (hwnd != IntPtr.Zero)
        {
            windowTitle = GetWindowTitle(hwnd);
            GetWindowThreadProcessId(hwnd, out uint pid);
            if (pid > 0)
            {
                (processName, appName, exePath) = GetProcessInfo(pid);
            }

            if (BrowserProcesses.Contains(processName))
            {
                bool needsRefresh = hwnd != _lastUrlHwnd
                    || !string.Equals(windowTitle, _lastUrlTitle, StringComparison.Ordinal)
                    || (DateTime.UtcNow - _lastUrlFetchUtc).TotalSeconds >= 5;

                if (needsRefresh)
                {
                    _lastUrlHwnd = hwnd;
                    _lastUrlTitle = windowTitle;
                    _lastUrlFetchUtc = DateTime.UtcNow;
                    _cachedUrl = TryGetBrowserUrlWithTimeout(hwnd, processName, 350);
                }
                url = _cachedUrl;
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

        EmitJson(new
        {
            type = "tick",
            ts,
            processName,
            appName,
            windowTitle,
            url,
            idleSeconds,
            screenshotPath
        });
    }

    private static (string processName, string appName, string? exePath) GetProcessInfo(uint pid)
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
                return ("unknown.exe", "Unknown", null);
            }
        }

        if (FriendlyNames.TryGetValue(processName, out var friendly))
        {
            return (processName, friendly, exePath);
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
        }

        return (processName, appName, exePath);
    }

    private static string? TryGetBrowserUrlWithTimeout(IntPtr hwnd, string processName, int timeoutMs)
    {
        try
        {
            var task = Task.Run(() => ExtractBrowserUrl(hwnd, processName));
            if (task.Wait(timeoutMs))
            {
                return task.Result;
            }
        }
        catch
        {
            // ignore UIA timeouts/failures
        }
        return null;
    }

    private static string? ExtractBrowserUrl(IntPtr hwnd, string processName)
    {
        try
        {
            var root = AutomationElement.FromHandle(hwnd);
            if (root == null) return null;

            Condition editCondition = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit);
            var edits = root.FindAll(TreeScope.Descendants, editCondition);
            foreach (AutomationElement edit in edits)
            {
                string name = edit.Current.Name ?? "";
                bool looksLikeAddressBar =
                    name.Contains("Address", StringComparison.OrdinalIgnoreCase) ||
                    name.Contains("Search", StringComparison.OrdinalIgnoreCase) ||
                    name.Contains("URL", StringComparison.OrdinalIgnoreCase) ||
                    name.Contains("Адрес", StringComparison.OrdinalIgnoreCase) ||
                    name.Contains("Пошук", StringComparison.OrdinalIgnoreCase) ||
                    name.Contains("Поиск", StringComparison.OrdinalIgnoreCase);

                if (!looksLikeAddressBar && !processName.Equals("firefox.exe", StringComparison.OrdinalIgnoreCase))
                    continue;

                if (edit.TryGetCurrentPattern(ValuePattern.Pattern, out object patternObj) && patternObj is ValuePattern vp)
                {
                    var val = vp.Current.Value?.Trim();
                    if (!string.IsNullOrWhiteSpace(val) && (val.Contains('.') || val.StartsWith("http", StringComparison.OrdinalIgnoreCase) || val.StartsWith("localhost", StringComparison.OrdinalIgnoreCase)))
                    {
                        if (!val.StartsWith("http://", StringComparison.OrdinalIgnoreCase) && !val.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
                        {
                            val = "https://" + val;
                        }
                        return val;
                    }
                }
            }
        }
        catch
        {
            // UIA can throw ElementNotAvailableException during tab switches
        }
        return null;
    }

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

    private static void EmitJson(object payload)
    {
        Console.WriteLine(JsonSerializer.Serialize(payload));
        Console.Out.Flush();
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
