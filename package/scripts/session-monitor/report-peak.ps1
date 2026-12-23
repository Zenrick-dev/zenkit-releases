<#
.SYNOPSIS
  Summarizes peak-*.jsonl agent-cost samples.
#>
param(
    [string]$InputDir = (Join-Path $env:LOCALAPPDATA 'zenkit\agent-cost'),
    [int]$LastMinutes = 60,
    [switch]$Json
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'SessionMonitor.psm1') -Force

$cutoff = [DateTimeOffset]::UtcNow.AddMinutes(-$LastMinutes)
$records = [System.Collections.Generic.List[object]]::new()
foreach ($file in @(Get-ChildItem -LiteralPath $InputDir -Filter 'peak-*.jsonl' -ErrorAction SilentlyContinue)) {
    foreach ($line in @(Get-Content -LiteralPath $file.FullName)) {
        if (-not $line.Trim()) { continue }
        $row = $null
        try { $row = ConvertFrom-Json -InputObject $line } catch { continue }
        if (-not $row.ts) { continue }
        # pwsh 7 maps JSON ts to [datetime]; casting to string is locale-specific and breaks Parse under pt-BR.
        $rawTs = $row.ts
        if ($rawTs -is [datetime]) {
            $tsUtc = [DateTimeOffset]::new($rawTs.ToUniversalTime()).UtcDateTime
        } elseif ($rawTs -is [DateTimeOffset]) {
            $tsUtc = $rawTs.UtcDateTime
        } else {
            $tsUtc = [DateTimeOffset]::Parse(
                [string]$rawTs,
                [Globalization.CultureInfo]::InvariantCulture,
                [Globalization.DateTimeStyles]::RoundtripKind
            ).UtcDateTime
        }
        if ($tsUtc -lt $cutoff.UtcDateTime) { continue }
        $records.Add($row)
    }
}

if ($records.Count -eq 0) {
    if ($Json) { Write-Output '{"samples":0}' }
    else { Write-Output '[i] no peak samples in window' }
    exit 0
}

$arr = $records.ToArray()
$windowCount = @($arr | ForEach-Object { $_.windows.opencode } | ForEach-Object { $_ } | Sort-Object -Unique).Count
if ($windowCount -eq 0) {
    $windowCount = @($arr[-1].windows.opencode).Count
}

$byKind = @(Get-PeakByGroup -Records $arr -Key kind -WindowSeconds 60)
$byPath = @(Get-PeakByGroup -Records $arr -Key path -WindowSeconds 60 | Select-Object -First 10)

$report = [ordered]@{
    samples           = $arr.Count
    window_count      = $windowCount
    peak_by_kind      = $byKind
    peak_by_path_top10 = $byPath
    last_ts           = [string]$arr[-1].ts
}

if ($Json) {
    Write-Output ($report | ConvertTo-Json -Depth 6)
    exit 0
}

Write-Output ("Peak samples: {0}  OpenCode window keys (unique in window): {1}" -f $arr.Count, $windowCount)
Write-Output 'Peak private MB by kind (single-snapshot max):'
$byKind | Format-Table value, peak_mb, retention_mb, samples, peak_ts -AutoSize | Out-String -Width 200
Write-Output 'Peak private MB by executable path (top 10):'
$byPath | Format-Table value, peak_mb, retention_mb, samples -AutoSize | Out-String -Width 200