---
name: codex-exec
description: Run OpenAI Codex CLI non-interactively (`codex exec`) as a writer or investigator. Pin the mini/fast model. Sandbox is read-only until you pass workspace-write. Never a flagship model unless the human operator named it this turn. Never merge.
when_to_use: "When the conductor needs Codex to type or probe a planned diff, or the user asks for codex exec / Codex headless. NOT for the Codex TUI, NOT for merge, NOT as a silent fallback when the binary is missing, NOT for gpt-5.x full / Codex flagship unless the human named that model this turn."
allowed-tools: Read, Glob, Grep, Bash
effort: medium
---
## Política obrigatória de executores — DEM-ZEN-SEC-35

Únicas combinações permitidas para tarefas executadas ou investigadas por CLI: Codex `gpt-6-luna` com esforço `low`; Claude `claude-haiku-5-5` com `--effort low`; Cursor `composer-2.5`; OpenCode Go `opencode-go/deepseek-v4.1-flash`. Não trocar modelo por variável, fallback, tier ou preço. Se o modelo não estiver disponível, falhar e informar; não substituir. Esta política prevalece sobre exemplos anteriores neste documento.


# codex-exec — Codex CLI as writer / investigator

> `codex exec` types and looks. The default sandbox is **read-only**. A run
> that "succeeds" and changes nothing usually forgot `--sandbox workspace-write`.
> `--full-auto` is deprecated; do not teach it. **Pin a mini/fast model.**
> Omitting `-m` is how you get the vendor flagship. Flagship only if the
> **human operator** named that model **this turn**.

Load `provider-orchestration` for the ritual. Load `git-worktrees` before a
write. This file is the **Codex argv and its traps**.

Canonical docs: [Non-interactive mode](https://developers.openai.com/codex/noninteractive).
Re-probe `codex exec --help` when the binary exists — this file was written
from the published docs because the CLI is **not assumed installed**.

---

## 1. Probe (fail honest)

```bash
command -v codex || { echo "Codex CLI not installed — do not silently type this as another provider"; exit 1; }
codex --version
```

If the binary is missing, **stop**. Falling back to `claude -p` or
`cursor-agent` without asking is a cost surprise and a different skill.

Auth:

- Interactive / laptop: saved CLI login (treat `~/.codex/auth.json` like a
  password).
- Automation: `CODEX_API_KEY` on **that one invocation**. Docs: this
  variable is supported in `codex exec`, and you should not export it for
  the whole job if untrusted code (install scripts, tests) will inherit the
  environment.

```bash
# Safe invocation via stdin (avoids ARG_MAX exhaustion and option injection)
cat PLAN.md | CODEX_API_KEY=… codex exec -c model_reasoning_effort=low --sandbox workspace-write -m gpt-6-luna -
```

Never log the key. Never commit `auth.json`.

---

## 2. Headless write recipe

Progress goes to **stderr**. The final agent message goes to **stdout**.
That split is the point — you can pipe the result.

```bash
cd "$WORKTREE" || exit 1   # must be a git repo; Codex refuses otherwise
cat PLAN.md | codex exec -c model_reasoning_effort=low --sandbox workspace-write -m gpt-6-luna -
```

| Flag | Why |
|---|---|
| `exec` | Non-interactive. Not the TUI. |
| `--sandbox workspace-write` | Allow edits. **Default is read-only.** |
| `-m` / `--model` | **Pin the mini/fast id.** Writer and investigator. As of 2026 the usual name is `gpt-6-luna` (probe `codex --help` / the model picker — names drift). **Do not omit.** Vendor default is often a flagship (`gpt-5.5` / current frontier). Flagship only if the **human** named that id this turn |
| `--sandbox danger-full-access` | Broader than the repo. Only in a throwaway container |
| `--json` | JSONL event stream on stdout (thread/turn/item/error). For monitors, not for "print the answer" |
| `-o` / `--output-last-message <path>` | Write the final message to a file (still prints it) |
| `--output-schema <file.json>` | Force the final message to match a JSON Schema |
| `--ephemeral` | Do not persist session files |
| `--ignore-user-config` | Do not load `$CODEX_HOME/config.toml` (CI) |

Deprecated: `--full-auto`. It still exists as compatibility and prints a
warning. New recipes use `--sandbox workspace-write`.

Resume a previous exec (two-stage pipeline, same tree):

```bash
cat PLAN.md | codex exec -c model_reasoning_effort=low --sandbox workspace-write -m gpt-6-luna -
codex exec resume --last -- "fix the failures from the previous run"
```

Prefer a fresh plan over resume unless you intentionally want the prior
context. Resume is how leftover constraints leak into the next job.

Containment: `setsid` + `timeout --kill-after`, same as the other executors.

---

## 3. Git repo required

Codex refuses to run outside a Git repository (destructive-change guard).
Override only with `--skip-git-repo-check` when you are sure. A worktree
**is** a git repo — create it first (`git-worktrees`), then `cd` into it.
Do not skip the check to avoid making a worktree.

---

## 4. What you review afterwards

If you did not pass `--json`, stdout is the final message. Either way:

```bash
git -C "$WORKTREE" status --short
git -C "$WORKTREE" diff
```

The message can claim tests passed. The diff and a command you run yourself
are the ground truth.

With `--json`, do not `jq` the whole stream looking for a single object —
it is JSONL, one event per line (`thread.started`, `turn.completed`,
`item.*`, `error`).

---

## 5. Traps

**Omitting `-m`.** The CLI then uses the account "recommended" model, which
in 2026 has been a flagship. Exec must pin mini/fast. Silence is a flagship
call the human did not make.

**`-m gpt-5.5` (or whatever the current frontier is) because the plan was
hard.** Judgement stays on the conductor. Flagship on this process requires
the human to type the id this turn.

**Read-only default.** The most expensive Codex bug in this skill is
silent: exec returns a reasonable summary and the worktree is clean. Always
pass `--sandbox workspace-write` when the plan says to edit.

**`--full-auto` in a copied snippet.** Deprecated. If you see it in an old
script, replace it.

**`OPENAI_API_KEY` vs `CODEX_API_KEY`.** Automation docs prefer
`CODEX_API_KEY` on the `exec` invocation. Do not scatter both and guess
which one won.

**Job-level env in CI that also runs `npm install`.** Install scripts can
read the key. Docs recommend not setting the key at job level when
repository-controlled code runs in the same environment.

**Two writers.** Codex in worktree A, Cursor in worktree A — same incident
as two checkouts. One executor per tree.

---

## 6. When not to use this

- `codex` is not on `PATH` — ask, do not substitute.
- The cheap typist should be Cursor `composer-2.5` — `cursor-exec`.
- You wanted the TUI. This skill is `exec` only.
- You were about to omit `-m` or pass a flagship id and the human did not
  name it this turn — stop, or ask.
---
