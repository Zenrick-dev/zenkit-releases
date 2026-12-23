# Read-only disk audit helpers (DEM-ZNK-FEA-364). ASCII only.
Set-StrictMode -Version Latest

function ConvertTo-AuditPath {
    param([Parameter(Mandatory)][string]$Path)
    if ($Path -match '^[A-Za-z]:\\?$') { return ($Path.Substring(0, 2) + '\') }
    $full = [System.IO.Path]::GetFullPath($Path)
    if ($full -match '^[A-Za-z]:\\$') { return $full }
    return $full.TrimEnd('\')
}

function Get-RobocopyArguments {
    param(
        [Parameter(Mandatory)][string]$SourcePath,
        [Parameter(Mandatory)][string]$DestPath,
        [switch]$TopLevelOnly
    )
    $argPath = ConvertTo-AuditPath -Path $SourcePath
    if ($argPath -match '^[A-Za-z]:\\$') {
        $argPath = $argPath + '\'
    }
    $lev = if ($TopLevelOnly) { '/LEV:1' } else { '' }
    return "`"$argPath`" `"$DestPath`" /L /S /BYTES /XJ /NFL /NDL /NJH $lev /R:0 /W:0"
}

function ConvertFrom-RobocopySummary {
    param([AllowNull()][string]$Text)
    if (-not $Text) { return $null }
    $m = [regex]::Match($Text, '(?i)(?:Bytes|Tamanho)\s*:\s*([0-9]+)')
    if (-not $m.Success) { return $null }
    return [int64]$m.Groups[1].Value
}

function Get-FolderBytes {
    param(
        [Parameter(Mandatory)][string]$Path,
        [switch]$TopLevelOnly
    )
    $Path = ConvertTo-AuditPath -Path $Path
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    $dest = Join-Path $env:TEMP "zenkit-robocopy-empty-$([guid]::NewGuid().ToString('n'))"
    New-Item -ItemType Directory -Path $dest -Force | Out-Null
    try {
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = 'robocopy.exe'
        $psi.Arguments = Get-RobocopyArguments -SourcePath $Path -DestPath $dest -TopLevelOnly:$TopLevelOnly
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true
        $psi.UseShellExecute = $false
        $psi.CreateNoWindow = $true
        $p = [System.Diagnostics.Process]::Start($psi)
        $out = $p.StandardOutput.ReadToEnd() + $p.StandardError.ReadToEnd()
        $p.WaitForExit()
        $exit = $p.ExitCode
        $bytes = ConvertFrom-RobocopySummary -Text $out
        if ($null -eq $bytes) { return $null }
        $partial = ($exit -ge 8)
        return [pscustomobject]@{ Bytes = $bytes; Partial = $partial }
    } finally {
        Remove-Item -LiteralPath $dest -Recurse -Force -ErrorAction SilentlyContinue
    }
}

function Test-SkipChildLink {
    param([string]$ChildPath)
    try {
        $item = Get-Item -LiteralPath $ChildPath -Force -ErrorAction Stop
        return $item.LinkType -in @('Junction', 'SymbolicLink')
    } catch { return $false }
}

function Test-ReparsePoint {
    param([Parameter(Mandatory)][System.IO.FileSystemInfo]$Item)
    return [bool]($Item.Attributes -band [System.IO.FileAttributes]::ReparsePoint)
}

function Get-ProjectRoots {
    # Returns the immediate child folders of $Root that hold at least one immediate
    # child folder with a .git entry (file or folder). Two levels only, no recursion.
    param([Parameter(Mandatory)][string]$Root)
    $excluded = @('Windows', 'Program Files', 'Program Files (x86)', 'ProgramData', 'Users')
    $found = [System.Collections.Generic.List[string]]::new()
    $rootPath = ConvertTo-AuditPath -Path $Root
    try {
        if (-not (Test-Path -LiteralPath $rootPath -PathType Container)) { return @() }
        $children = Get-ChildItem -LiteralPath $rootPath -Directory -Force -ErrorAction SilentlyContinue
        foreach ($child in $children) {
            if ($child.Name -in $excluded) { continue }
            if (Test-ReparsePoint -Item $child) { continue }
            $grandchildren = Get-ChildItem -LiteralPath $child.FullName -Directory -Force -ErrorAction SilentlyContinue
            foreach ($grand in $grandchildren) {
                if (Test-ReparsePoint -Item $grand) { continue }
                $gitEntry = Join-Path $grand.FullName '.git'
                if (Test-Path -LiteralPath $gitEntry) {
                    $found.Add((ConvertTo-AuditPath -Path $child.FullName))
                    break
                }
            }
        }
    } catch {
        # Access errors are ignored: whatever was found so far is returned.
    }
    return @($found)
}

function Get-FolderTree {
    param(
        [string]$Root = 'C:\',
        [string]$Profile = $env:USERPROFILE,
        [string[]]$ExpandedPaths = @()
    )
    $Root = ConvertTo-AuditPath -Path $Root
    $Profile = ConvertTo-AuditPath -Path $Profile
    $nodes = [ordered]@{}
    $expanded = @{}
    foreach ($ep in $ExpandedPaths) { $expanded[(ConvertTo-AuditPath -Path $ep)] = $true }
    if ($expanded.Count -eq 0) {
        $expanded[$Root] = $true
        $expanded[(ConvertTo-AuditPath -Path 'C:\Users')] = $true
        $expanded[$Profile] = $true
        foreach ($sub in @('AppData', 'AppData\Local', 'AppData\Roaming', 'AppData\LocalLow')) {
            $expanded[(ConvertTo-AuditPath -Path (Join-Path $Profile $sub))] = $true
        }
        foreach ($projectRoot in Get-ProjectRoots -Root $Root) {
            $expanded[(ConvertTo-AuditPath -Path $projectRoot)] = $true
        }
        foreach ($rel in @('.codex', '.cache', '.claude', 'labs')) {
            $expanded[(ConvertTo-AuditPath -Path (Join-Path $Profile $rel))] = $true
        }
    }
    $depthOf = {
        param([string]$Path)
        $Path = ConvertTo-AuditPath -Path $Path
        if ($Path -ieq $Root) { return 0 }
        $root = $Root
        if (-not $Path.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) {
            return ($Path -split '\\').Count
        }
        $rel = $Path.Substring($root.Length).TrimStart('\')
        if (-not $rel) { return 0 }
        return ($rel -split '\\').Count
    }
    foreach ($p in $expanded.Keys) {
        if (-not $nodes.Contains($p)) {
            $nodes[$p] = [pscustomobject]@{
                Path = $p; Bytes = [int64]0
                Depth = & $depthOf $p
                Partial = $false
                Expanded = $true
            }
        }
    }

    function Measure-Node {
        param([string]$Path)
        $Path = ConvertTo-AuditPath -Path $Path
        if (-not $nodes.Contains($Path)) { return [int64]0 }
        $n = $nodes[$Path]
        if (-not $n.Expanded) { return $n.Bytes }
        $top = Get-FolderBytes -Path $Path -TopLevelOnly
        $partial = $false
        $sum = [int64]0
        if ($null -eq $top) {
            $partial = $true
        } else {
            $sum += $top.Bytes
            if ($top.Partial) { $partial = $true }
        }
        if (-not (Test-Path -LiteralPath $Path)) {
            $n.Bytes = $sum; $n.Partial = $partial; return $sum
        }
        Get-ChildItem -LiteralPath $Path -Directory -Force -ErrorAction SilentlyContinue | ForEach-Object {
            if (Test-SkipChildLink $_.FullName) { return }
            $childPath = ConvertTo-AuditPath -Path $_.FullName
            if (-not $nodes.Contains($childPath)) {
                $m = Get-FolderBytes -Path $childPath
                if ($null -eq $m) { $partial = $true; return }
                $cb = $m.Bytes
                if ($m.Partial) { $partial = $true }
                $nodes[$childPath] = [pscustomobject]@{
                    Path = $childPath; Bytes = $cb
                    Depth = $n.Depth + 1
                    Partial = $m.Partial
                    Expanded = $false
                }
                $sum += $cb
            } else {
                $sum += (Measure-Node -Path $childPath)
                if ($nodes[$childPath].Partial) { $partial = $true }
            }
        }
        $n.Bytes = $sum
        $n.Partial = $partial
        return $sum
    }

    [void](Measure-Node -Path $Root)
    return @($nodes.Values)
}

function Get-BaselineBytes {
    param($Row, $PrevBy)
    $path = ConvertTo-AuditPath -Path $Row.Path
    $p = $PrevBy[$path]
    if (-not $p) {
        foreach ($k in $PrevBy.Keys) {
            if ((ConvertTo-AuditPath -Path $k) -ieq $path) { $p = $PrevBy[$k]; break }
        }
    }
    if ($p) { return [int64]$p.Bytes }
    $parentRaw = Split-Path -Parent $path
    if (-not $parentRaw) { return $null }
    $parent = ConvertTo-AuditPath -Path $parentRaw
    if ($PrevBy.ContainsKey($parent) -and $PrevBy[$parent].Expanded) { return [int64]0 }
    if ($parent) {
        foreach ($k in $PrevBy.Keys) {
            if ((ConvertTo-AuditPath -Path $k) -ieq $parent) {
                if ($PrevBy[$k].Expanded) { return [int64]0 }
                break
            }
        }
    }
    return $null
}

function Compare-Snapshot {
    param(
        [Parameter(Mandatory)] $Current,
        [AllowEmptyCollection()]
        [Parameter(Mandatory)] $Previous,
        [datetime]$PreviousAt
    )
    $prevBy = @{}
    foreach ($p in $Previous) { $prevBy[$p.Path] = $p }
    $days = if ($PreviousAt) { ([datetime]::UtcNow - $PreviousAt.ToUniversalTime()).TotalDays } else { 7 }
    $weeks = [math]::Max(1, $days / 7)
    $rows = @()
    foreach ($c in $Current) {
        $base = Get-BaselineBytes -Row $c -PrevBy $prevBy
        if ($null -eq $base) { continue }
        $delta = [int64]$c.Bytes - $base
        $rows += [pscustomobject]@{
            Path          = $c.Path
            Bytes         = $c.Bytes
            DeltaBytes    = $delta
            DeltaPerWeek  = $delta / $weeks
            HadBaseline   = [bool]$prevBy[$c.Path]
        }
    }
    return $rows
}

function Get-DiskAlerts {
    param(
        [Parameter(Mandatory)] $CompareRows,
        [double]$MinFreeGB = 30,
        [double]$MaxWeeklyGrowthGB = 5,
        [double]$FreeGB = 999
    )
    $alerts = @()
    if ($FreeGB -lt $MinFreeGB) {
        $alerts += [pscustomobject]@{ Path = 'C:\'; Kind = 'free'; DeltaPerWeekGB = 0; FreeGB = $FreeGB }
    }
    $growth = $CompareRows | Where-Object { $_.DeltaPerWeek -gt ($MaxWeeklyGrowthGB * 1GB) } | Sort-Object DeltaPerWeek -Descending
    foreach ($g in $growth) {
        $alerts += [pscustomobject]@{ Path = $g.Path; Kind = 'growth'; DeltaPerWeekGB = $g.DeltaPerWeek / 1GB; FreeGB = $FreeGB }
    }
    function Normalize-AlertPath([string]$Path) {
        if ($Path -match '^[A-Za-z]:\\?$') { return ($Path.Substring(0, 2) + '\') }
        return $Path.TrimEnd('\')
    }
    $growthOnly = @($alerts | Where-Object Kind -eq 'growth')
    $byDepth = $growthOnly | Sort-Object { $_.Path.Length } -Descending
    $drop = @{}
    foreach ($a in $byDepth) {
        $aRoot = Normalize-AlertPath $a.Path
        $childSum = 0.0
        foreach ($b in $byDepth) {
            if ($a.Path -eq $b.Path) { continue }
            $bRoot = Normalize-AlertPath $b.Path
            if (-not $bRoot.StartsWith($aRoot, [StringComparison]::OrdinalIgnoreCase)) { continue }
            $parent = Normalize-AlertPath (Split-Path -Parent $bRoot)
            if ($parent -ieq $aRoot) { $childSum += $b.DeltaPerWeekGB }
        }
        $remaining = $a.DeltaPerWeekGB - $childSum
        if ($remaining -le $MaxWeeklyGrowthGB) { $drop[$a.Path] = $true }
    }
    return @($alerts | Where-Object { $_.Kind -eq 'free' -or -not $drop[$_.Path] })
}

function Parse-AuditTimestamp {
    param($Value)
    if ($null -eq $Value) { return $null }
    if ($Value -is [datetime]) { return $Value }
    return [datetime]::Parse([string]$Value, [System.Globalization.CultureInfo]::InvariantCulture, [System.Globalization.DateTimeStyles]::RoundtripKind)
}

function Import-PreviousSnapshot {
    param([Parameter(Mandatory)][string]$ReportDir)
    $json = Get-ChildItem -LiteralPath $ReportDir -Filter 'snapshot-*.json' -ErrorAction SilentlyContinue |
        Sort-Object Name -Descending | Select-Object -First 1
    if ($json) {
        $doc = Get-Content -LiteralPath $json.FullName -Raw | ConvertFrom-Json
        return [pscustomobject]@{
            At     = Parse-AuditTimestamp $doc.generatedAt
            Rows   = @($doc.rows)
            Source = $json.FullName
        }
    }
    $csv = Get-ChildItem -LiteralPath $ReportDir -Filter 'audit-*.csv' -ErrorAction SilentlyContinue |
        Sort-Object Name -Descending | Select-Object -First 1
    if (-not $csv) { return $null }
    if ($csv.Name -match 'audit-(\d{8})-(\d{6})') {
        $at = [datetime]::ParseExact($Matches[1] + $Matches[2], 'yyyyMMddHHmmss', [System.Globalization.CultureInfo]::InvariantCulture)
    } else { $at = $csv.LastWriteTimeUtc }
    $profile = $env:USERPROFILE
    $rows = @()
    Import-Csv -LiteralPath $csv.FullName | ForEach-Object {
        $row = $_
        if ($row.Section -eq 'Drive' -or $row.Section -eq 'Cache') { return }
        $gbText = if ($null -ne $row.GB) { [string]$row.GB } else { '0' }
        $gb = [double]($gbText -replace ',', '.')
        $item = [string]$row.Item
        $path = switch ($row.Section) {
            'TopLevel' { $item }
            'Profile' { Join-Path $profile $item }
            'AppData' {
                $parts = $item -split '\\', 2
                Join-Path (Join-Path $profile "AppData\$($parts[0])") $parts[1]
            }
            default { $item }
        }
        $rows += [pscustomobject]@{ Path = $path; Bytes = [int64]($gb * 1GB); Depth = 0; Partial = $false; Expanded = $false }
    }
    return [pscustomobject]@{ At = $at; Rows = $rows; Source = $csv.FullName }
}

function ConvertTo-AuditPayload {
    param(
        [Parameter(Mandatory)] $Payload,
        [Parameter(Mandatory)][string]$Profile
    )
    $json = $Payload | ConvertTo-Json -Depth 8 -Compress
    $json = $json.Replace($Profile.Replace('\', '\\'), '~').Replace($Profile, '~')
    return $json | ConvertFrom-Json
}

function Format-GrowthPressureReason {
    param(
        [string]$Path,
        [double]$DeltaPerWeekGB,
        [double]$LimitGB,
        [string]$Profile = $env:USERPROFILE
    )
    $display = $Path.Replace($Profile, '~')
    $dg = [math]::Round($DeltaPerWeekGB, 1)
    $s = $dg.ToString([System.Globalization.CultureInfo]::GetCultureInfo('pt-BR'))
    return "$display cresceu $s GB por semana (limite $LimitGB)"
}

function Send-NexusEvent {
    param(
        [Parameter(Mandatory)][string]$EventType,
        [Parameter(Mandatory)]$Payload,
        [string]$KeyFile = $(Join-Path $HOME '.zenkit/nexus_agent_zenkit.key'),
        [string]$NexusUrl = $env:NEXUS_URL,
        [string]$PendingFile = $(Join-Path $HOME '.zenkit/pendente-nexus.md')
    )
    $payloadJson = ($Payload | ConvertTo-Json -Depth 10 -Compress)
    if (-not $NexusUrl) {
        $line = "- $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') | projeto: zenkit | ferramenta: record_event | $EventType pendente (sem NEXUS_URL): $payloadJson"
        $dir = Split-Path -Parent $PendingFile
        if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir | Out-Null }
        Add-Content -LiteralPath $PendingFile -Value $line -Encoding UTF8
        return $false
    }
    if (-not (Test-Path -LiteralPath $KeyFile)) {
        $line = "- $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') | projeto: zenkit | ferramenta: record_event | $EventType pendente (sem chave): $payloadJson"
        $dir = Split-Path -Parent $PendingFile
        if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir | Out-Null }
        Add-Content -LiteralPath $PendingFile -Value $line -Encoding UTF8
        return $false
    }
    $key = (Get-Content -LiteralPath $KeyFile -Raw).Trim()
    $body = @{ eventType = $EventType; taskId = 'disk-audit'; payload = $Payload } | ConvertTo-Json -Depth 10 -Compress
    try {
        Invoke-RestMethod -Method Post -Uri "$NexusUrl/v1/events" -Headers @{ Authorization = "Bearer $key" } `
            -ContentType 'application/json; charset=utf-8' -Body ([System.Text.Encoding]::UTF8.GetBytes($body)) -TimeoutSec 15 | Out-Null
        return $true
    } catch {
        $line = "- $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') | projeto: zenkit | ferramenta: record_event | $EventType falhou: $payloadJson"
        Add-Content -LiteralPath $PendingFile -Value $line -Encoding UTF8
        return $false
    }
}

Export-ModuleMember -Function ConvertTo-AuditPath, Get-RobocopyArguments, ConvertFrom-RobocopySummary, Get-FolderBytes, Get-ProjectRoots, Get-FolderTree, Compare-Snapshot, Get-DiskAlerts, Import-PreviousSnapshot, ConvertTo-AuditPayload, Format-GrowthPressureReason, Send-NexusEvent, Parse-AuditTimestamp