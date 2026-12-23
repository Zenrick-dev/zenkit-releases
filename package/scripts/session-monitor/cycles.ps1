<#
.SYNOPSIS
  Measures memory/process orphans across repeated command cycles. Only waits on processes it starts.
#>
param(
    [int]$Cycles = 3,
    [Parameter(Mandatory)]
    [string]$Command,
    [int]$SettleSeconds = 60,
    [int]$IntervalSeconds = 30,
    [string]$OutDir = (Join-Path $env:LOCALAPPDATA 'zenkit\agent-cost')
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'SessionMonitor.psm1') -Force

if (-not $Command.Trim()) {
    Write-Error 'Refusing empty -Command'
}

function Get-ProcessSnapshot {
    $memoryByPid = @{}
    foreach ($gp in @(Get-Process -ErrorAction SilentlyContinue)) {
        $memoryByPid[$gp.Id] = @{
            PrivateMemorySize64 = [int64]$gp.PrivateMemorySize64
            WorkingSet64        = [int64]$gp.WorkingSet64
        }
    }
    $cim = @(Get-CimInstance Win32_Process)
    @($cim | ForEach-Object { ConvertTo-ProcessRecord -CimProcess $_ -MemoryByPid $memoryByPid })
}

function Sum-PrivateMb([object[]]$Processes) {
    $sum = [int64]0
    foreach ($p in $Processes) { $sum += [int64]$p.PagedBytes }
    [math]::Round($sum / 1MB, 1)
}

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$started = Get-Date
$results = [System.Collections.Generic.List[object]]::new()

for ($i = 1; $i -le $Cycles; $i++) {
    $baseline = @(Get-ProcessSnapshot)
    $baselinePids = @{}
    foreach ($p in $baseline) { $baselinePids[$p.Pid] = $true }
    $beforeMb = Sum-PrivateMb $baseline

    $proc = Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', $Command -PassThru -Wait -NoNewWindow

    $afterRun = @(Get-ProcessSnapshot)
    $settleEnd = (Get-Date).AddSeconds($SettleSeconds)
    $samples = [System.Collections.Generic.List[object]]::new()
    while ((Get-Date) -lt $settleEnd) {
        $snap = @(Get-ProcessSnapshot)
        $samples.Add([pscustomobject]@{ ts = (Get-Date).ToUniversalTime().ToString('o'); private_mb = (Sum-PrivateMb $snap) })
        Start-Sleep -Seconds $IntervalSeconds
    }

    $final = @(Get-ProcessSnapshot)
    $afterMb = Sum-PrivateMb $final
    $newPids = @($final | Where-Object { -not $baselinePids.ContainsKey($_.Pid) })
    $orphanChildren = @($newPids | ForEach-Object {
        [pscustomobject]@{
            pid        = $_.Pid
            name       = $_.Name
            private_mb = [math]::Round([int64]$_.PagedBytes / 1MB, 1)
        }
    })
    $mcpLeft = @(Get-OrphanMcp -Processes $final -Now (Get-Date))

    $results.Add([ordered]@{
        cycle           = $i
        command         = Format-CommandLine $Command
        exit_code       = $proc.ExitCode
        private_mb_before = $beforeMb
        private_mb_after  = $afterMb
        orphan_children = $orphanChildren
        orphan_mcp      = $mcpLeft
        samples         = $samples.ToArray()
    })
}

$outPath = Join-Path $OutDir ('cycles-{0:yyyy-MM-ddTHHmmss}.json' -f $started)
[ordered]@{
    started = $started.ToUniversalTime().ToString('o')
    cycles  = $Cycles
    command = Format-CommandLine $Command
    results = $results.ToArray()
} | ConvertTo-Json -Depth 8 | Set-Content -Path $outPath -Encoding utf8

Write-Output "[OK] cycles summary -> $outPath"
foreach ($r in $results) {
    Write-Output ("cycle {0}: before={1} MB after={2} MB orphans={3} mcp_orphans={4}" -f $r.cycle, $r.private_mb_before, $r.private_mb_after, @($r.orphan_children).Count, @($r.orphan_mcp).Count)
}