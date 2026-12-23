// Win32 helpers for the window guard (DEM-ZNK-FEA-532).
// Snapshot enumerates top-level windows once. Nothing here sends a message that
// waits for the target window: text is read with InternalGetWindowText, never
// GetWindowText, so a hung window cannot block the guard.
// EnableWindow is the one call that sends WM_ENABLE internally; it is only used
// on windows the guard has already decided to re-enable.
// HasCandidates is the cheap pass: one EnumWindows that stops at the first window
// the guard could act on, so a healthy desktop costs almost nothing per iteration.
// C# 5 only: this file is compiled by the Windows PowerShell 5.1 Add-Type.
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public class ZenKitWindowInfo
{
    public long Hwnd;
    public int Pid;
    public int ThreadId;
    public string ProcessName;
    public bool Visible;
    public bool Enabled;
    public bool Cloaked;
    public long Owner;
    public string Class;
    public string Title;
    public long ExStyle;
    public int Width;
    public int Height;
}

public static class ZenKitWindowNative
{
    private const uint GW_OWNER = 4;
    private const int GWL_EXSTYLE = -20;
    private const int DWMWA_CLOAKED = 14;
    private const uint WM_CLOSE = 0x0010;
    private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    private const string DialogClass = "#32770";
    private const string CulpritTitle = "Terminal Only";
    private const long OverlayExStyles = 0x20 | 0x80 | 0x08000000;

    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool IsWindowEnabled(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool EnableWindow(IntPtr hWnd, bool enable);

    [DllImport("user32.dll")]
    private static extern bool IsHungAppWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern IntPtr GetWindow(IntPtr hWnd, uint relation);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr hWnd, StringBuilder className, int maxCount);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int InternalGetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

    [DllImport("user32.dll")]
    private static extern int GetWindowLong(IntPtr hWnd, int index);

    [DllImport("dwmapi.dll")]
    private static extern int DwmGetWindowAttribute(IntPtr hWnd, int attribute, out int value, int size);

    [DllImport("user32.dll")]
    private static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint access, bool inheritHandle, uint processId);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder exeName, ref uint size);

    public static List<ZenKitWindowInfo> Snapshot()
    {
        List<ZenKitWindowInfo> result = new List<ZenKitWindowInfo>();
        Dictionary<int, string> names = new Dictionary<int, string>();
        EnumWindows(delegate(IntPtr hWnd, IntPtr lParam)
        {
            try
            {
                ZenKitWindowInfo info = Describe(hWnd, names);
                if (info != null) result.Add(info);
            }
            catch (Exception)
            {
                // One unreadable window must not stop the enumeration.
            }
            return true;
        }, IntPtr.Zero);
        return result;
    }

    // True when at least one window could be a frozen window or the nvm culprit.
    // Stops at the first such window. Returns false when nothing matches.
    public static bool HasCandidates()
    {
        bool found = false;
        EnumWindows(delegate(IntPtr hWnd, IntPtr lParam)
        {
            try
            {
                found = IsCandidate(hWnd);
            }
            catch (Exception)
            {
                found = false;
            }
            return !found;
        }, IntPtr.Zero);
        return found;
    }

    public static bool Enable(long hwnd)
    {
        IntPtr handle = new IntPtr(hwnd);
        // EnableWindow sends WM_ENABLE and would wait on a hung window: skip those.
        if (IsHungAppWindow(handle)) return false;
        EnableWindow(handle, true);
        return IsWindowEnabled(handle);
    }

    public static bool Close(long hwnd)
    {
        return PostMessage(new IntPtr(hwnd), WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
    }

    // File name of the process without extension ("nvm" for nvm.exe), or "" when it cannot be read.
    // Used by the unit tests and by Snapshot; the handle is always closed.
    public static string ProcessNameOf(int pid)
    {
        if (pid <= 0) return "";
        IntPtr handle = IntPtr.Zero;
        try
        {
            handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, (uint)pid);
            if (handle == IntPtr.Zero) return "";
            StringBuilder path = new StringBuilder(1024);
            uint size = (uint)path.Capacity;
            if (!QueryFullProcessImageName(handle, 0, path, ref size)) return "";
            return Path.GetFileNameWithoutExtension(path.ToString(0, (int)size));
        }
        catch (Exception)
        {
            return "";
        }
        finally
        {
            if (handle != IntPtr.Zero) CloseHandle(handle);
        }
    }

    private static string ClassOf(IntPtr hWnd)
    {
        StringBuilder className = new StringBuilder(256);
        GetClassName(hWnd, className, className.Capacity);
        return className.ToString();
    }

    private static string TitleOf(IntPtr hWnd)
    {
        StringBuilder title = new StringBuilder(512);
        InternalGetWindowText(hWnd, title, title.Capacity);
        return title.ToString();
    }

    private static bool IsCloaked(IntPtr hWnd)
    {
        int cloaked;
        DwmGetWindowAttribute(hWnd, DWMWA_CLOAKED, out cloaked, 4);
        return cloaked != 0;
    }

    // Mirrors the plan's rules a and b. Reads the class first; reads the title, cloaked state
    // and ex-styles only for a disabled window or for a dialog.
    private static bool IsCandidate(IntPtr hWnd)
    {
        if (!IsWindowVisible(hWnd)) return false;
        bool enabled = IsWindowEnabled(hWnd);
        bool dialog = ClassOf(hWnd) == DialogClass;
        if (enabled && !dialog) return false;

        if (dialog && TitleOf(hWnd) == CulpritTitle) return true;
        if (enabled) return false;

        if (string.IsNullOrEmpty(TitleOf(hWnd))) return false;
        if (IsCloaked(hWnd)) return false;
        return (((long)GetWindowLong(hWnd, GWL_EXSTYLE)) & OverlayExStyles) == 0;
    }

    private static ZenKitWindowInfo Describe(IntPtr hWnd, Dictionary<int, string> names)
    {
        if (!IsWindowVisible(hWnd)) return null;

        ZenKitWindowInfo info = new ZenKitWindowInfo();
        uint processId;
        info.ThreadId = (int)GetWindowThreadProcessId(hWnd, out processId);
        info.Pid = (int)processId;
        info.Hwnd = hWnd.ToInt64();
        info.Visible = true;
        info.Enabled = IsWindowEnabled(hWnd);
        info.Owner = GetWindow(hWnd, GW_OWNER).ToInt64();
        info.Class = ClassOf(hWnd);
        info.Title = TitleOf(hWnd);
        info.Cloaked = IsCloaked(hWnd);
        info.ExStyle = (long)GetWindowLong(hWnd, GWL_EXSTYLE);

        RECT rect;
        GetWindowRect(hWnd, out rect);
        info.Width = rect.Right - rect.Left;
        info.Height = rect.Bottom - rect.Top;

        // The name is needed only for the culprit (a dialog) and for re-enabling (disabled).
        info.ProcessName = (!info.Enabled || info.Class == DialogClass)
            ? ResolveProcessName(info.Pid, names)
            : "";
        return info;
    }

    private static string ResolveProcessName(int pid, Dictionary<int, string> names)
    {
        string name;
        if (!names.TryGetValue(pid, out name))
        {
            name = ProcessNameOf(pid);
            names[pid] = name;
        }
        return name;
    }
}
