<# Removes per-user ZenKit-McpReaper scheduled task. #>
param([string]$TaskName = 'ZenKit-McpReaper')
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction Stop
Write-Output "[OK] removed task '$TaskName'"