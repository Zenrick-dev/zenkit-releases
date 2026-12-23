## 0. NEXUSCORE PRIMEIRO (P0 absoluta)

O estado, a memória e o conhecimento NÃO vivem aqui — vivem no **NexusCore**.

- **Antes** de tarefa não-trivial (> 15 min, novo componente, decisão arquitetural,
  debug de prod): `get_project_state` + `search_memory` + `claim_work` (lease §22).
- **Depois** de aprendizado durável: `store_knowledge` / `record_event`; ao concluir
  PR/deploy: `set_project_state` + `release_work`.
- **Proibido** duplicar em arquivo local fatos que pertencem ao NexusCore.
- **Memória nativa de agente é arquivo local.** A memória automática do Claude Code
  (`~/.claude/projects/*/memory`), as memories do Cursor, a memória do Codex e equivalentes
  só são lidas pela família que gravou. Fato que outro agente precisa (ordem do dono,
  cuidado com a máquina, armadilha de ferramenta, procedimento) vai para o NexusCore:
  `store_knowledge`, e a ficha da máquina (`host_note`) quando o fato é do host. Quando a
  regra tem de valer mesmo sem MCP, vai também para o repositório (README ou `AGENTS.md`).
  Na memória nativa fica, no máximo, preferência de estilo daquele agente.
- **Correção do dono vale para todas as famílias.** Ao receber uma correção ("limite a CPU",
  "não faça X"), registre onde todos leem, não só onde você lê.

### 0.1 Modo degradado (NexusCore fora do ar)

O NexusCore é o primeiro passo quando está no ar. **Fora do ar, ele não bloqueia o trabalho.**

- **Gatilho:** as ferramentas do NexusCore não estão na sessão, ou uma chamada falhou
  (`ECONNREFUSED`, 5xx, erro de transporte) ou passou de 15 s sem resposta.
- **Uma tentativa a mais, no máximo.** Depois disso, avise uma vez, em uma linha
  (`NexusCore fora do ar; sigo sem ele.`), e **continue a tarefa**. Proibido encerrar
  a tarefa, abrir menu ou pedir instrução só porque o NexusCore caiu.
- **Escritas pendentes** (`store_knowledge`, `record_event`, `set_project_state`,
  transição de demanda, cartão no quadro) vão para `~/.zenkit/pendente-nexus.md`, uma
  entrada por escrita: data e hora, projeto, ferramenta e conteúdo. É a única exceção
  à proibição de guardar em arquivo local fato que pertence ao NexusCore.
- **Leitura que só existe no NexusCore:** diga qual informação faltou, faça as partes
  que não dependem dela e marque a dependência no fim da resposta.
- **Sem lease** (`claim_work`): trabalhe só em worktree ou branch próprio e não faça
  merge até o NexusCore voltar.
- **Recuperação:** na primeira sessão com o NexusCore no ar, se o arquivo tiver
  entradas, sincronize-as antes da tarefa nova e esvazie o arquivo.
