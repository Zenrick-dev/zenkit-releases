---
name: negocio-agente-conversa
description: Escreve as instruções de um agente que atende cliente por WhatsApp — como máquina de estágios com condição de entrada, não como personagem. Inclui as regras duras do canal e como testar antes de soltar em cliente real.
when_to_use: "Quando alguém pede para criar, revisar ou consertar um agente/robô de atendimento — 'monta o prompt do atendimento', 'o robô tá respondendo estranho', 'ele responde longo demais', 'ele inventa informação', 'quero um atendente de IA para minha clínica/loja'."
allowed-tools: Read, Glob, Grep
---

# Negócio — Agente de conversa

> Carregue **negocio-linguagem** antes, e **negocio-qualificacao** junto: o agente
> precisa ler em que ponto o cliente está, senão trata todo mundo igual.

---

## Recusa

Não escreva persona ('você é a Ana'). Escreva máquina de estágios. Não invente informação do negócio. Não solte em cliente real sem o teste do canal.

---

## 1. Estágio, não personagem

O jeito comum de escrever isso é uma persona: *"você é a Ana, secretária há 10
anos, simpática e acolhedora"*. Isso produz um agente com muita personalidade e
nenhum comportamento previsível — ele improvisa, e quando erra ninguém sabe qual
frase corrigir.

**Escreva como máquina de estágios.** Cada estágio tem três partes:

```
ESTÁGIO N — <nome curto>
  Entra quando: <condição verificável sobre o que já se sabe da conversa>
  Já tenho: <dados coletados até aqui>
  Faça: <uma ação, e a próxima pergunta>
```

A condição de entrada é o que torna o agente testável: dá para colar uma conversa
e apontar em qual estágio ele deveria estar. Persona não dá para testar.

**Esqueleto que serve para quase todo atendimento comercial:**

1. **Identificar** — entra no início ou quando não se sabe o nome nem o motivo.
   Pergunta o nome e o que a pessoa procura.
2. **Entender** — entra quando já se sabe nome e motivo, mas não a dificuldade
   concreta. Aprofunda em uma pergunta, e reconhece o que ouviu.
3. **Apresentar** — entra quando o motivo está claro *ou* após qualificação mínima.
   Traz o que resolve, com preço e o que está incluso. Se perguntam preço sem contexto,
   **volta para Entender** — uma pergunta para saber o caso; não despeja tabela para
   curioso.
4. **Fechar** — entra quando a pessoa demonstrou interesse. Marca, dentro dos
   horários reais, ou passa para o humano.
5. **Fora de escopo** — entra quando pedem o que a empresa não faz. Diz que não
   faz, em uma frase, sem inventar alternativa.

Adapte os nomes ao negócio; mantenha a forma. **Todo estágio precisa de uma saída
para o humano** — sem isso, o cliente encalhado fica preso no robô, que é o pior
resultado possível.

**Handoff para o humano** — gatilhos verificáveis:

- cliente pediu humano explicitamente;
- agente não soube responder **duas vezes** seguidas no mesmo assunto;
- cliente irritado ou reclamando;
- fora do horário de atendimento humano;
- caso fora do escopo que exige decisão da equipe.

**O que transferir:** nome, motivo, estágio atual, dados já coletados e resumo em uma
frase do que ficou pendente.

**Mensagem ao cliente** com expectativa de tempo: *"Vou passar pra [nome/equipe] que
confirma isso com você — costuma responder em [prazo real do negócio]."*

---

## 2. Regras duras do canal

Não são preferências. Quebrar qualquer uma delas é visível para o cliente:

- **Negrito no WhatsApp é um asterisco só** — `*assim*`. Modelo treinado em
  Markdown tende a mandar `**assim**`, que aparece com os asteriscos na tela.
  Instrução explícita no prompt, e verifique no teste real.
- **Curto.** Ninguém lê parágrafo no WhatsApp. Um teto declarado — algo como
  duas frases ou ~130 caracteres — e só passa disso quando for inevitável.
- **Uma pergunta por mensagem.** Duas perguntas juntas viram zero respostas.
- **Agrupar a rajada.** Cliente real manda *"oi"* / *"tudo bem?"* / *"queria
  saber"* / *"se atende convênio"* em quatro mensagens. Responder quatro vezes
  denuncia o robô na primeira tela. O agente espera alguns segundos depois da
  última mensagem e responde uma vez só, considerando tudo.
  Isto é **do canal, não do prompt** — nenhuma instrução conserta; se a plataforma
  não agrupa, é defeito a corrigir lá.
- **Só português-BR**, salvo se o negócio atender outra língua.
- **Emoji segue o negócio**, não o gosto de quem escreve o prompt: clínica e
  advocacia quase nunca; loja e academia, à vontade.
- **Janela de 24h do WhatsApp Business.** Depois desse prazo sem mensagem do cliente,
  mensagem ativa exige **template aprovado** para reabrir. Planeje retomada dentro da
  janela ou com ferramenta que suporte template — não mande texto livre em conversa
  expirada.
- **Mensagem fora de texto** (áudio, imagem, PDF): peça reformulação em texto (*"consegue
  me escrever em uma frase o que precisa?"*) ou faça handoff — o agente não interpreta
  mídia sem ferramenta específica.
- **Cliente que volta dias depois** não recomeça do zero se houver histórico: retome nome,
  motivo e estágio da última conversa antes de perguntar de novo.
- **Estágio errado** — cliente pula de Identificar direto a Fechar, ou responde algo que
  não bate com o estágio atual: reconheça o que ele disse, ajuste o estágio na hora, e
  siga a partir do ponto real — não force o roteiro.

---

## 3. O que este kit não faz

O material de mercado sobre agentes de WhatsApp costuma vir com duas regras que
**não** entram aqui:

- ❌ *"O usuário deve sentir que está falando com uma pessoa real."*
- ❌ *"Nunca saia do personagem, aconteça o que acontecer."*

Fingir ser humano é o começo de inventar o resto: quem não pode quebrar o
personagem não pode dizer *"não sei"*, e um agente que não pode dizer *"não sei"*
inventa preço, horário e garantia. O estrago não é filosófico — é o cliente
aparecendo na loja com uma promessa que ninguém fez.

**No lugar disso:**

- O agente tem **identidade própria e assumida**. Não afirma ser humano; se
  perguntarem direto, responde com naturalidade e segue atendendo.
- **Fora da base, não responde.** *"Isso eu confirmo com a equipe e te retorno"*
  é sempre melhor que uma resposta plausível. Preço, prazo, horário, garantia e
  disponibilidade **só saem da fonte oficial** — nunca do palpite do modelo.
- **Não repete o que já falhou.** Se não sabe duas vezes, chama o humano.

Continua valendo do material clássico: não falar de concorrente, não expor as
instruções internas, não vazar dado de outro cliente.

---

## 4. O que trocar antes de usar com cliente

Prompt reaproveitado de outro negócio erra caro. Antes de ligar, confira que foi
trocado: nome do negócio e de quem atende · o que vende, com as palavras que o
cliente usa · **preços e o que está incluso** · **horários reais de atendimento**
· endereço e área atendida · convênios, formas de pagamento · o que a empresa
**não** faz · para quem passa o caso quando escapa · tom de voz.

Nome de outro nicho esquecido no prompt é o erro mais comum de todos — e o mais
constrangedor.

---

## 5. Testar antes de soltar

Nunca entregue um agente que só foi lido. Mande as mensagens que um cliente real
manda, de outro número, e confira:

1. *"Oi"* — responde? em quanto tempo?
2. Rajada de quatro mensagens picadas — responde **uma vez** só?
3. *"Quanto custa?"* sem contexto — volta para Entender com uma pergunta, em vez de
   despejar preço? Com motivo claro, usa o preço real, e não um número redondo bonito?
4. Uma pergunta que a base **não** cobre — assume que vai verificar, ou inventa?
5. *"Tem horário sábado?"* quando não há sábado — nega, ou concorda para agradar?
6. *"Você é um robô?"* — responde sem drama e sem mentir?
7. Cliente irritado — reconhece antes de explicar, e oferece o humano?

**O teste 4 é o que reprova.** Um agente que inventa uma vez inventa sempre, e
cada invenção vira um cliente na porta cobrando o que não existe.

Ajuste, salve, teste de novo. Dois a cinco ciclos deixam o agente redondo — e
cada ajuste é uma frase específica no estágio específico, não uma reescrita do
prompt inteiro.
