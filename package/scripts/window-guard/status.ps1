# Read-only status of the window guard (DEM-ZNK-FEA-532). Changes nothing.
param(
    [switch]$Json,
    [string]$TaskName = 'ZenKit-WindowGuard',
    [string]$LogDir = (Join-Path $env:USERPROFILE '.zenkit\window-guard\log')
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'WindowGuard.psm1') -Force

$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
$taskState = if (-not $task) { 'not installed' } elseif ($task.State -eq 'Running') { 'running' } else { 'installed' }
$nvmState = Get-NvmBashBlockState

# The plan gets the whole snapshot, so a window with a legitimate enabled modal is judged in context.
$all = @(Get-WindowGuardSnapshot)
$plan = @(Get-WindowGuardPlan -Windows $all -State @{} -Now (Get-Date) -StuckSeconds 0)
$disabled = @($all | Where-Object { $_.Visible -and -not $_.Enabled })
$windows = foreach ($w in $disabled) {
    $action = $plan | Where-Object { [long]$_.Hwnd -eq [long]$w.Hwnd -and [int]$_.Pid -eq [int]$w.Pid } |
        Select-Object -First 1
    $kind = if ($action) { [string]$action.Kind } else { 'none' }
    [pscustomobject]@{
        ProcessName = $w.ProcessName
        Pid         = $w.Pid
        Title       = $w.Title
        WouldDo     = if ($action) { $kind } else { 'nothing (modal, overlay or ignored)' }
        Label       = Get-WindowGuardKindLabel -Kind $kind
    }
}

$lastLog = @()
$latest = Get-ChildItem -LiteralPath $LogDir -Filter '*.jsonl' -File -ErrorAction SilentlyContinue |
    Sort-Object Name | Select-Object -Last 1
if ($latest) { $lastLog = @(Get-Content -LiteralPath $latest.FullName -Tail 5) }

if ($Json) {
    [pscustomobject]@{
        task            = $taskState
        nvmBashBlock    = $nvmState
        disabledWindows = @($windows | Select-Object ProcessName, Pid, Title, WouldDo)
        lastLog         = $lastLog
    } | ConvertTo-Json -Depth 5
    exit 0
}

$taskLabel = switch ($taskState) {
    'running' { 'em execucao' }
    'installed' { 'instalada, parada' }
    default { 'nao instalada' }
}
Write-Output "Tarefa ZenKit-WindowGuard: $taskLabel"
Write-Output "Bloqueio do nvm no Git Bash: $(Get-NvmBashBlockLabel -State $nvmState)"
if (@($windows).Count -eq 0) {
    Write-Output 'Janelas desabilitadas visiveis: nenhuma.'
}
else {
    Write-Output 'Janelas desabilitadas visiveis:'
    foreach ($w in $windows) {
        Write-Output ("  {0} (PID {1}) '{2}': previsao: {3}" -f $w.ProcessName, $w.Pid, $w.Title, $w.Label)
    }
}
Write-Output 'Ultimas linhas do log:'
if ($lastLog.Count -eq 0) { Write-Output '  (sem registros)' }
foreach ($line in $lastLog) { Write-Output "  $line" }
