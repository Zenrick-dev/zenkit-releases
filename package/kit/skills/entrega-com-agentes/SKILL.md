---
name: entrega-com-agentes
description: Orquestra o fluxo de entrega de feature em fases com portões (brainstorm, plano, implementação, teste, revisão, entrega), no estilo Superpowers. Não substitui as skills de fase; delega para elas.
when_to_use: "Quando uma demanda de engenharia pede feature nova, entrega ponta a ponta, ou processo explícito brainstorm→plano→código→teste→revisão. Use com demandas registradas, worktree isolada e zenkit-bridge quando disponível. NOT para typo ou one-liner sem plano."
allowed-tools: Read, Glob, Grep, Bash
effort: high
---

# Entrega com agentes

> Fonte de método: obra/superpowers. Esta skill é o **maestro**: define fases, portões e handoffs. O conteúdo de cada fase vive nas skills referenciadas; não copie daqui para lá.

## Propósito

Entregar uma feature como **pipeline com portões**, não como um turno solto:

```
brainstorm → plano → implementação → teste/verificação → revisão → entrega
```

Cada fase produz um artefato verificável. Só avança quando o portão de saída é verdadeiro. O flagship (sessão atual cara) **planeja e revisa**; a escrita em massa vai para `dispatch_handoff` → executor padrão **Cursor `composer-2.5`** (ZENKIT §2), salvo pedido explícito do humano por outro provider (`provider-orchestration`).

## Antes de começar (estado do projeto + escopo)

1. Ler o estado do projeto e conferir quem mais trabalha no repositório (ZENKIT §0, §8).
2. Registrar a tarefa onde o time acompanha (issue ou demanda) quando houver id.
3. Avisar o escopo: arquivos previstos e branch.
4. Carregar só o índice desta skill; em cada fase, abrir **uma** skill filha.

**Unidade de trabalho:** a demanda inteira (ZENKIT §10). Não pergunte entre fases já escritas neste fluxo. Pare só em fork legítimo (§10.2).

---

## Visão das fases

| Fase | Skill que executa |
| --- | --- |
| Brainstorm | `@[skills/brainstorming]` |
| Plano | `@[skills/plan-writing]` |
| Implementação | `@[skills/git-worktrees]` + bridge `dispatch_handoff` + `@[skills/parallel-agents]` quando couber |
| Teste | `@[skills/tdd-workflow]` + `@[skills/verify-changes]` |
| Revisão | MCP `gate_diff` + `@[skills/code-review-checklist]` |
| Entrega | estado do projeto atualizado + passos humanos de PR/deploy (fork) |

---

## Fase 1: Brainstorm

| | |
| --- | --- |
| **Entrada** | Pedido bruto de feature, contexto do produto, restrições conhecidas. |
| **Saída (artefato)** | **Spec curta** (máx. ~1 página): problema, usuários, must-have vs nice-to-have, decisões tomadas, perguntas ainda abertas (se houver fork). |
| **Skill** | `@[skills/brainstorming]` (Portão Socrático quando requisito vago; exceções triviais em ZENKIT §5). |
| **Portão de saída** | Spec sem ambiguidade bloqueante; decisões P0 registradas (`/remember` ou `store_knowledge` se durável); escopo fechado para planejar. |

---

## Fase 2: Plano

| | |
| --- | --- |
| **Entrada** | Spec curta aprovada (implicitamente, se o processo já a descreveu). |
| **Saída (artefato)** | Arquivo `{task-slug}.md` na **raiz do projeto** com 5 a 10 tarefas de 2 a 5 min cada: caminhos de arquivo exatos, dependências, e **comando de verificação por tarefa** (ex.: `npx tsc --noEmit`, `npm test -- path/to.test.ts`). Fase final do plano = verificação global. |
| **Skill** | `@[skills/plan-writing]`. Se bridge ativo: `gate_dispatch` com o texto do plano antes de executar. |
| **Portão de saída** | Plano cabe em uma página; toda tarefa tem verificação; última fase é verificação; `gate_dispatch` retorna `dispatch` (não `needs_plan` / `stop` / `human` sem resolução). |

---

## Fase 3: Implementação

| | |
| --- | --- |
| **Entrada** | Plano aprovado pelo gate (ou equivalente nativo se o bridge falhou). |
| **Saída (artefato)** | **Diff** no worktree (branch dedicada), commits atômicos alinhados ao plano, notas curtas do que cada tarefa tocou. |
| **Skills** | `@[skills/git-worktrees]` para isolar; `dispatch_handoff` (`plan`, `repo`, modo write) via zenkit-bridge; `@[skills/cursor-exec]` / `@[skills/provider-orchestration]` se executar fora do MCP. Tarefas **independentes** no plano: um subagente novo por tarefa (`@[skills/parallel-agents]`). |
| **Portão de saída** | `dispatch_status` com estado terminal `ran` (ou implementação nativa equivalente); diff capturado; nenhuma tarefa do plano de implementação pendente; branch correta (`git branch --show-current`). |

Exemplo de handoff (bridge disponível):

```json
{
  "tool": "dispatch_handoff",
  "arguments": {
    "plan": "<conteúdo do {task-slug}.md>",
    "repo": "<caminho absoluto do repo ou worktree>",
    "mode": "write",
    "executor": "cursor"
  }
}
```

Flagship **não** digita o diff quando o plano existe: revisa depois (ZENKIT §2).

---

## Fase 4: Teste e verificação

| | |
| --- | --- |
| **Entrada** | Diff da implementação no worktree correto. |
| **Saída (artefato)** | Saída literal dos verificadores: exit code + trecho relevante do log; ciclo TDD documentado (RED/GREEN/REFACTOR) quando aplicável. |
| **Skills** | `@[skills/tdd-workflow]` para comportamento novo; `@[skills/verify-changes]` para provar por execução, não por inspeção. |
| **Portão de saída** | **Definição de Pronto** ZENKIT §9: para código, `tsc --noEmit` **e** suíte de testes verdes **depois da última edição**. Verificador que não rodou **não é evidência** (§9.1). Lacunas declaradas como `não verificado: <motivo>`. |

Ordem típica no worktree:

```bash
npx tsc --noEmit
npm test
```

Ajuste aos comandos do plano quando o projeto usar outro harness.

---

## Fase 5: Revisão

| | |
| --- | --- |
| **Entrada** | Plano + diff + evidências de teste. |
| **Saída (artefato)** | Resultado de `gate_diff` + checklist preenchido; lista de achados (crítico / menor / nit). |
| **Skills** | MCP `gate_diff` (`plan`, `diff`, `slug`); `@[skills/code-review-checklist]` para passada humana ou do flagship. |
| **Portão de saída** | Decisão `light_review` aceitável sem achados críticos; `deep_review` ou `human` exige resolução antes de entregar. Achado **crítico** (correção, segurança, fora do plano) → volta para **Fase 3** no mesmo worktree, depois repete teste e revisão. |

---

## Fase 6: Entrega

| | |
| --- | --- |
| **Entrada** | Revisão aprovada, evidência de teste, estado da demanda. |
| **Saída (artefato)** | Demanda atualizada no registro do projeto; worktree higienizado quando mergeado; estado do projeto atualizado; handoff ao humano para PR/merge/deploy (fork §10.2). |
| **Skills** | `@[skills/quadro-agentes]` para quadro; ZENKIT §7 para ciclo `code-complete` → `in-review` → … quando o processo de demanda exigir. |
| **Portão de saída** | Estado da demanda reflete o estágio real; `release_work`; `git worktree remove` + `prune` após merge; sem WIP órfão. |

---

## Regras de fluxo (ZENKIT §10)

1. **Demanda, não passo:** execute todas as fases até bloqueio real; não use `question` para "posso ir para o plano?".
2. **Forks legítimos only:** credencial, irreversível externo (prod), dinheiro, spec ambígua, dado só do humano.
3. **Bridge falhou:** reporte o erro; continue com ferramentas nativas (edit, bash, worktree) sem alegar que estão desabilitadas (§2).
4. **Escopo congelado na implementação:** mudança de escopo volta ao brainstorm ou exige adendo explícito ao plano (novo `gate_dispatch`).

---

## Anti-padrões

| Anti-padrão | Por que falha |
| --- | --- |
| Pular brainstorm/plano e codar | Sem spec e sem verificação por tarefa; drift garantido. |
| Plano sem comando de verificação em cada tarefa | §9 bloqueia "concluído"; executor inventa sucesso. |
| "Testei" sem colar saída do comando | §9.1 fail-closed; falso positivo. |
| Mudar escopo no meio da implementação | Diff não casa com plano; `gate_diff` → `deep_review` ou retrabalho. |
| Flagship digitando em massa com plano pronto | Queima cota; viola §2; use `dispatch_handoff`. |
| Perguntar entre fases deste fluxo | Viola §10; só fork legítimo. |

---

## Checklist final (antes de declarar entrega)

- [ ] Spec curta arquivada ou referenciada na demanda
- [ ] Plano `{task-slug}.md` na raiz com verificações por tarefa
- [ ] Worktree/branch corretos; diff revisável
- [ ] `tsc --noEmit` e suíte verdes após última edição (ou `não verificado` declarado)
- [ ] `gate_diff` + checklist sem críticos abertos
- [ ] Registro do projeto: tarefa atualizada, escopo liberado
- [ ] Worktree removido após merge (quando aplicável)

---

## Referências rápidas

- Router e executor: `kit/rules/ZENKIT.mdc` §2
- Pronto e evidência: §9
- Unidade de trabalho: §10
- Gates: `packages/zenkit-bridge/README.md` (`gate_dispatch`, `dispatch_handoff`, `gate_diff`)