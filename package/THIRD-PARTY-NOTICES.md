# Avisos de terceiros

O núcleo do ZenKit é Apache-2.0 (`LICENSE`). Parte do conteúdo vem de projetos
de terceiros sob licenças abertas compatíveis. Este arquivo guarda a autoria
original e o texto das licenças, como elas exigem. Ele acompanha o pacote npm e
os pacotes de plugin.

Levantamento de 2026-11-15 (DEM-ZEN-FEA-126): nome de cada skill, agente,
workflow, regra e comando do `kit/` comparado com os repositórios abaixo, e o
conteúdo comparado linha a linha numa amostra. O que não aparece aqui foi
escrito para o ZenKit ou não teve origem externa encontrada. Item com
"derivação parcial" tem só o nome ou uma parte pequena em comum; o aviso entra
por precaução.

## vudovn/antigravity-kit

- Origem: https://github.com/vudovn/antigravity-kit
- Licença: MIT. Copyright (c) 2026 VUDOVN
- Base da estrutura do kit (agentes, skills, workflows e o protocolo mestre que
  virou o `ZENKIT.mdc`), adaptada e ampliada pela Zenrick.
- Agentes: backend-specialist, code-archaeologist, database-architect,
  debugger, devops-engineer, documentation-writer, explorer-agent,
  frontend-specialist, game-developer, mobile-developer, orchestrator,
  penetration-tester, performance-optimizer, product-manager, product-owner,
  project-planner, qa-automation-engineer, security-auditor, seo-specialist,
  test-engineer.
- Skills: api-patterns, app-builder, architecture, bash-linux,
  batch-operations, behavioral-modes, brainstorming, clean-code,
  code-review-checklist, code-review-graph, context-compression,
  coordinator-mode, database-design, deployment-procedures,
  documentation-templates, game-development, geo-fundamentals,
  i18n-localization, intelligent-routing, lint-and-validate, memory-system,
  mobile-design, nextjs-react-expert, nodejs-best-practices, parallel-agents,
  performance-profiling, plan-writing, powershell-windows, python-patterns,
  red-team-tactics, rust-pro, seo-fundamentals, server-management,
  simplify-code, skillify, systematic-debugging, tailwind-patterns,
  tdd-workflow, testing-patterns, verify-changes, vulnerability-scanner,
  web-design-guidelines.
- Workflows: brainstorm, coordinate, create, debug, deploy, enhance,
  orchestrate, plan, preview, remember, status, test, verify.

## duongductrong/antigravity-kit

- Origem: https://github.com/duongductrong/antigravity-kit
- Licença: MIT. Copyright (c) 2024 duongductrong
- Skills: research, sequential-thinking.
- Comandos: docs, explain, fix, implement, refactor, review, test.
- Regras: git, toc.

## Model Context Protocol servers

- Origem: https://github.com/modelcontextprotocol/servers (`src/sequentialthinking`)
- Licença: MIT. Copyright (c) 2024-2025 Model Context Protocol a Series of LF Projects, LLC.
- Skill: sequential-thinking (metodologia convertida do servidor MCP original).

## multica-ai/andrej-karpathy-skills

- Origem: https://github.com/multica-ai/andrej-karpathy-skills (antes
  forrestchang/andrej-karpathy-skills), a partir das observações públicas de
  Andrej Karpathy sobre erros comuns de LLM ao programar.
- Licença: MIT, declarada no README do projeto (o repositório não traz linha de
  copyright). Copyright dos autores do repositório.
- Skill e regra: karpathy-guidelines.

## anthropics/skills

- Origem: https://github.com/anthropics/skills
- Licença: Apache License 2.0 (texto em `licenses/Apache-2.0.txt`). Copyright Anthropic.
- Skills: frontend-design, mcp-builder, webapp-testing. Os arquivos foram
  modificados e ampliados pela Zenrick; cada uma dessas pastas traz um
  `NOTICE.md` dizendo isso.

## addyosmani/agent-skills (derivação parcial)

- Origem: https://github.com/addyosmani/agent-skills
- Licença: MIT. Copyright (c) 2025 Addy Osmani
- Skills: deprecation-and-migration, observability-and-instrumentation.

## nextlevelbuilder/ui-ux-pro-max-skill (derivação parcial)

- Origem: https://github.com/nextlevelbuilder/ui-ux-pro-max-skill
- Licença: MIT. Copyright (c) 2024 Next Level Builder
- Skill e workflow: ui-ux-pro-max.

## Texto da licença MIT

Vale para cada projeto MIT acima, com a respectiva linha de copyright.

```
MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
