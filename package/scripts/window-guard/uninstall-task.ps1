# Removes the window guard task, the managed nvm block and the runtime copy (DEM-ZNK-FEA-532).
# Logs are kept. Idempotent: running it twice is safe.
param(
    [string]$TaskName = 'ZenKit-WindowGuard',
    [string]$InstallDir = (Join-Path $env:USERPROFILE '.zenkit\window-guard\bin'),
    [switch]$SkipNvm
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$runtimeFiles = @('WindowNative.cs', 'WindowGuard.psm1', 'watch.ps1', 'status.ps1', 'fix.ps1', 'nvm-bash-block.sh')

if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Import-Module (Join-Path $PSScriptRoot 'WindowGuard.psm1') -Force
    if (-not (Wait-WindowGuardStopped)) { Write-Output '[!] o vigia ainda nao encerrou' }
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Output "[OK] tarefa '$TaskName' removida"
}
else {
    Write-Output "[i] tarefa '$TaskName' nao encontrada"
}

if ($SkipNvm) {
    Write-Output '[i] bloqueio do nvm ignorado (-SkipNvm)'
}
else {
    Import-Module (Join-Path $PSScriptRoot 'WindowGuard.psm1') -Force
    Write-Output "[OK] bloqueio do nvm: $(Get-NvmOutcomeLabel -Outcome (Uninstall-NvmBashBlock))"
}

foreach ($file in $runtimeFiles) {
    $path = Join-Path $InstallDir $file
    if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Force }
}
if ((Test-Path -LiteralPath $InstallDir) -and -not (Get-ChildItem -LiteralPath $InstallDir -Force)) {
    Remove-Item -LiteralPath $InstallDir -Force
}
Write-Output "[OK] arquivos de execucao removidos de $InstallDir (logs mantidos)"
