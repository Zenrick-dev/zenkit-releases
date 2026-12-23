<# Removes the scheduled task. Collected JSONL is kept. #>
param([string]$TaskName = 'ZenKit-SessionMonitor')
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if (-not (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue)) {
    Write-Output "[i] task '$TaskName' not found"
    return
}
Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
Write-Output "[OK] task '$TaskName' removed"
