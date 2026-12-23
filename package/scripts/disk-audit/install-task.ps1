param([string]$TargetDir = (Join-Path $env:USERPROFILE 'zenkit-disk-audit'))
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$src = $PSScriptRoot
if (-not (Test-Path -LiteralPath $TargetDir)) { New-Item -ItemType Directory -Path $TargetDir | Out-Null }
$targetInvoke = Join-Path $TargetDir 'Invoke-DiskAudit.ps1'
if ((Test-Path -LiteralPath $targetInvoke) -and -not (Test-Path -LiteralPath (Join-Path $TargetDir 'Invoke-DiskAudit.legacy.ps1'))) {
    $old = Get-Content -LiteralPath $targetInvoke -Raw
    $new = Get-Content -LiteralPath (Join-Path $src 'Invoke-DiskAudit.ps1') -Raw
    if ($old -ne $new) {
        Copy-Item -LiteralPath $targetInvoke -Destination (Join-Path $TargetDir 'Invoke-DiskAudit.legacy.ps1')
    }
}
Copy-Item -LiteralPath (Join-Path $src 'DiskAudit.psm1') -Destination $TargetDir -Force
Copy-Item -LiteralPath (Join-Path $src 'Invoke-DiskAudit.ps1') -Destination $TargetDir -Force

$pwsh = (Get-Command pwsh -ErrorAction SilentlyContinue).Source
if (-not $pwsh) { throw 'pwsh required for scheduled task' }
$invoke = Join-Path $TargetDir 'Invoke-DiskAudit.ps1'
$action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless `"$pwsh`" -NoProfile -ExecutionPolicy Bypass -File `"$invoke`""
$trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Sunday -At 4am
$userId = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 2) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName 'zenkit-disk-audit' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Write-Output "[OK] zenkit-disk-audit installed to $TargetDir"