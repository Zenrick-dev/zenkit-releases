<#
.SYNOPSIS
  Samples process groups for peak/agent-cost analysis. Read-only; never terminates processes.
#>
param(
    [int]$IntervalSeconds = 30,
    [int]$Minutes = 10,
    [string]$OutDir = (Join-Path $env:LOCALAPPDATA 'zenkit\agent-cost'),
    [switch]$Once,
    [string]$Tag = ''
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'SessionMonitor.psm1') -Force

function Get-MemorySnapshot {
    $os = Get-CimInstance Win32_OperatingSystem
    [ordered]@{
        free_physical_mb = [math]::Round([int64]$os.FreePhysicalMemory * 1KB / 1MB, 1)
        commit_mb        = [math]::Round(([int64]$os.TotalVisibleMemorySize - [int64]$os.FreePhysicalMemory) * 1KB / 1MB, 1)
        commit_limit_mb  = [math]::Round([int64]$os.TotalVisibleMemorySize * 1KB / 1MB, 1)
    }
}

function Write-SampleLine([string]$Path, [hashtable]$Payload) {
    $json = $Payload | ConvertTo-Json -Depth 8 -Compress
    $stream = [IO.File]::Open($Path, [IO.FileMode]::Append, [IO.FileAccess]::Write, [IO.FileShare]::Read)
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes($json + "`n")
        $stream.Write($bytes, 0, $bytes.Length)
        $stream.Flush()
    }
    finally {
        $stream.Dispose()
    }
}

function Collect-Sample {
    param([datetime]$Now, [string]$TagText)
    $memoryByPid = @{}
    foreach ($gp in @(Get-Process -ErrorAction SilentlyContinue)) {
        $memoryByPid[$gp.Id] = @{
            PrivateMemorySize64 = [int64]$gp.PrivateMemorySize64
            WorkingSet64        = [int64]$gp.WorkingSet64
        }
    }
    $cim = @(Get-CimInstance Win32_Process)
    $processes = @($cim | ForEach-Object { ConvertTo-ProcessRecord -CimProcess $_ -MemoryByPid $memoryByPid })
    $byPid = @{}
    foreach ($p in $processes) { $byPid[$p.Pid] = $p }
    $windowKeys = @(Get-OpencodeWindowKey -Processes $processes)
    $claudeSessions = @($processes | Where-Object { Test-IsSessionAgent $_ }).Count

    $sessionKeyByPid = @{}
    foreach ($session in @(Find-SessionRoots -Processes $processes)) {
        $tree = @(Get-ProcessTree -Root $session.Root -Processes $processes)
        $key = Get-SessionKey $session.Root
        foreach ($node in $tree) { $sessionKeyByPid[$node.Pid] = $key }
    }

    $groups = [System.Collections.Generic.List[object]]::new()
    foreach ($p in $processes) {
        $wk = $null
        foreach ($rootKey in $windowKeys) {
            if ($rootKey -notmatch '^(\d+):') { continue }
            $rootPid = [int]$Matches[1]
            if ($p.Pid -eq $rootPid) { $wk = $rootKey; break }
            $walker = $p
            $guard = 0
            while ($byPid.ContainsKey($walker.ParentPid) -and $guard -lt 64) {
                $guard++
                if ($walker.ParentPid -eq $rootPid) { $wk = $rootKey; break }
                if ($walker.ParentPid -eq $walker.Pid) { break }
                $walker = $byPid[$walker.ParentPid]
            }
        }
        $sk = $null
        if ($sessionKeyByPid.ContainsKey($p.Pid)) { $sk = $sessionKeyByPid[$p.Pid] }
        $groups.Add([ordered]@{
            pid          = $p.Pid
            ppid         = $p.ParentPid
            name         = $p.Name
            path         = $p.Path
            kind         = Get-ProcessCostKind $p
            private_mb   = [math]::Round([int64]$p.PagedBytes / 1MB, 1)
            ws_mb        = [math]::Round([int64]$p.WorkingSetBytes / 1MB, 1)
            window_key   = $wk
            session_key  = $sk
        })
    }

    $sorted = @($groups | Sort-Object private_mb -Descending)
    $truncated = $false
    if ($sorted.Count -gt 400) {
        $sorted = @($sorted | Select-Object -First 400)
        $truncated = $true
    }

    [ordered]@{
        ts      = $Now.ToUniversalTime().ToString('o')
        tag     = $TagText
        mem     = Get-MemorySnapshot
        windows = [ordered]@{ opencode = $windowKeys; claude_session_count = $claudeSessions }
        groups  = $sorted
        groups_truncated = $truncated
    }
}

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$logPath = Join-Path $OutDir ('peak-{0:yyyy-MM-dd}.jsonl' -f (Get-Date))

if ($Once) {
    $line = Collect-Sample -Now (Get-Date) -TagText $Tag
    Write-SampleLine -Path $logPath -Payload $line
    exit 0
}

$end = (Get-Date).AddMinutes($Minutes)
while ((Get-Date) -lt $end) {
    $line = Collect-Sample -Now (Get-Date) -TagText $Tag
    Write-SampleLine -Path $logPath -Payload $line
    Start-Sleep -Seconds $IntervalSeconds
}