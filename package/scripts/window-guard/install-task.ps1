# Installs the per-user window guard task (DEM-ZNK-FEA-532). No admin needed.
# Runtime files are copied to InstallDir, so deleting this repository or worktree cannot break the task.
param(
    [string]$TaskName = 'ZenKit-WindowGuard',
    [string]$InstallDir = (Join-Path $env:USERPROFILE '.zenkit\window-guard\bin'),
    [switch]$SkipNvm
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$runtimeFiles = @('WindowNative.cs', 'WindowGuard.psm1', 'watch.ps1', 'status.ps1', 'fix.ps1', 'nvm-bash-block.sh')

# A reinstall must not overwrite files a running watcher is using. The stop returns before the old
# process is gone, and a new watcher exits at once while the old one still holds the mutex.
if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Import-Module (Join-Path $PSScriptRoot 'WindowGuard.psm1') -Force
    if (-not (Wait-WindowGuardStopped)) {
        Write-Output '[!] o vigia anterior ainda nao encerrou; o novo pode levar ate 5 min para assumir'
    }
}

New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
foreach ($file in $runtimeFiles) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination (Join-Path $InstallDir $file) -Force
}

$watch = Join-Path $InstallDir 'watch.ps1'
$arguments = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$watch`""
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arguments
# Only a -Once trigger with a 5 min repetition: it revives the watcher within 5 min of a stop.
# No logon trigger: registering one can require admin rights.
$userId = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)
$principal = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel Limited
# Priority 4 is the Normal class. The default (7, BelowNormal) starves the watcher when the machine is busy.
$settings = New-ScheduledTaskSettingsSet -Priority 4 -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -Hidden

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName
Write-Output "[OK] tarefa '$TaskName' registrada e iniciada (runtime: $InstallDir)"

if ($SkipNvm) {
    Write-Output '[i] bloqueio do nvm ignorado (-SkipNvm)'
}
else {
    Import-Module (Join-Path $InstallDir 'WindowGuard.psm1') -Force
    $nvm = Install-NvmBashBlock
    Write-Output "[OK] bloqueio do nvm: $(Get-NvmOutcomeLabel -Outcome $nvm)"
}
