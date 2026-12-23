---
name: mcp-builder
description: MCP (Model Context Protocol) server building principles. Tool design, resource patterns, best practices.
when_to_use: "When building MCP (Model Context Protocol) servers, designing MCP tools, or implementing MCP resource patterns."
allowed-tools: Read, Write, Edit, Glob, Grep
---

# MCP Builder

> Principles for building MCP servers.

---

## 1. MCP Overview

### What is MCP?

Model Context Protocol - standard for connecting AI systems with external tools and data sources.

### Core Concepts

| Concept | Purpose |
|---------|---------|
| **Tools** | Functions AI can call |
| **Resources** | Data AI can read |
| **Prompts** | Pre-defined prompt templates |

---

## 2. Server Architecture

### Project Structure

```
my-mcp-server/
├── src/
│   └── index.ts      # Main entry
├── package.json
└── tsconfig.json
```

### Transport Types (MCP Spec)

| Type | Use | Specification |
|------|-----|---------------|
| **Stdio** | Local, CLI/Desktop process | Standard in/out (logs MUST go to `stderr`) |
| **SSE / Streamable HTTP** | Remote, web-based | Server-Sent Events with HTTP POST endpoint |

---

## 3. Tool Design Principles

### Good Tool Design

| Principle | Description |
|-----------|-------------|
| Clear name | Action-oriented (get_weather, create_user) |
| Single purpose | One thing well |
| Validated input | Schema with types and descriptions |
| Structured output | Predictable response format |

### Input Schema Design

| Field | Required? |
|-------|-----------|
| Type | Yes - object |
| Properties | Define each param |
| Required | List mandatory params |
| Description | Human-readable |

---

## 4. Resource Patterns

### Resource Types

| Type | Use |
|------|-----|
| Static | Fixed data (config, docs) |
| Dynamic | Generated on request |
| Template | URI with parameters |

### URI Patterns

| Pattern | Example |
|---------|---------|
| Fixed | `docs://readme` |
| Parameterized | `users://{userId}` |
| Collection | `files://project/*` |

---

## 5. Error Handling

### Error Types

| Situation | Response |
|-----------|----------|
| Invalid params | Validation error message |
| Not found | Clear "not found" |
| Server error | Generic error, log details |

### Best Practices

- Return operational tool errors as `{ isError: true, content: [...] }` so the LLM can self-correct
- In stdio transport, NEVER use `console.log` (corrupts JSON-RPC); route all diagnostics to `console.error` (stderr)
- Don't expose internal stack traces or database connection strings
- Provide actionable, domain-specific error messages

---

## 6. Multimodal Handling

### Supported Types

| Type | Encoding |
|------|----------|
| Text | Plain text |
| Images | Base64 + MIME type |
| Files | Base64 + MIME type |

---

## 7. Security Principles

### Input Validation

- Validate all tool inputs
- Sanitize user-provided data
- Limit resource access

### API Keys

- Use environment variables
- Don't log secrets
- Validate permissions

---

## 8. Configuration

### Claude Desktop Config

| Field | Purpose |
|-------|---------|
| command | Executable to run |
| args | Command arguments |
| env | Environment variables |

---

## 9. Testing

### Test Categories

| Type | Focus |
|------|-------|
| Unit | Tool logic |
| Integration | Full server |
| Contract | Schema validation |

---

## 10. Best Practices Checklist

- [ ] Clear, action-oriented tool names
- [ ] Complete input schemas with descriptions
- [ ] Structured JSON output
- [ ] Error handling for all cases
- [ ] Input validation
- [ ] Environment-based configuration
- [ ] Logging for debugging

---

## 11. WebMCP do navegador x MCP de servidor

O **WebMCP** é uma proposta do lado do navegador em que a página web declara ferramentas para um agente que roda na aba via `navigator.modelContext`. Esse agente executa no contexto da sessão do usuário (cookies, login, DOM da página) e **complementa**, não substitui, um **MCP de servidor**: processo ou serviço HTTP com autenticação própria, persistência, auditoria e acesso para vários clientes (IDE, CLI, cron).

### Exemplo A: WebMCP no navegador

```javascript
if ("modelContext" in navigator) {
  await navigator.modelContext.provideContext({
    tools: [
      {
        name: "add_to_cart",
        description: "Add a product SKU to the shopping cart",
        inputSchema: {
          type: "object",
          properties: {
            sku: { type: "string", description: "Product SKU" },
            qty: { type: "integer", minimum: 1, description: "Quantity" },
          },
          required: ["sku", "qty"],
        },
        async execute({ sku, qty }) {
          const res = await fetch("/api/cart", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sku, qty }),
          });
          if (!res.ok) throw new Error(`cart error: ${res.status}`);
          return { content: [{ type: "text", text: `Added ${qty}x ${sku}` }] };
        },
      },
    ],
  });
}
```

> **Nota:** API em evolução (W3C Web Machine Learning Community Group / documento explainer). Nomes e formas podem mudar; use feature detect com `if ("modelContext" in navigator)`.

### Exemplo B: MCP de servidor (stdio ou HTTP)

```typescript
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const server = new McpServer({ name: "nexus-tools", version: "1.0.0" });

server.tool(
  "demand_assume",
  "Assume a tracked task in the project tracker",
  { demand_id: z.string().describe("Demand identifier") },
  async ({ demand_id }) => {
    const row = await assumeDemand(demand_id);
    return {
      content: [{ type: "text", text: JSON.stringify(row) }],
    };
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
```

### Quando usar cada um

| Critério | WebMCP | MCP de servidor |
|----------|--------|-----------------|
| Onde roda | Aba do navegador, mesmo origin da página | Processo local (stdio) ou serviço remoto (HTTP/SSE) |
| Quem autentica | Sessão do site (cookies, OAuth do front) | Token/API key do servidor, RBAC próprio |
| Estado / persistência | Efêmero na página; persiste só via APIs do site | Banco, filas, memória compartilhada |
| Multiusuário / multiagente | Um usuário por aba; difícil coordenar vários agentes | Vários clientes no mesmo backend auditável |
| Acesso fora do navegador (CLI, IDE, cron) | Não: exige página aberta | Sim: qualquer cliente MCP |
| Superfície de risco | Prompt injection via conteúdo da página; tratar HTML/headers como dado, não instrução | Expor só contratos validados; segredos nunca no cliente |
| Exemplo no ecossistema | Loja expõe `add_to_cart`, busca no catálogo | Servidor de memória: fatos, tarefas, quadro de agentes |

### Regra prática

- Dado ou ação que **pertence à sessão do usuário numa página** (carrinho, formulário, wizard UI): **WebMCP**.
- Estado **compartilhado, auditável, multi-cliente** (demandas, memória, integrações de backoffice): **MCP de servidor**.
- Os dois **podem coexistir**: a página expõe ações de UI; o servidor guarda o estado e o histórico.

---

> **Remember:** MCP tools should be simple, focused, and well-documented. The AI relies on descriptions to use them correctly.
