# Instalar o ZenKit

O kit entra no **seu** projeto. Sem conta nossa, sem servidor nosso. Você já
paga o Cursor, o Claude, o Codex ou o Gemini.

Página: [https://zenrick.dev/zenkit](https://zenrick.dev/zenkit).

Precisa: **Node 18+**. E o kit no disco (clone ou zip que você recebeu).

```bash
# no diretório do SEU projeto
npx /caminho/para/zenkit init
```

Para instalar o kit **na sua home** (Cursor/Claude/Codex/Gemini globais, sem
copiar no git de um repo):

```bash
npx /caminho/para/zenkit install --home
npx /caminho/para/zenkit install --home --bundle kit-lite
npx /caminho/para/zenkit install --home --layer /caminho/para/sua-camada
```

Isso grava `~/.cursor`, `~/.claude`, `~/.codex/AGENTS.md`, `~/.gemini/GEMINI.md`
e `~/.agents/skills`. **Não** cria `~/AGENTS.md`. Antes de mexer num arquivo ou
pasta que já existia, o original vai para `~/.zenkit/home-backups/<carimbo>/`,
no mesmo caminho relativo à home (nada fica ao lado do arquivo gerado). O
comando é idempotente: uma
segunda execução sem mudança no pacote não acumula backups. O registro fica em
`~/.zenkit/home-install.json`.

Para atualizar a home com a versão do pacote que você está rodando agora
(mesmas regras de `ZENKIT_RULESET_SOURCE` do gerador):

```bash
npx /caminho/para/zenkit update
```

Se o ruleset global já estiver instalado e `ZENKIT_RULESET_SOURCE` apontar para
um arquivo ausente, `update` **falha sem apagar** a seção — defina a variável ou
passe `zenkit generate --drop-ruleset` num alvo de projeto.

Para desfazer a instalação na home:

```bash
npx /caminho/para/zenkit uninstall --home --dry-run
npx /caminho/para/zenkit uninstall --home
```

`uninstall --home` usa o registro de `~/.zenkit/home-install.json`, somado ao
diário `~/.zenkit/home-install.journal` quando uma instalação foi interrompida
(cada caminho gravado, se existia antes da **primeira** instalação, o hash do que
o ZenKit escreveu e onde está o original). Para cada caminho:

- conteúdo igual ao gravado: restaura o original a partir de
  `~/.zenkit/home-backups/`, ou apaga o arquivo se não havia nenhum; a cópia é
  removida só depois que o original voltou e o hash confere;
- alterado depois da instalação: **mantém** e lista (o original continua na
  cópia indicada);
- já ausente: restaura o original, se houver;
- pasta que a instalação criou: remove se ficou vazia; pasta que existia e
  sumiu durante a instalação: recria.

Se `~/.claude` (ou outra pasta de ferramenta) é um link ou junção, o link é
registrado uma vez e a instalação passa por ele. Um link de skill que a
instalação substituiu por pasta real é recolocado na desinstalação, apontando
para o mesmo alvo. Se a pasta-link mudou de lugar desde a instalação, nada dentro
dela é tocado e a saída lista os caminhos. Um link encontrado mais fundo, que não
está no registro, continua recusado.

Edições do usuário que o `update` sobrescreveu não são apagadas: ficam em
`~/.zenkit/home-backups/<carimbo>/` e a saída lista cada uma. Depois remove só as
pastas que a instalação criou e que ficaram vazias, e por último o manifesto e o
diário. Tokens, camadas pessoais e o resto de `~/.zenkit` não são tocados. A
saída traz contagens de restaurados, removidos, mantidos e falhas; o código de
saída é não-zero se alguma etapa falhar, e nesse caso o manifesto fica para
tentar de novo. O comando recusa o manifesto inteiro se algum caminho for
absoluto, tiver `..` ou passar por link ou junção (fora das pastas-link
registradas).

Limites: uma instalação feita antes deste registro não tem como provar os
originais. Rode `zenkit update` antes; depois disso os arquivos já existentes
são tratados como originais e a saída avisa. Arquivos que já tinham exatamente o
conteúdo gerado não são tocados e não entram no registro. Backups de versões
anteriores feitos por instalações de projeto (`--into`) continuam como
`*.bak-zenkit-<carimbo>`.

O default do **init no projeto** é o **Kit Lite** (conversa + preço; sem fiscal, sem LGPD, sem clínica).
`install --home` sem `--bundle` emite o kit inteiro.
Outros recortes:

```bash
npx /caminho/para/zenkit init --bundle kit-engenharia
npx /caminho/para/zenkit init --layer archive:<url-do-recorte>#sha256=<hash>   # recorte pago
```

Os recortes de negócio pagos (clínica, loja, prestador, dono) não vêm no pacote público: cada um é uma camada privada `archive`, entregue ao comprador como `--layer archive:<url>#sha256=<hash>`.

## Kits pagos

Depois da compra, a página de retirada mostra um **token** (`zkt_…`). Guarde-o num
arquivo fora do git (por exemplo `~/.zenkit/kit-token.txt`) e **não commite** esse arquivo.

**Bash / macOS / Linux:**

```bash
export ZENKIT_ARCHIVE_TOKEN_FILE=~/.zenkit/kit-token.txt
npx @zenrick/zenkit init --layer kit:<nome-do-kit>
```

**PowerShell:**

```powershell
$env:ZENKIT_ARCHIVE_TOKEN_FILE = "$HOME\.zenkit\kit-token.txt"
npx @zenrick/zenkit init --layer kit:<nome-do-kit>
```

Para buscar de novo a versão mais nova no servidor (ou reinstalar no projeto):

```bash
npx @zenrick/zenkit kit update <nome-do-kit>
npx @zenrick/zenkit kit update <nome-do-kit> --into /caminho/do/projeto
```

Enquanto o acesso estiver ativo, o CLI tenta sempre a versão publicada mais recente.
Sem rede ou com acesso suspenso (pagamento em atraso, cancelamento), ele usa a **última
cópia já baixada** no cache local (`~/.zenkit/layers`, ou `ZENKIT_LAYER_CACHE`).
Servidor padrão: `https://nexus.zenrick.dev` (`ZENKIT_KITS_URL` para outro ambiente).

Um comando grava os três alvos principais **e** a pasta do padrão aberto:

| Pasta | Quem lê |
|---|---|
| `.cursor/skills` | Cursor |
| `.claude/skills` + `CLAUDE.md` | Claude Code |
| `.agents/skills` | Codex, Gemini CLI, GitHub Copilot, OpenCode, Windsurf |

Não copiamos `.gemini/skills`, `.github/skills`, `.opencode/skills` nem
`.windsurf/skills`: esses programas já descobrem `.agents/skills` (ou
`.claude/skills`). Fonte única, sem seis árvores iguais.

## Plugin nativo (Cursor e Claude)

Se você quer o kit no painel de plugins, não copiado no git do projeto:

```bash
npx /caminho/para/zenkit init --plugin --bundle kit-lite
```

Cursor: recarregue a janela. Claude: o comando imprime o `--plugin-dir`.

Não use cópia e plugin no mesmo recorte — a skill entra duas vezes.

Com o clone à mão, gerar os pacotes e adicionar o catálogo local:

```bash
npx /caminho/para/zenkit generate --plugins
# Claude Code, no clone:
#   claude plugin marketplace add .
#   claude plugin install zenkit-lite@zenkit
```

Listar recortes: `npx /caminho/para/zenkit bundles`.

Conferir se o kit que você baixou está íntegro (rode no repositório do kit):

```bash
npx /caminho/para/zenkit doctor
```

O comando antigo `node scripts/install.mjs --into .` continua funcionando.

Se a instalação pedir ajuda humana, o produto ainda não está pronto para
este modelo — abra um issue descrevendo o comando e a mensagem de erro.
Não há suporte por WhatsApp.

Licença: [TERMS.md](TERMS.md). Uso em trabalho para o seu cliente é permitido;
reenviar os arquivos do kit, não.
