# @zenrick/zenkit-bridge

Ponte 3-vias **Kyron ↔ Claude ↔ Cursor** com estado no **NexusCore** e Router token-min.

## Componentes

- **Router** (`classify`) — decide `{answer | plan | execute-claude | execute-cursor | delegate-kyron}` + tier de modelo mínimo (EN/PT, análise/auditoria → `plan`).
- **Cost policy** (`cost-policy.ts`) — teto de $2/1M tokens (inclusivo) para o tier barato, preços models.dev.
- **Bridge** (`open`/`advance`/`close`) — handoff durável via `NexusPort` (leases §22 + eventos).
- **Runners** — `ClaudeRunner` (`claude -p`), `CursorRunner` (`cursor-agent` / `cursor agent`, padrão `composer-2.5`), `OpenCodeGoRunner` (`opencode run`, opcional).
- **Dispatch** (`dispatch_handoff`) — gate + worktree isolado + executor real + diff gate; padrão Cursor `composer-2.5`.
- **TokenMeter** — contabiliza calls/est-tokens por tier (KPI `cheapShare`).
- **MCP server** — expõe as tools sobre stdio.

## Tools MCP

18 tools registradas em `src/server.ts`:

`classify_and_route` · `open_handoff` · `advance_handoff` · `close_handoff` ·
`attach_dispatch_test_result` · `worktree_janitor` · `post_message` · `read_messages` ·
`metrics` · `gate_dispatch` · `avaliar_vigilancia_mandato` · `dispatch_handoff` ·
`dispatch_status` · `gate_diff` · `gate_retry` · `check_tool_args` ·
`update_handoff_state` · `run_script`

Eventos duráveis gravados (fire-and-forget): `ZENKIT_ROUTE` (hash do request,
nunca o texto cru), `ZENKIT_GATE` (decisões/números, nunca plan/diff) e
`BRIDGE_MESSAGE` (texto truncado em 500 chars).

## Uso

```bash
npm run build
node dist/index.js --mcp                 # inicia o servidor MCP (stdio)
./dist/index.js browser                  # binário direto (shebang + bit executável; usage, exit 2)
node dist/index.js --check-cost [omoPath] # relatório JSON do cost cap (exit 1 se violar)
node dist/index.js --report [--days N] [--store] # relatório semanal (default 7 dias)
node dist/index.js "implement the login screen"   # dry-run do Router
```

Sem `--mcp` e com stdin em pipe (host MCP), o stdio é iniciado automaticamente.

### Executor launch (headless OpenCode, Windows)

No Windows, `opencode run` sem TTY e com stdin aberto pode travar em silêncio após o `init`. O bridge expõe um lançamento oficial com stdin fechado e timeout no primeiro evento JSON:

```bash
zenkit-bridge executor launch --prompt-file ./prompt.txt --cwd /path/to/repo \
  [--model opencode-go/deepseek-v4.1-flash] [--timeout-seconds 30] \
  [--data-home <dir>] \
  [--server-url http://127.0.0.1:4096] [--server-password <pw>]
```

`--data-home` é opcional e serve só para isolar credenciais do filho (cria o diretório e define `XDG_DATA_HOME`). Sem essa flag, o filho herda o ambiente e usa o data home padrão do OpenCode (credenciais do `opencode` 1.18.x e versões recentes ficam aí). O utilitário `defaultExecutorDataHome()` no código aponta para um diretório temporário típico se você quiser passar `--data-home` explicitamente.

Com `--server-url` (ou `OPENCODE_SERVER_URL`), o filho recebe `opencode run … --server <url>` e o handshake inclui `serverUrl` além de `sessionID` e `pid`. A senha (`--server-password` / `OPENCODE_SERVER_PASSWORD`) não vai no argv do filho; serve para `executor orient`.

Orientação em meio de turno (mesma sessão, sem matar o processo):

```bash
zenkit-bridge executor orient --session ses_… --text "focus on tests only" \
  [--server-url http://127.0.0.1:4096] [--server-password <pw>]
# alias: executor send
```

POST em `{serverUrl}/api/session/{id}/prompt` com Basic `opencode:<password>` e corpo `{"text":"…"}` — a rota é a declarada no `/openapi.json` do `opencode serve` (não `/session/{id}/message`, que só aceita GET). Sucesso: `{"ok":true,"sessionID":"…","serverUrl":"…","status":…}` em stdout. Falha HTTP: mensagem em stderr e exit ≠ 0.

Fluxo típico: `opencode serve --hostname 127.0.0.1 --port 4096` → `executor launch` com `--server-url` → handshake → `executor orient` enquanto o filho ainda roda.

Lê o prompt só do arquivo (`--prompt-file` obrigatório). O `cwd` do spawn é `--cwd` (não há flag `--dir` no `opencode run`). Na primeira linha JSON parseável em stdout imprime `{"sessionID":"…","pid":N}` (e `serverUrl` quando configurado) em stdout, segue drenando o filho até encerrar. Após o handshake, o exit code do bridge espelha o do filho: 0 se ele terminou bem, ou o código do filho (e `{"error":"executor-failed",…}` em stderr) se falhou ou foi morto. Sem JSON no prazo (só no handshake, padrão 30s) imprime `{"error":"no-json-event",…}` em stderr, mata a árvore de processos e sai com código ≠ 0. Binário: `OPENCODE_BIN` ou `opencode`.

### Retomada de lote pelo daemon

Na máquina que executa o Codex e o daemon do quadro, defina `ZENKIT_CODEX_RESUME_ROOT` com o caminho absoluto do workspace que contém o goal do lote. Use `ZENKIT_CODEX_RESUME_BIN` para indicar o executável se o Codex estiver fora do PATH. Os hooks anunciam o canal `codex-resume` quando há um goal de lote ativo nessa raiz.

O worker do NexusCore usa `SESSION_BATCH_WATCHDOG_ENABLED=true` com presença e quadro habilitados. O daemon aceita um pedido de retomada do sistema para o seu host se o cartão tiver menos de dois minutos e a sessão corresponder ao goal ativo local. A configuração do Codex regula as permissões da sessão retomada.

### Goal: pastas que o `goal` recusa

`goal start`, `update` e `ask` recusam pastas de sistema (Windows, `/etc`, `/dev`, `/usr/bin` e afins) e compartilhamentos administrativos (`C$`, `D$`, `ADMIN$`, em qualquer host). Outros compartilhamentos que terminam em `$` são comuns e não são recusados. Dentro de um repositório Git, o `goal` checa a raiz que será escrita. Fora dele, vale a lista larga (também `/usr`, `/var` e `/private/etc`). Repositórios em `/etc/nixos`, `/dev/shm` e `D:\Windows\app` continuam recusados.

### Instalar no PATH

O `bin` aponta para `dist/index.js`. O build grava shebang `#!/usr/bin/env node` e marca o arquivo executável (`chmod +x`). Sem isso, `zenkit-bridge …` falha com `Permission denied`.

```bash
cd packages/zenkit-bridge
npm run build
npm link          # expoe `zenkit-bridge` no PATH global do npm
# equivalente: ln -s "$PWD/dist/index.js" ~/.local/bin/zenkit-bridge
```

Depois: `zenkit-bridge browser lease …` (ou o caminho absoluto de `dist/index.js`).

#### Smoke pós-instalação

```bash
npm run build && npm run smoke:executor
```

O smoke prova que o entrypoint instalado trata `executor launch` antes do roteador (sem JSON de classificação com campo `action` quando falta argumento obrigatório), que três execuções sentinela leem o marker num `cwd` cujo caminho contém espaços e imprimem `sessionID` e `pid` na primeira linha JSON de stdout, e que a ausência de `--prompt-file` encerra com código ≠ 0.

### Config do cliente (`.cursor/mcp.json` ou `.mcp.json`)

```json
{
  "mcpServers": {
    "zenkit-bridge": {
      "command": "node",
      "args": ["packages/zenkit-bridge/dist/index.js", "--mcp"],
      "env": {
        "ZENKIT_BRIDGE_ENABLED": "true",
        "NEXUS_API_URL": "https://nexus.example.com",
        "NEXUS_API_KEY": "${env:NEXUS_API_KEY}",
        "CURSOR_API_KEY": "${env:CURSOR_API_KEY}",
        "CLAUDE_CODE_BIN": "claude"
      }
    }
  }
}
```

> Com `NEXUS_API_KEY` (ou `NEXUS_API_KEY_FILE` apontando para um arquivo legível)
> setado, o bridge usa o `HttpNexusPort` (handoffs/leases/eventos reais via REST).
> A key do ZenKit (`agent:zenkit`, scopes read/write/events) vive em
> `/path/to/key` no host — leia-a para o env, nunca
> hardcode. Sem a key, o bridge cai no NexusPort in-memory (modo local).

## Browser lease (OpenChamber shared tab)

OpenChamber exposes one shared in-app browser to every agent session on the same
server. The bridge enforces **mutual exclusion** with a NexusCore work claim on
scope `entity_slug` / `openchamber/browser` so parallel sessions cannot click or
snapshot each other's page.

```bash
node dist/index.js browser lease   --client opencode|claude --session <id> [--intent <text>] [--ttl <minutes>] [--json]
node dist/index.js browser release --client opencode|claude --session <id> [--json]
```

Exit codes:

| Code | Meaning |
| --- | --- |
| `0` | Lease granted (or release completed) |
| `1` | Transport / NexusCore unreachable — **fail-open** (treat as granted so agents keep working) |
| `2` | Usage error |
| `3` | Denied (`held` / `conflict` / `lost-tie`) |

The generated OpenCode plugin (`zenkit-bridge board install --client opencode`)
calls `browser lease` from `tool.execute.before` for `openchamber_web`, and
releases on `session.idle`. Regenerate the installed plugin after upgrading the
bridge; do not edit `~/.config/opencode/plugins/zenkit-board.js` by hand.

## Avatar Kyron (`host avatar`, DEM-ZNK-FEA-569)

O avatar escreve `status.json` a cada mudança de estado e a cada 60 s. O daemon lê o arquivo no tick de sinal e avisa uma vez, por mensagem no quadro, quando:

- o avatar está fechado (ou o registro não é atualizado há 3 min) por mais de 10 min;
- está sem conexão (desconectado, revogado ou sem pareamento), ou pareado sem sincronizar há mais de 10 min;
- uma versão está pronta para instalar há mais de 24 h.

O caminho vem de `ZENKIT_AVATAR_STATUS_FILE`; sem a variável, no Windows usa `%APPDATA%\Kyron Avatar\status.json`. Em outros sistemas, sem variável, não há checagem. Um intervalo de mais de 3 min entre ticks (computador suspenso ou serviço parado) não gera aviso nos 5 min seguintes. Se o arquivo não existe ou é inválido, nada é avisado.

```bash
zenkit-bridge host avatar           # Avatar: aberto, conectado, versão 0.4.2
zenkit-bridge host avatar --json    # {"state":"fechado",...}
```

O comando sempre sai com código 0. O `doctor` mostra o mesmo estado como aviso, sem reprovar.

## Probe unificado (`host probe`, DEM-ZNK-FEA-530)

Mede e protege a máquina Windows com um comando. A configuração fica em `~/.config/zenkit/probe.json`
(sobrescreva o caminho com `ZENKIT_PROBE_CONFIG`). Só as chaves definidas ficam no arquivo; o resto é o padrão.

```bash
zenkit-bridge host probe config                       # valores efetivos e origem
zenkit-bridge host probe config set thresholds.commitPct 84
zenkit-bridge host probe config reset actions.holdDispatch.mode
zenkit-bridge host probe --dry-run                    # mostra o plano no stderr, nada é alterado
```

| Chave | Padrão | Faixa |
| --- | --- | --- |
| `sample.lightSeconds` | 60 | 30 a 600 |
| `sample.fullMinutes` | 15 | 5 a 120 |
| `thresholds.commitPct` | 85 | 60 a 95 |
| `thresholds.commitCriticalPct` | 92 | 70 a 98 |
| `actions.lowerPriority.mode` | `act` | off, warn, act |
| `actions.reapOrphans.mode` / `minAgeMinutes` | `act` / 15 | modo; 10 a 1440 min |
| `actions.holdDispatch.mode` / `maxAgents` | `act` / 3 | modo; 1 a 8 |
| `actions.testWorkers.mode` / `max` | `warn` / 3 | modo; 1 a 8 |
| `disk.minFreePct` | `10` | 5 a 30; disco é baixo abaixo deste percentual livre (ou do GB abaixo) |
| `disk.minFreeGb` | `20` | 5 a 200; GB livres mínimos de C: |
| `disk.largeFileMb` | `500` | 100 a 10240; arquivo acima deste tamanho é listado |
| `disk.search.mode` | `warn` | `off` ou `warn` (sem `act`: disco só informa) |
| `actions.reapMcp.mode` / `graceMinutes` | `warn` / 10 | modo; 5 a 1440 min (só local) |
| `actions.reapPackages.mode` / `idleHours` / `projectIdleDays` / `projectRoots` | `warn` / 6 / 7 / vazio | modo; 3 a 720 h (cópias de agente); 2 a 365 dias (projetos); até 10 pastas absolutas, separadas por `;`. `mode`, `idleHours` e `projectIdleDays` podem vir do painel; `projectRoots` é só local |
| `sessions.mode` | `warn` | `off` ou `warn`: grava os arquivos de sessões do `session-monitor` (só local) |
| `loadAdvisor.mode` / `everyMinutes` | `act` / 60 | modo; 30 a 1440 min (só local) |
| `disk.audit.mode` | `warn` | `off` ou `warn`; guardado, ainda sem efeito (ver Disco) |
| `remote.allow` | `false` | `true` aceita os ajustes definidos no painel do Nexus nesta máquina; com `false` o painel não altera nada (ver Painel) |

- Valor fora da faixa é recusado na escrita e ignorado na leitura, com aviso. Modo inválido (ex.: `of`) vira `warn` só nessa ação, com aviso. Arquivo com JSON inválido ou formato errado usa os padrões com todas as ações em `warn`.
- `thresholds.commitCriticalPct` precisa ser maior que `thresholds.commitPct`: `config set` recusa a combinação; na leitura, os dois voltam ao padrão, com aviso.
- `thresholds.commit*` vence `probe-thresholds*.json` quando os dois definem a chave. As variáveis `ZENKIT_PROBE_THRESHOLDS*` continuam valendo.
- **Painel (DEM-ZNK-FEA-529):** em rodada completa, depois das ações, o Probe busca `GET v1/hosts/:name/probe-config` (4 s, 64 KB no máximo) e aplica a versão só com `remote.allow: true` no `probe.json` local. Ordem por chave: `probe.json` > painel > `probe-thresholds*.json` > padrão. Versão inválida (chave desconhecida, faixa, `disk.*`, `remote.allow` ou par de commit desordenado) é recusada inteira, e vale a última aceita, guardada em `~/.zenkit/probe/remote-config.json` (`ZENKIT_PROBE_REMOTE_CACHE` troca o caminho). Falha de busca não tem repetição nem POST: uma linha em stderr. Relata o estado com `POST .../probe-config/applied`, só quando muda ou a cada 24 h. `host probe config` mostra a origem `painel`. `--dry-run` não busca, não relata e não grava.
- **`lowerPriority`:** baixa de Normal para BelowNormal só executores headless (`claude -p`, `codex exec`, `cursor-agent -p`) e baterias (vitest, jest, pytest), com os filhos, e só sob pressão de commit ou CPU. Sessões interativas e os ancestrais do próprio Probe nunca. Antes de cada mudança, o PID, a hora de criação e a linha de comando da raiz e do alvo são conferidos, e o alvo tem de continuar descendente da raiz; uma listagem serve o lote inteiro.
- **`reapOrphans`:** encerra um processo só se todas as condições valem: linha de comando idêntica a uma assinatura embutida (espaços no fim são ignorados), pai ausente ou reutilizado, idade mínima, nenhum filho vivo além de `conhost.exe`, e o mesmo PID e horário de criação relidos logo antes de encerrar. Uma assinatura embutida só; não vem do painel nem do servidor.
- **`holdDispatch`:** é a única decisão sobre entrada de despacho pesado (`windows-admission.ts`). Com `act`, um despacho é segurado quando: commit em `commitCriticalPct` ou acima (nada entra); disco livre abaixo de 5 GB (nada entra); telemetria incompleta (um da fila por vez); commit em `commitPct` ou acima (pressão de memória: as vagas da fila são `maxAgents` menos os executores de fora, com mínimo de uma, e um despacho local sempre pode rodar); ou, sem pressão de memória, `maxAgents` despachos da fila em execução. Pressão de disco (até 12% livre) mantém o teto comum e só muda o texto. Executores headless de fora da fila não contam sem pressão de memória, e nesse caso a máquina nem é listada. Só espera de pressão de memória, commit crítico, disco crítico ou telemetria degradada deixa o despacho em serial (roda sozinho); espera pelo teto comum ou pela vez na fila não. Registro com commit ≥ `commitPct` e mais de 60 s, ou ausente, velho ou corrompido, é conferido com uma leitura ao vivo (modo `memory`, só leitura, 10 s de limite, no máximo a cada 10 s por pedido, fora da fila); se a leitura falhar, vale o último registro. Em `warn` o despacho segue e o aviso diz o que o teria segurado; em `off` não há teto de commit, de disco nem de agentes. Em qualquer modo, disco livre abaixo de 5 GB segura e slug repetido é recusado. Cada pedido retido ou avisado grava uma linha em `actions.jsonl`. Nada em curso é parado.
- **Memória (`pagefile.jsonl`):** cada execução única do Probe no Windows grava uma linha com `ts`, `committedBytes`, `commitLimitBytes`, `ramBytes`, `pagefileAllocMB`, `pagefileUsedMB` e `pagefilePeakMB` (os mesmos campos e unidades de `scripts/pagefile/measure.ps1`), na mesma execução do `cscript` da amostra leve, antes da medição. Não grava em `--dry-run` nem em cada amostra leve do `--watch`. Campo ausente não grava linha e é reportado; falha de gravação não falha a execução. Substitui a tarefa `zenkit-pagefile-measure`.
- **`testWorkers`:** define `VITEST_MAX_WORKERS` do usuário (`reg.exe`) quando está ausente ou acima de `max`. Nunca baixa um valor menor nem sobe um valor. Se a leitura do registro falhar, nada é gravado.
- Falha de listagem de processos, de `taskkill` ou de `reg` é erro reportado, nunca sucesso. Uma listagem sem o próprio processo do Probe é tratada como parcial e não gera ação.
- Cada ação ou aviso grava uma linha JSON em `~/.zenkit/probe/actions.jsonl`: hora, ação, modo, PID, nome do processo, motivo e resultado. Nunca a linha de comando completa nem valor de variável de ambiente.
- Só Windows para ações de processo; em outros sistemas o plano é vazio.

### Ordem de uma execução e registros (Windows, DEM-ZNK-BUG-594)

- Execução única: amostra leve (commit e CPU) → plano e ações → medição completa → envio. A amostra ou a medição que falham são reportadas em stderr e não param o restante.
- `--dry-run` segue a mesma ordem, não envia e não grava em `runs.jsonl`. O modo `--watch` continua igual: medição completa a cada `sample.fullMinutes`, amostra leve entre elas.
- `~/.zenkit/probe/runs.jsonl`: uma linha por execução única, com `started`, `finished`, `exit_code`, `sample`, `upload`, `actions` (contagem por ação e resultado) e `errors`. Erros são só a primeira linha, máximo 200 caracteres.
- Envio: a medição atual é enviada primeiro. Erro de rede, timeout ou 5xx recebe uma única repetição na mesma execução, após 6 s. 429 na primeira tentativa e outro 4xx são falha, sem repetição. 429 na repetição conta como enviada (a primeira tentativa foi aceita; `upload: "sent_429_on_retry"` no registro). Não há fila: o `host-probe-pending.json` de versões anteriores não é lido nem apagado.
- Rotação: `actions.jsonl` e `runs.jsonl` passam para `<nome>.1` ao ultrapassar 5 MB, substituindo o `.1` anterior.
- `runs.jsonl` ganha `disk` (`count`, `total_bytes`, `partial`) quando a busca de disco rodou. Nunca caminho.

### Disco: arquivos grandes em pastas temporárias (etapa 2b, DEM-ZNK-FEA-531)

- Depois da medição e do envio, no Windows, o Probe lê o espaço livre de C: (`statfs`). Abaixo de `disk.minFreePct` **ou** de `disk.minFreeGb`, lista os arquivos acima de `disk.largeFileMb` em `%TEMP%`, `%LOCALAPPDATA%\Temp` e `%LOCALAPPDATA%\CrashDumps`. Raízes que dão no mesmo caminho real contam uma vez; raiz inexistente é ignorada.
- A listagem é do robocopy em modo só listar (`/L /S /XJ`, só metadados). A saída vai para um arquivo UTF-16 temporário do próprio Probe (`/UNILOG`), apagado ao fim. `/UNICODE` num pipe não serve: sai texto de uma byte e os acentos se perdem. Nenhum destino é criado; se o robocopy criar um, a busca é descartada com erro.
- Código de saída do robocopy 8 ou mais (alguma pasta não pôde ser lida): resultado parcial, com o que foi lido. Limite de 20 s no total: ao estourar, só o processo do robocopy é encerrado, fica o que foi lido e `partial: true`. Uma linha cortada no fim é descartada.
- `count` é o total de arquivos acima do limite; `files` lista no máximo os 20 maiores.
- Só informa: nunca apaga, move ou trunca. Não existe opção para isso.
- Frequência: no máximo uma busca a cada 6 h enquanto o disco continuar baixo, salvo se o espaço livre caiu 2 GB ou mais desde a última busca. Estado em `~/.zenkit/probe/disk-search.json`.
- Resultado: `~/.zenkit/probe/large-files.json` (escrita atômica), e uma linha por arquivo em stderr, em português. `--dry-run` imprime o que acharia e não grava arquivo nem estado.
- Caminhos ficam nesta máquina: nunca entram na medição enviada ao NexusCore (há teste que comprova).
- Falha ou lentidão da busca não muda o código de saída.

### Auditoria semanal (etapa 2b, parte B)

- Quando o último `snapshot-*.json` em `~/.zenkit/disk-audit/reports` tem 7 dias ou mais, o Probe inicia o script oculto, sem esperar. A partida passa pelo runner `dist/host/disk-audit-runner.js`, que roda com `node`, espera o `pwsh` (sem shell e sem `-WindowStyle`) e grava o resultado em `~/.zenkit/disk-audit/last-result.json`. Limite de 30 min: só o `pwsh` do runner é encerrado. Falha, tempo esgotado ou `pwsh` ausente são reportados uma vez, na execução seguinte do Probe. (`conhost --headless` e `pwsh` iniciados soltos não rodaram o script nesta máquina.) A hora da tentativa é gravada antes de iniciar (`~/.zenkit/disk-audit/state.json`); a próxima tentativa só depois de 24 h. Sucesso é um snapshot novo. Endereço do NexusCore: o Probe lê `apiUrl` de `board.json` (ou `NEXUS_API_URL`) e passa ao filho só o endereço, como `NEXUS_URL` no ambiente do processo (nunca em argumento ou log); um `NEXUS_URL` já definido vence. Sem endereço, a auditoria roda mesmo assim, o evento fica pendente em `~/.zenkit/pendente-nexus.md` e o Probe avisa em uma linha. Saída 2 do script (evento não enviado) aparece no relatório da execução seguinte como "não enviado ao NexusCore", distinta de falha; antes era "terminou com código 2".
- Adia com commit em `thresholds.commitCriticalPct` (92%) ou acima, e quando o commit não foi lido (commit de 87% ainda inicia), em `--dry-run`, com `disk.audit.mode` em `off`, fora do Windows, ou sem o script na compilação.
- O script é o de hoje: mesmos eventos (`PC_DISK_AUDIT`, `DISK_PRESSURE`). O Probe não lê nem repassa a chave. O script só apaga a própria pasta vazia temporária.
- Na instalação, copie à mão o `snapshot-*.json` mais recente de `%USERPROFILE%\zenkit-disk-audit\reports` para `~/.zenkit/disk-audit/reports`, para o crescimento manter o histórico.
- A tarefa `zenkit-disk-audit` continua até a primeira execução confirmada pelo Probe (um snapshot novo). Só então remova com `scripts/disk-audit/uninstall-task.ps1`.

### Alerta de memória (DEM-ZNK-PER-80)

`actions.memoryAlert.mode` (`off` ou `warn`, padrão `warn`) informa, nunca encerra programa. Lê o evento 2004 do Resource-Exhaustion-Detector e o commit privado de cada processo da listagem que a rodada já fez. Alerta quando um processo com pelo menos `minGb` (padrão 4) cresce `growthGb` (padrão 1) em duas rodadas seguidas, ou quando o commit está no nível de `thresholds.commitPct`. Estado em `~/.zenkit/probe/memory-alert.json`; alertas em stdout e `actions.jsonl`. Só no Windows; local (não sobe ao painel).

**Navegadores de teste esquecidos (DEM-ZNK-BUG-633, parte A):** no mesmo modo `warn`, usa a listagem da rodada e avisa quando três ou mais navegadores headless de teste (perfil temporário de Playwright ou Puppeteer) com 20 min ou mais continuam abertos sob um processo pai vivo. Alerta uma vez por grupo, por `pid` e hora de criação do pai, enquanto o grupo existir; o painel recebe uma linha por rodada, sem idade nem GB. Com o commit no nível de `thresholds.commitPct`, escreve no máximo a cada 15 min os 5 maiores grupos de processos (sessão do Claude ou nome da imagem). Nunca encerra nada. Só nomes, pasta do script (duas últimas) e GB. Estado em `~/.zenkit/probe/test-browsers.json`; log em `actions.jsonl`, com `memoryAlert`.
- **Rotinas (DEM-ZNK-FEA-571):** vigia tarefas agendadas pelo log que elas deixam. Só leitura: nunca roda, corrige ou apaga nada. Configuração local na seção `routines` do `probe.json` (o painel não altera). Cada rotina tem `id`, `label`, `maxAgeHours` e um log, que é `log.file` (um arquivo que cada execução acrescenta) ou `log.dir` com `prefix` e `suffix` (um arquivo por execução; vale o mais recente por data de modificação, sem subpastas). Os textos são comparados como trecho exato, sem expressão regular e sem shell. Só os últimos 64 KiB de cada log são lidos.
  - **Arquivo por execução:** qualquer `failText` no fim do arquivo é falha, mesmo com `okText` também presente.
  - **Arquivo acrescentado:** vale a última linha que contém `okText` ou um `failText`. Na mesma linha, `okText` vence. Por isso `"failText": ["fim, codigo "]` pega qualquer código de saída que não seja o do `okText` (`fim, codigo 0`). `okText` é trecho exato: `fim, codigo 0` também casaria com um código que começasse por `0` seguido de outros dígitos; o script de exemplo nunca grava isso.
  - **Estados:** `ok`; `falhou` (marca de falha, ou último resultado do agendador diferente de 0, 267009 e 267011); `parada` (registro mais velho que `maxAgeHours`); `sem registro` (pasta ou arquivo ausente ou ilegível); `incompleta` (com `okText`, sem a marca; só alerta 6 h depois da última gravação, enquanto isso fica pendente).
  - **Agendador:** `task` é opcional. Consulta única por PowerShell, com timeout de 10 s e os nomes por variável de ambiente. Falha da consulta não entra no painel nem no alerta: aparece no stderr e em `host probe routines`. A rotina que está ruim só pelo agendador mantém o estado e a linha anteriores enquanto a consulta falha, e não volta ao ok por falta de resposta. Fora do Windows não consulta.
  - **Painel:** uma linha por rotina que não está `ok`, em toda rodada, na ordem da configuração; as linhas de rotina vêm antes das de memória (o servidor mostra só as primeiras). O texto não traz relógio: enquanto o estado for o mesmo, a linha é idêntica, e o servidor deduplica pelo conteúdo. Rotina pendente mantém a última linha ruim. A linha de volta ao `ok` sai uma vez, na rodada da recuperação.
  - **Alertas (stdout e `actions.jsonl`, tipo `routineAlert`):** um ao sair do `ok`, outro se o estado ruim mudar, um ao voltar ao `ok`, e um repetido a cada `repeatAfterHours` (padrão 24) enquanto o mesmo estado durar. O texto traz o nome, a hora e o `failText` que bateu; nunca trecho do log. Uma rotina que falha ao ser verificada não para as outras.
  - **`host probe routines`:** mostra o estado de cada rotina. Não grava estado, não alerta e não grava no `actions.jsonl`.
  - Exemplo (troque os caminhos de usuário e o nome da tarefa):

```json
{
  "routines": {
    "repeatAfterHours": 24,
    "watch": [
      {
        "id": "backup-rclone",
        "label": "Backup do PC",
        "maxAgeHours": 26,
        "log": { "dir": "C:\\Users\\<usuario>\\.backup-rclone\\logs", "prefix": "backup-", "suffix": ".log" },
        "failText": ["CRITICAL:"],
        "task": "<nome da tarefa agendada do backup>"
      },
      {
        "id": "worktree-reaper",
        "label": "Limpeza de worktrees",
        "maxAgeHours": 26,
        "log": { "file": "C:\\Users\\<usuario>\\AppData\\Local\\zenkit\\worktree-reaper\\run.log" },
        "okText": "fim, codigo 0",
        "failText": ["fim, codigo "]
      }
    ]
  }
}
```

  O backup de exemplo não tem `okText` porque os registros reais dele até hoje só trazem a falha; `okText` entra quando o script gravar uma linha de sucesso. O `run.log` do reaper recebe `run-windows: <data> fim, codigo N` a cada execução (com ` (incompleta)` no código 70). Com `okText` e `failText` como acima, `codigo 0` é ok e qualquer outro código é falha.

As linhas de alerta sobem no painel: entram na lista `alerts` do snapshot, antes das demais e dentro do mesmo limite, e colocam o status em `atencao`. Um processo que continua acima de `minGb` segue na lista nas rodadas seguintes; o log grava uma vez por processo. Só o nome do programa e os GB entram na linha. Dry-run não sobe nada.

### Vagas de teste compartilhadas (DEM-ZNK-PER-80)

`zenkit-bridge host slots run [--want N] [--max-wait-min M] -- <comando>` espera ao menos uma vaga livre do pool da máquina (`testSlots.total`, padrão 6), e roda o comando com `VITEST_MAX_WORKERS` e `ZENKIT_TEST_SLOTS` iguais ao número de vagas concedido. `zenkit-bridge host slots status [--json]` mostra o pool. Vaga de dono morto é recuperada no ciclo seguinte; o dono renova a data do arquivo a cada 5 s, e vaga com data parada por 120 s só é recuperada depois de duas leituras com pelo menos 10 s de intervalo, sem comandos do sistema. Espera máxima padrão 20 min; depois roda com 1 worker e avisa. `host slots` é um pool à parte (`testSlots`, por máquina): não conta nas vagas de `heavy run` nem do `run-heavy`, que usam o pool de dois slots de `zenkit-bridge heavy`.

Em argumentos do comando, `{slots}` vira o número de vagas concedido (o mesmo de `VITEST_MAX_WORKERS`; um valor menor já definido vence). Para jest: `-- jest --maxWorkers={slots}`. `zenkit-bridge host slots install-launcher` grava `~/.zenkit/bin/test-slots.json` com o caminho desta build, para outros repositórios. Para usar em outro repositório, copie `scripts/test-slots/with-test-slots.mjs` e rode `node with-test-slots.mjs --want 3 -- <comando>`. Sem o lanceador (servidor, Docker, `ZENKIT_TEST_SLOTS_OFF=1`) o comando roda direto, sem `{slots}`. Número de workers passado pelo próprio comando (`--maxWorkers=2`) vira o teto `min(N, 2)`, e só o número concedido chega ao comando.

### Pacotes parados: node_modules ociosos (DEM-ZNK-FEA-549)

O Probe remove o `node_modules` de cópias de trabalho ociosas (`~/.cache/zenkit/worktrees`) e de pastas de projeto listadas em `actions.reapPackages.projectRoots`. A regra é a do script de referência `nm-clean.ps1`, com as mesmas proteções: só cópias git; nunca segue link ou junção; mantém a pasta se estiver em uso (processo, tarefa, serviço ou config de agente), sem lockfile, ligada por link de outra cópia, com arquivo rastreado pelo git, ou ilegível. A remoção renomeia para `node_modules.zk-removing` antes de apagar; um arquivo em uso faz a renomeação falhar e a pasta fica inteira. Sobra de execução interrompida é terminada na execução seguinte, só se o git não a rastreia (até lá, `git status` a mostra).

Execução em processo filho (`dist/host/reap-packages-runner.js`, com `node`), no máximo uma vez a cada 180 min, com trava (`~/.zenkit/probe/reap-packages.lock`) e limite de 20 min entre pastas. O Probe só decide e inicia; a execução seguinte imprime uma linha com o resultado. `warn` (padrão) informa o que sairia e não apaga nada; `off` desliga; `act` remove. Execução a seco não inicia. Detalhes, o motivo de cada pasta mantida e o que não foi verificado: `docs/spec-probe-unificado.md`, seção 2e.

### Agendamento no Windows

```powershell
scripts\host-probe\install-task.ps1 -BuildDir C:\caminho\para\packages\zenkit-bridge -WhatIf   # mostra o que faria
scripts\host-probe\install-task.ps1 -BuildDir C:\caminho\para\packages\zenkit-bridge           # registra
scripts\host-probe\uninstall-task.ps1                                                          # remove
```

- `-BuildDir` precisa conter `dist/index.js`. Sem administrador.
- A tarefa `zenkit-host-probe` roda `conhost.exe --headless cmd.exe /d /c ~/.zenkit/probe/run-probe.cmd` a cada 15 min, no máximo 5 min por execução, sem sobreposição (`IgnoreNew`), com prioridade 5, também na bateria.
- O launcher começa cada execução com `>` (`echo start ...`), então `~/.zenkit/probe/last-run.log` guarda só a última execução e o código de saída; o histórico está em `runs.jsonl`.
- Ao substituir uma tarefa existente, o XML anterior é exportado para `~/.zenkit/probe/task-backup-<data-hora>.xml`.

## Skills: check e audit, somente leitura (DEM-ZNK-SEC-219)

Duas verificações para skills de agente, feitas por leitura apenas. Nada é executado, baixado ou gravado. A saída não mostra conteúdo de arquivo: só caminho, código da regra e um motivo curto.

- `zenkit-bridge skills check <pasta> --source <https://github.com/dono/repo|dono/repo> --commit <sha de 40 caracteres>`: veredito para **uma** skill candidata, antes da instalação. Aceita só se a fonte está na lista aprovada, o commit é sha completo, igual ao fixado quando a lista fixa um commit, não há achado bloqueante e a leitura foi completa. Saída 0 aceita, 1 recusada (todos os motivos são impressos), 2 erro de uso. Um candidato que é link ou não tem `SKILL.md` na raiz é recusado.
- `zenkit-bridge skills audit [pasta...] [--json]`: relatório das skills instaladas, com contagem por raiz. Sem pastas, lê as pastas `skills` de `~/.agents/skills`, `~/.claude/skills`, `~/.cursor/skills`, `~/.codex/skills`, `~/.config/opencode/skills`, `~/.config/opencode/skill`, `~/.gemini/skills`, `~/.gemini/antigravity/skills`, as pastas `skills` dentro de `~/.claude/plugins` e `~/.cursor/plugins`, e as mesmas pastas no repositório atual. Raiz ausente é normal. Saída 1 só com achado bloqueante ou leitura incompleta, e o relatório diz qual raiz não foi lida por completo. Uma pasta de plugin que não pode ser listada também torna a leitura incompleta.

**Links.** Agentes seguem links ao carregar uma skill, então a auditoria também segue. Um link para pasta vira uma raiz extra, rotulada com o caminho do link e o destino; um link para arquivo fora da raiz é lido como arquivo, com o mesmo limite de tamanho. Cada caminho real é lido uma vez, e laços terminam. Destino que não pode ser lido, ou que um limite interrompe, deixa a leitura incompleta (saída 1). Link quebrado fica como aviso. No `check`, link continua recusado.

**Origem não é provada.** `check` confia em `--source` e `--commit`, como digitados: não prova que a pasta veio de lá. Quando aceita, imprime a linha "Origem e commit são os informados; o comando não confere no GitHub.". O procedimento seguro é este: clonar o repositório aprovado em uma pasta nova, fazer checkout do commit aprovado, e rodar `check` sobre a pasta da skill dentro desse clone (não sobre o clone inteiro, que tem `.git`). O `check` nunca roda git na pasta candidata, porque a configuração de um `.git` pode executar código.

**Lista aprovada.** Arquivo `skills-approved.json` na mesma pasta do `probe.json` (`~/.config/zenkit/`, ou a pasta de `ZENKIT_PROBE_CONFIG`):

```json
{"version":1,"sources":[{"source":"https://github.com/dono/repo","commit":"<sha de 40 caracteres>"},{"source":"outro/repo"}]}
```

Arquivo ausente ou inválido aprova nada, com a mensagem do motivo. Chave desconhecida é erro, para que um erro de digitação (`commmit`) não derrube um fixo em silêncio. Fonte aceita só como `https://github.com/dono/repo` (com ou sem `.git`) ou `dono/repo`. Qualquer outra coisa é fonte não aprovada: http, outro host, `github.com.evil.com`, `usuario@host`, porta, consulta ou `surge.sh`.

**Achados bloqueantes:** hash de arquivo conhecido; pacote auxiliar da campanha dentro de `node_modules`; marcador `PRESET_GRAMMAR`; `runInThisContext` junto de descompressão ou base64 no mesmo arquivo; indicadores de C2 e de payload (domínios, cabeçalho, nome de arquivo, endereço de contrato); `SKILL.md` com `Action-Required:` no início de linha; linha do `SKILL.md` que começa com `!` e roda node sobre uma pasta de skills. Só no `check`: `node_modules` embutido e script de instalação (`preinstall`, `install`, `postinstall`, `prepare`) em `package.json`.

**Avisos (não bloqueiam):** hosts de túnel ou site estático citados em texto (surge.sh, trycloudflare.com, lhr.life, loca.lt, pinggy); `node_modules` em skill instalada; chamada de script com node no `SKILL.md`. Um guia de cloudflared ou um arquivo chamado `doctor.mjs` não são achados.

**Limites.** Arquivo acima de 3 MB não é lido, e isso torna a leitura incompleta (o `check` recusa). Tempo máximo de 30 s no `check` e de 60 s na `audit`. Links simbólicos e junções que saem da raiz não são seguidos, e laços não são revisitados. Os indicadores e a data da fonte (campanha LeaderboardCoup, JFrog, 2026-12-21) ficam em `src/skills/indicators.ts`: atualizar é mudança de dado.

## Vistoria antes de instalar pacotes (DEM-ZNK-SEC-123)

Vale só nos despachos de escrita do Claude e do Cursor, em que ninguém está olhando para responder. Antes de um comando de npm, pnpm, yarn, npx, pip ou uv rodar, um gancho confere o pedido no registro público e na base de falhas OSV.

**Negado:** pacote que não existe; nome parecido demais com um conhecido; pacote criado há menos de 30 dias; versão pedida com menos de 7 dias (a mensagem sugere a anterior); dependência do npm com falha conhecida; pedido que não deu para ler ou conferir a tempo. Sem rede, a instalação é negada, não liberada.

**Só registrado:** dependência indireta recente de um pacote antigo.

**Não cobre:** dependências indiretas do pip e despachos pelo OpenCode.

- `ZENKIT_INSTALL_GUARD=warn` avisa em vez de negar; `off` desliga e diz isso na saída de erro; vazio ou `strict` é o normal.
- Exceções do dono em `~/.zenkit/install-allow.json`. Um arquivo inválido não libera nada:

```json
[{"name":"meu-pacote","ecosystem":"npm","version":"1.2.3"},{"name":"outro","ecosystem":"PyPI","version":"*"}]
```

- Cada decisão vira uma linha em `~/.zenkit/install-guard.jsonl`. Escopos que o `.npmrc` manda para outro registro nunca são enviados para consulta, e as linhas de credencial do `.npmrc` não são lidas.

## Guardas de comando (hooks de shell)

| Guarda | O que nega | Desligar (no ambiente do hook) |
| --- | --- | --- |
| Egress (ADR-0047) | envio a destino que o pedido do usuário não citou | `ZENKIT_EGRESS_MODE=off` |
| Delete (DEM-CLA-FEA-157) | remoção recursiva fora das raízes permitidas, ou por link | `ZENKIT_DELETE_GUARD_MODE=off` |
| Instalação (DEM-ZNK-SEC-123) | pacote fora da vistoria | `ZENKIT_INSTALL_GUARD=off` |
| Kill (DEM-NEX-SEC-244) | encerrar programas pelo nome (`node`, `python`, `chrome`...), que pararia os de outras sessões | `ZENKIT_KILL_GUARD=off` |

A guarda de kill nega antes de rodar e vale para Claude Code, Codex, OpenCode e Cursor. Para parar um processo seu, guarde o PID que você abriu, ou ache-o pela porta (`netstat -ano | grep ":4556 "`) e encerre só esse PID. Um erro dentro da guarda deixa o comando passar e vai para o stderr. O que ela não vê: nome montado em variável, arquivo de script e alias.

## Executar script remoto (`remote-run`)

Comando ssh inline digitado no PowerShell quebra com frequência: `$(...)` roda do
lado errado, aspas aninhadas somem, `sed` executa na máquina local. O padrão que
funciona é sempre o mesmo, e `remote-run` faz só isso:

```bash
zenkit-bridge remote-run user@host.example.com ./deploy-check.sh arg1 "arg com espaço"
```

1. copia o script para `/tmp/zk-remote-run-<timestamp>-<aleatório>.sh` no host (`scp`);
2. executa com `sh`, repassando stdout e stderr crus. Os argumentos não passam pela linha
   de comando do ssh (o ssh do Git for Windows consome aspas simples): com argumentos, o
   arquivo copiado ganha uma primeira linha `set -- '...'`, então as mensagens de erro do
   script aparecem com o número da linha deslocado em 1;
3. apaga o script, mesmo quando a execução falha (falha no `rm` só gera aviso);
4. sai com o código de saída do script (ou do `scp`, se a cópia falhar; nada roda nesse caso).

Recusa comando inline: se o segundo argumento não é um arquivo existente e tem aspas,
`$`, crase, parênteses, `;`, `|`, `&` ou espaço, sai com código 2 e pede um `.sh`.
Nenhum shell local entra no caminho (`spawn` com `shell: false`). Usa `BatchMode=yes`:
sem chave carregada, falha em vez de pedir senha.

## Relatório semanal (`--report`)

```bash
node dist/index.js --report [--days N] [--store]   # default: 7 dias
```

Puxa `ZENKIT_ROUTE` / `AGENT_WORK_START` / `AGENT_WORK_END` / `ZENKIT_GATE` das
últimas N dias via `GET /v1/events` (limit 1000) e imprime o JSON agregado:
rotas por ação/tier/gate, `jevAvgConfidence`, `cheapShare`, `capViolations`
(rotas cujo `cheap_model` veio nulo), handoffs abertos/concluídos/falhos e
`gates`: `byGate` (decisões por gate), `jevUnavailable` e `calibration`
(`dispatchedDone`, `dispatchedFailed`, `lightReviewFailed` — junção
`ZENKIT_GATE.slug` × `AGENT_WORK_END.slug/outcome`, contando só gates com slug).
Sem credenciais HTTP, imprime `{"error":"no NexusCore credentials"}` e sai com
código 2. Com `--store`, grava também o evento `ZENKIT_WEEKLY_REPORT`
(`subject: "zenkit"`).

Crontab semanal (segunda 09h, UTC do host):

```cron
0 9 * * 1  NEXUS_API_KEY_FILE=/caminho/para/a.key node /caminho/para/dist/index.js --report --store
```

### Tavola tick

Cron every minute on the host that runs the local OpenCode server. Turns Tavola Redonda convocation cards into one fresh coordinator session per meeting (no duplicates; local markers under `~/.cache/zenkit/tavola/started/`).

```cron
* * * * * NEXUS_API_KEY_FILE=/path/to/key NEXUS_API_URL=https://nexus.example.com node /path/to/zenkit/packages/zenkit-bridge/dist/index.js tavola tick >> ~/.cache/zenkit/tavola/tick.log 2>&1
```

Kill switch: `touch ~/.config/zenkit/tavola/paused`

Fail-closed authorization (DEM-NEX-SEC-84): a convocation opens a meeting only with both lines below.
Without either one (or with `Custo máximo: sem teto`), the tick records `TAVOLA_SKIPPED`
(`reason: sem_autorizacao`), replies with a refusal card and calls no seat.

```text
Custo máximo: US$ 2
Providers autorizados: anthropic, cursor
```

Optional dossier lines (DEM-ZNK-BUG-398) answer the meeting checklist. Each value is a text (capped at 1000
characters; repeated lines join with `; `) or `não se aplica`, which marks the item not applicable instead of missing:

```text
Objetivo: decidir a stack do produto
Restrições: equipe de dois devs
Critérios de decisão: custo e velocidade
Alternativas: Next.js; Remix
Riscos: lock-in
Prazo: não se aplica
```

They never change providers, cost, model or participants.

A seat's provider is the prefix of its model (`opencode-go/kimi-k2` → `opencode-go`), else its
family. Phase 0 seats only authorized providers, and declared `Famílias:` that cannot fill the
requested seats stop the meeting in phase 0 instead of widening to the whole roster. The default
roster has no `opencode-go` seats.

`--check-cost` (mesmo binário) imprime o relatório do teto de $2/1M para os modelos
de worker do `~/.omo/omo.jsonc` + o cheap model do bridge — exit 1 se houver violação.

## Cost cap (tier barato)

- `ZENKIT_MAX_CHEAP_COST` (padrão `2`) — teto USD por 1M tokens, inclusivo.
- `ZENKIT_EXECUTOR` (padrão `cursor`) — `cursor` \| `claude` \| `opencode-go` \| `hermes` no `dispatch_handoff`.
- `ZENKIT_HERMES_BIN` — caminho do `hermes`/`hermes.exe` quando não está no PATH (também tenta `%LOCALAPPDATA%\hermes\bin\hermes.exe` e `venv\Scripts\hermes.exe` no Windows).
- `ZENKIT_HERMES_MODEL` ou `HERMES_INFERENCE_MODEL` — ref de modelo para o Hermes nesta invocação (padrão do bridge: `deepseek-v4.1-flash`; deve constar na allowlist do executor).
- `ZENKIT_WORKTREE_ROOT` (padrão `~/.cache/zenkit/worktrees`) — worktrees isolados no modo write.
- `ZENKIT_DISPATCH_TIMEOUT_SECONDS` (padrão `1800`) — timeout do spawn do executor.
- `ZENKIT_DISPATCH_LOAD_PROFILE` (padrão `full`) — quanto o executor carrega: `full`, `intermediate`, `minimal` ou `auto`. Os modos menores deixam de fora servidores MCP, lista de skills e regras do usuário; as travas continuam. `auto` lê a medição em `evals/dispatch/capability.json` (ou o arquivo de `ZENKIT_CAPABILITY_FILE`) e volta para `full` sem medição válida para o executor e o modelo. O modo aplicado sai no evento `ZENKIT_DISPATCH`.
- `ZENKIT_CHEAP_MODEL` — usado apenas na política de custos/telemetria; não altera o modelo fixo do executor OpenCode Go.
- `ZENKIT_MODELS_JSON` (padrão `~/.cache/opencode/models.json`) — fonte de preços (shape models.dev).
- Executor padrão de leitura/escrita em massa: **Cursor `composer-2.5`** (`dispatch_handoff`).
- OpenCode Go é provider opcional (`ZENKIT_EXECUTOR=opencode-go`); Claude haiku (~$6/1M) **não** é barato no teto per-token.
- Preços são lidos uma vez por processo (`getPrices`) e re-lidos quando o cache passa de 10 minutos.

## Jev gate (System One)

Rota pedidos **ambíguos** (quando o heurístico cai no branch `default`) com uma chamada
barata ao Jev System One (`POST /v1/systemone`). O gate **nunca roda quando o heurístico
já decidiu** — zero gasto fora do caso ambíguo.

- `JEV_API_KEY` — key direta; alternativa: `JEV_API_KEY_FILE` apontando para um arquivo (lido e trimmed).
- `JEV_API_URL` (padrão `https://api.typesafe.ai`) — base da API.
- `ZENKIT_JEV_GATE=0` — desliga o gate mesmo com key presente.
- Sem key ou com falha/timeout (2.5s), o resultado heurístico vale (`gate: "jev-unavailable"`); nunca lança.
- `answer` com confiança < 0.6 sobe para `plan` (nunca responde barato na dúvida).
- O resultado da rota carrega `gate` (`heuristic | jev | jev-unavailable`) e `jev_confidence` no `ZENKIT_ROUTE`.

## Jev decision gates (System One)

Três gates de decisão para o ciclo plan → diff → retry. **Jev só responde** —
toda a política vive no código (`gate-policy.ts`), e o estado enviado passa
sempre por `redactForJev` (trunca em 6000 chars e troca segredos por
`[REDACTED]`: linhas `api_key`/`secret`/`token`/`password`/`bearer`/`authorization`,
tokens `sk-`/`nxk_`/`apikey_`/`ghp_`, blocos PEM, runs hex/base64 ≥ 40 chars).

| Tool | Input | Decisões |
| --- | --- | --- |
| `gate_dispatch` | `plan` (+`slug`) | `stop` (executor=stop conf≥0.5 ou risk≥2.5) · `needs_plan` (plan_ready<0.5 ou executor=flagship_only) · `human` (risk≥2.0) · `dispatch` (plano pode ir ao executor) |
| `dispatch_handoff` | `plan`, `repo` (+`mode`, `executor`, `wait`, …) | Por padrão retorna logo com `status: running` e `jobId` (= slug); use `dispatch_status` com `waitSeconds` (≤50) até terminar. `wait:true` bloqueia até o fim (clientes sem timeout curto). Sem `mode`, o classificador de ambiguidade (DEM-ZEN-FEA-161) escolhe `draft` vs `write` e grava `draft_decision` no `ZENKIT_DISPATCH`; `ZENKIT_DISPATCH_AMBIGUITY=off` volta ao padrão antigo (`write`). Write: worktree isolado + diff + `gate_diff`. Read: inspeção direta no repo. Draft: rascunho em worktree isolado na mesma base default do `write` (omitir `baseRef` usa `origin`; debug local: `ZENKIT_DRAFT_IN_REPO=1`). Direct: pasta sem git, escrita in-place (sem diff/branch; revisar arquivos). Evento `ZENKIT_DISPATCH` (sem plan/diff texto) |
| `dispatch_status` | `jobId`, `waitSeconds?` (0–50) | Poll do job; com `waitSeconds` bloqueia até concluir ou estourar o tempo; traz diff, `diffGate` e `next` quando `ran`/`failed` |
| `gate_diff` | `plan`, `diff` (+`slug`) | `human` (sensitive≥0.5 ou risk≥2.0) · `deep_review` (matches_plan<0.6 ou risk≥1.0) · `light_review` |
| `gate_retry` | `context` (erro/log), `attempts` (+`slug`) | `escalate` (attempts≥3 ou needs_flagship≥0.6) · `retry` (transient≥0.5) · senão `escalate` |

Cada chamada grava um evento `ZENKIT_GATE` fire-and-forget com
`{subject:"zenkit", gate, slug, decision, jev, answers (números/choices),
input_tokens, state_hash: sha256(state).slice(0,16)}` — **nunca** o texto do
plan/diff/contexto.

**Fail safe:** sem key Jev ou com falha/timeout, os gates **nunca** auto-despacham
barato — `dispatch→human`, `diff→deep_review`, `retry→escalate`.

Calibração: `close_handoff` já grava `AGENT_WORK_END` com `slug`+`outcome`
(portanto um evento `ZENKIT_OUTCOME` separado seria redundante — o relatório
semanal junta `ZENKIT_GATE.slug` com `AGENT_WORK_END`).

### Política de modelos executores (DEM-ZEN-SEC-35)

O bridge fixa Cursor em `composer-2.5`, Claude em `claude-haiku-5-5` com `--effort low`, OpenCode Go em `opencode-go/deepseek-v4.1-flash` e Hermes em `deepseek-v4.1-flash` com `--reasoning low` (headless: `hermes chat -Q --oneshot --query-file -`, prompt por stdin). Codex não está disponível em `dispatch_handoff`; uso externo como executor exige `gpt-6-luna` e esforço `low`. Nenhum substituto automático é autorizado. A disponibilidade dos identificadores deve ser validada nos provedores antes do uso. A Távola tem adaptadores próprios para deliberação.

**Preflight Hermes:** antes do dispatch, o bridge resolve o binário (`ZENKIT_HERMES_BIN`, instalação em `%LOCALAPPDATA%\hermes\bin`, `venv\Scripts`, PATH) e executa `hermes --version`. Sem binário, o handoff falha em `not_found` com mensagem que cita `ZENKIT_HERMES_BIN`.

### Modelo e esforço por papel (DEM-ZEN-FEA-111)

Sem arquivo de config, cada `dispatch_handoff` usa os padrões SEC-35 no papel `desenvolvimento`. Opcionalmente, aponte `ZENKIT_EXECUTOR_CONFIG` para um JSON com `global` e/ou `roles` (`triagem`, `desenvolvimento`, `teste`, `revisao`). Campos vazios (`""`) herdam o nível acima; só combinações da allowlist são aceitas.

```json
{
  "global": { "executor": "cursor", "model": "composer-2.5" },
  "roles": {
    "teste": { "executor": "claude", "model": "claude-haiku-5-5", "effort": "low" },
    "revisao": { "executor": "opencode-go", "model": "opencode-go/deepseek-v4.1-flash" }
  }
}
```

Passe `role` no `dispatch_handoff` para escolher o bloco. O resultado e o evento `ZENKIT_DISPATCH` incluem `role`, `model`, `effort` e `selection_source`.

## Precondições declarativas (`close_handoff`)

Arquivo JSON apontado por `ZENKIT_PRECONDITIONS_FILE`. Sem env, `close_handoff` segue
como antes. Cada regra bloqueia no máximo **uma** recusa motivada por slug; na segunda
tentativa ainda sem os fatos, o handoff fecha com `warnings`.

Requisitos suportados: `diff_reviewed` · `check_after_last_edit` · `evidence_attached` ·
`operator_guidance_answered`. Fatos via `update_handoff_state` (`facts`).

Exemplo:

```json
{
  "rules": [
    {
      "id": "revise-diff-on-done",
      "tool": "close_handoff",
      "code": "REVISE_O_DIFF",
      "when": { "outcome": "done" },
      "requires": ["diff_reviewed"],
      "message": "Revise o diff antes de fechar o handoff."
    }
  ]
}
```

Recusa (primeira vez): `{ "refused": true, "code": "REVISE_O_DIFF", "missing": ["diff_reviewed"], "message": "..." }`.
Registrar revisão: `update_handoff_state` com `facts: { "diffReviewedAt": "<ISO-8601>" }`.
