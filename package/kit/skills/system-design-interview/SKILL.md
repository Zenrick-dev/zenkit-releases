---
name: system-design-interview
description: Roteiro cost-aware para entrevista de system design (45-60 min). Requisitos, estimativa, API, alto nível, escala e mock interview com rubrica. Complementa architecture (ADR em projeto real), não substitui.
when_to_use: "When practicing or conducting a system design interview, mock interviews, or whiteboard-scale problems with back-of-the-envelope numbers. NOT for documenting production architecture (use architecture + ADR)."
allowed-tools: Read, Glob, Grep
---

# System Design Interview (cost-aware)

> "Na entrevista você comunica raciocínio sob pressão. No projeto você registra decisão durável."

## Escopo e fronteira

Esta skill cobre **entrevista de system design** típica de **45 a 60 minutos**: clarificar requisitos, estimar carga, esboçar dados e API, desenhar alto nível e discutir gargalos com trade-offs.

Ela **complementa** `@[skills/architecture]`, que é o framework para **decisão real em projeto** (requisitos, trade-offs, **ADR**). Aqui não há ADR nem escolha de stack para deploy; há narrativa clara para o entrevistador.

| Situação | Skill |
|----------|-------|
| Simular entrevista, estudar padrões, números na lousa | `system-design-interview` (esta) |
| Decidir arquitetura do produto, escrever ADR, time em produção | `@[skills/architecture]` |
| Contratos HTTP, versionamento, erros | `@[skills/api-patterns]` |
| Schema, índices, particionamento detalhado | `@[skills/database-design]` |

---

## Roteiro em 5 fases (com tempo sugerido)

Total alvo: **45 min** (esticar até 60 se o entrevistador pedir aprofundamento).

| Fase | Tempo | Entrega |
|------|-------|---------|
| **1. Requisitos** | 8-10 min | Funcionais, não funcionais e **números** (DAU, QPS leitura/escrita, tamanho médio de registro, latência p95 alvo, retenção) |
| **2. Modelo de dados** | 8-10 min | Entidades, cardinalidade, chaves, o que é hot vs cold |
| **3. API** | 5-8 min | Endpoints, contratos, idempotência onde importa |
| **4. Alto nível** | 10-12 min | Clientes, serviços, armazenamentos, fluxo feliz |
| **5. Escala e trade-offs** | 12-15 min | Gargalo, cache, filas, sharding, consistência, falha, **custo** |

### Fase 1: requisitos e back-of-the-envelope

Perguntas mínimas antes de desenhar:

- Quem usa? DAU, pico vs média, multi-região?
- Leitura vs escrita (ratio típico 10:1, 100:1)?
- Tamanho médio do payload (bytes por registro/evento)?
- Latência alvo (p95) e consistência (forte, eventual, read-your-writes)?
- Retenção e compliance (PII, TTL)?

**Estimativa rápida (sempre com unidade):**

```text
QPS_write ≈ (DAU × ações_por_dia_por_usuário) / 86_400
QPS_read  ≈ QPS_write × ratio_leitura_escrita
storage_anual ≈ registros_por_dia × bytes_por_registro × 365
```

Arredonde para ordem de magnitude; declare premissas em voz alta.

### Fase 2: entidades

Nomeie 3-6 entidades, relações 1:N ou N:M, e onde fica a fonte da verdade. Evite normalizar demais na lousa; mostre o que indexa lookup quente.

### Fase 3: API

REST ou RPC explícito; métodos, paths, códigos de erro principais. Autenticação só se o enunciado pedir.

### Fase 4: diagrama alto nível

Uma caixa por responsabilidade: LB, app stateless, cache, DB primário, fila, workers, blob store. Trace um request read e um write.

### Fase 5: gargalos, escala, trade-offs

Ordem usual: DB write path → fan-out de leitura → hot keys → egress. Mencione: cache (TTL, invalidação), fila (async, backpressure), réplicas de leitura, particionamento por `user_id` ou `shard_key`, circuit breaker, degradação graciosa.

---

## Checklist cost-aware

Antes de fechar o desenho, passe estes itens (mesmo em entrevista; mostra maturidade):

| Item | Pergunta |
|------|----------|
| **Custo por requisição** | Quanto CPU/IO por read vs write? Cache elimina quantos % das leituras? |
| **Custo por usuário/mês** | `(storage + egress + compute + managed APIs) / MAU` em ordem de grandeza |
| **Egress** | CDN para estáticos; compressão; paginação; evitar chatty API |
| **Armazenamento quente vs frio** | SSD/DB para 7-30 dias; objeto/arquivo barato para histórico; TTL legal |
| **Managed vs self-hosted** | Managed acelera time-to-market; self-hosted só com volume ou requisito claro |
| **Quando NÃO escalar** | KISS: monólito + Postgres + Redis até QPS ou time provar gargalo |
| **Observabilidade mínima** | métricas (QPS, p95, erro), traces no path crítico, alertas em SLO |
| **IA / LLM** | tokens por usuário por dia, cache de embedding, batch, modelo menor para draft |

---

## Modo mock interview (conduta do agente)

Quando o humano pedir **mock interview**:

1. **Papéis:** agente = entrevistador; humano = candidato.
2. **Enunciado:** uma frase (ex.: "Encurtador de URL com analytics básico").
3. **Perguntas socráticas** nas fases 1-3; **não** entregue a solução completa durante o exercício.
4. **Cronômetro:** anuncie fase e tempo restante a cada transição (ex.: "Fase 1, 7 min restantes").
5. **Notas internas:** registre lacunas (só no final).
6. **Feedback final** com rubrica (1-5 cada, com evidência):

| Critério | O que avaliar |
|----------|----------------|
| **Requisitos** | Perguntou escopo, números, edge cases antes de desenhar |
| **Estimativa** | Contas com unidade, premissas explícitas, ordem de magnitude plausível |
| **Desenho** | Componentes necessários, fluxo claro, sem over-engineering |
| **Trade-offs** | Consistência, falha, cache, custo; alternativa mais simples citada |
| **Comunicação** | Estrutura, checa entendimento, prioriza o crítico |

Ofereça **um** ajuste de maior impacto para a próxima tentativa.

---

## Anti-padrões

| Anti-padrão | Por que falha |
|-------------|----------------|
| Desenhar caixas antes de requisitos | Revela solução memorizada, ignora escopo |
| Microserviços por padrão | Custo operacional sem gargalo provado |
| Números sem unidade | "10 milhões" sem saber se é/dia, QPS ou bytes |
| Um banco para tudo sem motivo | OK no MVP; escalar exige dizer **qual** query doeu |
| Ignorar custo e egress | Decisão de produção; entrevistador sênior nota |
| Pular consistência em write path | Duplicata, perda de mensagem, double spend |

---

## Exercício 1 resolvido: encurtador de URL

### Requisitos (resumo)

- Criar short link, redirecionar, opcional custom slug (se livre).
- Analytics: contagem de cliques (não precisa real-time sub-segundo).
- **NFR:** p95 redirect < 50 ms (cache quente); disponibilidade 99.9%; retenção 5 anos.
- **Números:** 10M DAU; 1 redirect/usuário/dia; 1 create/100 usuários/dia.

### Estimativa

```text
QPS_read  ≈ 10_000_000 / 86_400 ≈ 116 RPS (pico ×3 → ~350 RPS)
QPS_write ≈ 100_000 / 86_400 ≈ 1.2 RPS
Payload: mapping ~100 B; click event ~200 B
clicks/dia ≈ 10M → ~2 GB/dia de eventos → ~730 GB/ano (ordem 1 TB/ano)
```

### Entidades

| Entidade | Campos principais |
|----------|-------------------|
| `UrlMapping` | `short_code` (PK), `long_url`, `owner_id`, `created_at`, `expires_at` |
| `ClickEvent` | `id`, `short_code`, `ts`, `referrer` (append-only) |

### API

```http
POST /v1/links     → { long_url, custom_slug? } → 201 { short_url }
GET  /{short_code}   → 302 Location (ou 404)
GET  /v1/links/{code}/stats → agregado diário
```

### Alto nível

```mermaid
flowchart LR
  Client --> LB
  LB --> API[API stateless]
  API --> Cache[(Redis: short_code→long_url)]
  API --> PG[(PostgreSQL: mappings)]
  API --> Q[Queue]
  Q --> Worker[Click aggregator]
  Worker --> PG
  Worker --> Cold[(Object storage: raw clicks)]
```

Redirect: cache hit → sem DB. Miss → DB → populate cache (TTL 24h). Cliques: async na fila (aceita eventual no analytics).

### Gargalos e custo

- **Gargalo:** read path; **mitigação:** Redis, CDN só se landing custom.
- **Hot key:** viral link; shard cache ou redirect 302 para edge rule.
- **Custo:** 350 RPS é trivial em 1 região; **KISS:** Postgres + Redis managed; cold storage barato para eventos. Egress baixo (redirect 302 pequeno).

---

## Exercício 2 resolvido: feed de notificações / chat simples

### Requisitos (resumo)

- Usuário envia mensagem 1:1 ou notificação in-app; destinatário vê feed ordenado por tempo.
- Entrega: online via long poll ou WebSocket; offline persiste e entrega ao conectar.
- **NFR:** entrega < 2 s p95 para online; retenção 90 dias; até 50k usuários conectados simultâneos em pico.
- **Números:** 2M DAU; 20 msgs/usuário/dia; 80% leitura (abrir feed) vs 20% escrita.

### Estimativa

```text
QPS_write ≈ 2_000_000 × 20 / 86_400 ≈ 463 RPS
QPS_read  ≈ 463 × 4 ≈ 1_850 RPS (ratio 4:1 leitura na abertura do feed)
Msgs/dia ≈ 2_000_000 × 20 = 40M; msg ~500 B → ~20 GB/dia escritos → ~1.8 TB/90 dias
Conexões WS: 50k (um shard de conexão por região)
```

### Entidades

| Entidade | Campos principais |
|----------|-------------------|
| `Message` | `message_id`, `thread_id`, `from_user`, `to_user`, `body`, `created_at` |
| `InboxState` | `user_id`, `last_read_at`, `unread_count` (cacheável) |
| `DeliveryCursor` | `user_id`, `device_id`, `last_ack_id` |

### API

```http
POST /v1/threads/{id}/messages     → 201 { message_id }
GET  /v1/inbox?cursor=&limit=50    → { items[], next_cursor }
WS   /v1/stream                    → push { type, payload }
POST /v1/devices/register          → FCM/APNs token
```

### Alto nível

```text
                    ┌─────────────┐
  Mobile/Web ──────►│ API + WS GW │
                    └──────┬──────┘
           ┌───────────────┼───────────────┐
           ▼               ▼               ▼
      [Pub/Sub]      [Message DB]    [Presence Redis]
      fan-out        partition by    user online?
                     thread_id
           │
           ▼
      [Push worker] ──► FCM/APNs (offline)
```

Write: persistência em DB (ordem por `thread_id`, `created_at`). Fan-out: para 1:1, um registro + push ao socket do destinatário; sem timeline global.

### Gargalos, consistência e custo

- **Gargalo:** conexões WebSocket e fan-out; **mitigação:** GW stateful horizontal com sticky session; Redis pub/sub entre nós.
- **Consistência:** mensagem "entregue" após ack no cliente; duplicata tratada com `message_id` idempotente.
- **Custo:** ~2k RPS DB com índice `(to_user, created_at DESC)`; Redis para presença e unread; push provider por MAU. **Não** shard no dia 1; particionar por `user_id` se inbox > 10M rows/user path lento.
- **LLM:** fora do escopo; se resumo com IA, orçar tokens offline, não no hot path.

---

## Validação antes de encerrar (candidato ou agente)

- [ ] Requisitos e números com unidade
- [ ] Entidades e API alinhadas ao escopo
- [ ] Diagrama com fluxo read e write
- [ ] Pelo menos um gargalo com mitigação e alternativa mais simples
- [ ] Linha de custo (compute, storage, egress, managed)
- [ ] Se projeto real: handoff para `@[skills/architecture]` e ADR

---

## Skills relacionadas

| Skill | Uso |
|-------|-----|
| `@[skills/architecture]` | Pós-entrevista / projeto: ADR, trade-offs duráveis |
| `@[skills/api-patterns]` | Detalhe de contrato e erros |
| `@[skills/database-design]` | Índices, particionamento, migração |
| `@[skills/research]` | Comparar managed services antes de decidir |
| `@[skills/sequential-thinking]` | Decompor problema multi-etapa na lousa |