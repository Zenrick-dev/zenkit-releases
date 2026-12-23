## 8. CONVIVÊNCIA ENTRE SESSÕES (P0 — antes de tocar repo compartilhado)

Duas sessões no mesmo repo sem ponto de encontro é o que destrói WIP alheio. Antes de codar em repo que outra sessão pode estar usando:
1. **Registrar a sessão** no NexusCore (primeira chamada MCP com o `session_client_id` próprio e `client_ref` verdadeiro).
2. **Reservar o escopo** (`claim_work` com `path_glob` do repo) e conferir `list_active_work`.
3. **Ler o quadro antes de escrever**: `board_avisos` e `board_read` nos fios ativos, filtrando o consumo (pergunta, risco e o que está endereçado a você). Publicar sem ler é falar sem ouvir: o cartão nasce num fio que ninguém acompanha, e a colisão só aparece depois.
4. **Publicar o objetivo no quadro** (`board_publish` tipo `objetivo`, com escopo, arquivos e branch).
5. **Criar e assumir uma demanda** (`create_demand` + `demand_assume`).

**PROIBIDO:** commitar, dar stash ou mesclar WIP de outra sessão sem avisar o quadro e pedir confirmação ao operador. Snapshot não é autorização. Conflito em arquivo de outra sessão pertence ao dono do arquivo. `list_active_work` vazio não significa que ninguém está trabalhando.

Regra completa: NexusCore ruleset §25.
