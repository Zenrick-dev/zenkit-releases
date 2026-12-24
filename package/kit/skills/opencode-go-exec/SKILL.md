---
name: opencode-go-exec
description: Run OpenCode Go headless as an optional writer or investigator. Pin opencode-go/deepseek-v4.1-flash. Isolate in a worktree. --auto only for writes. Never merge. Not the default executor — Cursor composer-2.5 is.
when_to_use: "When the human operator explicitly asks for OpenCode Go or ZENKIT_EXECUTOR=opencode-go; when dispatch_handoff is called with executor opencode-go. NOT the default typist (use cursor-exec / dispatch_handoff). NOT for planning, NOT for merge."
allowed-tools: Read, Glob, Grep, Bash
effort: medium
---

## Hierarquia obrigatória

Quando a ordem pedir a hierarquia, preserve o mandato original. Separe entregas independentes. Use o contrato work descrito em kit/hierarquia.md. O coordenador delega ao orquestrador, o orquestrador ao supervisor e este aos executores. Só os executores produzem os artefatos. Verifique os recibos e a árvore de sessões antes de atribuir a entrega à frota.

Os exemplos de sessão direta não atendem a esse mandato. Se faltar suporte, registre o bloqueio técnico, prossiga com etapas independentes autorizadas e não transfira a implementação ao supervisor.

## Política obrigatória de executores — DEM-ZEN-SEC-35

Únicas combinações permitidas para tarefas executadas ou investigadas por CLI: Codex `gpt-6-luna` com esforço `low`; Claude `claude-haiku-5-5` com `--effort low`; Cursor `composer-2.5`; OpenCode Go `opencode-go/deepseek-v4.1-flash`. Não trocar modelo por variável, fallback, tier ou preço. Se o modelo não estiver disponível, falhar e informar; não substituir. Esta política prevalece sobre exemplos anteriores neste documento.


# opencode-go-exec — OpenCode Go CLI as optional writer / investigator

> OpenCode Go in print mode types and looks when the operator opts in. Default
> bulk execution is Cursor `composer-2.5` (`cursor-exec` / `dispatch_handoff`).
> This skill is the **OpenCode argv and traps**. Load `git-worktrees` before the
> first write and `provider-orchestration` for the ritual.

---

## 1. Binary and model (pin, do not drift)

```bash
OPENCODE_BIN="${OPENCODE_BIN:-opencode}"
MODEL="opencode-go/deepseek-v4.1-flash"   # house cheap model; must pass $2/1M cap
```

Probe the binary; fail honestly if missing. Never omit `--model`. The bridge (`resolveOpenCodeBin`) runs the search below by itself; in a shell, set `OPENCODE_BIN` before running.

**Windows, off PATH** (bridge search order; the first existing file wins):

1. `OPENCODE_BIN`. If it points to a missing file, it fails with an error and does not fall back to another binary.
2. `PATH`.
3. `%LOCALAPPDATA%\Programs\@openchamberelectron\resources\opencode-cli\opencode.exe` and `%LOCALAPPDATA%\Programs\@opencode-aidesktop\resources\opencode-cli.exe` (already supported).
4. `%USERPROFILE%\.local\opencode-<version>\node_modules\opencode-ai\bin\opencode.exe` (e.g. v1.19.5; supports `--dir`, `--format`, `--file`, `--pure`, `--auto`). The highest version wins, compared as a number.
5. `%APPDATA%\ai.opencode.desktop\cli\<version>\opencode-cli.exe` (e.g. v2.5.1). The highest version wins, compared as a number.

Nothing found: the bridge fails before starting any process, with the list of every path tried and the name `OPENCODE_BIN` as the variable to set.

- Diagnostics: `Get-Process` / `Get-CimInstance Win32_Process` to locate the running binary.

---

## 2. Headless write recipe

```bash
cd "$WORKTREE"
"$OPENCODE_BIN" run "$(cat PLAN.md)" \
  --format json \
  --auto \
  --model opencode-go/deepseek-v4.1-flash \
  --dir "$WORKTREE"
```

| Flag | Why |
|---|---|
| `run` | Non-interactive one-shot |
| `--format json` | Machine-readable result |
| `--auto` | Apply edits for **write** jobs only — omit for read/investigate |
| `--model` | Pinned cheap model (cap-checked in zenkit-bridge) |
| `--dir` | Working tree root (same as `cd`); OpenCode v1.x only (see note) |

> **Note (`--dir` by OpenCode version):** `--dir` works on OpenCode v1.x. On OpenCode 2.x, omit `--dir` and rely on the process `cwd` (`cd "$WORKTREE"`).

Read / investigate (no file changes intended):

```bash
"$OPENCODE_BIN" run "$(cat PLAN.md)" \
  --format json \
  --model opencode-go/deepseek-v4.1-flash \
  --dir "$WORKTREE"
```

No `--auto` in read mode.

Contain the process: process group + wall-clock timeout (see bridge
`ZENKIT_DISPATCH_TIMEOUT_SECONDS`, default 1800s).

---

## 2b. Pushing without hitting the 120 s limit

The OpenCode shell kills commands after 120 s. `.githooks/pre-push` runs the whole `scripts/quality.sh` (lint, tests for every package, build, doctor), which goes past that limit and gets killed midway. The way out is to run the gate in the background, let it write the receipt, and only then push, which reuses the receipt.

Sequence, from the worktree root, with the work already committed and the tree clean:

```bash
GITDIR="$(git rev-parse --git-dir)"
LOG="$GITDIR/zenkit-quality.log"
( bash scripts/quality.sh; echo "QUALITY_EXIT=$?" ) > "$LOG" 2>&1 < /dev/null &
```

Poll with short calls, never by waiting inside a 120 s call: `tail -n 5 "$LOG"` until the `QUALITY_EXIT=` line appears. Only `QUALITY_EXIT=0` clears the push. Any other value is a failure: do not try to push. `QUALITY_EXIT=75` is not a failed test: the gate did not run because the machine had no free memory (`sem memoria, nao executado`). Free memory and run it again.

With `QUALITY_EXIT=0`, the receipt is in `$GITDIR/zenkit-quality-pass` (lines `HEAD_SHA=` and `TREE_SHA=`). Then:

```bash
git push -u origin "$(git branch --show-current)"
```

The `pre-push` checks the receipt and prints that it skipped `quality.sh`. The rule-contract and lease checks run just the same.

**The receipt is refused, and the gate runs again under the same limit, when:**

- the tree is not clean: any modified, staged or untracked file in `git status --porcelain`. `quality.sh` only writes the receipt if the tree is clean at the end;
- HEAD changed since the run: a new commit, amend, rebase or pull;
- the commit's tree changed (`TREE_SHA`), which happens with any content change;
- the receipt does not exist: the gate failed or was interrupted before its last line, or it ran in another worktree (each worktree has its own git directory).

None of this authorizes `--no-verify`. Skipping the hook removes the gate. The receipt is the only shortcut, and it is valid only under the conditions above.

---

## 3. What you review afterwards

```bash
git -C "$WORKTREE" status --short
git -C "$WORKTREE" diff
```

Trust the diff over CLI narrative JSON.

---

## 4. Cost pin (hard)

- Default executor for the kit is **not** OpenCode Go — it is Cursor `composer-2.5`.
- Use this skill only when the human asked or `ZENKIT_EXECUTOR=opencode-go`.
- Model must stay within the house $2/1M (in+out) cap for per-token providers.

---

## 5. Traps

**`--auto` on a read job** — can mutate files when you only wanted investigation.

**Shared working tree** — always isolate in a git worktree; never type on the conductor tree.

**Assuming OpenCode is installed** — `command -v opencode` (or `OPENCODE_BIN`) before dispatch.

**`OPENCODE_BIN` without quotes in Git Bash** — `OPENCODE_BIN=C:\Users\...` loses its backslashes before Node reads the variable, and the error shows a broken path (`C:Users...`). Use single quotes (`OPENCODE_BIN='C:\Users\...\opencode.exe'`) or forward slashes (`C:/Users/...`).

**OpenCode hanging with open `stdin` (Windows)** — in headless runs on Windows, `opencode.exe run` can stall with no stdout and no diff until timeout if `stdin` stays open. Always redirect/close `stdin` (e.g. an empty file on `RedirectStandardInput`) and prefer `--pure` when external plugins are not needed.

**Multiline quoting in PowerShell** — passing multiline prompts with quotes through `Start-Process -ArgumentList` can fail silently by showing `--help`; write the prompt to a file and pass it via `--file <file>`.

---

## 6. When not to use this

- Default plan execution — use `dispatch_handoff` / `cursor-exec` with `composer-2.5`.
- Judgement the plan did not already encode — conductor or plan first.
- Human did not opt into OpenCode Go this turn.
