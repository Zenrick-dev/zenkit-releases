---
name: deprecation-and-migration
description: Retire APIs, fields, flags, and services without breaking consumers — through usage discovery, expand-migrate-contract phases, and time-boxed removal.
when_to_use: "When deprecating an endpoint, field, feature flag, library, table, or service. When the user says 'remove this API', 'migrate users to v2', 'sunset this feature', 'delete this column', or 'how do we deprecate safely?'. NOT for greenfield design — for retiring what already exists."
allowed-tools: Read, Glob, Grep
---

# Deprecation and Migration

> Removing something without knowing who still uses it is not a migration — it is an outage scheduled for your next deploy.

---

## 1. Discover Who Uses It Before You Remove It

Code search finds internal callers. It does **not** find external consumers, mobile apps on old versions, or partners hitting undocumented endpoints.

| Discovery method | Finds |
|---|---|
| `grep` / static analysis | In-repo references |
| Usage telemetry (request counts per endpoint/field) | Real consumers, including external |
| Access logs with versioning | Clients you did not know existed |
| Support tickets / partner comms | Business-critical dependencies |

**Telemetry answers "who still uses this?"** Code search only answers "who do we think uses this?"

---

## 2. Expand → Migrate → Contract

Never do all three in one deploy. Each phase is a separate release with its own rollback story.

```
Phase 1 — EXPAND:     Add the new thing alongside the old (both work)
Phase 2 — MIGRATE:    Move consumers to the new thing (old still works)
Phase 3 — CONTRACT:   Remove the old thing (only after usage = 0)
```

| Anti-pattern | Result |
|---|---|
| Add new API and delete old in same PR | Rollback breaks everyone |
| Skip expand, force-migrate in one shot | Downtime for stragglers |
| Contract before usage hits zero | Silent breakage for unknown clients |

---

## 3. Both Sides Must Coexist During Migration (Parallel Change)

During migration, **new code must read old data** and **old code must read new data** (or tolerate absence). Establish a clear primary source of truth (single source of truth) or asynchronous CDC/triggers to avoid split-brain race conditions.

| Pattern | When |
|---|---|
| Primary write + async sync | Write to primary store; sync to new store via CDC/events |
| Backward-compatible reads | New code handles old schema; old code ignores new fields (Tolerant Reader) |
| Shadow reads | New path reads new store, compares with old, logs diffs |

If only one direction works, you have a flag day — not a migration.

---

## 4. Deprecation Is an Announcement With a Date (RFC 8594)

A `@deprecated` comment in source code is invisible to consumers. Real deprecation includes:

| Element | Example |
|---|---|
| **Deadline (RFC 8594)** | `Sunset: Tue, 01 Sep 2026 00:00:00 GMT` |
| **Alternative** | `Use POST /v2/orders instead` |
| **Migration guide** | Link to docs with before/after examples |
| **Communication** | Changelog, email, response header (`Deprecation: @1756684800` / `Link: <...>; rel="sunset"`) |

Without a deadline, "deprecated" means "we feel bad about this but will never remove it."

---

## 5. Data Migration Must Be Idempotent and Backward-Compatible

A migration script that cannot be re-run will fail halfway and leave corrupt state. Under Expand/Contract, schema changes must be strictly additive so code rollbacks do not require destructive DDL downgrades.

| Requirement | Why |
|---|---|
| **Idempotent** | Re-run after partial failure without duplicating data |
| **Additive Schema** | New columns nullable/defaulted so previous code version runs safely |
| **Tested on copy** | Production data shape surprises you |

```
❌ Deploy code v2, run destructive DDL, hope rollback works
✅ Additive schema deployed first (expand); backfill runs; old & new code coexist; cleanup later (contract)
```

---

## 6. Migrate in Batches With Counts

A migration without a number has no end.

```markdown
## Migration Progress
- Total records:     1,200,000
- Migrated:            840,000 (70%)
- Remaining:           360,000
- Failed (retry queue):    142
- ETA at current rate:  3 days
```

Batch by primary key or cursor. Log progress. Alert on stall. **You cannot contract until remaining = 0.**

---

## 7. Remove the Old Thing For Real

"Temporary" compatibility shims become permanent tax. If you will not remove it, it was never a deprecation — it was duplication.

| Shim type | Risk of keeping forever |
|---|---|
| Adapter translating v1 → v2 | Two codepaths, double bugs |
| DB column "kept for safety" | Confusing writes, stale reads |
| Proxy routing old URL to new | Hidden consumers never migrate |

Set a removal date. Execute it. Delete the code.

---

## 8. Feature Flags Have a Death Date

A flag that survives the migration becomes a **dead branch** nobody knows is safe to delete.

| Flag lifecycle | Action |
|---|---|
| Created for migration | Document owner and removal date |
| Migration complete | Delete flag and both code paths in same PR |
| Flag older than 90 days post-migration | Smell — audit and remove |

```
❌ if (featureFlags.useNewCheckout) { ... } else { ... }  // 18 months later, both paths untested
✅ Flag removed; single path; tests cover it
```

---

## Anti-Patterns

| Anti-pattern | Why it fails | Fix |
|---|---|---|
| Remove endpoint, grep says clean | External clients still call it | Telemetry-first discovery |
| Big-bang migration in one deploy | No rollback | Expand → migrate → contract |
| `@deprecated` with no date | Never removed | Announcement + deadline + comms |
| Migration script run once, no idempotency | Partial failure corrupts data | Idempotent batches with counts |
| Feature flag lives forever | Dead code, untested branch | Flag death date in ticket |
