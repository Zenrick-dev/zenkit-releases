<#
.SYNOPSIS
  Restores the pagefile configuration saved by apply.ps1. Requires admin and -Confirm. Reboot required.
#>
[CmdletBinding(SupportsShouldProcess, ConfirmImpact = 'High')]
param([string]$BackupFile)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'PagefileSizing.psm1') -Force

if (-not $PSBoundParameters['Confirm']) { throw 'Refusing: pass -Confirm explicitly.' }
$principal = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Refusing: run as Administrator.' }

if (-not $BackupFile) {
    $BackupFile = Get-ChildItem (Get-DefaultDataDir) -Filter 'pagefile-backup-*.json' |
        Sort-Object Name -Descending | Select-Object -First 1 -ExpandProperty FullName
}
if (-not $BackupFile -or -not (Test-Path $BackupFile)) { throw 'No backup file found.' }
$backup = Get-Content $BackupFile -Raw | ConvertFrom-Json
if (-not $PSCmdlet.ShouldProcess('pagefile', "Restore from $BackupFile")) { return }

$cs = Get-CimInstance Win32_ComputerSystem
if ($backup.automaticManagedPagefile) {
    Set-CimInstance -InputObject $cs -Property @{ AutomaticManagedPagefile = $true }
    Write-Output '[OK] Restored automatic pagefile management. Reboot to take effect.'
    return
}
Get-CimInstance Win32_PageFileSetting | Remove-CimInstance
foreach ($s in $backup.settings) {
    $pf = New-CimInstance -ClassName Win32_PageFileSetting -Property @{ Name = $s.name }
    Set-CimInstance -InputObject $pf -Property @{ InitialSize = [uint32]$s.initialSize; MaximumSize = [uint32]$s.maximumSize }
}
Write-Output "[OK] Restored $(@($backup.settings).Count) pagefile setting(s). Reboot to take effect."
