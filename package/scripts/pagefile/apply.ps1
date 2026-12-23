<#
.SYNOPSIS
  Sets a fixed pagefile size from recommend.ps1. Requires admin and -Confirm.
  Refuses when recommend is not SAFE. Saves a backup for rollback.ps1. Reboot required.
#>
[CmdletBinding(SupportsShouldProcess, ConfirmImpact = 'High')]
param([int]$Days = 7)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'PagefileSizing.psm1') -Force

if (-not $PSBoundParameters['Confirm']) { throw 'Refusing: pass -Confirm explicitly.' }
$principal = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Refusing: run as Administrator.' }

$json = & (Join-Path $PSScriptRoot 'recommend.ps1') -Days $Days -AsJson
if ($LASTEXITCODE -ne 0) { throw "Refusing: recommend did not approve.`n$($json -join "`n")" }
$rec = ($json -join "`n") | ConvertFrom-Json
$sizeMB = [uint32]$rec.RecommendedMB

$cs = Get-CimInstance Win32_ComputerSystem
$settings = @(Get-CimInstance Win32_PageFileSetting)
$backup = [ordered]@{
    ts                        = (Get-Date).ToUniversalTime().ToString('o')
    automaticManagedPagefile  = [bool]$cs.AutomaticManagedPagefile
    settings                  = @($settings | ForEach-Object { @{ name = $_.Name; initialSize = $_.InitialSize; maximumSize = $_.MaximumSize } })
}
$backupFile = Join-Path (Get-DefaultDataDir) ("pagefile-backup-{0:yyyyMMddHHmmss}.json" -f (Get-Date))
$null = New-Item -ItemType Directory -Force -Path (Split-Path $backupFile)
$backup | ConvertTo-Json -Depth 5 | Set-Content -Path $backupFile -Encoding utf8
Write-Output "[i] Backup: $backupFile"

if (-not $PSCmdlet.ShouldProcess('C:\pagefile.sys', "Set fixed size $sizeMB MB")) { return }

if ($cs.AutomaticManagedPagefile) {
    Set-CimInstance -InputObject $cs -Property @{ AutomaticManagedPagefile = $false }
    $settings = @(Get-CimInstance Win32_PageFileSetting)
}
$target = $settings | Where-Object Name -like 'C:\*' | Select-Object -First 1
if (-not $target) {
    $target = New-CimInstance -ClassName Win32_PageFileSetting -Property @{ Name = 'C:\pagefile.sys' }
}
Set-CimInstance -InputObject $target -Property @{ InitialSize = $sizeMB; MaximumSize = $sizeMB }
Write-Output "[OK] Pagefile set to $sizeMB MB fixed. Reboot to take effect. Undo: rollback.ps1 -BackupFile `"$backupFile`" -Confirm"
