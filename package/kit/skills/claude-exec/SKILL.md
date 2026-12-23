---
name: claude-exec
description: Run Claude Code headless (`claude -p`) as a writer or investigator. Default haiku. JSON out, budget cap, permission-mode that cannot stall on a TTY, isolated worktree. Never merge. Never a flagship model unless the human operator named it this turn.
when_to_use: "When the conductor needs Claude Code to type or probe a planned diff headless; when the user asks for claude -p / Claude Code exec / print mode. NOT for the interactive session you are already in, NOT for merge, NOT for Cursor (use cursor-exec), NOT for sonnet/opus/Fable unless the human named that model this turn."
allowed-tools: Read, Glob, Grep, Bash
effort: medium
---
## Política obrigatória de executores — DEM-ZEN-SEC-35

Únicas combinações permitidas para tarefas executadas ou investigadas por CLI: Codex `gpt-6-luna` com esforço `low`; Claude `claude-haiku-5-5` com `--effort low`; Cursor `composer-2.5`; OpenCode Go `opencode-go/deepseek-v4.1-flash`. Não trocar modelo por variável, fallback, tier ou preço. Se o modelo não estiver disponível, falhar e informar; não substituir. Esta política prevalece sobre exemplos anteriores neste documento.


# claude-exec — Claude Code as writer / investigator

> `claude -p` is the SDK/print path: one prompt, tools, exit. This process
> types and looks. Default **haiku**. Flagship (sonnet, opus, Fable, a full
> frontier id) only if the **human operator** named that model **this turn**.
> The conductor does not get to decide. Cap the budget. Do not stall on a TTY.

## Custo (house cap)

`haiku` (~$6/1M in+out on models.dev prices) is the cheapest *Claude* option but
it is **above the house cap of $2/1M** — so it is not a "cheap" model. For cheap
typing and probing, prefer `opencode-go-exec` (`opencode-go/deepseek-v4-flash`,
~$0.75/1M). Use Claude `haiku` only when the human asks for Claude, or the run is
on a flat-rate Claude subscription (not per-token). See `model-routing.mdc`.

Load `provider-orchestration` for the ritual. Load `git-worktrees` before a
write. This file is the **Claude argv and its traps**.

Flags below were checked against Claude Code **2.1.x** help (`claude --help`)
and the [CLI reference](https://docs.anthropic.com/en/docs/claude-code/cli-reference).
Re-probe `claude --help` if a flag starts being ignored — this CLI moves.

---

## 1. Probe

```bash
command -v claude || { echo "Claude Code CLI not installed"; exit 1; }
claude --version
claude auth status --text   # exit 0 if logged in; 1 if not
```

Auth in automation: `ANTHROPIC_API_KEY`, or `claude setup-token` for a
long-lived subscription token. `--bare` refuses OAuth/keychain and accepts
only `ANTHROPIC_API_KEY` / `apiKeyHelper` — useful in CI, hostile to a
developer laptop that only has a login cookie.

Never log the key.

---

## 2. Headless write recipe

Print mode skips the workspace-trust dialog. Only run it in a tree you
trust — meaning the isolated worktree, not a random checkout.

```bash
cd "$WORKTREE"
claude -p "$(cat PLAN.md)" \
  --output-format json \
  --no-session-persistence \
  --permission-mode dontAsk \
  --max-budget-usd 2 \
  --model haiku
```

| Flag | Why |
|---|---|
| `-p` / `--print` | Non-interactive; write the result and exit |
| `--output-format json` | One result object (`text` default, `stream-json` for pipes) |
| `--no-session-persistence` | Do not leave a resumable session on disk for a typist run |
| `--permission-mode dontAsk` | A script cannot answer a permission prompt; it will hang |
| `--max-budget-usd` | Hard cap. Pick a number that matches the job; `2` is a starting point, not a law |
| `--model` | Default **`haiku`**. Writer and investigator. `sonnet` / `opus` / Fable / a full flagship id **only if the human named it this turn**. The conductor saying "this is hard" does not count. Omit `--model` is how you inherit a flagship default — pin it |

Optional, when you must narrow hands:

```bash
  --allowedTools "Read,Edit,Write,Bash,Glob,Grep"
```

`--allowedTools` lets those tools run without a prompt; `--tools` *restricts
the set that exists at all*. Do not confuse them. An empty `--tools` disables
every built-in tool and the typist can only talk.

`--dangerously-skip-permissions` (bypass) is for sandboxes with no network
and no secrets. A worktree on a developer laptop is not that sandbox. Prefer
`dontAsk` + an allowlist.

`--bare` starts faster (skips hooks, plugins, CLAUDE.md auto-discovery). Use
it when the plan is the whole instruction. Do **not** use it if you injected
this kit into the worktree and want those skills to load.

Containment: same as Cursor — `setsid` + `timeout --kill-after`. Wall-clock
timeout is not `--max-budget-usd`; you want both. Budget stops API spend.
Timeout stops a stuck tool loop.

---

## 3. Headless *read-only* recipe (verify, do not type)

When the conductor needs a second Claude to re-probe live truth (tests,
HTTP, git) without writing:

```bash
claude -p "$VERIFY_PROMPT" \
  --output-format json \
  --no-session-persistence \
  --permission-mode dontAsk \
  --max-budget-usd 1 \
  --model haiku \
  --allowedTools "Read,Grep,Glob,Bash(curl *),Bash(git *),Bash(npm *),Bash(pytest *)"
```

Tighten the Bash patterns to what the probe actually needs. A verify run
that received `Write` is not a verify run.

---

## 4. Output

JSON shape varies by version. Tolerate at least:

- `result` / `content` / `text` for the final message
- `is_error`
- `total_cost_usd` (self-reported — useful, not gospel)
- `usage.input_tokens` / `output_tokens`

A parse failure is a failed run. Do not "extract the prose from stderr and
carry on".

Then, for writes:

```bash
git -C "$WORKTREE" status --short
git -C "$WORKTREE" diff
```

---

## 5. Traps

**You are already Claude.** If this session *is* Claude Code interactive,
`claude -p` is a **second** process with a **second** bill. That is the
point when you are the conductor and want a capped writer. The conductor
does not fall back to editing itself, not even when the edit is small. The
second process still defaults to haiku, not to whatever this session is
running.

**`--model sonnet` or `--model opus` because the plan was hard.** Judgement
stays on the conductor. Flagship on this process requires the human to type
the id this turn. "I'll just bump it" is the billing leak this skill exists
to stop.

**Omitting `--model`.** Print mode then uses the account default, which is
often a flagship. Pin `haiku`.

**`--permission-mode default` in a script.** It will stop for a prompt
nobody will see. `dontAsk` or an explicit allowlist.

**`--dangerously-skip-permissions` as a habit.** It skips more than file
edits. Keep it for throwaway sandboxes.

**No `--max-budget-usd`.** Print mode will happily spend until the job
"finishes". Caps are part of the recipe, not an optimization.

**`--continue` / `--resume` on a typist job.** Persistence is for a human
conversation. A typist run should be one-shot (`--no-session-persistence`)
so the next plan cannot silently inherit the last one.

**Worktree flag on Claude (`-w` / `--worktree`).** Claude can create its own
worktree. Prefer the conductor creating the worktree (`git-worktrees`) so
the path is deterministic and two jobs cannot nest.

---

## 6. When not to use this

- The conductor is already Claude and the edit looks small: that is still
  executor work. Dispatch the executor, or if no executor is available the
  orchestrator escalates and records the blockage; it never authors the PR.
- The typist should be Cursor's cheap model — `cursor-exec`.
- The typist should be Codex — `codex-exec`.
- You were about to pass `--model` a flagship id and the human did not name
  it this turn — stop, or ask.
---
