<# Registers a per-user scheduled task running collect.ps1 every 15 min. No admin needed. #>
param([string]$TaskName = 'ZenKit-SessionMonitor', [int]$IntervalMinutes = 15)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$collector = Join-Path $PSScriptRoot 'collect.ps1'
$pwshCommand = Get-Command pwsh -ErrorAction SilentlyContinue
$shell = if ($pwshCommand) { $pwshCommand.Source } else { 'powershell.exe' }
$arguments = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$collector`""

$action = New-ScheduledTaskAction -Execute $shell -Argument $arguments
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes $IntervalMinutes)
$userId = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 5) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Write-Output "[OK] task '$TaskName' registered for $userId, every $IntervalMinutes min"
