<#
Registers the per-user scheduled task zenkit-host-probe: `host probe` once every 15 min, started
through conhost --headless so no window flashes. No admin needed.

-BuildDir is the zenkit-bridge package folder (it must contain dist/index.js). Replacing an existing
task first exports its XML to ~/.zenkit/probe/task-backup-<timestamp>.xml. The export is UTF-16, so
the backup is written as Unicode. With -WhatIf nothing is written or changed; PowerShell only prints
what it would do.

To restore a backup (UTF-16 is detected by Get-Content -Raw):
  Register-ScheduledTask -Xml (Get-Content -Raw <file>) -TaskName zenkit-host-probe -Force
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [Parameter(Mandatory = $true)]
    [string]$BuildDir,
    [string]$TaskName = 'zenkit-host-probe',
    [int]$IntervalMinutes = 15
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$root = (Resolve-Path -LiteralPath $BuildDir -ErrorAction Stop).ProviderPath
$entry = Join-Path $root 'dist/index.js'
if (-not (Test-Path -LiteralPath $entry -PathType Leaf)) {
    throw "BuildDir '$root' nao tem dist/index.js. Rode o build do zenkit-bridge antes."
}

$node = (Get-Command node -ErrorAction Stop).Source
$probeDir = Join-Path $HOME '.zenkit/probe'
$launcher = Join-Path $probeDir 'run-probe.cmd'
$log = Join-Path $probeDir 'last-run.log'

# last-run.log holds only the last run: the first line truncates it with one ">", then the run and the
# exit code append. The history is in runs.jsonl. The space before each redirection matters: "%time%>"
# or "%code%>>" would read the digit before it as a handle.
$launcherText = @(
    '@echo off',
    "echo start %date% %time% > `"$log`"",
    "`"$node`" `"$entry`" host probe >> `"$log`" 2>&1",
    'set "code=%ERRORLEVEL%"',
    "echo %date% %time% exit=%code% >> `"$log`"",
    'exit /b %code%'
) -join "`r`n"
if ($launcherText -match '[^\x00-\x7F]') {
    throw 'Caminho com caractere fora de ASCII: o launcher do cmd nao o le com seguranca.'
}

$action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless cmd.exe /d /c `"$launcher`""
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes $IntervalMinutes)
$userId = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 5) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
# Priority 5: the default (7) starved the task under load; 8.5 min passed from start to taking the lock.
$settings.Priority = 5

if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    $backup = Join-Path $probeDir ('task-backup-{0}.xml' -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
    if ($PSCmdlet.ShouldProcess($backup, 'Exportar o XML da tarefa atual')) {
        New-Item -ItemType Directory -Force -Path $probeDir | Out-Null
        Set-Content -LiteralPath $backup -Value (Export-ScheduledTask -TaskName $TaskName) -Encoding Unicode
        Write-Output "[OK] backup da tarefa anterior: $backup"
    }
}

if ($PSCmdlet.ShouldProcess($launcher, 'Gravar o launcher do Probe')) {
    New-Item -ItemType Directory -Force -Path $probeDir | Out-Null
    [IO.File]::WriteAllText($launcher, $launcherText, [Text.Encoding]::ASCII)
}

if ($PSCmdlet.ShouldProcess($TaskName, 'Registrar a tarefa agendada')) {
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
    Write-Output "[OK] tarefa '$TaskName' -> conhost --headless cmd.exe /d /c $launcher (a cada $IntervalMinutes min, usuario $userId)"
}
