# Link probe for the worktree reaper (DEM-ZNK-BUG-592).
# -Mode self    : exit 0 and "CLEAN" when the folder and everything under it is readable and holds no
#                 junction or symlink; exit 2 and "REPARSE <path>" when one is found.
# -Mode targets : prints "TARGET <path>" for every junction or symlink under -Path (links are never
#                 followed, and node_modules contents are not walked; the node_modules entry itself is checked).
# Any enumeration or read error exits 3, so the caller must treat the result as "keep".
param(
    [Parameter(Mandatory = $true)][ValidateSet('self', 'targets')][string]$Mode,
    [Parameter(Mandatory = $true)][string]$Path
)

$ErrorActionPreference = 'Stop'
$reparseFlag = [IO.FileAttributes]::ReparsePoint

function Test-Link($item) {
    return [bool]($item.Attributes -band $reparseFlag)
}

function Get-LinkTarget($item) {
    $target = $item.Target
    if ($target -is [array]) { $target = $target[0] }
    if (-not $target) { throw "link without target: $($item.FullName)" }
    return ($target -replace '^\\\\\?\\', '')
}

function Invoke-Self($root) {
    $start = Get-Item -LiteralPath $root -Force
    if (Test-Link $start) { Write-Output "REPARSE $($start.FullName)"; exit 2 }
    $pending = New-Object System.Collections.Stack
    $pending.Push($start.FullName)
    while ($pending.Count -gt 0) {
        $dir = $pending.Pop()
        foreach ($child in (Get-ChildItem -LiteralPath $dir -Force -ErrorAction Stop)) {
            if (Test-Link $child) { Write-Output "REPARSE $($child.FullName)"; exit 2 }
            if ($child.PSIsContainer) { $pending.Push($child.FullName) }
        }
    }
    Write-Output 'CLEAN'

}

function Invoke-Targets($root) {
    $start = Get-Item -LiteralPath $root -Force
    $pending = New-Object System.Collections.Stack
    $pending.Push($start.FullName)
    while ($pending.Count -gt 0) {
        $dir = $pending.Pop()
        foreach ($child in (Get-ChildItem -LiteralPath $dir -Force -ErrorAction Stop)) {
            if (Test-Link $child) {
                Write-Output "TARGET $(Get-LinkTarget $child)"
                continue
            }
            if (-not $child.PSIsContainer) { continue }
            if ($child.Name -eq '.git' -or $child.Name -eq 'node_modules') { continue }
            $pending.Push($child.FullName)
        }
    }

}

try {
    if ($Mode -eq "self") { Invoke-Self $Path; exit 0 }
    Invoke-Targets $Path
    exit 0
}
catch {
    [Console]::Error.WriteLine("reparse-probe: $($_.Exception.Message)")
    exit 3
}
