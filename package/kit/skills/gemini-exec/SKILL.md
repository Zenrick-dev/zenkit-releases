---
name: gemini-exec
description: Run Gemini CLI headless (`gemini -p`) as a writer or investigator. Pin Flash (cheap), never Pro unless the human operator named that model this turn. Isolate in a worktree. Never merge.
when_to_use: "When the conductor needs Gemini CLI to type or probe a planned diff, or the user asks for gemini -p / Gemini headless. NOT for the interactive TUI, NOT for merge, NOT for Gemini Pro unless the human named that model this turn."
allowed-tools: Read, Glob, Grep, Bash
effort: medium
---

# gemini-exec — Gemini CLI as writer / investigator

> `gemini -p` types and looks. Default **Flash**. Omitting `-m` can land on
> Auto/Pro. Flagship (Pro, "best", vendor default) only if the **human
> operator** named that model **this turn**. `--yolo` applies edits without
> a TTY — required for a typist, not a substitute for a worktree.

Load `provider-orchestration` for the ritual. Load `git-worktrees` before a
write. This file is the **Gemini argv and its traps**.

Canonical: [Headless Mode](https://google-gemini.github.io/gemini-cli/docs/cli/headless.html).
Re-probe `gemini --help` — this CLI moves. Default pin below: `gemini-2.5-flash`.
If the installed CLI rejects that id, probe `--help` / `/model` and pick the
current **Flash** (not Pro). Do not silently upgrade.

---

## 1. Probe (fail honest)

```bash
command -v gemini || { echo "Gemini CLI not installed — do not silently type this as another provider"; exit 1; }
gemini --version
```

Auth: `GEMINI_API_KEY` on **that one invocation**, or the buyer's saved CLI
login. Never log the key. If the binary is missing, **stop**.

---

## 2. Headless write recipe

```bash
cd "$WORKTREE"
gemini -p "$(cat PLAN.md)" \
  --output-format json \
  --yolo \
  -m gemini-2.5-flash
```

| Flag | Why |
|---|---|
| `-p` / `--prompt` | Non-interactive; skip the TUI |
| `--output-format json` | Machine-readable. `stream-json` is for progress UIs |
| `--yolo` / `-y` | Auto-approve edits (typist). Isolated worktree required |
| `-m gemini-2.5-flash` | Cheap writer. **Do not pass Pro unless the human named it this turn** |

`--approval-mode auto_edit` is an alternative to `--yolo` on some builds.
Prefer what `gemini --help` shows on that machine.

Contain the process: own process group + wall-clock timeout.

```bash
setsid timeout --kill-after=10 --signal=TERM 1800 \
  gemini -p "$(cat PLAN.md)" --output-format json --yolo -m gemini-2.5-flash
```

---

## 3. Probe (read-only)

Omit `--yolo`. The CLI should not apply edits. If a build still writes
without `--yolo`, you are in the wrong tree — stop.

---

## 4. When not to use this

- `gemini` is not on `PATH` — ask, do not substitute Cursor/Claude/Codex.
- The cheap typist should be Cursor `composer-2.5` — `cursor-exec`.
- You wanted interactive Gemini. This skill is `-p` only.
- You were about to pass Pro / omit `-m` and the human did not name a
  flagship this turn — stop, or ask.
