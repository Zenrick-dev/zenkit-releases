# Prints one current working directory per line for 64-bit processes (ASCII, PS 5.1 + pwsh).
# Exit 1 if this process cwd cannot be read. -ValidatePid prints one cwd for that PID only.
# -ValidatePid with -WaitForCwd polls here until that PID has a readable cwd (exit 0) or -TimeoutS passes (exit 1).
# -WaitForExit polls until that PID has no readable cwd (exit 0) or the timeout passes (exit 1).
param([int]$ValidatePid = 0, [switch]$WaitForCwd, [switch]$WaitForExit, [int]$TimeoutS = 45)
$ErrorActionPreference = 'SilentlyContinue'
Set-StrictMode -Version Latest
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$code = @'
using System;
using System.Runtime.InteropServices;

public static class CwdProbe {
    const uint PROCESS_ACCESS = 0x1000u /* QUERY_LIMITED */ | 0x0400u /* QUERY_INFORMATION */ | 0x0010u /* VM_READ */;
    const int ProcessBasicInformation = 0;

    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_BASIC_INFORMATION {
        public IntPtr Reserved1;
        public IntPtr PebBaseAddress;
        public IntPtr Reserved2_0;
        public IntPtr Reserved2_1;
        public IntPtr UniqueProcessId;
        public IntPtr Reserved3;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct UNICODE_STRING {
        public ushort Length;
        public ushort MaximumLength;
        public IntPtr Buffer;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, int dwProcessId);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr hObject);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool IsWow64Process(IntPtr hProcess, out bool wow64);

    [DllImport("ntdll.dll")]
    static extern int NtQueryInformationProcess(IntPtr ProcessHandle, int ProcessInformationClass,
        ref PROCESS_BASIC_INFORMATION ProcessInformation, int ProcessInformationLength, out int ReturnLength);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool ReadProcessMemory(IntPtr hProcess, IntPtr lpBaseAddress, byte[] lpBuffer, int dwSize, out int lpNumberOfBytesRead);

    public static string Normalize(string path) {
        if (string.IsNullOrEmpty(path)) return path;
        if (path.StartsWith(@"\??\")) return path.Substring(4);
        return path;
    }

    public static string TryGetCwd(int pid) {
        IntPtr h = OpenProcess(PROCESS_ACCESS, false, pid);
        if (h == IntPtr.Zero) return null;
        try {
            bool wow;
            if (IsWow64Process(h, out wow) && wow) return null;
            PROCESS_BASIC_INFORMATION pbi = new PROCESS_BASIC_INFORMATION();
            int retLen;
            if (NtQueryInformationProcess(h, ProcessBasicInformation, ref pbi, Marshal.SizeOf(pbi), out retLen) != 0)
                return null;
            if (pbi.PebBaseAddress == IntPtr.Zero) return null;
            IntPtr pp = ReadPtr(h, IntPtr.Add(pbi.PebBaseAddress, 0x20));
            if (pp == IntPtr.Zero) return null;
            UNICODE_STRING us = ReadStruct<UNICODE_STRING>(h, IntPtr.Add(pp, 0x38));
            if (us.Buffer == IntPtr.Zero) return null;
            int maxBytes = us.MaximumLength;
            if (maxBytes < 2) maxBytes = us.Length;
            if (maxBytes < 2 || maxBytes > 65534) maxBytes = 32768;
            byte[] buf = new byte[maxBytes];
            int read;
            if (!ReadProcessMemory(h, us.Buffer, buf, buf.Length, out read)) return null;
            int endBytes = 0;
            for (int i = 0; i + 1 < read; i += 2) {
                if (buf[i] == 0 && buf[i + 1] == 0) { endBytes = i; break; }
            }
            if (endBytes == 0) endBytes = Math.Min(us.Length, read);
            string s = System.Text.Encoding.Unicode.GetString(buf, 0, endBytes);
            return Normalize(s);
        } finally {
            CloseHandle(h);
        }
    }

    static IntPtr ReadPtr(IntPtr h, IntPtr addr) {
        byte[] b = new byte[IntPtr.Size];
        int read;
        if (!ReadProcessMemory(h, addr, b, b.Length, out read)) return IntPtr.Zero;
        if (IntPtr.Size == 8) return new IntPtr(BitConverter.ToInt64(b, 0));
        return new IntPtr(BitConverter.ToInt32(b, 0));
    }

    static T ReadStruct<T>(IntPtr h, IntPtr addr) where T : struct {
        int sz = Marshal.SizeOf(typeof(T));
        byte[] b = new byte[sz];
        int read;
        if (!ReadProcessMemory(h, addr, b, sz, out read)) return default(T);
        GCHandle g = GCHandle.Alloc(b, GCHandleType.Pinned);
        try { return (T)Marshal.PtrToStructure(g.AddrOfPinnedObject(), typeof(T)); }
        finally { g.Free(); }
    }
}
'@

if (-not ('CwdProbe' -as [type])) {
    Add-Type -TypeDefinition $code -Language CSharp -ErrorAction Stop
}

if ($ValidatePid -ne 0) {
    if ($WaitForCwd -or $WaitForExit) {
        $deadline = (Get-Date).AddSeconds($TimeoutS)
        while ($true) {
            $one = [CwdProbe]::TryGetCwd($ValidatePid)
            if ($WaitForCwd -and $one) { Write-Output $one; exit 0 }
            if ($WaitForExit -and -not $one) { exit 0 }
            if ((Get-Date) -ge $deadline) { exit 1 }
            Start-Sleep -Milliseconds 250
        }
    }
    $one = [CwdProbe]::TryGetCwd($ValidatePid)
    if ($one) { Write-Output $one; exit 0 }
    exit 1
}

$selfCwd = [CwdProbe]::TryGetCwd($PID)
if (-not $selfCwd) { exit 1 }
Write-Output $selfCwd

foreach ($proc in Get-Process -ErrorAction SilentlyContinue) {
    if ($proc.Id -eq $PID) { continue }
    $cwd = [CwdProbe]::TryGetCwd($proc.Id)
    if ($cwd) { Write-Output $cwd }
}