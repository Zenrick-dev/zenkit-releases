Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Unregister-ScheduledTask -TaskName 'zenkit-disk-audit' -Confirm:$false -ErrorAction SilentlyContinue
Write-Output '[OK] zenkit-disk-audit unregistered'