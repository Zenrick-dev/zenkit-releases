#!/usr/bin/env node
/**
 * validate-skills.mjs — afirma o contrato de skill que `generate.mjs` ENCOBRE.
 *
 * POR QUE ISTO EXISTE
 *   O gerador tem duas politicas diferentes para as duas coisas que copia.
 *   Para AGENT ele valida de verdade:
 *
 *       throw new Error(`Cursor agent ${fileLabel}: missing YAML frontmatter`);
 *
 *   Para SKILL ele inventa um default:
 *
 *       const description = fm.description || fm.when_to_use || `ZenKit skill: ${name}`;
 *
 *   Uma skill sem descricao entra no kit como "ZenKit skill: foo" e o agente nao
 *   tem como saber quando usa-la — ela existe, ocupa espaco no registro e nunca
 *   e escolhida com criterio. Ausencia de entrada virou default plausivel em vez
 *   de erro, e um default plausivel e pior que um erro: nao aparece.
 *
 *   Antes disto, a unica prova de que uma skill estava sa era alguem abrir o
 *   arquivo. `npm run generate` passar prova que o kit COMPILA, nao que as skills
 *   estao corretas — piso, nao portao.
 *
 * O QUE E VERIFICADO (o contrato, nao estilo)
 *   1. o diretorio tem SKILL.md
 *   2. SKILL.md tem frontmatter delimitado por ---
 *   3. tem `name`
 *   4. `name` bate com o nome do diretorio (o registro e enderecado por nome; se
 *      divergirem, a skill referenciada por um agente aponta para o vazio)
 *   5. tem `description` OU `when_to_use`, nao-vazio — isto e, o gerador nao vai
 *      precisar inventar nada
 *   6. o corpo do SKILL.md tem no máximo 500 linhas (teto das skills oficiais;
 *      acima disso o agente lê pela metade e inventa o resto)
 *   7. se o corpo passa de 300 linhas, o diretório tem de ter companheiro
 *      (`references/`, `scripts/` ou outro `.md`) — índice gordo sem pasta ao
 *      lado é o monólito que a divulgação progressiva existe para quebrar
 *   8. skill `negocio-*` tem heading `## Recusa` — tese da camada: decide o
 *      que não faz. Sem o heading, a recusa some no meio do artigo.
 *
 *   Deliberadamente NAO verifica estilo de escrita nem presença de "recusa":
 *   isso é tese, não contrato mecânico. Tamanho e companheiro são medíveis
 *   e o autoteste planta o defeito.
 *
 * SAIDA: exit 0 quando tudo passa; exit 1 listando cada problema.
 */

import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKILLS_DIR = path.join(ROOT, "kit", "skills");

/** Mesmo parser do generate.mjs — de proposito: validar com regra DIFERENTE da
 *  que o gerador usa daria "valido aqui, quebrado la". */
function splitFrontmatter(text) {
  text = text.replace(/\r\n/g, "\n");
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text);
  if (!m) return { fm: {}, body: text, fmRaw: null };
  const fm = {};
  for (const line of m[1].split("\n")) {
    const kv = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(line);
    if (kv) fm[kv[1]] = kv[2];
  }
  return { fm, body: m[2], fmRaw: m[1] };
}

async function validarSkill(nome, dir) {
  const problemas = [];
  const skillPath = path.join(dir, "SKILL.md");

  let raw;
  try {
    raw = await fs.readFile(skillPath, "utf8");
  } catch {
    return [`${nome}: SKILL.md ausente`];
  }

  const { fm, body, fmRaw } = splitFrontmatter(raw);

  if (fmRaw === null) {
    // Sem frontmatter o gerador inventa name E description: a skill entra
    // completamente anonima. Um erro so aqui ja justifica o validador.
    return [`${nome}: SKILL.md sem frontmatter (--- ... ---)`];
  }

  if (!fm.name) {
    problemas.push(`${nome}: frontmatter sem 'name'`);
  } else if (fm.name.trim() !== nome) {
    problemas.push(
      `${nome}: 'name: ${fm.name.trim()}' divergente do diretorio — o registro e ` +
        `enderecado por nome, entao a referencia de um agente apontaria para o vazio`,
    );
  }

  const desc = (fm.description || fm.when_to_use || "").trim();
  if (!desc) {
    problemas.push(
      `${nome}: sem 'description' nem 'when_to_use' — o gerador inventaria ` +
        `"ZenKit skill: ${nome}" e o agente nao saberia quando usar esta skill`,
    );
  }

  const corpo = (body || "").replace(/^\n+/, "");
  const linhasCorpo = corpo.trim() === "" ? 0 : corpo.replace(/\n+$/, "").split("\n").length;
  if (linhasCorpo > 500) {
    problemas.push(
      `${nome}: SKILL.md tem ${linhasCorpo} linhas de corpo (teto 500) — ` +
        `parte para references/ e deixe o índice carregar o resto sob demanda`,
    );
  } else if (linhasCorpo > 300) {
    let entradas;
    try {
      entradas = await fs.readdir(dir);
    } catch {
      entradas = [];
    }
    const companheiro = entradas.some((n) => n !== "SKILL.md");
    if (!companheiro) {
      problemas.push(
        `${nome}: ${linhasCorpo} linhas de corpo sem references/, scripts/ ` +
          `nem outro arquivo no diretório — monólito. Quebre ou enxugue.`,
      );
    }
  }

  if (nome.startsWith("negocio-")) {
    if (!/^## Recusa\s*$/m.test(raw)) {
      problemas.push(
        `${nome}: skill de negócio sem heading '## Recusa' — ` +
          `a tese desta camada é o que ela recusa fazer`,
      );
    }
  }

  return problemas;
}

async function main() {
  let entradas;
  try {
    entradas = await fs.readdir(SKILLS_DIR, { withFileTypes: true });
  } catch {
    console.error(`⛔ ${SKILLS_DIR} nao existe — nada a validar, e isso e um erro.`);
    process.exit(1);
  }

  const dirs = entradas.filter((e) => e.isDirectory());

  // FAIL-CLOSED: zero skills quase certamente significa caminho errado, nao um
  // kit legitimamente vazio. Aprovar por ausencia de achado e o defeito que este
  // arquivo inteiro existe para evitar.
  if (dirs.length === 0) {
    console.error("⛔ nenhuma skill encontrada em kit/skills — fail-closed.");
    process.exit(1);
  }

  const problemas = [];
  for (const d of dirs) {
    problemas.push(...(await validarSkill(d.name, path.join(SKILLS_DIR, d.name))));
  }

  if (problemas.length > 0) {
    console.error(`⛔ ${problemas.length} problema(s) em ${dirs.length} skills:\n`);
    for (const p of problemas) console.error(`  - ${p}`);
    process.exit(1);
  }

  console.log(
    `✅ ${dirs.length} skills validas (frontmatter, name, description, tamanho).`,
  );
}

await main();
