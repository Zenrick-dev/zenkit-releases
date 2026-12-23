<#
Removes the per-user scheduled task zenkit-host-probe. The launcher in ~/.zenkit/probe is kept.
Use -WhatIf to preview.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param([string]$TaskName = 'zenkit-host-probe')
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ($PSCmdlet.ShouldProcess($TaskName, 'Remover a tarefa agendada')) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Output "[OK] tarefa '$TaskName' removida"
}
