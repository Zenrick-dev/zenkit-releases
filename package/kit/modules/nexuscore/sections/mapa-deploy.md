### Mapa de ambientes por serviço

Texto completo na Regra 15 do ruleset NexusCore (guias globais quando `ZENKIT_RULESET_SOURCE` estiver definido). Sem o ruleset instalado, use esta tabela mínima:

| Serviço / grupo | Laboratório (`deployed-dev`) | Produção (`deployed-prod`) |
| --- | --- | --- |
| Serviço com laboratório isolado | Lab sob demanda, com o script de lab do serviço; o JSON impresso é a evidência | Host de produção do mapa |
| Serviço sem laboratório isolado | **Ainda sem lab** (DEM-NEX-FEA-257): piso em PR + portão verde | Host de produção do mapa |
| Runtime local na máquina do operador | Não se aplica (use `deployed-local`) | Não se aplica |

Um domínio de “desenvolvimento” servido pelo runtime de produção continua sendo produção. Sem laboratório isolado, entregue o PR com o portão local verde e registre a dependência de homologação.

Para runtime na máquina do operador, registre `deployed-local` a partir de code-complete ou in-review com comando, host e saída. Inclua a higienização na evidência local, conforme ADR-0049.