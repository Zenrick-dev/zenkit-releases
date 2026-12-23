# mcp-reaper (DEM-ZNK-PER-47, DEM-ZEN-BUG-319)

Plans and optionally kills duplicate or orphan MCP launcher processes on Windows. **Dry-run is the default.**

| File | Purpose |
| --- | --- |
| `plan.mjs` | Pure `classifyMcpServer` + `planReap` |
| `plan.test.mjs` | Node test suite |
| `reap.mjs` | Live process table + plan; `--apply` uses `taskkill` |
| `install-task.ps1` / `uninstall-task.ps1` | Per-user task `ZenKit-McpReaper`, every 15 min |

## Baseline (zenrick, 2026-12-15T01:05Z, CIM + Get-Process)

- Backend `opencode-cli.exe` pid 63196 (`serve --service`) held **33** node children = **11 trios** per server (`nexus-mcp-proxy` ~52–55 MB, `zenkit-bridge --mcp` ~66 MB, `obsidian-mcp-server` ~132–135 MB) ≈ **2767 MB** private in one window; health criterion violated **11×** (proxy count should be ≤ OpenCode window count).
- Four OpenChamber backends held **1 trio** each.
- Claude Desktop root 67908 tree ~5529 MB / 72 procs; one CLI session held bridge ~66 MB + python ~74 MB. The 2026-12-12 08:42 eight-session sample is historical, not reproducible on demand.
- Host top private: `VaultPlugin.exe` (Lenovo) ~7727 MB, unrelated to OpenCode.
- Commit ~62502 MB, free physical ~9402 MB, C: free ~9.6 GB. **npx MCPs configured: 0.**

## Selection

A process is a server only by its executable and script (or package) path; argument text such as an agent prompt is ignored. Before `taskkill`, `--apply` reads the pid again and skips it unless creation time and command line still match the plan.

## Criterion line

`reap.mjs` prints:

`criterion: nexus-mcp-proxy=<n> opencode_windows=<m> ok=<n<=m>`

## Run

```bash
node --test scripts/mcp-reaper/plan.test.mjs
node scripts/mcp-reaper/reap.mjs --json
node scripts/mcp-reaper/reap.mjs --apply --protect 1234   # killing; human approval required
```

Audit JSONL: `%LOCALAPPDATA%\zenkit\mcp-reaper\reap-YYYY-MM-DD.jsonl`

## Probe (DEM-ZNK-FEA-531, 2d)

The Probe runs this planner as `actions.reapMcp` (default `warn`, reports only), so the scheduled task `ZenKit-McpReaper` is replaced by it. The Probe loads `planReap` from `plan.mjs` (nothing copied), and differs from `reap.mjs` in three ways, all deliberate: it never ends a process under a live `claude`, `opencode`, `cursor`, `codex` or OpenChamber process (so an older duplicate under a live agent is not ended any more); it ends one pid with `taskkill /PID /F`, not the tree with `/T`; and it rereads the pid, creation time and command line right before each end, as `applyReap` does. `actions.reapMcp.graceMinutes` is `--grace-minutes` (10). Processes that `reapOrphans` plans are not planned here.

Command lines in logs are truncated to 200 characters; tokens are not printed.

## Related fix

`ops/opencode/plugin-bridge/nexus-mcp-proxy/index.mjs` exits on stdin `end`/`close` so MCP children do not linger after the parent stdio pipe closes.