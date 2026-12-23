# Hierarquia com entregas verificáveis

Prepare uma pasta isolada com a ordem em UTF-8, sem segredos. Descreva as restrições, os trechos de código necessários e os critérios de aceite. Use um diretório privado de dados por missão, fora do projeto. Selecione um modelo autorizado e uma versão do OpenCode aprovada pelo Bridge.

O contrato recebe em orderHash o SHA-256 hexadecimal dos bytes exatos da ordem. O exemplo usa duas vagas para três tarefas independentes. Ajuste capacity entre um e três conforme os recursos do host. O orquestrador distribui as tarefas sem role. Cada vaga processa uma tarefa por vez. Use deadlineMs para limitar cada chamada ao provedor, dentro do prazo global da missão.

```json
{
  "orderHash": "<sha256 da ordem>",
  "capacity": 2,
  "deadlineMs": 30000,
  "work": [
    {"task":"Produzir a função de normalização", "format":"javascript"},
    {"task":"Produzir exemplos válidos", "format":"json"},
    {"task":"Produzir casos de erro", "format":"json"}
  ]
}
```

```sh
zenkit-bridge executor launch --read --fleet-depth 3 --prompt-file "$ORDER" --cwd "$CASE" --data-home "$DATA" --model "$MODEL" --verify-file "$CONTRACT"
```

## Mandato e recuperação

O coordenador define o escopo, o supervisor define o aceite e o orquestrador distribui as entregas. Os agentes recebem o contexto fornecido sem acesso a ferramentas. Em caso de bloqueio, cada nível a partir do orquestrador pode orientar nova tentativa, substituir o responsável dentro das vagas disponíveis ou escalar. O coordenador concentra as pendências finais. Veja unresolved e outputs quando houver falhas. Não reinicie uma missão ativa.

Use o mesmo comando e diretório de dados para retomar uma execução interrompida. O Bridge tenta recuperar uma queda do processo do provedor uma vez. A retomada reaproveita sessões e revalida recibos locais vinculados à ordem, às atribuições e à política. Mudanças de contrato iniciam outro contexto. Proteja os diretórios de dados como código privado. Não os inclua no Git.

Nos hooks de Claude e Codex, a ordem explícita ativa o mandato na sessão. Uma continuação preserva o mandato. Para mudar de escopo, use outra sessão ou peça explicitamente “encerrar a hierarquia”. Um shell externo sem hooks fica fora da proteção. Distribua os hooks e o Bridge juntos.

## Artefatos e permissões

O formato padrão javascript usa a verificação de sintaxe do Node. O formato json exige JSON válido. O resultado reviewed_candidates indica candidatos aprovados pelos revisores. Execute os testes funcionais antes de integrar qualquer entrega.

Para format patch, o operador deve configurar ZENKIT_FLEET_DELIVERY_POLICY fora da ordem e da saída dos modelos. O JSON precisa conter repo com caminho absoluto do repositório confiável, base com SHA completo e paths com a lista de arquivos autorizados. Só o Bridge pode aplicar o diff. Cada patch gera um worktree destacado privado com mudanças no índice, sem alterar o checkout de origem. Não há publicação automática. A saída informa path e tree. Inspecione as mudanças antes de promover ou remover a cópia.

Por padrão, o Bridge confere arquivos regulares JS, MJS e JSON. Para outros formatos ou testes de produto, defina validator e timeoutMs na mesma política. O validador deve ser um executável confiável com caminho absoluto. Ele recebe o worktree e a árvore como argumentos. Isole a execução do código do candidato em ambiente descartável, sem segredos e sem rede. O Bridge exige saída zero e verifica se a árvore permaneceu intacta. O recibo patch-static cobre apenas checagens estáticas. O recibo patch-gate inclui o hash da saída do validador.

## Seleção e observabilidade

Sem ZENKIT_FLEET_MODEL_POLICY, vale o modelo indicado no comando. Para habilitar seleção, forneça um JSON com models e maxCost. Cada entrada tem id, roles, cost e skills opcionais. Use apenas modelos autorizados do mesmo provedor. A chave skills na raiz mapeia o papel para competências obrigatórias. cost e maxCost usam a mesma unidade de preço configurada pelo operador. O limite filtra tarifas individuais e não representa orçamento total.

A seleção compara êxito por modelo e papel, custo e duração. A substituição prefere outra opção elegível. O histórico local performance.jsonl em ZENKIT_FLEET_HISTORY_DIR ou ~/.zenkit/fleet guarda papel, modelo, horário, resultado e duração. A Galáxia recebe a árvore e os sinais operacionais, sem artefatos. Compare as decisões, os responsáveis e os prazos no monitor. A retomada emite uma nova execução com recibos de recuperação.

## Távola consultiva e alçada de recuperação

Em `work[]`, declare `minimumAuthority` para restringir DECIDE em bloqueios e retrabalho a partir de orquestrador, supervisor ou coordenador. Uma instrução informal no texto não preenche o campo. Essa restrição governa a recuperação de uma tarefa bloqueada. A validação do artefato e os limites de entrega continuam obrigatórios.

Use `consult` com um perfil habilitado no host (consulta, tecnica, estrategia, auditoria, emergencia ou conselho). O primeiro responsável habilitado solicita até um parecer por item bloqueado. As consultas da missão são seriadas. O parecer é dado sem autoridade. A decisão volta pelo canal DECIDE e as outras tarefas podem prosseguir. Sem perfil aplicável, quórum ou resposta, continua a cadeia normal. O prazo geral da frota inclui a consulta.

O operador fornece `ZENKIT_TAVOLA_GO_KEY` no ambiente privado da ponte e `ZENKIT_TAVOLA_POLICY` como JSON. Exemplo ilustrativo, substitua preços por tarifas vigentes por milhão de tokens.

```json
{"model":"opencode-go/deepseek-v4.1-flash","family":"deepseek","prices":{"input":1,"output":1},"maxMeetings":1,"profiles":{"tecnica":{"participants":3,"kind":"decisao","maxCostUsd":0.5,"maxMinutes":2,"maxDebateRounds":1,"baselineRate":1,"consensusRatio":0.75,"minimumQuestionLength":15}}}
```

O modelo deve coincidir com o da missão. A consulta compartilha ordem, tarefa e bloqueio com o provedor configurado. Habilite apenas em projetos autorizados. O limite em dólares considera uso reportado e pode ser ultrapassado por chamadas já em andamento. Cada cadeira usa uma sessão isolada, com diversidade reduzida quando há uma só família. Comparação individual e julgamento usam sessões novas.

Em convocações do Quadro, fixe `ZENKIT_TAVOLA_MODEL` e inclua a entrada aprovada em `~/.config/zenkit/tavola/roster.json`. O caminho direto exige também `ZENKIT_TAVOLA_DIRECT=1`, chave e política de modelo e preços. O cartão precisa de autorização do provedor, modelo, consentimento de família única e teto positivo. Para desativar a integração direta remova a configuração e a chave do ambiente.

O monitor publica só metadados da consulta no sinal `council`. Em /tavola confira votos, divergência, confiança e comparação. O resultado da missão é independente do julgamento da mesa. A amostra histórica é limitada pela política de operações.

### Como interpretar uma comparação da Távola

O autor individual e os julgamentos em ordens opostas usam sessões separadas no transporte OpenCode. A comparação completa consome até três intervenções bem-sucedidas adicionais, sujeitas aos limites da reunião. Um resultado consistente indica preferência nas duas ordens. Se os vereditos divergem, inclusive entre empate e preferência, a comparação é inconclusiva. Sem duas avaliações válidas, trate o resultado como incompleto. Não use a série antiga como grupo de controle.

O monitor compara o maior grupo inicial e o maior grupo final entre os participantes ativos com os dois votos. Os líderes podem ser diferentes. Uma mudança de rótulo pode ser só uma reformulação. Para medir acerto use opções com códigos estáveis e uma regra de correção externa. Em uma mesa dividida, o responsável recebe todas as alternativas sem vencedor.

#### Ensaio de regressão com DeepSeek

Compare duas respostas para maximizar entregas sob teto rígido. A entrega 8 por 8 unidades e B entrega 9 por 14. Com teto 10 a escolha correta é A e com teto 15 é B. Inverta a ordem nos dois casos e confira a alternativa real depois de desfazer a inversão. Nesta amostra houve 0/4 acertos sem contexto, 1/4 após incluir o contexto e 4/4 no julgamento dedicado. São dois problemas em duas ordens. Não extrapole para outras tarefas.

Em duas reuniões com três cadeiras da mesma família, a primeira manteve o maior grupo em 2/3 e o juiz oscilou entre resposta individual e empate. A segunda incluiu uma opção C com 10 entregas por 16 e teto 15. O grupo passou de 2/3 a 3/3 e escolheu B. O juiz preferiu a resposta individual nas duas ordens. Para investigar o valor do debate, compare também custo, demora e acerto em tarefas independentes.

Fontes metodológicas incluem [Shi et al.](https://arxiv.org/abs/2406.07791) sobre ordem de apresentação e [Choi et al.](https://arxiv.org/abs/2508.17536) sobre votação e debate.

### Operação adaptativa e resultados medidos

A política local pode declarar `missionBudgetUsd` junto de `maxMeetings`. As consultas da frota usam o menor valor entre o saldo da missão e o teto individual. Chamadas em voo podem ultrapassar o saldo. Confira custos estimados por fase e assento em `state.json` das sessões avulsas, no campo `log.usage`. A Galáxia recebe só o agregado de crítica e debate e o total da reunião.

No objeto do perfil, declare `lenses` como lista ordenada de perspectivas, uma por cadeira. Cada agente conserva sua função de deliberação, auditoria ou oposição. Habilite `independentReview` para convocar um crítico em sessão separada. O modo `adaptive` inclui essa revisão e permite dispensar revisão cruzada e debate quando todas as cadeiras ativas escolheram o mesmo código, sem baixas, com liberação do crítico e sem pendência na checagem dos fatos extraídos. A conclusão e a validação continuam obrigatórias. Uma citação localizada no dossiê confirma a presença do trecho, sem provar que a inferência está correta. Use códigos estáveis e um verificador externo quando a regra de negócio for determinística.

Para reuniões avulsas, `ZENKIT_TAVOLA_PROFILE` seleciona um perfil local vinculado ao modelo autorizado. A convocação preserva os limites mais restritivos. Para frota, configure `consult` na tarefa. Exemplo de campos opcionais do perfil, com parâmetros apenas ilustrativos para um ensaio de tamanho de entrega.

```json
{"adaptive":true,"lenses":["capacidade","custo","qualidade"],"learning":{"scope":"org-projeto-contrato-v1","windowMs":86400000,"sampleLimit":10,"minSamples":3,"failureLimit":0.5,"metric":"payloadBytes","maximum":16}}
```

A memória de frota é optativa. Defina `ZENKIT_TAVOLA_OUTCOMES` como diretório absoluto privado fora do checkout, gravável apenas pela ponte e pelo operador de medições. A chave de isolamento inclui diretório da missão, modelo, nome do perfil e configuração do perfil. Use escopos distintos por organização e tipo de decisão. O host grava um arquivo `.receipt` após as três revisões, com o identificador da mesa, perfil, autoridade, ação e hashes de parecer, decisão e entrega. O recibo sozinho não conta como resultado.

Para importar o resultado, execute `zenkit-bridge tavola outcome medicao.json` no diretório original, sob a mesma política. Copie `id`, `profile`, `artifact` e `decision` do recibo e acrescente `at` em milissegundos Unix, `metric` e `value` numérico do instrumento de medição. A origem deve ser confiável. O importador valida o vínculo, tempo e duplicidade, sem atestar a origem do dado. Um resultado por recibo. Resultado dentro da meta significa valor menor ou igual a `maximum`.

A próxima consulta recebe totais por tipo de ação. Dentro da janela de observação, se o mínimo de amostras e a fração de falhas forem atingidos, a frota exige debate completo. Esse aprendizado ajusta o processo sem alterar pesos, alçadas ou regras de entrega. Remover a configuração desativa a leitura. A janela limita os dados usados para decidir e não exclui arquivos antigos.
