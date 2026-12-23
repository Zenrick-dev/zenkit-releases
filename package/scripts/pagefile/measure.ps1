<#
.SYNOPSIS
  Read-only sampler: commit charge, commit limit and pagefile usage -> JSONL.
.DESCRIPTION
  One sample per run by default (schedule it every 15 min), or -Watch to loop.
  Writes to %LOCALAPPDATA%\zenkit\session-monitor\pagefile.jsonl (next to the F0 collector).
  Never changes system state.
#>
param(
    [switch]$Watch,
    [int]$IntervalMinutes = 15,
    [string]$OutDir
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'PagefileSizing.psm1') -Force

if (-not $OutDir) { $OutDir = Get-DefaultDataDir }
$null = New-Item -ItemType Directory -Force -Path $OutDir
$outFile = Join-Path $OutDir 'pagefile.jsonl'

function Get-PagefileSample {
    $counters = (Get-Counter '\Memory\Committed Bytes', '\Memory\Commit Limit').CounterSamples
    $committed = ($counters | Where-Object Path -like '*committed bytes').CookedValue
    $limit = ($counters | Where-Object Path -like '*commit limit').CookedValue
    $usage = @(Get-CimInstance Win32_PageFileUsage)
    $os = Get-CimInstance Win32_OperatingSystem
    [ordered]@{
        ts                = (Get-Date).ToUniversalTime().ToString('o')
        committedBytes    = [int64]$committed
        commitLimitBytes  = [int64]$limit
        ramBytes          = [int64]$os.TotalVisibleMemorySize * 1KB
        pagefileAllocMB   = [int64](($usage | Measure-Object AllocatedBaseSize -Sum).Sum)
        pagefileUsedMB    = [int64](($usage | Measure-Object CurrentUsage -Sum).Sum)
        pagefilePeakMB    = [int64](($usage | Measure-Object PeakUsage -Sum).Sum)
    }
}

do {
    $line = Get-PagefileSample | ConvertTo-Json -Compress -Depth 3
    Add-Content -Path $outFile -Value $line -Encoding utf8
    Write-Output $line
    if ($Watch) { Start-Sleep -Seconds ($IntervalMinutes * 60) }
} while ($Watch)
