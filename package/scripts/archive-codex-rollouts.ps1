# Archive (not delete) Codex rollout JSONL older than 30 days.
# Usage: .\scripts\archive-codex-rollouts.ps1 [-CodexHome $env:USERPROFILE\.codex]
param(
  [string]$CodexHome = $(Join-Path $env:USERPROFILE ".codex"),
  [int]$KeepDays = 30
)

$ErrorActionPreference = "Stop"
$sessions = Join-Path $CodexHome "sessions"
$archiveRoot = Join-Path $CodexHome ("archive-rollouts-" + (Get-Date -Format "yyyyMM"))

if (-not (Test-Path $sessions)) {
  Write-Host "No sessions dir at $sessions"
  exit 0
}

$cutoff = (Get-Date).AddDays(-$KeepDays)
$targets = Get-ChildItem -Path $sessions -Recurse -Filter "rollout-*.jsonl" -File -ErrorAction SilentlyContinue |
  Where-Object { $_.LastWriteTime -lt $cutoff }

if (-not $targets) {
  Write-Host "Nothing to archive (cutoff $cutoff)."
  exit 0
}

foreach ($file in $targets) {
  $rel = $file.FullName.Substring($sessions.Length).TrimStart('\\', '/')
  $dest = Join-Path $archiveRoot $rel
  $destDir = Split-Path $dest -Parent
  New-Item -ItemType Directory -Force -Path $destDir | Out-Null
  Move-Item -LiteralPath $file.FullName -Destination $dest -Force
  Write-Host "Archived $rel"
}

Write-Host "Archived $($targets.Count) rollout file(s) under $archiveRoot"
