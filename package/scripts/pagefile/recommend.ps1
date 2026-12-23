<#
.SYNOPSIS
  Recommends a fixed pagefile size from N days of measure.ps1 samples.
  size = max(4 GB, p99(commit) * 1.20 - RAM). Exit 0 = safe, 2 = not safe.
#>
param(
    [int]$Days = 7,
    [double]$Margin = 0.20,
    [int]$MinSamples = 96,
    [string]$DataFile,
    [switch]$AsJson
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'PagefileSizing.psm1') -Force

if (-not $DataFile) { $DataFile = Join-Path (Get-DefaultDataDir) 'pagefile.jsonl' }
$samples = Read-PagefileSamples -Path $DataFile -Days $Days
if ($samples.Count -eq 0) {
    Write-Output "[X] No samples in $DataFile (last $Days days). Run measure.ps1 first."
    exit 2
}

$timestamps = $samples | ForEach-Object { [datetime]$_.ts }
$span = (($timestamps | Measure-Object -Maximum).Maximum - ($timestamps | Measure-Object -Minimum).Minimum).TotalDays
$ram = [double]($samples[-1].ramBytes)

$result = Get-PagefileRecommendation -CommitSamplesBytes ($samples | ForEach-Object { [double]$_.committedBytes }) `
    -RamBytes $ram -Margin $Margin -CoveredDays $span -RequiredDays $Days -MinSamples $MinSamples
$result | Add-Member CurrentAllocMB ([int64]$samples[-1].pagefileAllocMB)
$result | Add-Member PagefilePeakUsedMB ([int64](($samples | Measure-Object pagefilePeakMB -Maximum).Maximum))

if ($AsJson) {
    $result | ConvertTo-Json -Depth 5
    exit $(if ($result.IsSafe) { 0 } else { 2 })
}
$result | Format-List | Out-String | Write-Output
$verdict = if ($result.IsSafe) { '[OK] SAFE to apply' } else { '[WARN] NOT SAFE: ' + ($result.Reasons -join '; ') }
Write-Output $verdict
exit $(if ($result.IsSafe) { 0 } else { 2 })
