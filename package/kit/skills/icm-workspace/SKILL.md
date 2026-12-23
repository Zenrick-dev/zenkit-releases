---
name: icm-workspace
description: Design or restructure a folder workspace using Interpretable Context Methodology (ICM)—numbered stages, CONTEXT contracts, factory vs product separation, and disk-based checks.
when_to_use: When recurring sequential human-checked work outgrows a saved prompt; when building or restructuring an agent-readable workspace; when adopting folder structure as architecture without a multi-agent framework.
allowed-tools: Read, Glob, Grep, Write
---

# ICM Workspace

> Method source: [RinDig/icm-architect](https://github.com/RinDig/icm-architect); paper [arXiv:2603.16021](https://arxiv.org/abs/2603.16021) (Interpretable Context Methodology).

## What this skill is (and is not)

| Layer | Holds | This skill |
| --- | --- | --- |
| **Skill** | Stateless method | Teaches how to build and validate an ICM workspace |
| **Workspace** | State and artifacts on disk | You create under a project path (e.g. `examples/...`) |
| **External runtime** | Durable memory, coordination, leases, board | Never copy durable facts into local markdown; use IDs/pointers only |

ICM replaces a multi-agent framework for **sequential, human-gated, repeatable** work: numbered folders carry order, hierarchy carries scope, markdown carries state, `_tools/` runs mechanical checks.

## Ten invariants (compressed)

1. **One folder, one job** — purpose declared inside the folder.
2. **Small stable entry** — root `AGENTS.md` routes only; under ~60 lines; one-line pointers for other agent file names.
3. **Numbering encodes order** — `01_`, `02_`, … where sequence matters.
4. **Every working folder has a contract** — `CONTEXT.md`: inputs, process, outputs, one check.
5. **Factory ≠ product** — stable reference in `_shared/` (or stage `references/`); per-run artifacts in `output/`.
6. **Every stage ends with a check** — `check.md` beside output; first line exactly `pass` or `fail: <reason>`; nothing advances on fail.
7. **Load only what the stage needs** — contract + its inputs + its factory refs; aim under ~8k tokens per stage.
8. **Plain, linkable text** — relative resolvable paths; first `#` heading names the file; `grep -rm1 '^# ' .` should list the tree.
9. **Status on disk** — existence and `check.md`; generated indexes rebuilt by script, not hand-edited.
10. **Instantiate by copying** — `_templates/` + `_tools/`; new unit = copy template, not blank page.

## Context layers (L0–L4)

| Layer | File | Question |
| --- | --- | --- |
| L0 | `AGENTS.md` | Where am I? |
| L1 | root `CONTEXT.md` | Where does this flow go? |
| L2 | stage `CONTEXT.md` | What do I do here? (control surface) |
| L3 | `_shared/`, `references/` | What rules apply? (factory) |
| L4 | `output/` | What am I working on? (product) |

## CONTEXT.md contract (required shape)

```markdown
# <folder_name> - one-line job

## Inputs
- Working (this run): `../01_prev/output/artifact.md`
- Reference (every run): `../../_shared/template.md`

Do NOT load: other stages' output, whole repo, external runtime memory dumps.

## Process
1. If a working input is missing, stop and name it.
2. …

## Outputs
- `artifact.md` -> `output/`

## Check
One concrete criterion (human or `python -I _tools/check_stage.py` from workspace root).
```

Rules: exact backticked paths; separate working vs reference; numbered short process; **exactly one** check; constraints live in L3 files, not repeated in the contract.

## Five forms (pick one)

| Form | Built from | Use when |
| --- | --- | --- |
| **Pipeline** | numbered sequence | Same stages rerun; one deliverable per round |
| **Record library** | shelf of records + status | Unit accumulates (client, session) |
| **Knowledge bundle** | linked note shelves | Product is knowledge |
| **Context map** | org shelves + `consumes:`/`produces:` | Subject is an organization |
| **System map** | nouns/verbs + impact index | Tree agents will edit later |

Forms nest. Shared factory at pipeline root = umbrella catalog over several pipelines.

**Prefer three real stages over seven imagined.** If the whole job fits one saved prompt, do not build a workspace.

## Build mode (new workspace)

1. **Extract structure from how work is described** — repeated unit, end-to-end round, pause points (= checks), stable vs new each run, definition of done, other readers.
2. **Choose form** from the table.
3. **Smallest tree that carries the work** — copy templates/scripts; no speculative folders.
4. **Write contracts** — root `AGENTS.md` + root `CONTEXT.md` + one `CONTEXT.md` per stage; setup questionnaire only if factory needs per-user config.
5. **Walk test** (below).

## Restructure mode (existing tree)

Inventory without moving → find hidden form → classify each file (catalog / contract / factory / product / dead) → find referrers → propose migration map → copy-verify-remove → walk test. On Windows/macOS, watch case collisions (`CONTEXT.md` vs `context.md`).

## Factory layout (ZenKit convention)

```
<workspace>/
  AGENTS.md
  CONTEXT.md
  walk-test.md
  _shared/          # factory only
  _tools/           # stdlib scripts; run from root
  01_<stage>/
    CONTEXT.md
    check.md
    output/         # this round's product
```

Optional: stage-local `references/`, `_templates/`, `_archive/`.

## Mechanical tooling

- `python -I _tools/links.py` — every relative markdown link and every path listed under **Inputs** in any `CONTEXT.md` resolves (including outputs from earlier stages in the same pipeline).
- `check_*.py` per stage where check is mechanical; still write `check.md` with first line `pass` or `fail:`.
- Run checks from workspace root unless the contract names another cwd.

## Walk test (cold agent)

Max **two reads after** opening `AGENTS.md`:

1. Can you answer "where am I" and "where for task X" from entry + ≤2 files?
2. In any stage folder: does `CONTEXT.md` name exact inputs, process, output path, one check?
3. Is status readable from disk (`check.md`, `output/`)?
4. Any routing file bloated with content? Move to shelf; leave pointer.
5. Any fact duplicated? One home; link elsewhere.
6. `links.py` passes after a sample run.
7. Stage contract + declared inputs under ~8k tokens?
8. Broken invariants documented at break site?

Document procedure and expected answers in `walk-test.md`; line `Resultado: pendente — execução do orquestrador` until a cold run is recorded.

## External runtime boundary

- Workspace files describe **this run** and **stable factory** only.
- For external systems: placeholders like `external-runtime: record_event ? not executed in this example round`.
- Do not paste demand titles, lease state, knowledge bodies, or board cards into the repo.

## When to escalate (ICM is wrong tool)

Real-time multi-agent collaboration, high-concurrency multi-tenant services, or automated mid-pipeline branching need a code framework—not ICM.

## ZenKit reference pilot

See `examples/icm-relatorio-lote/` in this repo: three-stage "relatório de lote" pipeline with `_shared` templates, `links.py`, and fixture-only sample round (no external runtime facts copied).