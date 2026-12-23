---
name: testing-patterns
description: Testing patterns and principles. Unit, integration, mocking strategies.
when_to_use: "When writing unit tests, integration tests, choosing testing frameworks, or implementing mocking strategies."
allowed-tools: Read, Write, Edit, Glob, Grep, Bash
---

# Testing Patterns

> Principles for reliable test suites.

---

## 1. Testing Pyramid

```
        /\          E2E (Few)
       /  \         Critical flows
      /----\
     /      \       Integration (Some)
    /--------\      API, DB queries
   /          \
  /------------\    Unit (Many)
                    Functions, classes
```

---

## 2. AAA Pattern

| Step | Purpose |
|------|---------|
| **Arrange** | Set up test data |
| **Act** | Execute code under test |
| **Assert** | Verify outcome |

---

## 3. Test Type Selection

### When to Use Each

| Type | Best For | Speed |
|------|----------|-------|
| **Unit** | Pure functions, logic | Fast (<50ms) |
| **Integration** | API, DB, services | Medium |
| **E2E** | Critical user flows | Slow |

---

## 4. Unit Test Principles

### Good Unit Tests

| Principle | Meaning |
|-----------|---------|
| Fast | < 100ms each |
| Isolated | No external deps |
| Repeatable | Same result always |
| Self-checking | No manual verification |
| Timely | Written with code |

### What to Unit Test

| Test | Don't Test |
|------|------------|
| Business logic | Framework code |
| Edge cases | Third-party libs |
| Error handling | Simple getters |

---

## 5. Integration Test Principles

### What to Test

| Area | Focus |
|------|-------|
| API endpoints | Request/response |
| Database | Queries, transactions |
| External services | Contracts |

### Setup/Teardown

| Phase | Action |
|-------|--------|
| Before All | Connect resources |
| Before Each | Reset state |
| After Each | Clean up |
| After All | Disconnect |

---

## 6. Mocking Principles

### When to Mock

| Mock | Don't Mock |
|------|------------|
| External third-party APIs | The code under test |
| Slow I/O (in unit tests) | In-memory fakes / domain logic |
| Time/clock | Pure functions |
| Unreliable network | Deterministic adapters |

### Mock Types

| Type | Use |
|------|-----|
| Stub | Return fixed values |
| Spy | Track calls |
| Mock | Set expectations |
| Fake | Simplified implementation |

---

## 7. Test Organization

### Naming

| Pattern | Example |
|---------|---------|
| Should behavior | "should return error when..." |
| When condition | "when user not found..." |
| Given-when-then | "given X, when Y, then Z" |

### Grouping

| Level | Use |
|-------|-----|
| describe | Group related tests |
| it/test | Individual case |
| beforeEach | Common setup |

---

## 8. Test Data

### Strategies

| Approach | Use |
|----------|-----|
| Factories | Generate test data |
| Fixtures | Predefined datasets |
| Builders | Fluent object creation |

### Principles

- Use realistic, deterministic data
- Use fixed seeds if using generators (fuzzing/property tests only)
- Avoid unseeded random values (causes flaky CI runs)
- Share common fixtures
- Keep data minimal

---

## 9. Best Practices

| Practice | Why |
|----------|-----|
| One logical concept per test | Clear failure reason without artificial assert line limits |
| Independent tests | No order dependency |
| Fast tests | Run frequently |
| Descriptive names | Self-documenting |
| Clean up | Avoid side effects |

---

## 10. Anti-Patterns

| ❌ Don't | ✅ Do |
|----------|-------|
| Test implementation | Test behavior |
| Duplicate test code | Use factories |
| Complex test setup | Simplify or split |
| Ignore flaky tests | Fix root cause |
| Skip cleanup | Reset state |

---

> **Remember:** Tests are documentation. If someone can't understand what the code does from the tests, rewrite them.

---

## Receita Node: três níveis

Exemplo executável em [`examples/node-testing-recipe`](../../../examples/node-testing-recipe/README.md) (fora dos workspaces `packages/*`).

| Nível | Pasta / artefato | Runner / ferramenta | O que valida |
|-------|------------------|---------------------|--------------|
| Unitário | `test/unit/*.test.js` | `node --test` + `node:assert/strict` | Validação e domínio sem I/O externo |
| Integração | `test/integration/*.test.js` | `node --test` + supertest + Postgres (`DATABASE_URL`) | HTTP + SQL real; skip explícito sem banco |
| Carga | `load/payments.k6.js` | k6 (20 VUs, 30s) | Latência e taxa de erro sob carga |

Pirâmide do exemplo: **muitos** testes unitários rápidos, **alguns** de integração com infraestrutura real, **poucos** scripts de carga para SLO.

O exemplo usa o runner nativo **`node --test`**. No vídeo de referência a transcrição automática registrou o nome **"Poco"**; **Poku** é citado como alternativa de runner Node, mas o **nome não foi confirmado no vídeo** (não afirmar confirmação).
