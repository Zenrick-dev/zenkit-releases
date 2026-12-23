---
name: observability-and-instrumentation
description: Instrument production systems with structured logging, meaningful metrics, real health checks, and actionable alerts — without leaking secrets or drowning on-call in noise.
when_to_use: "When adding logging, metrics, health checks, or alerts to a service. When the user says 'add observability', 'instrument this', 'set up monitoring', 'what should we log?', or when preparing a service for production. NOT for writing business logic — for making runtime behavior visible and debuggable."
allowed-tools: Read, Glob, Grep
---

# Observability and Instrumentation

> Logs are written on deploy day but read at 3 AM during an outage. If a log line cannot answer *what broke, where, and for which request*, it is decoration.

---

## 1. The 3 AM Test

At 3 AM, with the service down and a pager firing, nobody reads your source code. They read logs, metrics, and traces.

| Question every log line must answer | Bad | Good |
|---|---|---|
| What happened? | `"something went wrong"` | `"payment_capture_failed"` |
| Where? | `"error in handler"` | `"service=payments handler=capture"` |
| For whom? | *(missing)* | `"request_id=req_8f2a user_id=usr_42"` |

Interpolated prose (`User ${id} failed to pay`) is useless to a log aggregator. **Structured fields** are queryable at 3 AM.

---

## 2. Structured Logging and Correlation

```json
{
  "level": "error",
  "event": "payment_capture_failed",
  "request_id": "req_8f2a",
  "trace_id": "tr_9c1b",
  "user_id": "usr_42",
  "error": "card_declined",
  "latency_ms": 842
}
```

**Distributed Tracing (W3C TraceContext & OpenTelemetry):**
Propagate standard W3C headers (`traceparent`, `tracestate`) across all HTTP calls, queues, and background jobs. In high-throughput systems, apply **head-based or tail-based sampling** (e.g. 1-10% of successful traces, 100% of errors) to prevent CPU and telemetry storage saturation. Keep high-cardinality IDs (`user_id`, `request_id`) in structured logs and span attributes, never as raw metric dimensions.

---

## 3. Never Log This

Logs are copied to third parties, indexed indefinitely, and read by people who should not see the data.

| Never log | Why |
|---|---|
| Passwords, tokens, API keys | Credential leak via log pipeline |
| Full request/response bodies | May contain PII or secrets |
| Credit card numbers, SSN, health data | Compliance violation |
| Session cookies | Session hijack vector |

Log **identifiers and outcomes**, not payloads. `user_id=42 payment_status=declined` — not the full Stripe response.

---

## 4. Log Levels With Real Meaning

| Level | Meaning | Example |
|---|---|---|
| `error` | Someone must act — request failed, data lost | DB connection refused |
| `warn` | Degraded but continued — retry succeeded, fallback used | Cache miss, served from DB |
| `info` | Normal business events worth auditing | Order placed, user signed up |
| `debug` | Development detail — off in production | SQL query text |

If everything is `error`, nothing is. On-call learns to ignore all alerts — including the real ones.

---

## 5. The Four Metrics That Almost Always Suffice

Start here before building custom dashboards:

| Metric | What it tells you | Trap |
|---|---|---|
| **Request rate** | Traffic volume, capacity planning | Spikes without error context mislead |
| **Error rate** | % of requests failing | Averaging hides partial outages |
| **Latency** (p50 / p95 / p99) | User experience | **Mean hides tail latency** — p99 at 5s while mean is 200ms means real users suffer |
| **Saturation** | CPU, memory, connections, queue depth | 100% CPU with low latency is fine; 60% with high latency is not |

**Percentiles show the problem averages hide.** Alert on p95/p99, not mean.

---

## 6. Health Checks That Actually Check

| Type | Purpose | Must verify |
|---|---|---|
| **Liveness** | Process alive — restart if dead | Process responds (cheap) |
| **Readiness** | Can serve traffic — remove from load balancer if not | DB connection, cache, critical dependencies |

An endpoint returning `200 OK` without touching the database is a **decoration**, not a health check. Readiness that passes while the DB is down sends traffic to a broken instance.

---

## 7. Alerts Only Where There Is Action

Every alert needs three parts:

1. **What broke** — `payment_error_rate > 5% for 5m`
2. **Impact** — `~200 users/min cannot complete checkout`
3. **What to do** — `check Stripe status page, rollback if deploy < 30m ago`

| Anti-pattern | Result |
|---|---|
| Alert on CPU > 80% with no runbook | On-call ignores it |
| Alert on every `error` log line | Alert fatigue |
| Alert with no owner or escalation | Incident rots |

An alert nobody acts on trains the team to ignore **all** alerts.

---

## 8. Silence Is Not Success

No logs can mean "everything is fine" or "the process died and nothing is running." You cannot tell which without a **heartbeat** or **liveness probe**.

| Signal | Detects |
|---|---|
| Heartbeat metric every N seconds | Process stopped writing |
| Liveness probe | Container/process dead |
| Absence-of-data alert | Log pipeline or exporter broken |

Absence of errors is not proof of health — it may be proof of blindness.

---

## 9. Instrument Before You Need It

After an incident, the data you wish you had **does not exist retroactively**. Add logging, metrics, and tracing when you write the code — not in the postmortem ticket.

```
❌ "We'll add metrics after launch"     ✅ Structured fields + correlation ID on day one
❌ "Debug logging for now, clean up later" (never cleaned up)
```

## Anti-Patterns

| Anti-pattern | Why it fails | Fix |
|---|---|---|
| `console.log("error:", err)` | Unqueryable, no correlation | Structured JSON with `request_id` |
| Mean latency in dashboards | Hides tail pain | p50/p95/p99 histograms |
| `/health` returns 200 always | Load balancer sends traffic to dead instances | Readiness checks real dependencies |
| Logging full request bodies | PII leak, compliance risk | Log IDs and status codes only |
| Alert on every threshold | Fatigue → ignored pages | Alert on SLO breach with runbook |
