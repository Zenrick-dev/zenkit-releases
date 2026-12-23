---
name: code-review-checklist
description: Code review guidelines covering code quality, security, and best practices.
when_to_use: "When reviewing code for quality, security, and best practices. When the user says 'review my code' or 'check this PR'."
allowed-tools: Read, Glob, Grep
---

# Code Review Checklist

## Quick Review Checklist

> **Scope Rule:** Linters/compilers enforce syntax, types and formatting (`const vs let`, semicolons, imports). Reviewers focus on invariants, security, data integrity and system behavior.

### Correctness & Invariants
- [ ] Code satisfies the stated business requirement
- [ ] Invariants and state transitions are explicitly maintained
- [ ] Error conditions and partial failures handle rollback / graceful cleanup
- [ ] Idempotency ensured for retryable operations

### Security & Tenancy
- [ ] Authorization & Access Control: BOLA/IDOR protected; user owns the requested resource
- [ ] Multi-tenancy: Tenant isolation / RLS filters enforced across queries
- [ ] Input validated at trust boundaries (sanitization, schema validation)
- [ ] No hardcoded secrets, API keys or sensitive data leaks in logs/errors
- [ ] **AI-Specific:** Protection against prompt injection & tainted external inputs

### Data Integrity & Persistence
- [ ] Database mutations execute in atomic transactions where multiple tables/rows are touched
- [ ] Concurrency: Race conditions mitigated (locks, versioning, unique constraints)
- [ ] Backward compatibility: DB migrations do not break running instances during rolling deploys

### Performance & Resource Safety
- [ ] No N+1 queries or unindexed scans in high-frequency paths
- [ ] Bounded resource usage: timeouts on external calls, limits on collections/payloads
- [ ] No leaks in streams, event emitters or long-lived subscriptions

### Code Quality
- [ ] Clear naming
- [ ] DRY - no duplicate code
- [ ] SOLID principles followed
- [ ] Appropriate abstraction level

### Testing
- [ ] Unit tests for new code
- [ ] Edge cases tested
- [ ] Tests readable and maintainable

### Documentation
- [ ] Complex logic commented
- [ ] Public APIs documented
- [ ] README updated if needed

## AI & LLM Review Patterns (2025)

### Logic & Hallucinations
- [ ] **Chain of Thought:** Does the logic follow a verifiable path?
- [ ] **Edge Cases:** Did the AI account for empty states, timeouts, and partial failures?
- [ ] **External State:** Is the code making safe assumptions about file systems or networks?

### Prompt Engineering Review
```markdown
// ❌ Vague prompt in code
const response = await ai.generate(userInput);

// ✅ Structured & Safe prompt
const response = await ai.generate({
  system: "You are a specialized parser...",
  input: sanitize(userInput),
  schema: ResponseSchema
});
```

## Anti-Patterns to Flag

```typescript
// ❌ Magic numbers
if (status === 3) { ... }

// ✅ Named constants
if (status === Status.ACTIVE) { ... }

// ❌ Deep nesting
if (a) { if (b) { if (c) { ... } } }

// ✅ Early returns
if (!a) return;
if (!b) return;
if (!c) return;
// do work

// ❌ Long functions (100+ lines)
// ✅ Small, focused functions

// ❌ any type
const data: any = ...

// ✅ Proper types
const data: UserData = ...
```

## Review Comments Guide

```
// Blocking issues use 🔴
🔴 BLOCKING: SQL injection vulnerability here

// Important suggestions use 🟡
🟡 SUGGESTION: Consider using useMemo for performance

// Minor nits use 🟢 (reserve for non-linter observations)
🟢 NIT: Method name could better express domain intent (e.g. `markFulfilled` vs `setComplete`)

// Questions use ❓
❓ QUESTION: What happens if user is null here?
```
