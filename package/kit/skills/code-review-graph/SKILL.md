---
name: code-review-graph
description: Token-efficient code review using Tree-sitter AST graphs and MCP. Reduces AI assistant token usage by 6.8–49x by computing blast radius of changes instead of reading entire codebases. Uses SQLite graph database for structural analysis.
when_to_use: "When reviewing code in large codebases (500+ files), when token costs are high, when making multi-file changes with cross-module dependencies, or when working with monorepos. Also for dead code detection, architecture visualization, and refactoring previews. NOT for small projects under 200 files with isolated single-file changes."
allowed-tools: Read, Grep, Glob, Bash
effort: medium
---

# Code Review Graph — Token-Efficient Codebase Context via MCP

> Reduce AI token usage by **6.8x average** (up to **49x** on monorepos) by giving the AI a structural map of your codebase instead of letting it read everything.

## Overview

`code-review-graph` is an MCP server that uses **Tree-sitter** to parse your codebase into an AST graph stored in **SQLite**. When your AI assistant needs context for a task, it queries the graph first — getting only the files in the **blast radius** of your change — instead of reading every file in the directory.

**Token Impact:**

| Codebase Type | Without Graph | With Graph | Reduction |
|---------------|---------------|------------|-----------|
| FastAPI (3K files) | 138,585 tokens | 37,217 tokens | **3.7x** |
| httpx | 64,666 tokens | 14,090 tokens | **4.6x** |
| Next.js monorepo (27K files) | 739,352 tokens | 15,049 tokens | **49.1x** |
| Express.js (small) | Less benefit | Graph overhead > savings | **~1x** |
| **Average across 6 repos** | — | — | **8.2x** |

> **Quality also improves:** Graph-assisted reviews score **8.8/10** vs **7.2/10** for naive reviews. Less noise = better signal = more accurate output.

## 🛑 Graph Evaluation Protocol

When analyzing complex multi-file architectural changes or deep refactoring:
1. **Check Availability:** Verify if `.code-review-graph/` already exists or if `code-review-graph` CLI is available.
2. **Opt-in Indexing:** NEVER auto-execute heavy indexing (`build`) silently in the middle of a command without user context. If the index is missing on a large codebase, inform the user or confirm before running an expensive build.
3. **Fallback to Direct Tools:** If the graph tool is not present, use standard exploration tools (`Grep`, `Glob`, `ast-grep`, `lsp_find_references`) instead of nagging the user with install prompts.

**Recusa:** não monte o grafo em projeto pequeno (<200 arquivos, mudança isolada). O overhead perde da leitura direta — ver [When to Use vs When to Skip](references/when-to-use-vs-when-to-skip.md).

## Load on demand

Read only the file that matches the task:

- [When to Use vs When to Skip](references/when-to-use-vs-when-to-skip.md)
- [How It Works (4 Layers)](references/how-it-works-4-layers.md)
- [Installation](references/installation.md)
- [Configuration](references/configuration.md)
- [Core Workflows](references/core-workflows.md)
- [Known Limitations](references/known-limitations.md)
- [Alternatives Comparison](references/alternatives-comparison.md)
- [Integration with ZenKit](references/integration-with-zenkit.md)
- [Best Practices](references/best-practices.md)
