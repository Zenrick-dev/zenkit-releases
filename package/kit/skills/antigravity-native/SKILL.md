---
name: antigravity-native
description: Use Antigravity native subagent primitives (define_subagent, invoke_subagent, send_message, reactive wakeup, /swarm, /teamwork, run_workflow) for in-runtime delegation under the ADR-0007 hierarchy, instead of spawning an external headless CLI.
when_to_use: "When running inside Antigravity and the requested executor uses Antigravity's built-in model family; when a task calls for define_subagent, invoke_subagent, send_message, reactive wakeup, /swarm, /teamwork, or run_workflow. NOT when the order names an external provider or model, NOT for a headless CLI in an isolated worktree (use cursor-exec, claude-exec, codex-exec, or opencode-go-exec), NOT for merge."
allowed-tools: Read, Glob, Grep, Bash
effort: medium
---

# antigravity-native — native delegation inside Antigravity

Native primitives keep work in the runtime: shared task state, direct messages, and reactive wakeup instead of an external child process. They are the first choice only while the requested role and model fit Antigravity's built-in family; provider and model identity are decided by the order, not by convenience.

## 1. Native primitives vs. external headless CLI

| Situation | Route |
|---|---|
| Role runs on Antigravity's built-in model family; task benefits from native subagent lifecycle, shared context, or workflow stages | Native: `define_subagent`, `invoke_subagent`, `send_message`, reactive wakeup, `/swarm`, `/teamwork`, `run_workflow` |
| Order names a different provider or model, or requires an isolated headless process or worktree | Explicit external CLI skill: `cursor-exec` (default), `claude-exec`, `codex-exec`, `opencode-go-exec` |
| Multi-agent exploration or a repeatable staged run on native models | `/swarm`, `/teamwork`, or `run_workflow`, still following the hierarchy below |

Do not use a native subagent to emulate an external provider. Do not switch to an external CLI just to avoid learning the native lifecycle.

## 2. Hierarchy and role separation (ADR-0007)

- **Coordinator** directs and deploys. Sets scope, requests roles, and integrates outcomes; never authors PRs.
- **Orchestrator** decomposes the demand, dispatches work, and reviews the real diff and test evidence. Sends a correction as a new order; never accepts a weak result or blames the executor tier.
- **Supervisor** runs in a separate session, audits independently, and returns a blocking verdict. An adverse verdict blocks the next batch until fixed or explicitly overruled by the authorized role.
- **Executor** edits, tests, pushes, and opens the PR. Uses the smallest suitable model in the allowed family and returns exact evidence: paths, commands, outputs, commit and PR link.
- **Nobody merges their own PR.** Merge belongs to the role named in the order or the coordinator, under the owner's authorization.

The same separation holds in `/swarm`, `/teamwork`, and `run_workflow`: an agent does not silently absorb another role's job.

## 3. Workflow patterns

1. **Describe the role once.** Use `define_subagent` for a distinct role (executor, reviewer, supervisor) with explicit scope, permitted tools, and required return format.
2. **Invoke with a self-contained snapshot.** `invoke_subagent` receives a handoff: goal, target repo/worktree/branch, files or discovery mode, constraints, acceptance checks, and current state. The subagent may start with a fresh context.
3. **Steer, do not re-brief.** Use `send_message` for new facts, scope corrections, or a changed acceptance check while the subagent is active. A message is not a substitute for a complete initial snapshot.
4. **Wait for wakeup.** After invoking, finish the turn and let the reactive wakeup deliver completion. Do not poll in a loop.
5. **Validate evidence before dispatching the next role.** Check the actual diff, test commands, output, and PR link. If anything is missing, request it or respawn with an updated snapshot.

## 4. Verified pitfalls and rules

- **`EnableWriteTools: false` also removes discovery.** `shell`, `glob`, and `grep` disappear, so a write-disabled subagent cannot search the tree. Either pass explicit file lists from the parent, or grant read-only discovery through an MCP server or a separate step. Never tell it to "find the files" without one of those paths.
- **Never poll subagents in a loop.** Rely on reactive wakeup notifications. Polling wastes turns and can trigger duplicate work or duplicate side effects.
- **Idle resume may return `INVALID_ARGUMENT (400)`.** Resuming an idle subagent can fail with `INVALID_ARGUMENT (400)`. Do not retry the same session id. Spawn a fresh subagent hydrated from a concise handoff snapshot: goal, current state, diff or files, next step, acceptance checks.
- **`invoke_subagent` accepts only Antigravity's built-in model family.** If the request names a different provider or model, dispatch the corresponding external headless CLI explicitly. Report a missing model; never silently substitute a native one.
- **Do not hide missing discovery or wrong routing behind retries.** Fix the handoff, grant discovery, or switch routes explicitly.

## 5. Continuous Drain (§10) — Do Not Stop Between Authorized Batches

Antigravity currently has no automatic mechanical stop-hook that blocks a premature options menu while authorized reversible batches remain. The drain discipline below is therefore agent-enforced, not runtime-enforced.

Pre-flight check before emitting any options menu or ending a turn:

- **(a) Remaining authorized reversible work?** Tests, commits, pushes, PR creation, follow-up fronts. If any exist, **execute them now instead of asking**.
- **(b) Is the only blocker a genuine §10.2 fork?** Merge to the default branch without an explicit order, destructive production action, credentials/2FA/OAuth, genuinely ambiguous spec, spending/contract, or physical actuation. Only then stop and ask once, clearly.

Rules:

- Never treat a sub-batch completion as final delivery.
- When the owner explicitly authorizes a batch ("proceed", "attack all"), chain all executable steps until the queue is empty or a real §10.2 fork is reached.

## 6. Closing check

Before treating a native run as delivered, confirm:

- role boundaries from ADR-0007 were respected: no coordinator-authored PR and no self-merge;
- the executor returned the real diff, test output, and PR link where applicable;
- the supervisor verdict, if required, came from a separate session;
- any durable lesson was recorded in the configured shared memory backend, not only in local agent memory.
