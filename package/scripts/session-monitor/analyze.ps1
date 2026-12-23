<#
.SYNOPSIS
  Idle-time distribution (p50/p90/p99) and memory held by idle sessions, from collector JSONL.
#>
param(
    [string]$InputDir = (Join-Path $env:LOCALAPPDATA 'zenkit\session-monitor'),
    [double]$IdleThresholdMinutes = 60,
    [double]$ActiveCpuSecondsPerMinute = 1.0
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'SessionMonitor.psm1') -Force

$records = [System.Collections.Generic.List[object]]::new()
$skipped = 0
foreach ($file in @(Get-ChildItem -LiteralPath $InputDir -File | Where-Object Name -match '^\d{4}-\d{2}-\d{2}\.jsonl$' | Sort-Object Name)) {
    foreach ($line in @(Get-Content -LiteralPath $file.FullName)) {
        if (-not $line.Trim()) { continue }
        $record = $null
        try { $record = ConvertFrom-Json -InputObject $line } catch { $record = $null }
        if ($record -and $record.PSObject.Properties['session_key']) { $records.Add($record) } else { $skipped++ }
    }
}
if ($skipped -gt 0) { Write-Warning "[WARN] skipped $skipped malformed line(s)" }
if ($records.Count -eq 0) { Write-Output '[i] no samples'; return }
$records = $records.ToArray()

$sessions = @(Get-SessionSummary -Records $records -ActiveCpuSecondsPerMinute $ActiveCpuSecondsPerMinute)
$idle = [double[]]@($sessions | ForEach-Object { $_.idle_min })
$latestTs = ($sessions | Measure-Object last_seen -Maximum).Maximum
$stale = @($sessions | Where-Object { $_.idle_min -ge $IdleThresholdMinutes -and $_.last_seen -eq $latestTs })
$pagedHeld = 0.0
foreach ($s in $stale) { $pagedHeld += [double]$s.paged_mb }
$pagedHeld = [math]::Round($pagedHeld, 1)

Write-Output ('Sessions: {0}  Samples: {1}' -f $sessions.Count, $records.Count)
Write-Output ('Idle minutes  p50={0}  p90={1}  p99={2}' -f (Get-Percentile $idle 50), (Get-Percentile $idle 90), (Get-Percentile $idle 99))
Write-Output ('Alive sessions idle >= {0} min: {1}, paged memory held: {2} MB' -f $IdleThresholdMinutes, $stale.Count, $pagedHeld)
$stale | Sort-Object paged_mb -Descending |
    Format-Table session_key, host, kind, idle_min, paged_mb, working_set_mb, process_count, client_id_source, session_client_id -AutoSize |
    Out-String -Width 220

$hasCost = @($records | Where-Object { $_.PSObject.Properties['cost'] }).Count -gt 0
if ($hasCost) {
    $costRows = [System.Collections.Generic.List[object]]::new()
    foreach ($s in $sessions) {
        $latest = @($records | Where-Object { $_.session_key -eq $s.session_key } | Sort-Object { [datetime]$_.ts })[-1]
        if (-not $latest -or -not $latest.PSObject.Properties['cost']) { continue }
        $c = $latest.cost
        $orphans = 0
        if ($latest.PSObject.Properties['orphan_mcp'] -and $latest.orphan_mcp) {
            $orphans = @($latest.orphan_mcp).Count
        }
        $costRows.Add([pscustomobject]@{
            session_key = $s.session_key
            host        = $s.host
            kind        = $s.kind
            idle_min    = $s.idle_min
            agent_mb    = [double]$c.agent_mb
            bridge_mb   = [double]$c.bridge_mb
            mcp_mb      = [double]$c.mcp_mb
            python_mb   = [double]$c.python_mb
            other_mb    = [double]$c.other_mb
            orphans     = $orphans
        })
    }
    if ($costRows.Count -gt 0) {
        Write-Output ''
        Write-Output 'Session cost (latest sample per session_key, private MB by kind):'
        $costRows | Sort-Object { $_.bridge_mb + $_.mcp_mb } -Descending |
            Format-Table session_key, host, kind, idle_min, agent_mb, bridge_mb, mcp_mb, python_mb, other_mb, orphans -AutoSize |
            Out-String -Width 220
        $idleBridgeMcp = 0.0
        foreach ($row in $costRows) {
            $sess = @($sessions | Where-Object {
                $_.session_key -eq $row.session_key -and $_.idle_min -ge $IdleThresholdMinutes -and $_.last_seen -eq $latestTs
            })
            if ($sess.Count -gt 0) { $idleBridgeMcp += $row.bridge_mb + $row.mcp_mb }
        }
        $idleBridgeMcp = [math]::Round($idleBridgeMcp, 1)
        Write-Output ("Bridge+MCP private MB held by sessions idle >= {0} min (at latest snapshot): {1} MB" -f $IdleThresholdMinutes, $idleBridgeMcp)
    }
}

$orphanLines = [System.Collections.Generic.List[object]]::new()
foreach ($r in $records) {
    if (-not $r.PSObject.Properties['orphan_mcp']) { continue }
    foreach ($o in @($r.orphan_mcp)) {
        if ($o) { $orphanLines.Add($o) }
    }
}
if ($orphanLines.Count -gt 0) {
    Write-Output ''
    Write-Output 'Orphan MCP launchers (from samples with orphan_mcp field):'
    $orphanLines |
        Sort-Object age_min -Descending |
        Select-Object -Unique server, pid, parent_pid, age_min, private_mb |
        Format-Table -AutoSize |
        Out-String -Width 120
}
