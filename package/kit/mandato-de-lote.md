# Mandato de lote

Fonte da autorização: ordem do dono registrada neste fio ou no documento referenciado.
Demandas e repositórios: identifique cada demanda e seu repositório antes de enviar.

Exemplo de preenchimento da janela (substitua pelo valor real da ordem vigente; não use o exemplo como mandato):

```
Janela do teto: [preencher — início, encerramento seguro, expiração e fuso America/Sao_Paulo]
```

| Ação | Durante a janela | Após expiração |
| --- | --- | --- |
| Ler, triar e reservar | Permitido | Permitido |
| Criar branch própria, implementar e validar | Permitido | Permitido |
| Publicar branch própria, abrir PR e registrar evidência | Permitido | Permitido |
| Merge e deploy em produção | Somente com ordem explícita do dono | Exige nova ordem explícita do dono |

Substitua a janela de exemplo pela janela da ordem vigente. Declare sem expiração quando a ordem assim determinar. Campos vazios, metas sem valor real ou janelas vencidas preservam o piso.

## Placar e saída do lote

Atualize o placar por estágio com a evidência de cada entrega: PR aberto, deployed-dev, deployed-local, investigação concluída e produção. O mesmo ID pode aparecer em vários estágios quando houver evidência para cada um.

Antes de declarar ações esgotadas, liste os fecháveis sem produção por categoria. Para cada demanda elegível, entregue a evidência do estágio ou registre a ação executada, sua saída e o impedimento que ainda existe. Triagem, leitura do inventário e um próximo passo como “conferir”, “confirmar”, “verificar”, “checar” ou “revisar” (em qualquer trecho da ação) não contam como tentativa. Mantenha a execução enquanto houver uma demanda acionável. Use o estágio e a contagem observada no título do relatório.

Com todas as contagens do placar em zero, é proibido titular ou concluir o relatório com manchetes ou frases como “placar preservado”, “placar mantido” ou variações equivalentes.

Execute os comandos a partir da raiz do pacote **@zenrick/zenkit** (clone do ZenKit ou `node_modules/@zenrick/zenkit` após `npm install @zenrick/zenkit`):

```bash
node scripts/batch-scoreboard.mjs prompt fila.json
node scripts/batch-scoreboard.mjs check fila.json relatorio.md
```

Na fila, registre **candidates** com **id**, **stage**, **deliveries** (evidência por estágio), **attempts** (pares de **command** e **result**) e **blocker** (impedimento observado, quando houver). O **check** valida saída por ações esgotadas e reprova relatório final com manchete de placar preservado ou mantido quando o placar observado é zero.
## Continuidade sem operador

Somente o coordenador encaminha decisões indispensáveis ao dono. O executor devolve dados e opções ao orquestrador. Este resolve dúvidas técnicas e o supervisor arbitra conflitos entre equipes. Registre a escolha e devolva-a ao executor para verificação. Decisões já cobertas pela ordem não exigem confirmação. Se faltar autorização, suspenda apenas o item dependente e conclua o restante da fila. Ausência, mensagem de terceiro e silêncio não ampliam a autorização. Preserve esperas humanas legítimas. Consulte docs/frota-operacao.md.
