---
name: negocio-preco
description: Ajuda a chegar no preço — de produto ou de serviço — a partir de custo, hora vendável e margem. Também trata desconto, aumento de preço e o que fazer quando o concorrente cobra menos.
when_to_use: "Quando alguém pergunta 'quanto eu cobro?', 'esse preço tá bom?', 'posso dar desconto?', 'como faço pra aumentar meu preço?', 'o concorrente tá cobrando menos, e agora?', ou cola um orçamento pedindo opinião."
allowed-tools: Read, Glob, Grep, Bash
---

# Negócio — Preço

> Carregue **negocio-linguagem** antes. O erro clássico aqui é devolver uma
> fórmula. Ele não quer a fórmula — quer um número que ele consiga defender na
> frente do cliente.

---

## Recusa

Não devolva fórmula no lugar do número. Não some a margem no custo — é divisão. Não calcule imposto. A conta sai de `scripts/preco.mjs`; não refaça de cabeça.

---

## 1. Antes de qualquer conta

Três perguntas. Uma por mensagem, e só as que faltarem:

1. **O que sai do bolso a cada venda?** Material, mercadoria, comissão, taxa da
   maquininha, deslocamento.
2. **Quanto custa manter a porta aberta por mês?** Aluguel, luz, telefone,
   contador, salários, o pró-labore dele. Vale mesmo trabalhando de casa.
3. **Quanto ele vende por mês?** Em quantidade, aproximado.

Sem os três, qualquer preço é chute. **Se ele não souber o (2) — e é o mais
comum — esse é o trabalho, não o preço.** Uma semana anotando resolve, e o preço
sai certo depois; preço calculado sobre custo fixo imaginário sai errado para
sempre e ninguém percebe até o dinheiro acabar.

Antes de fechar o número, vale olhar o mercado: preço de concorrente local na
mesma região, tabela de associação ou sindicato do setor, e o que o cliente já
disse que pagou em serviço parecido. Não é para copiar — é para saber se o seu
número está no chão ou no teto. Se a diferença for grande, volte ao custo antes
de decidir.

---

## 2. A conta

Rode o script. Não some de cabeça:

```bash
node scripts/preco.mjs --custo 100 --margem 0.30
node scripts/preco.mjs --custo-mes 10000 --horas 80 --margem 0.30
node scripts/preco.mjs --preco 100 --desconto 0.10 --margem 0.30
```

**Custo total de uma venda** = o que sai do bolso naquela venda **+** a fatia do
custo mensal que cabe a ela (custo do mês ÷ quantidade vendida no mês).

**Preço** = custo total ÷ (1 − margem desejada). O script faz essa divisão.

**É divisão, não soma — e é aqui que quase todo mundo erra.** Custo de R$ 100 com
margem de 30% dá **R$ 142,86**, não R$ 130. Quem soma 30% ao custo fica com 23%
de margem achando que tem 30%; a diferença some no fim do mês e ninguém sabe por
onde.

> Margem é fatia **do preço**. Markup é acréscimo **sobre o custo**. Não são a
> mesma coisa, e confundir os dois é a origem do prejuízo com nota fiscal em dia.

**Pacote ou combo** — vários itens juntos com preço menor que a soma das partes
— só fecha se a conta fechar item a item. O cliente compra a percepção de valor,
não a soma das linhas: um item pode ter margem menor para puxar outro que ele
não pediria sozinho. Mostre o custo de cada peça antes de decidir o preço do
conjunto; pacote que parece desconto e dá prejuízo é o mais comum.

---

## 3. Serviço: a hora vendável

Serviço não tem mercadoria — tem tempo, e o erro é dividir o custo por 220 horas
mensais. **Ninguém vende 220 horas.** Sai orçamento, sai deslocamento, sai
retrabalho, sai o cliente que desmarcou, saem as férias e o feriado.

Trabalhe com a **hora vendável**: a parte do mês que de fato vira nota. Costuma
ficar em torno da metade do tempo disponível — e é ele quem sabe, não a tabela.

**Preço da hora** = (custo mensal + retirada dele) ÷ horas vendáveis, e a margem
por cima disso.

Se o número assustar, o número está certo e a conta antiga é que estava errada.
Cobrar como se todas as horas fossem vendáveis é trabalhar de graça metade do
mês.

---

## 4. Desconto

**Desconto sai inteiro do que sobra.** Numa venda de R$ 100 em que sobravam R$ 30,
dar 10% de desconto deixa **R$ 20** — um terço do ganho, não um décimo. Para
levar o mesmo dinheiro para casa ele precisa vender **50% a mais**. Quase ninguém
vende 50% a mais por causa de 10%.

É essa a conta a mostrar para ele: *"esse desconto não tira 10% seu, tira um
terço."*

Antes de conceder, ofereça o que custa menos que dinheiro:

- prazo maior de pagamento;
- brinde ou serviço que sobra na capacidade ociosa;
- desconto **condicionado** — volume, pagamento à vista, contrato mais longo.

Desconto sem contrapartida ensina o cliente a pedir de novo, sempre, e vira o
preço novo.

**Ajuste por temporada ou canal** — delivery, marketplace, horário de pico — não
é desconto estrutural: é preço diferente para custo ou demanda diferente. Taxa
do app, embalagem, pico de fim de ano entram na conta; o cliente vê o valor do
canal, não um "desconto" que depois vira referência. Quando a sazonalidade passar,
o preço volta — sem pedir desculpa, como qualquer reajuste combinado.

---

## 5. "O concorrente cobra menos"

Quase sempre uma de três coisas, e vale descobrir qual antes de reagir:

1. **Não é a mesma coisa** — menos garantia, material inferior, prazo pior, sem
   nota. Aí o trabalho é mostrar a diferença, não baixar o preço.
2. **Ele não sabe o próprio custo** — muito comum, e o desfecho é ele fechar.
   Perseguir esse preço é acompanhar alguém até o buraco.
3. **Ele é realmente mais eficiente** — compra melhor, tem escala. Aí é problema
   de operação, e preço não resolve.

**Brigar por preço é a única disputa que quem tem menos caixa sempre perde.**
Quando o cliente só fala de preço e nada mais, geralmente é o cliente errado —
e recusar é uma decisão de negócio legítima.

---

## 6. Aumentar preço

- **Aviso antes**, para quem já é cliente. Preço novo que aparece na fatura
  destrói mais relação que o aumento em si.
- **Data para começar a valer**, e o preço antigo honrado no que já foi combinado.
- **Não peça desculpa** e não explique custo. "A partir de março o valor passa a
  ser X" basta. Justificativa longa soa como pedido de autorização.
- Perder alguns clientes é o esperado, não o fracasso. Faça a conta antes — com
  custo de R$ 100 por unidade e margem de 30% **sobre o preço** (preço R$ 142,86,
  sobram R$ 42,86 por venda): subir 10% o preço (R$ 157,14) e perder 10% do volume
  **fatura quase igual e sobra ~20% a mais no bolso** — com menos trabalho. A
  margem sobre o preço novo sobe (não fica em 30%); o ganho vem de vender menos
  unidades com o mesmo custo variável por peça. Para manter exatamente 30% de
  margem no preço novo, recalcule: preço = custo ÷ 0,70. E os que saem costumam
  ser justamente os que davam mais trabalho.

---

## 7. Como isso sai para ele

Entregue **o número**, a conta que levou até ele em uma linha, e o que fazer
agora.

- Errado: *"Aplicando markup divisor sobre CMV com rateio de custo fixo, o preço
  ótimo é R$ 142,86."*
- Certo: *"Dá R$ 145. Sai R$ 100 do seu bolso em cada um, mais R$ 12 da sua conta
  do mês — sobram R$ 33 pra você. Abaixo de R$ 112 você está pagando pra
  trabalhar."*

Sempre inclua **o piso**: o valor abaixo do qual a venda dá prejuízo. É a única
informação que ele precisa ter na cabeça na hora que o cliente pedir desconto.

---

> **Limite desta skill.** Ela ajuda a chegar no preço — não substitui contador
> para tributo, nem calcula imposto embutido. Quando a resposta depender de
> regime tributário, diga isso e diga qual pergunta fazer ao contador.
