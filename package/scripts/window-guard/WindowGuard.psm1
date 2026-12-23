# Window guard (DEM-ZNK-FEA-532): finds visible windows left WS_DISABLED and re-enables them.
# Get-WindowGuardPlan is pure (no Win32 calls). The other functions are the only effects.
# Classic cause: nvm.exe run from Git Bash opens an owned "Terminal Only" dialog that
# disables its owner; the dialog itself can be disabled too.
Set-StrictMode -Version Latest

$script:CulpritClass = '#32770'
$script:CulpritProcess = 'nvm'
$script:CulpritTitle = 'Terminal Only'
$script:OverlayExStyles = [long](0x20 -bor 0x80 -bor 0x08000000)
$script:ModalIgnoredClasses = @('PseudoConsoleWindow', 'IME', 'MSCTFIME UI')
$script:MaxEnables = 3
$script:MaxCloses = 3
$script:LogRetentionDays = 14
$script:NvmMarker = '# zenkit-window-guard'
$script:NvmManualMarker = '# Blocks nvm in Git Bash.'
$script:NvmFileName = 'nvm'
$script:NvmExeName = 'nvm.exe'

function New-WindowAction {
    param($Kind, $Window, [string]$Reason)
    [pscustomobject]@{
        Kind        = [string]$Kind
        Hwnd        = [long]$Window.Hwnd
        Pid         = [int]$Window.Pid
        ProcessName = [string]$Window.ProcessName
        Title       = [string]$Window.Title
        Reason      = $Reason
    }
}

function Get-WindowStateKey {
    param($Window)
    '{0}:{1}' -f [long]$Window.Hwnd, [int]$Window.Pid
}

function Test-CulpritDialog {
    param($Window)
    [bool]($Window.Visible -and
        $Window.Class -ceq $script:CulpritClass -and
        $Window.ProcessName -ceq $script:CulpritProcess -and
        $Window.Title -ceq $script:CulpritTitle -and
        [long]$Window.Owner -ne 0)
}

function Test-IgnoredWindow {
    param($Window)
    [bool]($Window.Enabled -or
        $Window.Cloaked -or
        [int]$Window.Width -le 0 -or
        [int]$Window.Height -le 0 -or
        [string]::IsNullOrEmpty([string]$Window.Title) -or
        (([long]$Window.ExStyle) -band $script:OverlayExStyles) -ne 0)
}

function Test-OwnsModal {
    param($Window, [object[]]$All)
    [bool]($All | Where-Object {
        $_.Visible -and
        [long]$_.Owner -eq [long]$Window.Hwnd -and
        ($script:ModalIgnoredClasses -notcontains $_.Class)
    } | Select-Object -First 1)
}

function Test-TaskModal {
    param($Window, [object[]]$All)
    [bool]($All | Where-Object {
        [long]$_.Hwnd -ne [long]$Window.Hwnd -and
        [int]$_.ThreadId -eq [int]$Window.ThreadId -and
        $_.Visible -and
        $_.Enabled -and
        -not $_.Cloaked -and
        [int]$_.Width -gt 0 -and
        [int]$_.Height -gt 0 -and
        $_.Class -ne $Window.Class -and
        ($script:ModalIgnoredClasses -notcontains $_.Class) -and
        ((([long]$_.ExStyle) -band $script:OverlayExStyles) -eq 0)
    } | Select-Object -First 1)
}

function Get-WindowGuardPlan {
    param(
        [Parameter(Mandatory)][AllowNull()][AllowEmptyCollection()][object[]]$Windows,
        [Parameter(Mandatory)][hashtable]$State,
        [Parameter(Mandatory)][datetime]$Now,
        [int]$StuckSeconds = 10
    )
    $all = @($Windows | Where-Object { $null -ne $_ })
    $actions = New-Object System.Collections.Generic.List[object]
    $liveKeys = @{}
    foreach ($w in $all) { $liveKeys[(Get-WindowStateKey $w)] = $true }

    foreach ($w in $all) {
        if (-not $w.Visible) { continue }
        $key = Get-WindowStateKey $w
        if (-not $State.ContainsKey($key)) {
            # Only a window that can reach rule a, or a disabled one that passes rule b, gets an entry.
            # A healthy desktop therefore keeps State empty.
            $isCulprit = Test-CulpritDialog $w
            if (-not $isCulprit -and ($w.Enabled -or (Test-IgnoredWindow $w))) { continue }
            $State[$key] = [pscustomobject]@{
                FirstSeen = $null; Enables = 0; GaveUp = $false; Closes = 0; CloseGaveUp = $false
            }
        }
        $entry = $State[$key]
        if ($w.Enabled) { $entry.FirstSeen = $null }

        # a. Known culprit: close it right away, enabled or not. MaxCloses attempts, then one give-up.
        if (Test-CulpritDialog $w) {
            if ($entry.Closes -lt $script:MaxCloses) {
                $entry.Closes++
                $actions.Add((New-WindowAction 'close-dialog' $w 'nvm Terminal Only dialog owned by a window'))
            }
            elseif (-not $entry.CloseGaveUp) {
                $entry.CloseGaveUp = $true
                $actions.Add((New-WindowAction 'give-up' $w 'nvm dialog refused to close 3 times; left alone'))
            }
            continue
        }
        # b. Enabled, cloaked, empty or overlay windows are left alone on purpose.
        if (Test-IgnoredWindow $w) { continue }
        # c. A modal owned by this window is open: the disabling is intentional.
        if (Test-OwnsModal $w $all) {
            $entry.FirstSeen = $null
            continue
        }
        # d. Possible ownerless task modal on the same thread (MB_TASKMODAL, WPF ShowDialog).
        if (Test-TaskModal $w $all) {
            $entry.FirstSeen = $null
            continue
        }
        # e. Wait until it has been disabled for StuckSeconds.
        if ($null -eq $entry.FirstSeen) { $entry.FirstSeen = $Now }
        if (($Now - $entry.FirstSeen).TotalSeconds -lt $StuckSeconds) { continue }
        # f. Re-enabled by the guard MaxEnables times and disabled again: the app does it on purpose.
        if ($entry.Enables -ge $script:MaxEnables) {
            if (-not $entry.GaveUp) {
                $entry.GaveUp = $true
                $actions.Add((New-WindowAction 'give-up' $w 'disabled again after 3 guard enables; left alone'))
            }
            continue
        }
        # g. Re-enable it.
        $entry.Enables++
        $actions.Add((New-WindowAction 'enable' $w 'disabled and not in a modal'))
    }

    foreach ($key in @($State.Keys)) {
        if (-not $liveKeys.ContainsKey($key)) { $State.Remove($key) }
    }
    return , $actions.ToArray()
}

function Get-WindowGuardKindLabel {
    param([string]$Kind)
    switch ($Kind) {
        'enable' { 'reabilitar' }
        'close-dialog' { 'fechar aviso do nvm' }
        'give-up' { 'desistir (limite atingido)' }
        default { 'nenhuma (modal, overlay ou ignorada)' }
    }
}

function Get-WindowGuardResultLabel {
    param([string]$Result)
    switch ($Result) {
        'done' { 'feito' }
        'failed' { 'falhou' }
        'gone' { 'ja nao existia' }
        'skipped' { 'deixado de lado' }
        'error' { 'erro' }
        default { $Result }
    }
}

function Get-NvmBashBlockLabel {
    param([string]$State)
    switch ($State) {
        'managed' { 'ativo' }
        'manual' { 'ativo (versao manual)' }
        'absent' { 'ausente' }
        'foreign' { 'arquivo de terceiros, nao alterado' }
        default { $State }
    }
}

function Get-NvmOutcomeLabel {
    param([string]$Outcome)
    switch ($Outcome) {
        'installed' { 'instalado' }
        'refreshed' { 'atualizado' }
        'replaced' { 'versao manual substituida' }
        'foreign' { 'arquivo de terceiros, nao alterado' }
        'no-nvm' { 'nvm.exe nao encontrado, nada feito' }
        'removed' { 'removido' }
        'absent' { 'ausente, nada feito' }
        'not-managed' { 'nao gerenciado pelo ZenKit, nao removido' }
        default { $Outcome }
    }
}

function Initialize-WindowNative {
    if (-not ('ZenKitWindowNative' -as [type])) {
        Add-Type -Path (Join-Path $PSScriptRoot 'WindowNative.cs')
    }
}

function Get-WindowGuardSnapshot {
    Initialize-WindowNative
    # Unrolled on purpose: ',' would nest the windows one level deeper on Windows PowerShell 5.1.
    [ZenKitWindowNative]::Snapshot().ToArray()
}

# Cheap pass: $true when a window could need action. Never throws on a healthy desktop;
# $false means a full snapshot and plan would do nothing.
function Test-WindowGuardCandidate {
    Initialize-WindowNative
    [bool][ZenKitWindowNative]::HasCandidates()
}

function Invoke-WindowGuardAction {
    param([Parameter(Mandatory)]$Action)
    Initialize-WindowNative
    $match = @(Get-WindowGuardSnapshot | Where-Object {
        [long]$_.Hwnd -eq [long]$Action.Hwnd -and [int]$_.Pid -eq [int]$Action.Pid
    })
    if ($match.Count -eq 0) {
        return [pscustomobject]@{ Action = $Action; Result = 'gone' }
    }
    $w = $match[0]
    try {
        if ($Action.Kind -eq 'enable') {
            if ($w.Enabled) {
                return [pscustomobject]@{ Action = $Action; Result = 'gone' }
            }
            $ok = [ZenKitWindowNative]::Enable([long]$Action.Hwnd)
            $result = if ($ok) { 'done' } else { 'failed' }
        }
        elseif ($Action.Kind -eq 'close-dialog') {
            if (-not (Test-CulpritDialog $w)) {
                return [pscustomobject]@{ Action = $Action; Result = 'gone' }
            }
            if (-not $w.Enabled) { [void][ZenKitWindowNative]::Enable([long]$Action.Hwnd) }
            $ok = [ZenKitWindowNative]::Close([long]$Action.Hwnd)
            $result = if ($ok) { 'done' } else { 'failed' }
        }
        else {
            $result = 'skipped'
        }
    }
    catch {
        $result = 'failed'
    }
    return [pscustomobject]@{ Action = $Action; Result = $result }
}

function Write-WindowGuardLog {
    param(
        [Parameter(Mandatory)][string]$LogDir,
        [Parameter(Mandatory)]$Action,
        [Parameter(Mandatory)][string]$Result,
        [datetime]$Now = (Get-Date)
    )
    if (-not (Test-Path -LiteralPath $LogDir)) {
        New-Item -ItemType Directory -Path $LogDir -Force | Out-Null
    }
    # The window title is deliberately absent: titles can carry customer names.
    $record = [ordered]@{
        ts      = $Now.ToString('o')
        kind    = [string]$Action.Kind
        result  = $Result
        process = [string]$Action.ProcessName
        pid     = [int]$Action.Pid
        hwnd    = [long]$Action.Hwnd
        reason  = [string]$Action.Reason
    }
    $line = $record | ConvertTo-Json -Compress
    $file = Join-Path $LogDir ('{0}.jsonl' -f $Now.ToString('yyyy-MM-dd'))
    $bytes = (New-Object System.Text.UTF8Encoding($false)).GetBytes($line + "`n")
    # An antivirus or a reader can hold the file for a moment: retry, so no action goes unrecorded.
    for ($attempt = 1; ; $attempt++) {
        try {
            $stream = New-Object System.IO.FileStream($file, [IO.FileMode]::Append, [IO.FileAccess]::Write, [IO.FileShare]::ReadWrite)
            try { $stream.Write($bytes, 0, $bytes.Length) } finally { $stream.Dispose() }
            break
        }
        catch {
            if ($attempt -ge 10 -or $_.Exception.GetBaseException() -isnot [IO.IOException]) { throw }
            Start-Sleep -Milliseconds 100
        }
    }

    $limit = $Now.Date.AddDays(-$script:LogRetentionDays)
    foreach ($old in @(Get-ChildItem -LiteralPath $LogDir -Filter '*.jsonl' -File)) {
        $day = [datetime]::MinValue
        $parsed = [datetime]::TryParseExact($old.BaseName, 'yyyy-MM-dd',
            [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None, [ref]$day)
        if ($parsed -and $day -lt $limit) {
            Remove-Item -LiteralPath $old.FullName -Force
        }
    }
}

# $true once no process holds the watcher mutex. Probes only: it never acquires the mutex.
function Wait-WindowGuardStopped {
    param([int]$TimeoutSeconds = 15, [string]$MutexName = 'Local\ZenKitWindowGuard')
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ($true) {
        $mutex = $null
        if (-not [System.Threading.Mutex]::TryOpenExisting($MutexName, [ref]$mutex)) { return $true }
        $mutex.Dispose()
        if ((Get-Date) -ge $deadline) { return $false }
        Start-Sleep -Milliseconds 100
    }
}

function Resolve-NvmDir {
    param([string]$NvmHome)
    if ($NvmHome) { return $NvmHome }
    if ($env:NVM_HOME) { return $env:NVM_HOME }
    return (Join-Path $env:APPDATA 'nvm')
}

function Get-NvmBashBlockState {
    param([string]$NvmHome)
    $file = Join-Path (Resolve-NvmDir $NvmHome) $script:NvmFileName
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { return 'absent' }
    $text = [IO.File]::ReadAllText($file)
    $lines = $text -split "\r?\n"
    if ($lines -contains $script:NvmMarker) { return 'managed' }
    if ($text.Contains($script:NvmManualMarker)) { return 'manual' }
    return 'foreign'
}

function Install-NvmBashBlock {
    param([string]$NvmHome, [string]$TemplatePath)
    $nvmDir = Resolve-NvmDir $NvmHome
    if (-not (Test-Path -LiteralPath (Join-Path $nvmDir $script:NvmExeName) -PathType Leaf)) {
        return 'no-nvm'
    }
    $state = Get-NvmBashBlockState -NvmHome $nvmDir
    if ($state -eq 'foreign') { return 'foreign' }
    if (-not $TemplatePath) { $TemplatePath = Join-Path $PSScriptRoot 'nvm-bash-block.sh' }
    $content = ([IO.File]::ReadAllText($TemplatePath)).Replace("`r`n", "`n")
    [IO.File]::WriteAllText((Join-Path $nvmDir $script:NvmFileName), $content,
        (New-Object System.Text.UTF8Encoding($false)))
    $outcome = @{ absent = 'installed'; managed = 'refreshed'; manual = 'replaced' }
    return $outcome[$state]
}

function Uninstall-NvmBashBlock {
    param([string]$NvmHome)
    $nvmDir = Resolve-NvmDir $NvmHome
    $state = Get-NvmBashBlockState -NvmHome $nvmDir
    switch ($state) {
        'absent' { return 'absent' }
        'managed' {
            Remove-Item -LiteralPath (Join-Path $nvmDir $script:NvmFileName) -Force
            return 'removed'
        }
        default { return 'not-managed' }
    }
}

Export-ModuleMember -Function Get-WindowGuardPlan, Get-WindowGuardSnapshot, Test-WindowGuardCandidate, Invoke-WindowGuardAction,
    Write-WindowGuardLog, Wait-WindowGuardStopped, Install-NvmBashBlock, Uninstall-NvmBashBlock, Get-NvmBashBlockState, Initialize-WindowNative,
    Get-WindowGuardKindLabel, Get-WindowGuardResultLabel, Get-NvmBashBlockLabel, Get-NvmOutcomeLabel
