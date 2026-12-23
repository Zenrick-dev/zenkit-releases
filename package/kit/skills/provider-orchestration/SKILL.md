---
name: provider-orchestration
description: Split plan / execute / review across coding-agent CLIs (Cursor, Claude Code, Codex, and others when present). Executors are writers and investigators on cheap/fast models — never flagship unless the human operator named that model this turn. The executor is the PR author; the conductor reviews the diff and runs the gate, does not write code or open the PR, and merge belongs to the role named in the order or the coordinator (§2a) — nobody merges their own PR.
when_to_use: "When the user asks to run work on another provider, pass execution to Cursor/composer, Claude Code, Codex, or Gemini CLI, orchestrate multi-provider jobs, or keep planning/review on the current session while a cheaper CLI types or probes. NOT for same-runtime subagents (use coordinator-mode / parallel-agents), NOT for a single small edit the conductor is tempted to make itself (the conductor does not author code: dispatch an executor or escalate), NOT for spawning a flagship model unless the human named it this turn."
allowed-tools: Read, Glob, Grep, Bash
effort: high
---

# Provider orchestration — plan dear, type cheap, review dear

> One agent that plans, types, and reviews on the same expensive meter is how
> a subscription dies. Split the roles. Isolation is Git, not a warning.

## Política obrigatória de executores

Únicas combinações permitidas para tarefas executadas ou investigadas por CLI: Codex `gpt-6-luna` com esforço `low`; Claude `claude-haiku-5-5` com `--effort low`; Cursor `composer-2.5`; OpenCode Go `opencode-go/deepseek-v4.1-flash`. Não trocar modelo por variável, fallback, tier ou preço. Se o modelo não estiver disponível, falhar e informar; não substituir. Esta política prevalece sobre exemplos anteriores neste documento.

This skill is the **conductor**. The per-CLI recipes live in `cursor-exec`,
`claude-exec`, `codex-exec`, and `gemini-exec`. Load those when you are about
to spawn. Do not paste their argv from memory — flags drift.

**Exec is writer + investigator, not flagship.** The spawned CLI types and
looks. It does not architect. Cheap/fast model is the default on every
executor. A flagship id (Opus, Fable, frontier GPT, Gemini Pro, vendor
"best" default) is allowed **only when the human operator named that model
in this turn**. The conductor agent is not the operator — "this looks hard,
I'll spawn Opus" is a violation. If the job needs flagship judgement, keep
it here on the conductor.

---

## 1. What this is (and what it is not)

**This is:** one interactive agent (you) decomposes work, writes an unambiguous
plan, dispatches a **different** coding-agent CLI headless in an isolated
worktree, then reviews the real diff and delivers.

**This is not:**

| Pattern | Where it lives | Why it is a different job |
|---|---|---|
| Subagents in the same runtime (`Task`, native Agent tool) | `coordinator-mode`, `parallel-agents` | Same provider, same bill, same tree unless you isolate |
| The ZenKit bridge router (`execute-claude` / `execute-cursor`) | `zenkit-bridge` | Classifies a request; it does not run the ritual below |
| Selling access to someone else's Claude / Cursor / Codex | — | **Forbidden.** The buyer brings their own subscription. This kit teaches the method. Pooling keys and reselling the CLI is how you inherit the provider's terms. |

If the user said "spin two reviewers", that is `coordinator-mode`. If they said
"you plan, composer types, you review", that is this skill.

---

## 2. The three roles (never collapse them)

| Role | Who | Pays for | Allowed to |
|---|---|---|---|
| **Conductor** | The interactive agent talking to the human (at minimum the orchestrator) | Planning + review tokens | Write the plan, pick the executor, isolate, read the diff, run the gate, iterate. The PR author is the executor, never the conductor; the conductor does not write code and does not open the PR. Merge belongs to the role named in the order or the coordinator (§2a), never to the PR author; nobody merges their own PR |
| **Executor** | A headless CLI in a worktree | Cheap / fast model (writer + investigator) | Type the planned diff, or probe (read-only), and author the PR. **Never pick a flagship model unless the human named it this turn. Never merge. Never push to a protected branch. Never touch a second tree.** |
| **Human** | The operator | The subscriptions | Keys, merge-to-prod, anything destructive |

Collapsing conductor and executor onto one premium model is the default, and
it is the expensive default. Collapsing executor and merger is how autonomous
codegen ships unreviewed.

---

## 3. Probe before you promise

Do not assume the buyer's machine looks like yours. Before dispatching:

```bash
command -v cursor-agent; command -v agent; command -v cursor
command -v claude
command -v codex
command -v gemini
```

A missing binary is not a failure of this skill — it is a missing
subscription. Say which role you can cover with what is installed, and ask
before inventing a fallback that burns the conductor's meter typing.

Auth is the buyer's. Typical env vars (never log, never commit):

| CLI | Auth |
|---|---|
| Cursor | `CURSOR_API_KEY` |
| Claude Code | `ANTHROPIC_API_KEY` or a subscription login / `claude setup-token` |
| Codex | `CODEX_API_KEY` (exec-only) or saved CLI login |
| Gemini CLI | `GEMINI_API_KEY` |

---

## 4. The ritual

### Step 1 — Plan (conductor, expensive)

Write a `PLAN.md` the executor cannot misread:

- Files to touch, and files **not** to touch
- Contracts / signatures that must stay
- Acceptance: commands that must go green
- What "done" looks like in `git status`

Vague plans produce vague diffs. The executor is a typist with a compiler, not
an architect. `plan-writing` applies.

### Step 2 — Isolate (`git-worktrees`)

Every executor run happens in a **dedicated worktree**, never in the shared
tree. Advisory locks warn; they do not isolate. Load `git-worktrees` and
create from the main tree, not from inside another worktree.

Two executors on the same worktree is the same incident as two humans on the
same checkout.

### Step 3 — Dispatch (one executor, one tree)

Pick **one** CLI per worktree. Parallel dispatch is allowed across *different*
worktrees with *disjoint* file sets. Sequential is mandatory when the second
diff depends on the first.

| Job shape | Default executor | Default model |
|---|---|---|
| Implementation / UI / mechanical refactor | Cursor (`cursor-exec`) | `composer-2.5` |
| Type or probe with a Claude subscription | Claude Code (`claude-exec`) | `haiku` |
| Type or probe with a Codex subscription | Codex (`codex-exec`) | the CLI's **mini/fast** id (pin it; omit = often flagship) |
| Type or probe with a Gemini subscription | Gemini CLI (`gemini-exec`) | Flash (`gemini-2.5-flash`); never Pro unless the human named it |

Judgement that needs a flagship stays on the **conductor**. Do not promote
the typist because the plan was hard.

Exact argv: the matching `*-exec` skill. Do not copy from an old session.

### Step 4 — Supervise (conductor)

When the process exits:

```bash
git -C <worktree> status --short
git -C <worktree> diff
```

Read the diff. Run the acceptance commands from the plan. A green executor
exit is not a green change — it means the CLI finished, not that the change
is right.

**Continuidade do mandatário:** o condutor permanece
responsável até diff revisável ou bloqueio humano verdadeiro. Monte um snapshot
JSON (`executor`, `revisao`, `demanda`, `reserva`, `handoff`, `sessao`) e rode:

```bash
node scripts/avaliar-vigilancia-mandato.mjs snapshot.json
```

Ou `avaliar_vigilancia_mandato` no bridge; em `dispatch_handoff` com `rerun:true`,
passe `mandatoSnapshot` só quando `podeIniciarExecutor` for true. Fail-closed no
runtime (`dispatch-mandato-gate.ts` em `server.ts`, sem alterar `dispatch.ts`).

If the diff is wrong, **do not fix it as the conductor**. Write a tighter plan
and dispatch again on the same worktree (idempotent). The conductor typing
"just this one file" is how the split collapses. If no executor is available,
the conductor escalates and records the blockage; it never authors the PR.

### Step 5 — Deliver (conductor)

The executor commits on the worktree branch, pushes, and opens the PR (author).
The conductor reviews the diff and runs the gate; it does not write code and
does not open the PR. Merge belongs to the role named in the order or the
coordinator (§2a), never to the PR author: nobody merges their own PR. Merge to
production stays human when the repo says so.

---

## 5. Cost policy (hard)

Executors are **writers and investigators**. Flagship is not a default, not
a "just this once" the conductor grants itself, and not whatever the CLI
picks when you omit `--model`.

| CLI | Default for exec | Flagship (Opus, Fable, frontier GPT, Pro, …) |
|---|---|---|
| Cursor | `composer-2.5` | Only if the **human** named the id this turn. Fable on Cursor burns included quota unusually fast — still requires the name, plus a warning |
| Claude Code | `haiku` | Only if the **human** named `sonnet` / `opus` / Fable / a full flagship id this turn |
| Codex | mini/fast id, **pinned** | Only if the **human** named it. Omitting `-m` is how you get the vendor flagship by accident |
| Gemini | Flash / cheap | Pro only if the **human** named it |

- House cap: per-token typist models must cost ≤ $2 per 1M tokens (in+out, models.dev
  prices). Claude Haiku (~$6) is **not** cheap on that cap. The default typist/investigator
  is Cursor `composer-2.5` (`cursor-exec` / `dispatch_handoff`); `opencode-go-exec` is
  an optional provider.
- The human operator is the person at the keyboard. A parent agent, a
  subagent, a plan file, or "the other CLI used Opus last time" does not
  authorize flagship.
- Cap Claude with `--max-budget-usd` even on haiku.
- Do not silently fall back to another provider if the chosen CLI is
  missing — that is a cost surprise.
- Never start a second executor to "try the other provider" on the same
  tree. That is two writers, plus two bills.
- See `model-routing`.

### 5.1 Anatomia do executor e política de fallback

Um executor é a soma de cinco partes. Quando uma falha, só uma delas muda, e a mudança
é explícita:

```text
            ┌──────────────────────────────────────────────┐
            │ objetivo  (plano do condutor, critérios)     │
            ├──────────────────────────────────────────────┤
 executor = │ reasoning (modelo + esforço do papel)        │
            │ tools     (CLI do provider, worktree, MCPs)  │
            │ memória   (projeto: demanda, quadro, fatos)  │
            │ fallback  (o que fazer quando algo cai)      │
            └──────────────────────────────────────────────┘
```

Modelo e esforço vêm do papel (triagem, desenvolvimento, teste, revisão), configurados no
bridge e sempre dentro da lista permitida acima (`ZENKIT_EXECUTOR_CONFIG`).

Regra de fallback quando um provider cai:

| Falha | O que o executor faz | O que o condutor pode fazer |
|---|---|---|
| Modelo indisponível ou recusado | Falha e informa o erro real. Não troca de modelo sozinho | Redespachar com outro executor **da lista**, nomeado no `dispatch_handoff` |
| CLI ausente ou sem login | Falha antes de criar worktree ou reserva | Pedir ao humano o login, ou redespachar para outro executor da lista |
| Falha transitória de rede | O bridge repete até 3 vezes | Nada, se recuperou; senão, tratar como as linhas acima |
| Executor termina sem alteração | Handoff fica em `executing` com `outcome: no-changes` | Revisar a saída e decidir: plano mais claro ou encerrar |

Nunca é fallback: subir para um modelo fora da lista, trocar de provider em silêncio,
ou abrir um segundo executor na mesma worktree. Toda troca fica registrada no handoff
(papel, executor, modelo, esforço).

---

## 6. Traps (each one has already cost a session somewhere)

**`--force` / `--sandbox workspace-write` / `--permission-mode dontAsk` without
a worktree.** Those flags exist so the CLI does not stop for a TTY. They are
not a safety story. Isolation is the safety story.

**Codex `exec` is read-only until you say otherwise.** Forgetting
`--sandbox workspace-write` looks like a hung or no-op run.

**Three names for the Cursor CLI.** Official docs say `agent`; some installs
expose `cursor-agent`; the IDE binary also has `cursor agent`. Probe. Do not
hardcode.

**Same-runtime `Task` is not a second provider.** It inherits the parent's
model pin. On Cursor, a subagent with a premium pin in its frontmatter will
bill premium even if the parent is `composer-2.5`. That is a flagship call
the human did not make.

**Omitting `--model` / `-m`.** Vendor default is often flagship. Exec must
pin the cheap id. Silence is not a default.

**Sharing API keys across customers.** Each buyer uses their own
subscription. The kit must still work if the memory service / any other piece of the
seller's stack is absent.

**Executor commit on the conductor's branch.** If you skipped the worktree,
the commit lands wherever the shared tree was. Check `git branch --show-current`
in the worktree before commit.

---

## 7. When not to use this

- The edit is small: it is still executor work. Dispatch an executor; if
  none is available, escalate and record the blockage, never author the PR
  yourself.
- No second CLI is installed and the user did not ask to go get one.
- You would be dispatching a write into the tree you are currently editing.
- The user asked for a second *opinion*, not a second *typist* — that is
  `coordinator-mode`.
---
