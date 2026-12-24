# Pure helpers for the read-only session monitor (DEM-NEX-FEA-201, phase 0).
# Nothing in this module terminates or modifies processes.
Set-StrictMode -Version Latest

$AGENT_NAME_PATTERN = '^(claude|opencode)(\.exe)?$'
$HOST_PATH_PATTERN = '\\WindowsApps\\Claude_|\\OpenCode\\OpenCode\.exe$|OpenChamber'
$HOST_CMD_PATTERN = '\sserve(\s|$)|--type='
$MCP_LAUNCHER_PATTERN = '^(cmd|node|bun|python|pythonw|uv|npx)(\.exe)?$'
$MCP_HINT_PATTERN = 'mcp|desktop-commander|zenkit-bridge|nexus|lsp-daemon|codegraph|\.omo[\\/]'
$BRIDGE_CMD_PATTERN = 'zenkit-bridge.*--mcp'
$MCP_CMD_PATTERN = 'nexus-mcp-proxy|obsidian-mcp-server|desktop-commander|mcp-server'
$OPENCODE_HOST_NAMES = '^(OpenCode|opencode|opencode-cli)(\.exe)?$'
$PYTHON_NAME_PATTERN = '^python'
$NODE_NAME_PATTERN = '^(node|bun)(\.exe)?$'
$UUID_PATTERN = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}'
# Secret names: `auth(?!or)` keeps --author from matching. A value is a double-quoted string
# (escaped quotes allowed), a single-quoted string, or a bare word; an unclosed quote runs to the end.
$SECRET_NAME_PATTERN = '(?:api[-_]?key|token|secret|password|auth(?!or))'
$SECRET_VALUE_PATTERN = '(?:"(?:[^"\\]|\\.)*(?:"|$)|''[^'']*(?:''|$)|\S+)'
# Group 1 is the name and its separator: `--name value`, `--name=value`, `/name value`, or
# `NAME=value` / `$env:NAME = value` (environment style, also before the command).
$SECRET_ARG_PATTERN = '(?i)((?:--?|/)[\w-]*' + $SECRET_NAME_PATTERN + '[\w-]*[=\s]+|(?<![\w.-])(?:\$env:)?\w*' + $SECRET_NAME_PATTERN + '\w*\s*=\s*)' + $SECRET_VALUE_PATTERN
# Header style `X-Api-Key: value` (name must contain a hyphen, so `token: x` in prose is kept);
# the value stops at whitespace or a quote, so a closing quote survives.
$SECRET_HEADER_PATTERN = '(?i)((?<![\w.-])(?=[\w-]*-)[\w-]*' + $SECRET_NAME_PATTERN + '[\w-]*:\s*)[^\s"'']+'
# Password in a URL: scheme://user:password@host (the password stops at the @ or a slash).
$URL_PASSWORD_PATTERN = '(?i)([a-z][a-z0-9+.-]*://[^\s:/@]*:)[^\s@/]+(?=@)'
$MAX_CMDLINE_LENGTH = 200
$MAX_CHILD_CMD_LENGTH = 80
$TICKS_PER_SECOND = 10000000

function ConvertTo-ProcessRecord {
    param(
        [Parameter(Mandatory)] $CimProcess,
        [hashtable]$MemoryByPid = @{}
    )
    $pid = [int]$CimProcess.ProcessId
    $paged = [int64]$CimProcess.PrivatePageCount
    $ws = [int64]$CimProcess.WorkingSetSize
    if ($MemoryByPid.ContainsKey($pid)) {
        $memPaged = [int64]$MemoryByPid[$pid].PrivateMemorySize64
        $memWs = [int64]$MemoryByPid[$pid].WorkingSet64
        if ($memPaged -gt 0) { $paged = $memPaged }
        if ($memWs -gt 0) { $ws = $memWs }
    }
    [pscustomobject]@{
        Pid             = $pid
        ParentPid       = [int]$CimProcess.ParentProcessId
        Name            = [string]$CimProcess.Name
        Path            = [string]$CimProcess.ExecutablePath
        CommandLine     = [string]$CimProcess.CommandLine
        Created         = [datetime]$CimProcess.CreationDate
        PagedBytes      = $paged
        WorkingSetBytes = $ws
        CpuTicks        = [int64]$CimProcess.KernelModeTime + [int64]$CimProcess.UserModeTime
    }
}

function Get-ProcessCostKind {
    param([Parameter(Mandatory)] $Process)
    $cmd = [string]$Process.CommandLine
    if (Test-IsSessionAgent $Process) { return 'session-agent' }
    if ($cmd -match $BRIDGE_CMD_PATTERN) { return 'bridge' }
    if ($cmd -match $MCP_CMD_PATTERN) { return 'mcp' }
    if ([string]$Process.Name -match $PYTHON_NAME_PATTERN) { return 'python' }
    if ([string]$Process.Name -match $NODE_NAME_PATTERN) { return 'node' }
    return 'other'
}

function Get-CostByKind {
    param([Parameter(Mandatory)][AllowEmptyCollection()] [object[]]$Tree)
    $buckets = @{}
    foreach ($kind in @('session-agent', 'bridge', 'mcp', 'python', 'node', 'other')) {
        $buckets[$kind] = @{ count = 0; private = [int64]0; ws = [int64]0 }
    }
    foreach ($p in $Tree) {
        $kind = Get-ProcessCostKind $p
        $buckets[$kind].count++
        $buckets[$kind].private += [int64]$p.PagedBytes
        $buckets[$kind].ws += [int64]$p.WorkingSetBytes
    }
    foreach ($kind in @('session-agent', 'bridge', 'mcp', 'python', 'node', 'other')) {
        $b = $buckets[$kind]
        [pscustomobject]@{
            kind            = $kind
            count           = $b.count
            private_mb      = [math]::Round($b.private / 1MB, 1)
            working_set_mb  = [math]::Round($b.ws / 1MB, 1)
        }
    }
}

function Get-SessionCost {
    param(
        [Parameter(Mandatory)] $Session,
        [Parameter(Mandatory)][AllowEmptyCollection()] [object[]]$Tree
    )
    $byKind = @{}
    foreach ($row in @(Get-CostByKind -Tree $Tree)) { $byKind[$row.kind] = $row }
    [ordered]@{
        agent_mb      = $byKind['session-agent'].private_mb
        bridge_mb     = $byKind['bridge'].private_mb
        mcp_mb        = $byKind['mcp'].private_mb
        python_mb     = $byKind['python'].private_mb
        node_mb       = $byKind['node'].private_mb
        other_mb      = $byKind['other'].private_mb
        bridge_count  = $byKind['bridge'].count
        mcp_count     = $byKind['mcp'].count
    }
}

function Get-McpServerLabel {
    param([Parameter(Mandatory)] $Process)
    $cmd = [string]$Process.CommandLine
    if ($cmd -match 'nexus-mcp-proxy') { return 'nexus-mcp-proxy' }
    if ($cmd -match 'zenkit-bridge') { return 'zenkit-bridge' }
    if ($cmd -match 'obsidian-mcp-server') { return 'obsidian-mcp-server' }
    if ((Test-IsMcpLauncher $Process) -or ($cmd -match $MCP_CMD_PATTERN)) { return 'mcp-other' }
    return 'unknown'
}

function Get-OrphanMcp {
    param(
        [Parameter(Mandatory)][AllowEmptyCollection()] [object[]]$Processes,
        [Parameter(Mandatory)] [datetime]$Now,
        [double]$MinAgeMinutes = 1
    )
    $byPid = @{}
    foreach ($p in $Processes) { $byPid[$p.Pid] = $p }
    $rows = [System.Collections.Generic.List[object]]::new()
    foreach ($p in $Processes) {
        if (-not (Test-IsMcpLauncher $p)) { continue }
        if ($byPid.ContainsKey($p.ParentPid)) { continue }
        $age = ($Now - $p.Created).TotalMinutes
        if ($age -lt $MinAgeMinutes) { continue }
        $rows.Add([pscustomobject]@{
            server     = Get-McpServerLabel $p
            pid        = $p.Pid
            parent_pid = $p.ParentPid
            age_min    = [math]::Round($age, 1)
            private_mb = [math]::Round([int64]$p.PagedBytes / 1MB, 1)
        })
    }
    @($rows | Sort-Object -Property @{ Expression = { $_.age_min }; Descending = $true }, @{ Expression = { $_.pid }; Descending = $false })
}

function Get-OpencodeWindowKey {
    param([Parameter(Mandatory)][AllowEmptyCollection()] [object[]]$Processes)
    $byPid = @{}
    foreach ($p in $Processes) { $byPid[$p.Pid] = $p }
    $keys = [System.Collections.Generic.List[string]]::new()
    foreach ($p in $Processes) {
        if ($p.Name -notmatch $OPENCODE_HOST_NAMES) { continue }
        $parent = $null
        if ($byPid.ContainsKey($p.ParentPid)) { $parent = $byPid[$p.ParentPid] }
        if ($parent -and (Test-IsSessionAgent $parent)) { continue }
        if (-not (Test-IsHostProcess $p)) {
            if ($parent -and ($parent.Name -match $OPENCODE_HOST_NAMES)) { continue }
        }
        $keys.Add((Get-SessionKey $p))
    }
    @($keys | Sort-Object -Unique)
}

function Get-PeakByGroup {
    param(
        [Parameter(Mandatory)][AllowEmptyCollection()] [object[]]$Records,
        [Parameter(Mandatory)][ValidateSet('kind', 'name', 'path')] [string]$Key,
        [int]$WindowSeconds = 60
    )
    if ($Records.Count -eq 0) { return @() }
    $ordered = @($Records | Sort-Object { [datetime]$_.ts })
    $perValue = @{}
    foreach ($rec in $ordered) {
        $ts = [datetime]$rec.ts
        $groups = @($rec.groups)
        if ($groups.Count -eq 0) { continue }
        $sums = @{}
        foreach ($g in $groups) {
            $val = [string]$g.$Key
            if (-not $val) { $val = '(empty)' }
            if (-not $sums.ContainsKey($val)) { $sums[$val] = 0.0 }
            $sums[$val] += [double]$g.private_mb
        }
        foreach ($entry in $sums.GetEnumerator()) {
            $val = $entry.Key
            $mb = [math]::Round($entry.Value, 1)
            if (-not $perValue.ContainsKey($val)) {
                $perValue[$val] = @{
                    peak_mb = 0.0; peak_ts = $null; samples = 0
                    series = [System.Collections.Generic.List[object]]::new()
                }
            }
            $slot = $perValue[$val]
            $slot.samples++
            if ($mb -gt $slot.peak_mb) { $slot.peak_mb = $mb; $slot.peak_ts = $ts }
            $slot.series.Add([pscustomobject]@{ ts = $ts; mb = $mb })
        }
    }
    $result = [System.Collections.Generic.List[object]]::new()
    foreach ($entry in $perValue.GetEnumerator()) {
        $val = $entry.Key
        $slot = $entry.Value
        $series = @($slot.series | Sort-Object { [datetime]$_.ts })
        $lastMb = if ($series.Count -gt 0) { $series[$series.Count - 1].mb } else { 0.0 }
        $windowPeak = $slot.peak_mb
        $windows = 0
        if ($WindowSeconds -gt 0 -and $series.Count -gt 0) {
            $i = 0
            while ($i -lt $series.Count) {
                $start = [datetime]$series[$i].ts
                $end = $start.AddSeconds($WindowSeconds)
                $sum = 0.0
                $j = $i
                while ($j -lt $series.Count -and [datetime]$series[$j].ts -le $end) {
                    $sum += $series[$j].mb
                    $j++
                }
                if ($sum -gt $windowPeak) { $windowPeak = [math]::Round($sum, 1) }
                $windows++
                $i++
            }
        } else {
            $windows = $slot.samples
        }
        $result.Add([pscustomobject]@{
            value         = $val
            peak_mb       = $slot.peak_mb
            samples       = $slot.samples
            windows       = $windows
            retention_mb  = [math]::Round($lastMb, 1)
            peak_ts       = if ($slot.peak_ts) { $slot.peak_ts.ToUniversalTime().ToString('o') } else { $null }
        })
    }
    @($result | Sort-Object -Property peak_mb -Descending)
}

function Test-IsHostProcess {
    # Desktop apps (Claude Desktop, OpenCode desktop, OpenChamber) and `opencode serve` host sessions.
    param([Parameter(Mandatory)] $Process)
    if ($Process.Path -match $HOST_PATH_PATTERN) { return $true }
    return $Process.CommandLine -match $HOST_CMD_PATTERN
}

function Test-IsSessionAgent {
    param([Parameter(Mandatory)] $Process)
    if ($Process.Name -notmatch $AGENT_NAME_PATTERN) { return $false }
    return -not (Test-IsHostProcess $Process)
}

function Test-IsMcpLauncher {
    param([Parameter(Mandatory)] $Process)
    if ($Process.Name -notmatch $MCP_LAUNCHER_PATTERN) { return $false }
    return $Process.CommandLine -match $MCP_HINT_PATTERN
}

function Find-SessionRoots {
    # Session root = topmost agent (claude/opencode, not a host) in its chain,
    # or an MCP launcher whose parent no longer exists (orphan).
    param([Parameter(Mandatory)][AllowEmptyCollection()] [object[]]$Processes)
    $byPid = @{}
    foreach ($p in $Processes) { $byPid[$p.Pid] = $p }
    foreach ($p in $Processes) {
        $parent = $byPid[$p.ParentPid]
        if (Test-IsSessionAgent $p) {
            if ($parent -and (Test-IsSessionAgent $parent)) { continue }
            $hostName = if ($parent) { $parent.Name } else { 'orphan' }
            [pscustomobject]@{ Root = $p; Host = $hostName; Kind = 'agent' }
            continue
        }
        if ((Test-IsMcpLauncher $p) -and -not $parent) {
            [pscustomobject]@{ Root = $p; Host = 'orphan'; Kind = 'orphan-mcp' }
        }
    }
}

function Get-ProcessTree {
    param([Parameter(Mandatory)] $Root, [Parameter(Mandatory)][AllowEmptyCollection()] [object[]]$Processes)
    $children = @{}
    foreach ($p in $Processes) {
        if ($p.Pid -eq $p.ParentPid) { continue }
        if (-not $children.ContainsKey($p.ParentPid)) { $children[$p.ParentPid] = [System.Collections.Generic.List[object]]::new() }
        $children[$p.ParentPid].Add($p)
    }
    $seen = @{}
    $queue = [System.Collections.Generic.Queue[object]]::new()
    $queue.Enqueue($Root)
    while ($queue.Count -gt 0) {
        $node = $queue.Dequeue()
        if ($seen.ContainsKey($node.Pid)) { continue }
        $seen[$node.Pid] = $true
        $node
        if (-not $children.ContainsKey($node.Pid)) { continue }
        # A child created before its parent is a recycled PID, not a real descendant.
        foreach ($c in $children[$node.Pid]) { if ($c.Created -ge $node.Created) { $queue.Enqueue($c) } }
    }
}

function Format-CommandLine {
    param([AllowEmptyString()][AllowNull()] [string]$CommandLine, [int]$MaxLength = $MAX_CMDLINE_LENGTH)
    if (-not $CommandLine) { return '' }
    $redacted = $CommandLine -replace $SECRET_ARG_PATTERN, '$1***'
    $redacted = $redacted -replace $SECRET_HEADER_PATTERN, '$1***'
    $redacted = $redacted -replace $URL_PASSWORD_PATTERN, '$1***'
    $redacted = $redacted -replace '(?i)(bearer\s+)\S+', '$1***'
    if ($redacted.Length -le $MaxLength) { return $redacted }
    return $redacted.Substring(0, $MaxLength) + '...'
}

function Find-SessionClientId {
    # Extracts an explicit session_client_id (UUID v4) from a command line or key=value text.
    param([AllowEmptyString()][AllowNull()] [string]$Text)
    if (-not $Text) { return $null }
    foreach ($m in [regex]::Matches($Text, "(?i)\bsession[_-]?client[_-]?id[=:\s`"']+($UUID_PATTERN)(?![\w-])")) {
        $m.Groups[1].Value.ToLowerInvariant()
    }
}

function Get-CpuSecondsDelta {
    param([int64]$CurrentTicks, [AllowNull()] $PreviousTicks)
    if ($null -eq $PreviousTicks) { return $null }
    $delta = $CurrentTicks - [int64]$PreviousTicks
    if ($delta -lt 0) { return $null }
    return [math]::Round($delta / $TICKS_PER_SECOND, 3)
}

function Get-SessionKey {
    param([Parameter(Mandatory)] $Root)
    return '{0}:{1}' -f $Root.Pid, $Root.Created.ToUniversalTime().ToString('yyyyMMddHHmmss')
}

function New-SessionSample {
    param(
        [Parameter(Mandatory)] $Session,
        [Parameter(Mandatory)][AllowEmptyCollection()] [object[]]$Tree,
        [Parameter(Mandatory)] [datetime]$Now,
        [AllowNull()] $PreviousTicks,
        # Accepted for compatibility with older collectors. A global ID cannot identify this tree.
        [AllowNull()] [string]$FallbackClientId
    )
    $root = $Session.Root
    $cpuTicks = [int64]($Tree | Measure-Object CpuTicks -Sum).Sum
    $clientIds = @($Tree | ForEach-Object { Find-SessionClientId $_.CommandLine } | Where-Object { $_ } | Sort-Object -Unique)
    $children = @($Tree | Where-Object { $_.Pid -ne $root.Pid } |
        ForEach-Object { '{0} {1}' -f $_.Name, (Format-CommandLine $_.CommandLine -MaxLength $MAX_CHILD_CMD_LENGTH) } |
        Select-Object -Unique)
    [ordered]@{
        ts                = $Now.ToUniversalTime().ToString('o')
        session_key       = Get-SessionKey $root
        kind              = $Session.Kind
        host              = $Session.Host
        root_pid          = $root.Pid
        root_name         = $root.Name
        root_path         = $root.Path
        root_cmd          = Format-CommandLine $root.CommandLine
        started_at        = $root.Created.ToUniversalTime().ToString('o')
        age_min           = [math]::Round(($Now - $root.Created).TotalMinutes, 1)
        process_count     = @($Tree).Count
        paged_mb          = [math]::Round(($Tree | Measure-Object PagedBytes -Sum).Sum / 1MB, 1)
        working_set_mb    = [math]::Round(($Tree | Measure-Object WorkingSetBytes -Sum).Sum / 1MB, 1)
        cpu_ticks         = $cpuTicks
        cpu_delta_s       = Get-CpuSecondsDelta -CurrentTicks $cpuTicks -PreviousTicks $PreviousTicks
        children          = $children
        session_client_id = if ($clientIds.Count -eq 1) { $clientIds[0] } else { $null }
        client_id_source  = if ($clientIds.Count -eq 1) { 'cmdline' } elseif ($clientIds.Count -gt 1) { 'ambiguous' } else { 'none' }
    }
}

function Get-Percentile {
    # Nearest-rank percentile.
    param([Parameter(Mandatory)][AllowEmptyCollection()] [double[]]$Values, [Parameter(Mandatory)] [double]$Percent)
    if ($Values.Count -eq 0) { return $null }
    $sorted = @($Values | Sort-Object)
    $rank = [math]::Ceiling($Percent / 100 * $sorted.Count)
    return [double]$sorted[[math]::Max(0, $rank - 1)]
}

function Get-IdleMinutes {
    # Minutes from the last active sample to the latest sample; if never active, from session start.
    # Active = CPU rate since the previous sample >= ActiveCpuSecondsPerMinute. A rate, not a raw delta:
    # a Claude turn parked on a tool result still burns 3-7 s per 15 min, and a sampling gap
    # (sleep, missed run) inflates the raw delta. Samples: one session, sorted by ts.
    param([Parameter(Mandatory)][AllowEmptyCollection()] [object[]]$Samples, [double]$ActiveCpuSecondsPerMinute = 1.0)
    if ($Samples.Count -eq 0) { return $null }
    $last = $Samples[-1]
    $lastActive = $null
    for ($i = 1; $i -lt $Samples.Count; $i++) {
        $s = $Samples[$i]
        if ($null -eq $s.cpu_delta_s) { continue }
        $minutes = ([datetime]$s.ts - [datetime]$Samples[$i - 1].ts).TotalMinutes
        if ($minutes -le 0) { continue }
        if ($s.cpu_delta_s / $minutes -ge $ActiveCpuSecondsPerMinute) { $lastActive = $s }
    }
    $anchor = if ($lastActive) { [datetime]$lastActive.ts } else { [datetime]$last.started_at }
    return [math]::Round(([datetime]$last.ts - $anchor).TotalMinutes, 1)
}

function Get-SessionSummary {
    # Collapses JSONL records into one summary per session_key (latest sample wins).
    param([Parameter(Mandatory)][AllowEmptyCollection()] [object[]]$Records, [double]$ActiveCpuSecondsPerMinute = 1.0)
    $groups = @{}
    foreach ($r in $Records) {
        if (-not $groups.ContainsKey($r.session_key)) { $groups[$r.session_key] = [System.Collections.Generic.List[object]]::new() }
        $groups[$r.session_key].Add($r)
    }
    foreach ($key in $groups.Keys) {
        $ordered = @($groups[$key] | Sort-Object -Property { [datetime]$_.ts })
        $last = [pscustomobject]$ordered[$ordered.Count - 1]
        # Older logs may contain the same machine-wide ID for unrelated process trees.
        $source = if ($last.PSObject.Properties['client_id_source']) { $last.client_id_source }
        $trusted = $source -eq 'cmdline' -and $last.PSObject.Properties['session_client_id'] -and
            $last.session_client_id -is [string] -and $last.session_client_id -match "^$UUID_PATTERN$"
        [pscustomobject]@{
            session_key       = $key
            host              = $last.host
            kind              = $last.kind
            samples           = $ordered.Count
            idle_min          = Get-IdleMinutes -Samples $ordered -ActiveCpuSecondsPerMinute $ActiveCpuSecondsPerMinute
            paged_mb          = [double]$last.paged_mb
            working_set_mb    = [double]$last.working_set_mb
            process_count     = $last.process_count
            session_client_id = if ($trusted) { $last.session_client_id } else { $null }
            client_id_source  = if ($source) { $source } else { 'unknown' }
            last_seen         = [datetime]$last.ts
        }
    }
}

function Get-TopApps {
    # Private memory (commit) summed per process name, largest first. Agent sessions are only part of
    # the commit charge: on 2026-11-29 a browser, a local SD server and a Windows service held most of it.
    param([Parameter(Mandatory)][AllowEmptyCollection()] [object[]]$Processes, [int]$Top = 12)
    $groups = @{}
    foreach ($p in $Processes) {
        $name = [string]$p.Name
        if (-not $groups.ContainsKey($name)) { $groups[$name] = @{ count = 0; bytes = [int64]0 } }
        $groups[$name].count++
        $bytes = [int64]0
        if ($p.PSObject.Properties['PagedBytes']) { $bytes = [int64]$p.PagedBytes }
        elseif ($p.PSObject.Properties['PrivatePageCount']) { $bytes = [int64]$p.PrivatePageCount }
        $groups[$name].bytes += $bytes
    }
    $groups.GetEnumerator() | Sort-Object { $_.Value.bytes } -Descending | Select-Object -First $Top | ForEach-Object {
        [pscustomobject]@{ name = $_.Key; count = $_.Value.count; private_mb = [math]::Round($_.Value.bytes / 1MB, 1) }
    }
}

function Get-ExpiredLogFiles {
    param([Parameter(Mandatory)][AllowEmptyCollection()] [string[]]$FileNames, [Parameter(Mandatory)] [datetime]$Today, [int]$RetentionDays = 14)
    $cutoff = $Today.Date.AddDays(-$RetentionDays)
    foreach ($name in $FileNames) {
        $parsed = [datetime]::MinValue
        $stem = [IO.Path]::GetFileNameWithoutExtension($name) -replace '^apps-', ''
        if (-not [datetime]::TryParseExact($stem, 'yyyy-MM-dd', [cultureinfo]::InvariantCulture, 'None', [ref]$parsed)) { continue }
        if ($parsed -lt $cutoff) { $name }
    }
}

Export-ModuleMember -Function *
