Set-StrictMode -Version Latest

$GB = 1GB
$MIN_PAGEFILE_BYTES = 4GB
$DEFAULT_MARGIN = 0.20

function Get-DefaultDataDir {
    Join-Path $env:LOCALAPPDATA 'zenkit\session-monitor'
}

function Get-Percentile {
    param(
        [Parameter(Mandatory)][double[]]$Values,
        [Parameter(Mandatory)][ValidateRange(0, 100)][double]$Percent
    )
    if ($Values.Count -eq 0) { throw 'Get-Percentile: empty input' }
    $sorted = @($Values | Sort-Object)
    $rank = [math]::Ceiling(($Percent / 100) * $sorted.Count)
    $index = [math]::Max(0, [int]$rank - 1)
    [double]$sorted[$index]
}

# Pure sizing rule: max(4 GB, p99(commit) * (1 + margin) - RAM).
function Get-PagefileRecommendation {
    param(
        [Parameter(Mandatory)][double[]]$CommitSamplesBytes,
        [Parameter(Mandatory)][double]$RamBytes,
        [double]$Margin = $DEFAULT_MARGIN,
        [double]$CoveredDays = 0,
        [int]$RequiredDays = 7,
        [int]$MinSamples = 96
    )
    $p99 = Get-Percentile -Values $CommitSamplesBytes -Percent 99
    $max = ($CommitSamplesBytes | Measure-Object -Maximum).Maximum
    $needed = ($p99 * (1 + $Margin)) - $RamBytes
    $recommended = [math]::Max($MIN_PAGEFILE_BYTES, $needed)
    $recommendedMB = [int64][math]::Ceiling($recommended / 1MB)

    $reasons = @()
    if ($CoveredDays -lt $RequiredDays) { $reasons += "only $([math]::Round($CoveredDays, 2)) of $RequiredDays days covered" }
    if ($CommitSamplesBytes.Count -lt $MinSamples) { $reasons += "only $($CommitSamplesBytes.Count) of $MinSamples samples" }
    if ($max -gt ($RamBytes + $recommendedMB * 1MB)) { $reasons += 'observed max commit exceeds RAM + recommended pagefile' }

    [pscustomobject]@{
        SampleCount       = $CommitSamplesBytes.Count
        CoveredDays       = [math]::Round($CoveredDays, 2)
        RamGB             = [math]::Round($RamBytes / $GB, 2)
        CommitP99GB       = [math]::Round($p99 / $GB, 2)
        CommitMaxGB       = [math]::Round($max / $GB, 2)
        Margin            = $Margin
        RecommendedMB     = $recommendedMB
        RecommendedGB     = [math]::Round($recommendedMB / 1024, 2)
        IsSafe            = ($reasons.Count -eq 0)
        Reasons           = $reasons
    }
}

function Read-PagefileSamples {
    param([Parameter(Mandatory)][string]$Path, [int]$Days = 7)
    if (-not (Test-Path $Path)) { return @() }
    $cutoff = (Get-Date).ToUniversalTime().AddDays(-$Days)
    @(Get-Content $Path | Where-Object { $_.Trim() } | ForEach-Object { $_ | ConvertFrom-Json } |
        Where-Object { ([datetime]$_.ts).ToUniversalTime() -ge $cutoff })
}

Export-ModuleMember -Function Get-DefaultDataDir, Get-Percentile, Get-PagefileRecommendation, Read-PagefileSamples
