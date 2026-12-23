# disk-audit

Read-only disk audit for Windows (PowerShell 5.1 and pwsh 7). Measures folder sizes via robocopy listing (no copies), compares to the previous snapshot, and optionally posts Nexus events.

Thresholds (defaults): free space below 30 GB or growth above 5 GB per week triggers `DISK_PRESSURE`.

```
pwsh -File scripts/disk-audit/Invoke-DiskAudit.ps1 -NoPublish
pwsh -File scripts/disk-audit/install-task.ps1
pwsh -File scripts/disk-audit/uninstall-task.ps1
```

Status (DEM-ZNK-FEA-531): the Probe starts this script weekly (through the compiled runner `dist/host/disk-audit-runner.js`, run by node, because `conhost` and a detached `pwsh` did not run it on this machine; after 7 days since the last snapshot; one attempt per 24 h; postponed at commitCriticalPct or when the commit is unknown; not in dry run), hidden and detached, with `-ReportDir ~/.zenkit/disk-audit/reports`. The outcome goes to `~/.zenkit/disk-audit/last-result.json`. Copy the latest `snapshot-*.json` from `%USERPROFILE%\zenkit-disk-audit\reports` into that folder once, at install, so the growth history is kept. The scheduled task `zenkit-disk-audit` is still present; remove it with `uninstall-task.ps1` only after the Probe has produced a new snapshot. `Invoke-DiskAudit.ps1` removes its own empty temp folder (`zenkit-robocopy-empty-<guid>` under `%TEMP%`) by default; the owner accepted that.

Events: `PC_DISK_AUDIT` every run; `DISK_PRESSURE` when alerts fire. Failed publish appends to `~/.zenkit/pendente-nexus.md`. NexusCore address: the Probe reads `apiUrl` from `board.json` (or `NEXUS_API_URL`) and passes only the address to the script, as `NEXUS_URL` in the child's environment (never in an argument or a log); a `NEXUS_URL` already set wins. With no address the audit still runs, the event stays pending in `~/.zenkit/pendente-nexus.md`, and the Probe prints one line about it. Exit code 2 (event not sent) is reported in the next Probe run as "not sent to NexusCore", not as a failure; before, it was reported as "ended with code 2".