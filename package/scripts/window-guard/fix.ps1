# One-shot repair of frozen windows (DEM-ZNK-FEA-532): same plan as the watcher, no waiting.
param([string]$LogDir = (Join-Path $env:USERPROFILE '.zenkit\window-guard\log'))
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'WindowGuard.psm1') -Force

$windows = Get-WindowGuardSnapshot
$plan = Get-WindowGuardPlan -Windows $windows -State @{} -Now (Get-Date) -StuckSeconds 0
if (@($plan).Count -eq 0) {
    Write-Output 'Nenhuma janela travada.'
    exit 0
}
$failed = 0
foreach ($action in $plan) {
    $outcome = Invoke-WindowGuardAction -Action $action
    Write-WindowGuardLog -LogDir $LogDir -Action $action -Result $outcome.Result
    if ($outcome.Result -eq 'failed') { $failed++ }
    Write-Output ("{0} {1} (PID {2}): {3}" -f (Get-WindowGuardKindLabel -Kind $action.Kind),
        $action.ProcessName, $action.Pid, (Get-WindowGuardResultLabel -Result $outcome.Result))
}
if ($failed -gt 0) { exit 1 }
exit 0
