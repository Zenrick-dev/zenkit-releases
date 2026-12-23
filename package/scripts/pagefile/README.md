# Pagefile sizing (DEM-NEX-FEA-201, F6)

Resize the Windows pagefile only from measured data.

| Script | Changes the system? | What it does |
| --- | --- | --- |
| `measure.ps1` | No | One sample of `\Memory\Committed Bytes`, `\Memory\Commit Limit` and `Win32_PageFileUsage` appended to `%LOCALAPPDATA%\zenkit\session-monitor\pagefile.jsonl`. `-Watch` loops every 15 min. |
| `recommend.ps1` | No | `size = max(4 GB, p99(commit) * 1.20 - RAM)` over the last `-Days` (default 7). Exit 0 = SAFE, 2 = NOT SAFE. |
| `apply.ps1` | Yes | Needs admin and `-Confirm`. Refuses unless recommend is SAFE. Backs up the current config, sets a fixed size via CIM (`AutomaticManagedPagefile=false`). Reboot required. |
| `rollback.ps1` | Yes | Needs admin and `-Confirm`. Restores the latest (or `-BackupFile`) backup. Reboot required. |

SAFE requires: at least `-Days` of coverage, at least 96 samples (one day at 15 min), and the
observed max commit fitting inside RAM + recommended size.

The Probe replaces the scheduled task `zenkit-pagefile-measure`: each one-shot run of `host probe`
on Windows appends the same line to `pagefile.jsonl`, from the same `cscript` run as its light
sample (DEM-ZNK-FEA-531). `measure.ps1` stays for manual samples; do not create the task again.

For a manual sample without the Probe (not automatic):

```powershell
schtasks /Create /SC MINUTE /MO 15 /TN zenkit-pagefile-measure /TR "conhost.exe --headless pwsh -NoProfile -File <repo>\scripts\pagefile\measure.ps1"
```

Tests: `Invoke-Pester scripts/pagefile/PagefileSizing.Tests.ps1` (Pester 5).
