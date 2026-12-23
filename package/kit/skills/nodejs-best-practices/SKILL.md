---
name: nodejs-best-practices
description: Node.js development principles and decision-making. Framework selection, async patterns, security, and architecture. Teaches thinking, not copying.
when_to_use: "When building Node.js backends, selecting frameworks (Express/Fastify/NestJS), or implementing async patterns."
allowed-tools: Read, Write, Edit, Glob, Grep
---

# Node.js Best Practices

> Principles and decision-making for Node.js development in 2025.
> **Learn to THINK, not memorize code patterns.**

---

## ⚠️ How to Use This Skill

This skill teaches **decision-making principles**, not fixed code to copy.

- ASK user for preferences when unclear
- Choose framework/pattern based on CONTEXT
- Don't default to same solution every time

---

## 1. Framework Selection (2025)

### Decision Tree

```
What are you building?
│
├── Edge/Serverless (Cloudflare, Vercel)
│   └── Hono (zero-dependency, ultra-fast cold starts)
│
├── High Performance API
│   └── Fastify (2-3x faster than Express)
│
├── Enterprise/Team familiarity
│   └── NestJS (structured, DI, decorators)
│
├── Legacy/Stable/Maximum ecosystem
│   └── Express (mature, most middleware)
│
└── Full-stack with frontend
    └── Next.js API Routes or tRPC
```

### Comparison Principles

| Factor | Hono | Fastify | Express |
|--------|------|---------|---------|
| **Best for** | Edge, serverless | Performance | Legacy, learning |
| **Cold start** | Fastest | Fast | Moderate |
| **Ecosystem** | Growing | Good | Largest |
| **TypeScript** | Native | Excellent | Good |
| **Learning curve** | Low | Medium | Low |

### Selection Questions to Ask:
1. What's the deployment target?
2. Is cold start time critical?
3. Does team have existing experience?
4. Is there legacy code to maintain?

**Recusa:** não default Express em edge/serverless, nem NestJS num script. Contexto primeiro. Anti-padrões em [10. Anti-Patterns](references/10-anti-patterns-to-avoid.md).

## Load on demand

Read only the file that matches the task:

- [2. Runtime Considerations (2025)](references/2-runtime-considerations-2025.md)
- [3. Architecture Principles](references/3-architecture-principles.md)
- [4. Error Handling Principles](references/4-error-handling-principles.md)
- [5. Async Patterns Principles](references/5-async-patterns-principles.md)
- [6. Validation Principles](references/6-validation-principles.md)
- [7. Security Principles](references/7-security-principles.md)
- [8. Testing Principles](references/8-testing-principles.md)
- [10. Anti-Patterns to Avoid](references/10-anti-patterns-to-avoid.md)
- [11. Decision Checklist](references/11-decision-checklist.md)
