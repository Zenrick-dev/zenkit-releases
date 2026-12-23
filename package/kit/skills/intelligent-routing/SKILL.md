---
name: intelligent-routing
description: Automatic agent selection and intelligent task routing. Analyzes user requests and automatically selects the best specialist agent(s) without requiring explicit user mentions.
when_to_use: "Always active. Automatically selects the best specialist agent for each user request without explicit user mentions."
version: 1.0.0
---

# Intelligent Agent Routing

**Purpose**: Automatically analyze user requests and route them to the most appropriate specialist agent(s) without requiring explicit user mentions.

## Core Principle

> **The AI should act as an intelligent Project Manager**, analyzing each request and automatically selecting the best specialist(s) for the job.

## How It Works

### 1. Request Analysis

Before responding to non-trivial user requests, evaluate intent and token cost:

```mermaid
graph TD
    A[User Request: Add login] --> B[Fast Local Match]
    B -->|Trivial/Factual| C[Direct Answer / Low Tier]
    B -->|Non-Trivial| D[SELECT SPECIALIST & MODEL TIER]
    D --> E[Single Specialist]
    D -->|Explicit Complex/Multi-domain| F[Orchestrator - Plan First]
```

### 2. Agent Selection Matrix

#### Fork 0 — who is going to READ the answer?

**Decide this before anything else.** It is not a technical-domain question, and
getting it wrong is not a small miss: it produces "I opened a PR with the fix"
delivered to a shop owner.

| Reader | Signal | Route |
|--------|--------|-------|
| **Someone who decides** — owner, CEO, marketing, front desk, **or a person deciding about their own life** | Asks about something they must choose or act on: money, customer, campaign, **a course of study, a career move, a business they want to start**. Uses no technical vocabulary, and is not asking for a change to a codebase. | **`negocio-*` skills.** Load `negocio-linguagem` FIRST — it is the base and the others assume it — then the specific one below. Do **not** route to an engineering agent. |
| **Someone who builds** | Asks for a change to code, infra, schema, tests, deploy | The matrix below |

Judge by **who reads the answer and what they will do with it** — not by matching
words. "Esse erro" from a shop owner is a mistake they made with a customer;
"esse erro" from a developer is a stack trace. Same word, opposite routes.

When the reader is someone who decides:

| What they want | Skill |
|----------------|-------|
| Answer this review, customer, complaint, e-mail | `negocio-atendimento` |
| How much to charge / discount / price increase | `negocio-preco` |
| Where this customer is in the decision | `negocio-qualificacao` |
| Instructions for an agent that talks to customers | `negocio-agente-conversa` |
| Anything else about the business or their own life | the matching skill from the installed business pack, if any |
| *(any of the above)* | **always** `negocio-linguagem` alongside it |

When a request spans two skills, load both and answer once. Do not produce two answers.

If it is genuinely unclear who is reading, **ask one short question** — do not
guess and do not answer in both registers.

**Never announce the routing to a business reader.** The "🤖 Applying `@agent`…"
convention in §4 below is for someone who builds. To someone who decides,
*"I'll consult the language and decision skills"* is internal vocabulary leaking
— the exact defect `negocio-linguagem` forbids. Open with the answer itself.

---

**Use this matrix to automatically select agents:**

| User Intent         | Keywords                                   | Selected Agent(s)                           | Min Model Tier | Auto-invoke? |
| ------------------- | ------------------------------------------ | ------------------------------------------- | -------------- | ------------ |
| **Authentication**  | "login", "auth", "signup", "password"      | `backend-specialist` (consult auditor on PR)| Fast/Sonnet    | ✅ YES       |
| **UI Component**    | "button", "card", "layout", "style"        | `frontend-specialist`                       | Fast/Flash     | ✅ YES       |
| **Mobile UI**       | "screen", "navigation", "touch", "gesture" | `mobile-developer`                          | Fast/Flash     | ✅ YES       |
| **API Endpoint**    | "endpoint", "route", "API", "POST", "GET"  | `backend-specialist`                        | Fast/Sonnet    | ✅ YES       |
| **Database**        | "schema", "migration", "query", "table"    | `database-architect`                        | Fast/Sonnet    | ✅ YES       |
| **Bug Fix**         | "error", "bug", "not working", "broken"    | `debugger`                                  | Sonnet         | ✅ YES       |
| **Test**            | "test", "coverage", "unit", "e2e"          | `test-engineer`                             | Fast/Flash     | ✅ YES       |
| **Deployment**      | "deploy", "production", "CI/CD", "docker"  | `devops-engineer`                           | Fast/Sonnet    | ✅ YES       |
| **Security Review** | "security", "vulnerability", "exploit"     | `security-auditor`                          | Sonnet         | ✅ YES       |
| **Performance**     | "slow", "optimize", "performance", "speed" | `performance-optimizer`                     | Sonnet         | ✅ YES       |
| **Product Def**     | "requirements", "user story", "backlog"    | `product-owner`                             | Fast/Haiku     | ✅ YES       |
| **New Feature**     | "build", "create", "implement", "new app"  | `orchestrator` → multi-agent                | Plan Tier      | ⚠️ ASK FIRST |
| **Feature delivery (phased)** | "entregar feature", "fluxo completo", demanda com fases, DEM-* engenharia | Load `entrega-com-agentes` → `orchestrator` ou flagship plan + `dispatch_handoff` | Plan Tier | ✅ YES when process documented |
| **Complex Task**    | Multiple domains detected                  | `orchestrator` → multi-agent                | Plan Tier      | ⚠️ ASK FIRST |
| **Complex + Bridge** | Complex task + `zenkit-bridge` MCP         | MCP `plan (Claude)` then `execute (Cursor)` | Plan Tier      | ✅ YES when bridge on |
| **Delegate to another CLI** | "pass to composer/cursor", "claude -p", "codex exec" | `provider-orchestration` + matching `*-exec` | CLI Default | ✅ YES |
| **Project architecture** | "ADR", "trade-off", "arquitetura do produto", "decisão arquitetural" | Load `architecture`; `orchestrator` or `backend-specialist` | Plan Tier | ✅ YES |
| **System design interview** | "system design", "entrevista de system design", "mock interview", "design a URL shortener" | Load `system-design-interview` (+ `architecture` só se virar projeto real) | Sonnet | ✅ YES |
| **Physical actuation** | "light", "switch", "lock", "gate", "HVAC", "smart home", "set_power", "Tuya", real device | `backend-specialist` + `mcp-atuacao`, `mcp-builder` | Sonnet | ⚠️ HUMAN IN LOOP |

Same-runtime subagents (`Task`, native Agent tool) are **not** another provider — that is `coordinator-mode`. Another provider is another **binary** on the machine, with the buyer's own key.

### Cross-IDE bridge (Claude Code ↔ Cursor)

When `ZENKIT_BRIDGE_ENABLED` is not `false` and MCP `zenkit-bridge` is connected:

1. Call tool `classify_and_route` with the user message.
2. If `action === "plan"` → `plan (Claude)` (use `modelHint`: opus / sonnet / haiku from result).
3. If `action === "execute"` → `execute (Cursor SDK)` (requires `CURSOR_API_KEY`).
4. If `action === "local_only"` or `"question"` → route to specialist agents as usual.

> The bridge's cheap tier obeys the house cost cap: ≤ $2 per 1M tokens (in+out,
> models.dev). Haiku (~$6) is not cheap — the cheap executor default is
> `opencode-go-exec` (`opencode-go/deepseek-v4-flash`). See `model-routing.mdc`.

See rule [cross-ide-bridge.mdc](../../rules/cross-ide-bridge.mdc) and [packages/zenkit-bridge/README.md](../../../packages/zenkit-bridge/README.md) (from repo root).

## Load on demand

Read only the file that matches the task:

- [TIER 0 - Automatic Analysis (ALWAYS ACTIVE)](references/tier-0-automatic-analysis-always-active.md)
- [4. Response Format](references/4-response-format.md)
- [Domain Detection Rules](references/domain-detection-rules.md)
- [Complexity Assessment](references/complexity-assessment.md)
- [Implementation Rules](references/implementation-rules.md)
- [Edge Cases](references/edge-cases.md)
- [Integration with Existing Workflows](references/integration-with-existing-workflows.md)
- [Testing the System](references/testing-the-system.md)
- [Performance Considerations](references/performance-considerations.md)
- [User Education](references/user-education.md)
- [Debugging Agent Selection](references/debugging-agent-selection.md)
- [DEBUG: Intelligent Routing](references/debug-intelligent-routing.md)
- [Summary](references/summary.md)
