<#
.SYNOPSIS
  Writes the golden output of collect.ps1's record logic for one fixture process table.
  The TypeScript Probe session module (probe-sessions.ts) is tested against this file, so that
  both produce the same records from the same input. Read-only; no process is touched.
.PARAMETER FixturePath  processes.json (now, state, processes as CIM-like rows)
.PARAMETER OutPath      golden JSON to write
#>
param(
    [Parameter(Mandatory)][string]$FixturePath,
    [Parameter(Mandatory)][string]$OutPath
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'SessionMonitor.psm1') -Force

$fixture = Get-Content -LiteralPath $FixturePath -Raw | ConvertFrom-Json -DateKind String
$now = [DateTimeOffset]::Parse([string]$fixture.now, [Globalization.CultureInfo]::InvariantCulture).LocalDateTime

# Same shape as the Win32_Process rows collect.ps1 receives (CreationDate as a DateTime).
$cim = foreach ($row in $fixture.processes) {
    [pscustomobject]@{
        ProcessId       = [uint32]$row.ProcessId
        ParentProcessId = [uint32]$row.ParentProcessId
        Name            = [string]$row.Name
        ExecutablePath  = [string]$row.ExecutablePath
        CommandLine     = [string]$row.CommandLine
        CreationDate    = [Management.ManagementDateTimeConverter]::ToDateTime([string]$row.CreationDate)
        PrivatePageCount = [uint64]$row.PrivatePageCount
        WorkingSetSize  = [uint64]$row.WorkingSetSize
        KernelModeTime  = [uint64]$row.KernelModeTime
        UserModeTime    = [uint64]$row.UserModeTime
    }
}

# collect.ps1 with Get-Process unavailable: no MemoryByPid, so the CIM values are used.
$memoryByPid = @{}
$processes = @($cim | ForEach-Object { ConvertTo-ProcessRecord -CimProcess $_ -MemoryByPid $memoryByPid })

$previous = @{}
foreach ($prop in $fixture.state.PSObject.Properties) { $previous[$prop.Name] = [int64]$prop.Value }

$orphanMcpTop = @(Get-OrphanMcp -Processes $processes -Now $now | Select-Object -First 5)
$samples = @(foreach ($session in @(Find-SessionRoots -Processes $processes)) {
    $tree = @(Get-ProcessTree -Root $session.Root -Processes $processes)
    $sample = New-SessionSample -Session $session -Tree $tree -Now $now -PreviousTicks $previous[(Get-SessionKey $session.Root)]
    $cost = Get-SessionCost -Session $session -Tree $tree
    $sample.cost = $cost
    $sample.orphan_mcp = @($orphanMcpTop)
    $sample
})

$apps = [pscustomobject]@{ ts = $now.ToUniversalTime().ToString('o'); apps = @(Get-TopApps -Processes $processes) }
$newState = @{}
foreach ($s in $samples) { $newState[$s.session_key] = $s.cpu_ticks }

$golden = [ordered]@{
    samples = @($samples | ForEach-Object { $_ })
    orphan_mcp = $orphanMcpTop
    apps = $apps
    state = $newState
}
$golden | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $OutPath -Encoding utf8
Write-Output "[OK] golden -> $OutPath"
