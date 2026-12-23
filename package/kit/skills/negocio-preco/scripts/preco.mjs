#!/usr/bin/env node
/**
 * A conta de preço que a skill recusa fazer de cabeça.
 *
 * Margem é fatia do PREÇO, não acréscimo no custo.
 *   preço = custo / (1 − margem)
 * Custo 100 com margem 30% → 142,86 — não 130.
 *
 *   node scripts/preco.mjs --custo 100 --margem 0.30
 *   node scripts/preco.mjs --custo-mes 10000 --horas 80 --margem 0.30
 *   node scripts/preco.mjs --preco 100 --desconto 0.10 --margem 0.30
 *   node scripts/preco.mjs --self-test
 */
const BRL = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
});

function reais(centavos) {
  return BRL.format(centavos / 100);
}

function parseArgs(argv) {
  const out = { selfTest: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const n = () => {
      const v = argv[++i];
      if (v == null) throw new Error(`falta valor depois de ${a}`);
      return v;
    };
    if (a === "--self-test") out.selfTest = true;
    else if (a === "--custo") out.custo = Number(n());
    else if (a === "--margem") out.margem = Number(n());
    else if (a === "--custo-mes") out.custoMes = Number(n());
    else if (a === "--horas") out.horas = Number(n());
    else if (a === "--preco") out.preco = Number(n());
    else if (a === "--desconto") out.desconto = Number(n());
    else if (a === "--help" || a === "-h") out.help = true;
    else throw new Error(`flag desconhecida: ${a}`);
  }
  return out;
}

function toCentavos(reaisVal) {
  if (!Number.isFinite(reaisVal) || reaisVal < 0) {
    throw new Error("valor em reais inválido");
  }
  return Math.round(reaisVal * 100);
}

/** preço em centavos a partir de custo em centavos e margem (0–1, exclusive). */
export function precoDeMargem(custoCentavos, margem) {
  if (!(margem > 0 && margem < 1)) {
    throw new Error("margem deve ser fração entre 0 e 1 (ex.: 0.30)");
  }
  return Math.round(custoCentavos / (1 - margem));
}

export function somaErrada(custoCentavos, margem) {
  return Math.round(custoCentavos * (1 + margem));
}

export function sobraAposDesconto(precoCentavos, margem, desconto) {
  if (!(desconto >= 0 && desconto < 1)) {
    throw new Error("desconto deve ser fração 0–1 (ex.: 0.10)");
  }
  const sobra = Math.round(precoCentavos * margem);
  const novoPreco = Math.round(precoCentavos * (1 - desconto));
  const novaSobra = novoPreco - Math.round(precoCentavos * (1 - margem));
  return { sobra, novoPreco, novaSobra };
}

function ajuda() {
  process.stdout.write(
    "Uso:\n" +
      "  node scripts/preco.mjs --custo 100 --margem 0.30\n" +
      "  node scripts/preco.mjs --custo-mes 10000 --horas 80 --margem 0.30\n" +
      "  node scripts/preco.mjs --preco 100 --desconto 0.10 --margem 0.30\n" +
      "  node scripts/preco.mjs --self-test\n",
  );
}

function selfTest() {
  const casos = [];
  const p = precoDeMargem(10000, 0.3);
  casos.push(["100 / 0,70 = 14286 centavos", p === 14286]);
  casos.push(["soma errada 13000", somaErrada(10000, 0.3) === 13000]);
  const d = sobraAposDesconto(10000, 0.3, 0.1);
  casos.push(["desconto 10% em preço 100: nova sobra 2000", d.novaSobra === 2000]);
  const hora = precoDeMargem(Math.round(1000000 / 80), 0.3);
  casos.push(["hora vendável 80h / 10k mês", hora === 17857]);
  const falhou = casos.filter((c) => !c[1]);
  for (const [nome, ok] of casos) {
    process.stdout.write(`  ${ok ? "OK" : "FALHA"} ${nome}\n`);
  }
  if (falhou.length) {
    process.stderr.write(`preco.self-test: ${falhou.length} caso(s) falharam\n`);
    process.exit(1);
  }
  process.stdout.write("preco.self-test: 4/4\n");
}

function main() {
  const a = parseArgs(process.argv.slice(2));
  if (a.help || process.argv.length <= 2) {
    ajuda();
    process.exit(0);
  }
  if (a.selfTest) {
    selfTest();
    return;
  }
  if (a.custo != null && a.margem != null) {
    const c = toCentavos(a.custo);
    const certo = precoDeMargem(c, a.margem);
    const errado = somaErrada(c, a.margem);
    process.stdout.write(
      `Custo ${reais(c)}, margem ${(a.margem * 100).toFixed(0)}% do preço\n` +
        `  Preço certo:  ${reais(certo)}\n` +
        `  Erro da soma: ${reais(errado)} (margem real menor)\n`,
    );
    return;
  }
  if (a.custoMes != null && a.horas != null && a.margem != null) {
    if (a.horas <= 0) throw new Error("horas vendáveis tem de ser > 0");
    const custoHora = Math.round(toCentavos(a.custoMes) / a.horas);
    const precoHora = precoDeMargem(custoHora, a.margem);
    process.stdout.write(
      `Custo do mês ${reais(toCentavos(a.custoMes))} ÷ ${a.horas} h vendáveis\n` +
        `  Custo da hora: ${reais(custoHora)}\n` +
        `  Preço da hora: ${reais(precoHora)} (margem ${(a.margem * 100).toFixed(0)}%)\n` +
        `  Não divida por 220 — ninguém vende 220 horas.\n`,
    );
    return;
  }
  if (a.preco != null && a.desconto != null && a.margem != null) {
    const p = toCentavos(a.preco);
    const r = sobraAposDesconto(p, a.margem, a.desconto);
    process.stdout.write(
      `Preço ${reais(p)}, margem ${(a.margem * 100).toFixed(0)}%, desconto ${(a.desconto * 100).toFixed(0)}%\n` +
        `  Sobra antes: ${reais(r.sobra)}\n` +
        `  Novo preço:  ${reais(r.novoPreco)}\n` +
        `  Sobra depois: ${reais(r.novaSobra)}\n` +
        `  Desconto sai da sobra, não do faturamento.\n`,
    );
    return;
  }
  throw new Error("faltam argumentos — veja --help");
}

const invoked = process.argv[1] && process.argv[1].endsWith("preco.mjs");
if (invoked) {
  try {
    main();
  } catch (e) {
    process.stderr.write(String(e.message || e) + "\n");
    process.exit(1);
  }
}
