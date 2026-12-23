<# Registers per-user ZenKit-McpReaper (dry-run by default). No admin. #>
param(
    [string]$TaskName = 'ZenKit-McpReaper',
    [int]$IntervalMinutes = 15,
    [switch]$Apply
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$reaper = Join-Path $PSScriptRoot 'reap.mjs'
$node = (Get-Command node -ErrorAction Stop).Source
$applyFlag = if ($Apply) { '--apply' } else { '' }
$arguments = "`"$reaper`" $applyFlag".Trim()

$action = New-ScheduledTaskAction -Execute $node -Argument $arguments
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes $IntervalMinutes)
$userId = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 5) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Write-Output "[OK] task '$TaskName' -> $node $arguments (every $IntervalMinutes min, user $userId)"