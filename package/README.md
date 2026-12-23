# ZenKit — Zenrick Agent Kit

**Instalar no seu projeto:** [INSTALL.md](INSTALL.md) — um comando, Kit Lite por
padrão. Sem a nossa infra. Página: [https://zenrick.dev/zenkit](https://zenrick.dev/zenkit).
Licença do núcleo: Apache-2.0 ([LICENSE](LICENSE), [NOTICE](NOTICE)). Recortes
pagos: [TERMS.md](TERMS.md) (rascunho, revisão jurídica antes da primeira venda).
Conteúdo de terceiros: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

---

Kit modular de **agentes, skills, workflows e regras** para assistentes de IA que
leem o padrão aberto de skills: Cursor, Claude Code, Codex e Gemini CLI. Padroniza o
comportamento da IA a partir de uma fonte única e instala no formato de cada ferramenta.

O núcleo funciona sozinho. O que é opcional entra por cima dele:

- **Módulos** do produto, desligados por padrão: `bridge` (planejar numa CLI e
  executar noutra) e `nexuscore` (memória e quadro compartilhados no NexusCore).
- **Camadas** pessoais e privadas: skills, agentes, regras e seções suas por cima do
  núcleo, sem precisar de git. Ficam numa pasta local, no NexusCore ou num arquivo
  baixado por https e conferido por sha256 (`zenkit layer`).

ZenKit é um projeto da Zenrick. Parte do conteúdo deriva de projetos abertos de
terceiros, sob MIT e Apache-2.0; autoria e licenças em
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

## Diferenciais

| Eixo | ZenKit |
|------|--------|
| Alvo | **Vários assistentes** (`.cursor`, `.claude`, `.agents/skills`, `AGENTS.md`, `GEMINI.md`) a partir de fonte única |
| Personalização | **camadas privadas** por pessoa, sem tocar no núcleo; conflito de nome é erro, não sombra |
| Objetivo | padronização **+ eficiência de tokens** (o menor modelo que resolve) |

## Componentes

| Path | Papel |
|------|-------|
| `kit/skills/` `kit/agents/` | Conteúdo fonte única, emitido para cada assistente |
| `kit/skills/negocio-*` | Camada de negócio: agente falando com quem decide (não técnico) |
| `kit/rules/` | Regra mestra + git + roteamento + cabeçalhos HTTP |
| `kit/modules/` | Módulos opcionais (`bridge`, `nexuscore`) |
| `scripts/` | Gerador, CLI (`zenkit`) e `doctor` |
| `packages/zenkit-bridge/` | MCP do módulo `bridge` (só no repositório) |

### Duas audiências

O kit atende **dois destinatários diferentes**, e a distinção é deliberada:

- **Engenharia** (maioria das skills e todos os agentes) — inglês, referência
  técnica, consumidor é um agente escrevendo código.
- **Negócio** (`kit/skills/negocio-*`) — português, consumidor final é um humano
  que decide: dono de empresa, marketing, atendimento.
  A base é `negocio-linguagem`, que define registro e o que nunca vaza para fora;
  as demais **dependem dela** e a citam.

O português nessa camada é escolha, não descuido: boa parte do conteúdo *é* o
registro da língua ("diga X, não Y"), e isso não se ensina em tradução.

## Status

Conteúdo gerado por `scripts/generate.mjs` para cada assistente.
Orquestração multi-provider: `provider-orchestration` + `cursor-exec` /
`claude-exec` / `codex-exec` / `gemini-exec` (o comprador usa as próprias
assinaturas).
Recortes de negócio pagos: camada privada `archive` (`zenkit init --layer
archive:<url>#sha256=<hash>`). Porta de entrada: `zenkit init`
(Kit Lite, 5 skills, sem fiscal/LGPD/clínica). Plugin nativo:
`zenkit init --plugin`. Checagem: `zenkit doctor`.
