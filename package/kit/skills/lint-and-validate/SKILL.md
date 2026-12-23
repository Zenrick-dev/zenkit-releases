---
name: lint-and-validate
description: Automatic quality control, linting, and static analysis procedures. Use after every code modification to ensure syntax correctness and project standards. Triggers onKeywords: lint, format, check, validate, types, static analysis.
when_to_use: "When running linters, type checkers, or code formatters. After any code change that needs quality validation."
allowed-tools: Read, Glob, Grep, Bash
---

# Lint and Validate Skill

> **MANDATORY:** Run appropriate validation tools after EVERY code change. Do not finish a task until the code is error-free.

### Procedures by Ecosystem

#### Node.js / TypeScript
1. **Lint/Format:** `npm run lint` (or `npx biome check .` / `npx eslint .`). Avoid blind `--fix` on semantic logic.
2. **Types:** `npx tsc --noEmit` (strict mode: never suppress with `as any` or `@ts-ignore`).
3. **Security:** `npm audit --audit-level=high`

#### Python
1. **Linter & Format (Ruff):** `ruff check "path"` and `ruff format --check "path"`
2. **Security (Bandit):** `bandit -r "path" -ll`
3. **Types (MyPy / Pyright):** `mypy "path"` or `pyright "path"`

## The Quality Loop
1. **Write/Edit Code**
2. **Run Validation:** `npm run lint && npx tsc --noEmit`
3. **Verify Exit Codes:** Every validation command must exit with code 0.
4. **Fix Root Causes:** Never suppress type errors or lint warnings to force green pipelines. Code is only done when checks pass cleanly.

## Error Handling
- If `lint` fails: Fix the style or syntax issues immediately.
- If `tsc` fails: Correct type mismatches before proceeding.
- If no tool is configured: Check the project root for `.eslintrc`, `tsconfig.json`, `pyproject.toml` and suggest creating one.

---
**Strict Rule:** No code should be committed or reported as "done" without passing these checks.

---

## Scripts

| Script | Purpose | Command |
|--------|---------|---------|
| `scripts/lint_runner.py` | Unified lint check | `python scripts/lint_runner.py <project_path>` |
| `scripts/type_coverage.py` | Type coverage analysis | `python scripts/type_coverage.py <project_path>` |

`lint_runner.py` exits 0 (`passed`), 1 (`failed`) or 3 (`not_run`: no linter configured, or one is missing). Report `not_run` as not run, never as a pass.

