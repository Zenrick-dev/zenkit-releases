# Read-only weekly disk audit. Writes reports under ReportDir; optional Nexus events.
[CmdletBinding()]
param(
    [string]$Root = 'C:\',
    [string]$Profile = $env:USERPROFILE,
    [int]$TopN = 25,
    [string]$ReportDir = (Join-Path $PSScriptRoot 'reports'),
    [string]$KeyFile = (Join-Path $HOME '.zenkit/nexus_agent_zenkit.key'),
    [string]$HostName = 'zenrick',
    [double]$MinFreeGB = 30,
    [double]$MaxWeeklyGrowthGB = 5,
    [switch]$NoPublish
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'DiskAudit.psm1') -Force
if (-not (Test-Path -LiteralPath $ReportDir)) { New-Item -ItemType Directory -Path $ReportDir | Out-Null }

$started = Get-Date
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$prev = Import-PreviousSnapshot -ReportDir $ReportDir

$rootNorm = ConvertTo-AuditPath -Path $Root
if ($rootNorm -ieq 'C:\') {
    $tree = @(Get-FolderTree -Root 'C:\' -Profile $Profile)
} else {
    $tree = @(Get-FolderTree -Root $Root -Profile $Profile -ExpandedPaths @($rootNorm))
}
$cDrive = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='C:'" -ErrorAction SilentlyContinue
$freeGB = if ($cDrive) { $cDrive.FreeSpace / 1GB } else { 0 }
$sizeGB = if ($cDrive) { $cDrive.Size / 1GB } else { 0 }

$compare = @(if ($prev) {
    Compare-Snapshot -Current $tree -Previous @($prev.Rows) -PreviousAt $prev.At
} else { @() })

$alerts = Get-DiskAlerts -CompareRows $compare -MinFreeGB $MinFreeGB -MaxWeeklyGrowthGB $MaxWeeklyGrowthGB -FreeGB $freeGB

$top = $tree | Sort-Object Bytes -Descending | Select-Object -First $TopN
$growthTop = $compare | Sort-Object DeltaBytes -Descending | Select-Object -First 10

$snapshot = @{
    generatedAt = (Get-Date).ToUniversalTime().ToString('o')
    host        = $HostName
    rows        = $tree
}
$snapPath = Join-Path $ReportDir "snapshot-$stamp.json"
$snapshot | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $snapPath -Encoding UTF8

$duration = [math]::Round(((Get-Date) - $started).TotalSeconds, 1)
$md = @()
$md += "# Auditoria de disco - $stamp"
$md += "Host: $HostName | Duracao: ${duration}s"
$md += ''
$md += '## Discos'
$md += "| Drive | Livre GB | Total GB |"
$md += "|---|---:|---:|"
$md += "| C: | $([math]::Round($freeGB,1)) | $([math]::Round($sizeGB,1)) |"
$md += ''
$md += "## Maiores pastas (top $TopN)"
foreach ($t in $top) {
    $gb = [math]::Round($t.Bytes / 1GB, 2)
    $md += "- $($t.Path): $gb GB$(if ($t.Partial) { ' (parcial)' })"
}
$md += ''
$md += '## Crescimento desde anterior'
if ($prev) { $md += "Baseline: $($prev.At.ToString('yyyy-MM-dd HH:mm')) ($($prev.Source))" } else { $md += 'Sem baseline anterior.' }
foreach ($g in $growthTop) {
    $dg = [math]::Round($g.DeltaBytes / 1GB, 2)
    $wg = [math]::Round($g.DeltaPerWeek / 1GB, 2)
    $md += "- $($g.Path): delta $dg GB ($wg GB/semana)"
}
$md += ''
$md += '## Alertas'
if (-not $alerts) { $md += 'Nenhum.' } else {
    foreach ($a in $alerts) { $md += "- [$($a.Kind)] $($a.Path)" }
}
$mdPath = Join-Path $ReportDir "audit-$stamp.md"
$md -join "`n" | Set-Content -LiteralPath $mdPath -Encoding UTF8

$publishFail = $false
if (-not $NoPublish) {
    $topPayload = @($top | Select-Object -First 15 | ForEach-Object {
        $match = @($compare | Where-Object Path -eq $_.Path | Select-Object -First 1)
        $dg = if ($match.Count -gt 0) { $match[0].DeltaBytes } else { $null }
        $deltaGb = if ($null -ne $dg) { [math]::Round(($dg / 1GB), 2) } else { $null }
        @{ path = ($_.Path.Replace($Profile, '~')); gb = [math]::Round($_.Bytes / 1GB, 2); deltaGB = $deltaGb }
    })
    $growthPayload = @($growthTop | ForEach-Object {
        @{ path = ($_.Path.Replace($Profile, '~')); deltaGB = [math]::Round($_.DeltaBytes / 1GB, 2) }
    })
    $partialPaths = @($tree | Where-Object Partial | ForEach-Object { $_.Path.Replace($Profile, '~') })
    $diskPayload = ConvertTo-AuditPayload -Payload @{
        project    = 'zenkit'
        host       = $HostName
        freeGB     = [math]::Round($freeGB, 1)
        sizeGB     = [math]::Round($sizeGB, 1)
        durationS  = $duration
        previousAt = if ($prev) { $prev.At.ToUniversalTime().ToString('o') } else { $null }
        top        = $topPayload
        growth     = $growthPayload
        partial    = $partialPaths
    } -Profile $Profile
    if (-not (Send-NexusEvent -EventType 'PC_DISK_AUDIT' -Payload $diskPayload -KeyFile $KeyFile)) { $publishFail = $true }

    if ($alerts) {
        $reasons = @($alerts | ForEach-Object {
            if ($_.Kind -eq 'free') { "livre $([math]::Round($_.FreeGB,1)) GB < $MinFreeGB GB" }
            else { Format-GrowthPressureReason -Path $_.Path -DeltaPerWeekGB $_.DeltaPerWeekGB -LimitGB $MaxWeeklyGrowthGB -Profile $Profile }
        })
        $pressure = ConvertTo-AuditPayload -Payload @{
            project   = 'zenkit'
            host      = $HostName
            freeGB    = [math]::Round($freeGB, 1)
            minFreeGB = $MinFreeGB
            reasons   = $reasons
        } -Profile $Profile
        if (-not (Send-NexusEvent -EventType 'DISK_PRESSURE' -Payload $pressure -KeyFile $KeyFile)) { $publishFail = $true }
    }
}

if ($publishFail) { exit 2 }
exit 0