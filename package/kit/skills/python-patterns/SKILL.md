---
name: python-patterns
description: Python development principles and decision-making. Framework selection, async patterns, type hints, project structure. Teaches thinking, not copying.
when_to_use: "When writing Python code, selecting Python frameworks, implementing type hints, or structuring Python projects."
allowed-tools: Read, Write, Edit, Glob, Grep
---

# Python Patterns

> Python development principles and decision-making for 2025.
> **Learn to THINK, not memorize patterns.**

---

## ⚠️ How to Use This Skill

This skill teaches **decision-making principles**, not fixed code to copy.

- ASK user for framework preference when unclear
- Choose async vs sync based on CONTEXT
- Don't default to same framework every time

---

## 1. Framework Selection (2025)

### Decision Tree

```
What are you building?
│
├── API-first / Microservices
│   └── FastAPI (async, modern, fast)
│
├── Full-stack web / CMS / Admin
│   └── Django (batteries-included)
│
├── Simple / Script / Learning
│   └── Flask (minimal, flexible)
│
├── AI/ML API serving
│   └── FastAPI (Pydantic, async, uvicorn)
│
└── Background workers
    ├── Light / Async-native: ARQ / SAQ / Taskiq
    └── Heavy / Multi-broker: Celery / Dramatiq
```

### Comparison Principles

| Factor | FastAPI | Django | Flask |
|--------|---------|--------|-------|
| **Best for** | APIs, microservices | Full-stack, CMS | Simple, learning |
| **Async** | Native | Django 5.0+ | Via extensions |
| **Admin** | Manual | Built-in | Via extensions |
| **ORM** | Choose your own | Django ORM | Choose your own |
| **Learning curve** | Low | Medium | Low |

### Selection Questions to Ask:
1. Is this API-only or full-stack?
2. Need admin interface?
3. Team familiar with async?
4. Existing infrastructure?

**Recusa:** não copie um stack porque é o de sempre. Se o pedido for vago, pergunte. Anti-padrões em [11. Anti-Patterns](references/11-anti-patterns-to-avoid.md).

## Load on demand

Read only the file that matches the task:

- [2. Async vs Sync Decision](references/2-async-vs-sync-decision.md)
- [3. Type Hints Strategy](references/3-type-hints-strategy.md)
- [4. Project Structure Principles](references/4-project-structure-principles.md)
- [5. Django Principles (2025)](references/5-django-principles-2025.md)
- [6. FastAPI Principles](references/6-fastapi-principles.md)
- [7. Background Tasks](references/7-background-tasks.md)
- [8. Error Handling Principles](references/8-error-handling-principles.md)
- [9. Testing Principles](references/9-testing-principles.md)
- [10. Decision Checklist](references/10-decision-checklist.md)
- [11. Anti-Patterns to Avoid](references/11-anti-patterns-to-avoid.md)
