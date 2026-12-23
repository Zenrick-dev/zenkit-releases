# Opt-in manual proof of the window guard (DEM-ZNK-FEA-532). NOT part of the suite and not run by quality.sh.
# It starts its own test windows in separate powershell.exe processes, finds them by the PID it started,
# and closes, in finally, only the PIDs it started. Prints PASS/FAIL per case; exit 1 on any FAIL.
#   -UseInstalled : rely on the installed ZenKit-WindowGuard task (fails if no watcher holds the mutex).
#   otherwise     : start its own hidden watch.ps1 with a temporary LogDir and stop it at the end.
# If an installed watcher already holds the mutex, it is relied on and this script says so.
# Cases: A (disabled window is re-enabled), B and C (form stays disabled under a real modal),
# D (the watcher uses less than 2% of one core; only when this script started its own watcher).
param(
    [switch]$UseInstalled,
    [int]$StuckSeconds = 10
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class ZenKitLiveWin
{
    private delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc callback, IntPtr lParam);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern bool IsWindowEnabled(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern bool EnableWindow(IntPtr hWnd, bool enable);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);

    // First visible top-level window of processId whose title is exactly title; IntPtr.Zero if none.
    public static IntPtr Find(uint processId, string title)
    {
        IntPtr found = IntPtr.Zero;
        EnumWindows(delegate(IntPtr hWnd, IntPtr lParam)
        {
            uint pid;
            GetWindowThreadProcessId(hWnd, out pid);
            if (pid != processId || !IsWindowVisible(hWnd)) return true;
            StringBuilder text = new StringBuilder(256);
            GetWindowText(hWnd, text, text.Capacity);
            if (text.ToString() == title) { found = hWnd; return false; }
            return true;
        }, IntPtr.Zero);
        return found;
    }

    public static bool IsEnabled(IntPtr hWnd) { return IsWindowEnabled(hWnd); }

    public static void Disable(IntPtr hWnd) { EnableWindow(hWnd, false); }
}
'@

function Write-Case {
    param([string]$Name, [string]$Verdict, [string]$Detail)
    Write-Output ("{0} {1}: {2}" -f $Verdict, $Name, $Detail)
}

function Wait-Window {
    param([int]$ProcessId, [string]$Title, [int]$TimeoutSeconds)
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    do {
        $hwnd = [ZenKitLiveWin]::Find([uint32]$ProcessId, $Title)
        if ($hwnd -ne [IntPtr]::Zero) { return $hwnd }
        Start-Sleep -Milliseconds 300
    } while ((Get-Date) -lt $deadline)
    return [IntPtr]::Zero
}

function Wait-Disabled {
    param([IntPtr]$Hwnd, [int]$TimeoutSeconds)
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    do {
        if (-not [ZenKitLiveWin]::IsEnabled($Hwnd)) { return $true }
        Start-Sleep -Milliseconds 300
    } while ((Get-Date) -lt $deadline)
    return $false
}

function Test-WatcherHoldsMutex {
    # Probe only: TryOpenExisting never acquires the mutex, so a watcher starting at this instant is not blocked.
    # The named mutex exists only while some process holds a handle to it, i.e. while a watcher runs.
    $mutex = $null
    $exists = [System.Threading.Mutex]::TryOpenExisting('Local\ZenKitWindowGuard', [ref]$mutex)
    if ($exists -and $null -ne $mutex) { $mutex.Dispose() }
    return [bool]$exists
}

$work = Join-Path ([IO.Path]::GetTempPath()) ('zk-wg-live-' + [guid]::NewGuid().ToString('N'))
$logDir = Join-Path $work 'log'
New-Item -ItemType Directory -Path $work -Force | Out-Null

# Form scripts are started with Start-Process -WindowStyle Hidden, which applies SW_HIDE to the first window
# the process shows, and that is the form. Each form therefore calls ShowWindow(handle, SW_SHOWNOACTIVATE = 4)
# once Shown, so the form stays visible without taking focus; the console window stays hidden.
$formA = Join-Path $work 'form-a.ps1'
$formB = Join-Path $work 'form-b.ps1'
$formC = Join-Path $work 'form-c.ps1'
[IO.File]::WriteAllText($formA, @'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class ZenKitShow
{
    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int cmd);
}
"@
$form = New-Object System.Windows.Forms.Form
$form.Text = 'ZenKit window-guard test'
$form.Width = 360
$form.Height = 160
$form.Add_Shown({ [void][ZenKitShow]::ShowWindow($form.Handle, 4) })
[System.Windows.Forms.Application]::Run($form)
'@)
[IO.File]::WriteAllText($formB, @'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class ZenKitShow
{
    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int cmd);
}
"@
$form = New-Object System.Windows.Forms.Form
$form.Text = 'ZenKit window-guard test B'
$form.Width = 360
$form.Height = 160
$form.Add_Shown({
    [void][ZenKitShow]::ShowWindow($form.Handle, 4)
    [void][System.Windows.Forms.MessageBox]::Show($form, 'ZenKit window-guard test B dialog', 'ZenKit window-guard test B dialog')
})
[System.Windows.Forms.Application]::Run($form)
'@)
[IO.File]::WriteAllText($formC, @'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class ZenKitTaskModal
{
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int MessageBox(IntPtr hWnd, string text, string caption, uint type);
}
public static class ZenKitShow
{
    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int cmd);
}
"@
$form = New-Object System.Windows.Forms.Form
$form.Text = 'ZenKit window-guard test C'
$form.Width = 360
$form.Height = 160
$form.Add_Shown({
    [void][ZenKitShow]::ShowWindow($form.Handle, 4)
    [void][ZenKitTaskModal]::MessageBox([IntPtr]::Zero, 'ZenKit window-guard test C dialog', 'ZenKit window-guard test C dialog', 0x2000)
})
[System.Windows.Forms.Application]::Run($form)
'@)

$started = New-Object System.Collections.Generic.List[object]
$ownWatcher = $null
$failures = 0

function Start-TestProcess {
    param([string]$Script)
    $proc = Start-Process -FilePath 'powershell.exe' -ArgumentList @(
        '-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', $Script
    ) -PassThru -WindowStyle Hidden
    $started.Add($proc)
    return $proc
}

try {
    if (Test-WatcherHoldsMutex) {
        Write-Output 'An installed watcher already holds the mutex; relying on it.'
    }
    elseif ($UseInstalled) {
        Write-Case 'setup' 'FAIL' 'invalid setup: -UseInstalled but no watcher holds the mutex (install the task first)'
        exit 1
    }
    else {
        New-Item -ItemType Directory -Path $logDir -Force | Out-Null
        $watch = Join-Path $PSScriptRoot 'watch.ps1'
        $ownWatcher = Start-Process -FilePath 'powershell.exe' -ArgumentList @(
            '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $watch,
            '-LogDir', $logDir, '-StuckSeconds', "$StuckSeconds"
        ) -PassThru -WindowStyle Hidden
        $started.Add($ownWatcher)
        # On a busy machine the watcher can take several seconds to take the mutex: poll, but stop early if it exited.
        $ready = $false
        $deadline = (Get-Date).AddSeconds(30)
        do {
            if (Test-WatcherHoldsMutex) { $ready = $true; break }
            if ($ownWatcher.HasExited) { break }
            Start-Sleep -Milliseconds 300
        } while ((Get-Date) -lt $deadline)
        if (-not $ready) {
            Write-Case 'setup' 'FAIL' 'invalid setup: the started watcher did not take the mutex within 30 s'
            exit 1
        }
    }

    # Case A: a plain disabled window must be re-enabled within 15 s.
    $procA = Start-TestProcess $formA
    $hwndA = Wait-Window $procA.Id 'ZenKit window-guard test' 30
    if ($hwndA -eq [IntPtr]::Zero) {
        Write-Case 'A' 'FAIL' 'invalid setup: test window did not appear'
        $failures++
    }
    elseif (-not [ZenKitLiveWin]::IsEnabled($hwndA)) {
        Write-Case 'A' 'FAIL' 'invalid setup: window was disabled before the test'
        $failures++
    }
    else {
        [ZenKitLiveWin]::Disable($hwndA)
        if ([ZenKitLiveWin]::IsEnabled($hwndA)) {
            Write-Case 'A' 'FAIL' 'invalid setup: EnableWindow(false) did not disable the window'
            $failures++
        }
        else {
            $deadline = (Get-Date).AddSeconds(15)
            $enabled = $false
            do {
                Start-Sleep -Milliseconds 500
                if ([ZenKitLiveWin]::IsEnabled($hwndA)) { $enabled = $true; break }
            } while ((Get-Date) -lt $deadline)
            if ($enabled) { Write-Case 'A' 'PASS' 'window re-enabled by the guard within 15 s' }
            else { Write-Case 'A' 'FAIL' 'still disabled 15 s after it was disabled from outside'; $failures++ }
        }
    }

    # Cases B and C run in parallel. Their windows must STAY disabled: a legitimate modal is open.
    # Case D measures the watcher's CPU from here, so the watcher's own start-up (compiling the C# helper) is excluded.
    $cpuClock = $null
    $cpuStart = [TimeSpan]::Zero
    if ($ownWatcher) {
        $ownWatcher.Refresh()
        $cpuStart = $ownWatcher.TotalProcessorTime
        $cpuClock = [Diagnostics.Stopwatch]::StartNew()
    }

    $procB = Start-TestProcess $formB
    $procC = Start-TestProcess $formC
    $hwndB = Wait-Window $procB.Id 'ZenKit window-guard test B' 30
    $hwndC = Wait-Window $procC.Id 'ZenKit window-guard test C' 30

    $validB = $false
    $validC = $false
    if ($hwndB -eq [IntPtr]::Zero) {
        Write-Case 'B' 'FAIL' 'invalid setup: test window did not appear'
        $failures++
    }
    elseif (-not (Wait-Disabled $hwndB 10)) {
        Write-Case 'B' 'FAIL' 'invalid setup: the form was not disabled by the owned MessageBox'
        $failures++
    }
    else { $validB = $true }

    if ($hwndC -eq [IntPtr]::Zero) {
        Write-Case 'C' 'FAIL' 'invalid setup: test window did not appear'
        $failures++
    }
    elseif (-not (Wait-Disabled $hwndC 10)) {
        Write-Case 'C' 'FAIL' 'invalid setup: the form was not disabled by the task-modal MessageBox'
        $failures++
    }
    else { $validC = $true }

    if ($validB -or $validC) {
        Start-Sleep -Seconds 20
        if ($validB) {
            if ([ZenKitLiveWin]::IsEnabled($hwndB)) { Write-Case 'B' 'FAIL' 'owned MessageBox was broken: form re-enabled'; $failures++ }
            else { Write-Case 'B' 'PASS' 'form stayed disabled for 20 s under its owned MessageBox' }
        }
        if ($validC) {
            if ([ZenKitLiveWin]::IsEnabled($hwndC)) { Write-Case 'C' 'FAIL' 'task-modal MessageBox was broken: form re-enabled'; $failures++ }
            else { Write-Case 'C' 'PASS' 'form stayed disabled for 20 s under its task-modal MessageBox' }
        }
    }

    # Case D: at least 20 s of measurement, then the watcher's CPU share of one core.
    if ($cpuClock) {
        $rest = 20 - $cpuClock.Elapsed.TotalSeconds
        if ($rest -gt 0) { Start-Sleep -Milliseconds ([int][math]::Ceiling($rest * 1000)) }
        $cpuClock.Stop()
        $ownWatcher.Refresh()
        $seconds = $cpuClock.Elapsed.TotalSeconds
        $percent = 100 * ($ownWatcher.TotalProcessorTime - $cpuStart).TotalSeconds / $seconds
        $detail = 'watcher used {0:N2}% of one core over {1:N1} s (limit 2%)' -f $percent, $seconds
        if ($ownWatcher.HasExited) { Write-Case 'D' 'FAIL' 'the watcher exited during the measurement'; $failures++ }
        elseif ($percent -lt 2) { Write-Case 'D' 'PASS' $detail }
        else { Write-Case 'D' 'FAIL' $detail; $failures++ }
    }
    else {
        Write-Case 'D' 'SKIP' 'an installed watcher is in use; its CPU was not measured'
    }
}
finally {
    # Only the PIDs this script started are closed.
    foreach ($proc in $started) {
        try {
            if (-not $proc.HasExited) { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue }
        }
        catch { }
    }
    if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
}

if ($failures -gt 0) { exit 1 }
exit 0
