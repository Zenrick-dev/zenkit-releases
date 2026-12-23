<#
.SYNOPSIS
  Read-only collector: one JSONL line per agent session (claude/opencode tree, orphan MCP).
  NEVER terminates processes. Output: %LOCALAPPDATA%\zenkit\session-monitor\YYYY-MM-DD.jsonl
#>
param(
    [string]$OutputDir = (Join-Path $env:LOCALAPPDATA 'zenkit\session-monitor'),
    [int]$RetentionDays = 14,
    [switch]$PassThru
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'SessionMonitor.psm1') -Force

function Read-PreviousTicks([string]$StatePath) {
    $state = @{}
    if (-not (Test-Path $StatePath)) { return $state }
    try { (Get-Content $StatePath -Raw | ConvertFrom-Json).PSObject.Properties | ForEach-Object { $state[$_.Name] = [int64]$_.Value } }
    catch { Write-Warning "[WARN] state unreadable, CPU delta reset: $_" }
    return $state
}

New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null
$now = Get-Date
$statePath = Join-Path $OutputDir 'state.json'
$previous = Read-PreviousTicks $statePath

$memoryByPid = @{}
foreach ($gp in @(Get-Process -ErrorAction SilentlyContinue)) {
    $memoryByPid[$gp.Id] = @{
        PrivateMemorySize64 = [int64]$gp.PrivateMemorySize64
        WorkingSet64        = [int64]$gp.WorkingSet64
    }
}

$cim = @(Get-CimInstance Win32_Process)
$processes = @($cim | ForEach-Object { ConvertTo-ProcessRecord -CimProcess $_ -MemoryByPid $memoryByPid })
$orphanMcpTop = @(Get-OrphanMcp -Processes $processes -Now $now | Select-Object -First 5)

$samples = @(foreach ($session in @(Find-SessionRoots -Processes $processes)) {
    $tree = @(Get-ProcessTree -Root $session.Root -Processes $processes)
    $sample = New-SessionSample -Session $session -Tree $tree -Now $now -PreviousTicks $previous[(Get-SessionKey $session.Root)]
    $cost = Get-SessionCost -Session $session -Tree $tree
    $sample.cost = $cost
    $sample.orphan_mcp = @($orphanMcpTop)
    $sample
})

$logPath = Join-Path $OutputDir ('{0:yyyy-MM-dd}.jsonl' -f $now)
$lines = @($samples | ForEach-Object { $_ | ConvertTo-Json -Depth 6 -Compress })
if ($lines.Count -gt 0) { Add-Content -Path $logPath -Value $lines -Encoding utf8 }

$apps = [pscustomobject]@{ ts = $now.ToUniversalTime().ToString('o'); apps = @(Get-TopApps -Processes $processes) }
Add-Content -Path (Join-Path $OutputDir ('apps-{0:yyyy-MM-dd}.jsonl' -f $now)) -Value ($apps | ConvertTo-Json -Depth 4 -Compress) -Encoding utf8

$newState = @{}
foreach ($s in $samples) { $newState[$s.session_key] = $s.cpu_ticks }
$newState | ConvertTo-Json -Depth 3 | Set-Content -Path $statePath -Encoding utf8

$existing = @(Get-ChildItem $OutputDir -Filter '*.jsonl' | Select-Object -ExpandProperty Name)
foreach ($old in @(Get-ExpiredLogFiles -FileNames $existing -Today $now -RetentionDays $RetentionDays)) {
    Remove-Item -LiteralPath (Join-Path $OutputDir $old)
}

Write-Output ('[OK] {0} sessions -> {1}' -f $samples.Count, $logPath)
if ($PassThru) { $samples }
