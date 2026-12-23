---
name: cursor-exec
description: Run Cursor's coding-agent CLI headless as a writer or investigator. Pin composer-2.5. Never a flagship model unless the human operator named that id this turn. Isolate in a worktree. --force only because there is no TTY. Never merge.
when_to_use: "When the conductor needs Cursor to type a planned diff or probe the tree; when the user asks to pass execution to Cursor / composer-2.5 / cursor-agent. NOT for interactive Cursor chat, NOT for planning, NOT for merge, NOT for Opus/Fable/Sonnet unless the human named that model this turn."
allowed-tools: Read, Glob, Grep, Bash
effort: medium
---
## Política obrigatória de executores — DEM-ZEN-SEC-35

Únicas combinações permitidas para tarefas executadas ou investigadas por CLI: Codex `gpt-6-luna` com esforço `low`; Claude `claude-haiku-5-5` com `--effort low`; Cursor `composer-2.5`; OpenCode Go `opencode-go/deepseek-v4.1-flash`. Não trocar modelo por variável, fallback, tier ou preço. Se o modelo não estiver disponível, falhar e informar; não substituir. Esta política prevalece sobre exemplos anteriores neste documento.


# cursor-exec — Cursor CLI as writer / investigator

> Cursor in print mode types and looks. It is not the architect, and it is
> not allowed to merge. Default `composer-2.5`. Flagship ids (Fable, Opus,
> Sonnet, any frontier pin) only if the **human operator** named that model
> **this turn** — the conductor does not get to decide.

Load `provider-orchestration` for the ritual (plan → isolate → dispatch →
review). This file is the **Cursor argv and its traps**. Load `git-worktrees`
before the first write.

Official headless reference: [Using Headless CLI](https://cursor.com/docs/cli/headless).

---

## 1. Binary names (probe, do not hardcode)

Installs disagree:

| Form | Where it shows up |
|---|---|
| `agent -p …` | Current Cursor CLI docs |
| `cursor-agent -p …` | Standalone binary (`cursor.com/install`) |
| `cursor agent -p …` | IDE CLI exposing `agent` as a subcommand |

```bash
if command -v cursor-agent >/dev/null; then BIN=cursor-agent
elif command -v agent >/dev/null; then BIN=agent
else echo "Cursor CLI not installed"; exit 1
fi
"$BIN" --version
```

Auth: `CURSOR_API_KEY` in the environment (or `--api-key`). Never echo, log,
or commit it. Without a key, fail honestly — do not silently type the diff
as the conductor.

---

## 2. Headless write recipe

Print mode (`-p` / `--print`) runs once and exits. **Without `--force` (alias
`--yolo`), file changes are proposed, not applied.** That is the documented
behaviour. `--force` is required for a typist; it is not a substitute for a
worktree.

```bash
cd "$WORKTREE"   # already an isolated git worktree
"$BIN" -p "$(cat PLAN.md)" \
  --output-format json \
  --force \
  --model composer-2.5 \
  --trust
```

| Flag | Why |
|---|---|
| `-p` | Non-interactive; skip the TTY |
| `--output-format json` | One object on success; machine-readable. `stream-json` is for progress UIs, not for "did it finish" |
| `--force` | Apply edits without confirmation |
| `--model composer-2.5` | Default. Writer/investigator. **Do not pass a flagship id unless the human named it this turn.** Fable on Cursor burns included quota unusually fast — warn, still require the name |
| `--trust` | Headless workspace trust prompt otherwise stalls |

`--workspace <dir>` is valid if you cannot `cd`. Prefer `cd` into the
worktree so relative paths in the plan match.

Contain the process: own process group + wall-clock timeout. An orphaned
child keeps billing after you think it died.

```bash
# pattern — adjust timeout to the job
setsid timeout --kill-after=10 --signal=TERM 1800 \
  "$BIN" -p "$(cat PLAN.md)" --output-format json --force --model composer-2.5 --trust
```

Capture stdout / stderr / exit code next to the worktree (and gitignore that
directory). A non-zero exit is a failed run, not a signal to retry on the
shared tree.

---

## 3. What you review afterwards

```bash
git -C "$WORKTREE" status --short
git -C "$WORKTREE" diff
```

JSON on stdout is the CLI's story. The diff is the ground truth. If they
disagree, believe the diff.

---

## 4. Cost pin (hard) — writer and investigator

This process **types and looks**. It does not architect.

- Default `--model composer-2.5`.
- Agent frontmatter emitted for Cursor is forced to `composer-2.5` by the
  generator. A premium pin in `kit/agents/` is a generator failure, not a
  warning — that path has no human in the loop.
- Subagents inherit that pin. A `Task` whose agent file says Fable will bill
  Fable even if the parent was `composer-2.5`. That is a flagship call the
  human did not make.
- **Flagship override:** only the human operator, by model id, this turn.
  "The plan is hard" / "the conductor is Opus" / `ZENKIT_CURSOR_MODEL` in
  the environment of a parent agent does **not** count. Fable still gets a
  warning (known quota burner) even when named.
- Omit `--model` is not a default — pin it. Vendor "recommended" is often
  flagship.

---

## 5. Traps

**Windows: never launch the CLI from Git Bash.** Started from a Git Bash
process tree, the Cursor CLI (seen on 2026.11.22) wraps every hook command in
its PowerShell preamble but evaluates it with bash. Every hook then fails with
`eval: line 1: syntax error near unexpected token '('` and blocks Read, Write
and Shell; the run "succeeds" with an empty diff. Clearing `SHELL`, `MSYSTEM`
or the other MSYS variables does not help, and neither does `pwsh -Command`
spawned from bash: the bash ancestry is what triggers it. Launch from a
PowerShell process that bash did not start (the PowerShell tool, a terminal
tab, the bridge):

```powershell
Set-Location $Worktree
& "$env:LOCALAPPDATA\cursor-agent\agent.cmd" -p (Get-Content PLAN.md -Raw) `
  --output-format json --force --trust --model composer-2.5
```

Check for `Hook blocked` in the output before trusting any result.

**Print mode without `--force` looks successful and changes nothing.** You
will "review" an empty diff and think the plan was a no-op.

**`--force` on the shared working tree.** The flag exists because there is no
human to click Approve. The worktree is what stops it from writing the
conductor's unfinished files.

**Injected kit files leaking into the PR.** If you generate `.cursor/` /
`.claude/` into the worktree so the executor follows this kit, exclude them
from `git add` (per-worktree `info/exclude` is the usual mechanism). The
buyer did not ask for a kit dump in their diff.

**Assuming `cursor` (the editor) is the agent CLI.** `command -v cursor` can
succeed and still not speak `-p`. Probe `cursor-agent` / `agent` as above.

---

## 6. When not to use this

- You are in an interactive Cursor session and the edit is small: that is
  still executor work. Dispatch the executor, or if none is available the
  orchestrator escalates and records the blockage; it never authors the PR.
- The job needs judgement the plan did not already make — that is the
  conductor, or `claude-exec` if Claude is the typist.
- You were about to pass `--model` a flagship id and the human did not name
  it this turn — stop. Keep judgement on the conductor, or ask.
---
