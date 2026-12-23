# worktree-reaper

Removes abandoned linked git worktrees and optional full clones under `--clones` roots (DEM-ZEN-FEA-217, DEM-ZNK-FEA-364). Dry-run unless `--apply`.

| Kind | State | Idle | Action |
|---|---|---|---|
| linked worktree | clean, pushed, merged or gone branch | > 48 h | remove |
| linked worktree | dirty or unpushed | > 7 d, with `--archive` | archive then remove |
| linked worktree | dirty or unpushed | any without `--archive` | keep |
| clone (`--clones` only) | clean, pushed, merged, network origin | > 48 h | remove |
| protected path component, locked, cwd in use, process probe fail | - | - | keep |

Protected path components (case-insensitive, exact segment): `Pixion-AI`, `StabilityMatrix`, `Kyron-VRM`, `vm_bundles`, `.ollama`, `ollama`, plus `REAPER_PROTECT` (space-separated).

```
bash reap.sh [--apply] [--archive DIR] [--host NAME] [--clones ROOT]... ROOT...
bash run-windows.sh          # scheduled entry (REAPER_APPLY=1 to apply)
bash test.sh
```

`MAX_RUNTIME_S` (default 1500) stops evaluating new candidates when exceeded; deferred items are not failures (exit 0). Each run can post `WORKTREE_REAPER_RUN` when `NEXUS_KEY_FILE` is set.

## Windows Task Scheduler

Action that works under headless `conhost` (fds 0–2 may be closed):

- **Program:** `conhost.exe`
- **Arguments:** `--headless "C:\Program Files\Git\bin\bash.exe" -lc "REAPER_APPLY=1 MAX_RUNTIME_S=900 bash \"$LOCALAPPDATA/zenkit/worktree-reaper/run-windows.sh\" >/dev/null 2>&1"`
- **Time limit:** PT30M; daily at 05:00

`MAX_RUNTIME_S=900` because the limit is only checked between folders; one large folder can take ~10 minutes.

**Task result is misleading:** `conhost` always reports exit 0 to the scheduler even when the script fails. Use the last line of `%LOCALAPPDATA%\zenkit\worktree-reaper\run.log` (`run-windows: … fim, codigo N`; missing line = killed midway) or the `WORKTREE_REAPER_RUN` Nexus event.

`run-windows.sh` exit **70** = reap finished without a complete summary (interrupted or incomplete run). Summary lines use `liberado` / `liberaria` with measured MB, `ao menos N MB (K pasta(s) de tamanho desconhecido)`, or `tamanho desconhecido (K pasta(s))` when `du` times out or fails (never shown as `0 MB`).

Clone rules: never removed outside a `--clones` root; local-path `origin` kept unless `REAPER_TEST_LOCAL_REMOTE=1`; ignored `.env` (not `*.example`) kept.