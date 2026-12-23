# Resident watcher for frozen windows (DEM-ZNK-FEA-532). Started by the ZenKit-WindowGuard task.
param(
    [switch]$Once,
    [int]$IntervalSeconds = 3,
    [int]$StuckSeconds = 10,
    [string]$LogDir = (Join-Path $env:USERPROFILE '.zenkit\window-guard\log')
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'WindowGuard.psm1') -Force

# Single instance: -Once is a manual pass and never takes the mutex.
$mutex = $null
$owned = $false
if (-not $Once) {
    $mutex = New-Object System.Threading.Mutex($false, 'Local\ZenKitWindowGuard')
    try {
        $owned = $mutex.WaitOne(0)
    }
    catch [System.Threading.AbandonedMutexException] {
        $owned = $true
    }
    if (-not $owned) {
        $mutex.Dispose()
        exit 0
    }
}

$state = @{}
$lastError = $null
try {
    do {
        try {
            # Cheap pass: with no tracked window and no candidate, a full snapshot would change nothing.
            if ($state.Count -gt 0 -or (Test-WindowGuardCandidate)) {
                $windows = Get-WindowGuardSnapshot
                $plan = Get-WindowGuardPlan -Windows $windows -State $state -Now (Get-Date) -StuckSeconds $StuckSeconds
                foreach ($action in $plan) {
                    $outcome = Invoke-WindowGuardAction -Action $action
                    Write-WindowGuardLog -LogDir $LogDir -Action $action -Result $outcome.Result
                }
            }
            $lastError = $null
        }
        catch {
            # One failing iteration is logged and the loop goes on. A persistent failure is logged
            # once: again only when its message changes, and the dedupe resets after a good iteration.
            $message = [string]$_.Exception.Message
            if ($message -ne $lastError) {
                $lastError = $message
                $failure = [pscustomobject]@{ Kind = 'error'; Hwnd = 0; Pid = 0; ProcessName = ''; Reason = $message }
                try { Write-WindowGuardLog -LogDir $LogDir -Action $failure -Result 'error' } catch { }
            }
        }
        if (-not $Once) { Start-Sleep -Seconds $IntervalSeconds }
    } while (-not $Once)
}
finally {
    if ($owned) { $mutex.ReleaseMutex() }
    if ($mutex) { $mutex.Dispose() }
}
