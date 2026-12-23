# session-monitor (DEM-NEX-FEA-201, DEM-ZNK-PER-46)

Read-only measurement for idle agent sessions and MCP/orphan cost on Windows. It **never terminates processes**.

| File | Purpose |
| --- | --- |
| `collect.ps1` | One JSONL line per session to `%LOCALAPPDATA%\zenkit\session-monitor\YYYY-MM-DD.jsonl` (14-day retention) |
| `analyze.ps1` | Idle p50/p90/p99, paged memory held by idle sessions, **cost breakdown** (when present), orphan MCP section |
| `watch.ps1` | Peak sampler to `%LOCALAPPDATA%\zenkit\agent-cost\peak-YYYY-MM-DD.jsonl` |
| `report-peak.ps1` | Peak MB by kind/path from `peak-*.jsonl` |
| `cycles.ps1` | Repeated command cycles with before/after MB and orphan children |
| `install-task.ps1` / `uninstall-task.ps1` | Per-user `ZenKit-SessionMonitor`, every 15 min |
| `SessionMonitor.psm1` | Pure helpers + cost/orphan/peak (Pester in `SessionMonitor.Tests.ps1`) |

## Probe (DEM-ZNK-FEA-531, 2c)

The Probe writes these same files (`sessions.mode`, default `warn`) from the process listing of its own full run, so `ZenKit-SessionMonitor` is replaced by it. Field names, order and types are the module's; `New-SessionGolden.ps1` writes the golden output of this module for the fixture in `packages/zenkit-bridge/src/__tests__/fixtures/session-equality`, and `probe-sessions.test.ts` compares the TypeScript output with it. The differences (private memory from `Win32_Process` only, no `Get-Process`; milliseconds in `started_at`) are listed in `packages/zenkit-bridge/src/host/probe-sessions.ts`. When a run finds a sample less than 10 minutes old from another collector, it writes nothing. The Probe never ends a process.

## session_client_id

Samples are grouped by **session_key** (root PID plus UTC start time). A recycled PID with a later start time is a separate session. Across the session process tree, a single distinct UUID v4 in command lines is recorded with `client_id_source=cmdline`; when none is found, `client_id_source=none`; when more than one distinct ID appears, `client_id_source=ambiguous`. In the `none` and `ambiguous` cases, `session_client_id` stays null. Only a valid cmdline ID may be correlated with NexusCore.

## Session model

- **Session root**: topmost `claude.exe`/`opencode.exe` not a host (Claude Desktop, OpenCode desktop, OpenChamber, `opencode serve`).
- **Orphan MCP**: MCP launcher whose parent PID is absent from the process table.
- **Private memory**: `Win32_Process.PrivatePageCount` for every process; `Get-Process.PrivateMemorySize64` only as a fallback when the CIM value is missing or zero.
- Per sample adds `cost` (`agent_mb`, `bridge_mb`, `mcp_mb`, …) and up to five global `orphan_mcp` rows.

## Cost kinds (`Get-ProcessCostKind`)

Order: session-agent → bridge (`zenkit-bridge.*--mcp`) → mcp (`nexus-mcp-proxy`, `obsidian-mcp-server`, …) → python → node/bun → other.

## Baseline (zenrick, 2026-12-15T01:05Z)

Same host snapshot as `scripts/mcp-reaper/README.md`: one `opencode-cli` backend held 11 MCP trios (~2767 MB private) in a single window; criterion `nexus-mcp-proxy count ≤ OpenCode window count` failed 11×. Use `watch.ps1` + `report-peak.ps1` for live peaks; `scripts/mcp-reaper/reap.mjs --json` for reap planning (dry-run default).

## Privacy

Secret-like arguments redacted; command lines truncated to 200 characters (`Format-CommandLine`).

## Run

```powershell
Import-Module Pester -RequiredVersion 3.4.0
Invoke-Pester scripts/session-monitor
powershell -NoProfile -File scripts/session-monitor/watch.ps1 -Once -Tag selftest
powershell -NoProfile -File scripts/session-monitor/report-peak.ps1 -LastMinutes 5
powershell -NoProfile -File scripts/session-monitor/collect.ps1
powershell -NoProfile -File scripts/session-monitor/analyze.ps1 -IdleThresholdMinutes 60
```

Companion: `scripts/mcp-reaper/` (scheduled duplicate/orphan MCP cleanup, dry-run by default).
