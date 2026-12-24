#!/usr/bin/env node
/**
 * validate-paths.mjs — afirma que o kit so cita arquivos que existem.
 *
 * POR QUE ISTO EXISTE
 *   Workflows e agentes do kit mandavam rodar scripts (`.cursor/scripts/*.py`)
 *   que nunca foram enviados. O agente tentava, falhava e inventava o resto.
 *   Referencia a arquivo inexistente e defeito de texto, nao de runtime: so
 *   aparece quando alguem tenta seguir a instrucao.
 *
 * O QUE E VERIFICADO
 *   Em todo .md e .mdc sob kit/, cada referencia a:
 *     - `.cursor/scripts/<arquivo>`            -> kit/scripts/<arquivo>
 *     - `.cursor/skills/<skill>/<caminho>`     -> kit/skills/<skill>/<caminho>
 *   terminada em .py, .sh, .mjs, .js ou .ts precisa existir. Caminho com
 *   placeholder (`<skill>`, `{x}`) nao casa o padrao e e ignorado.
 *
 * SAIDA: exit 0 quando tudo existe; exit 1 listando `arquivo:linha caminho`.
 * Uso: node scripts/validate-paths.mjs [raiz]   (raiz padrao: a raiz do repo)
 */

import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const EXT = "(?:py|sh|mjs|js|ts)";
// Caracteres que encerram um caminho em prosa, codigo ou link. `<`, `>` e `{` ficam
// fora de proposito: um placeholder nunca vira caminho real.
const STOP = "\\s`'\"()<>\\[\\]{},;|*";
const RE_SCRIPTS = new RegExp(`\\.cursor/scripts/([^${STOP}]+?\\.${EXT})(?!\\w)`, "g");
const RE_SKILLS = new RegExp(`\\.cursor/skills/([^${STOP}/]+)/([^${STOP}]+?\\.${EXT})(?!\\w)`, "g");

/** Extrai as referencias de um texto: [{ line, ref, target }] (target relativo a raiz). */
export function extractReferences(text) {
  const found = [];
  text.split(/\r?\n/).forEach((linha, i) => {
    for (const m of linha.matchAll(RE_SCRIPTS)) {
      found.push({ line: i + 1, ref: `.cursor/scripts/${m[1]}`, target: `kit/scripts/${m[1]}` });
    }
    for (const m of linha.matchAll(RE_SKILLS)) {
      found.push({
        line: i + 1,
        ref: `.cursor/skills/${m[1]}/${m[2]}`,
        target: `kit/skills/${m[1]}/${m[2]}`,
      });
    }
  });
  return found;
}

async function listarTextos(dir) {
  const saida = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) saida.push(...(await listarTextos(abs)));
    else if (/\.(md|mdc)$/.test(e.name)) saida.push(abs);
  }
  return saida;
}

async function existe(abs) {
  try {
    await fs.access(abs);
    return true;
  } catch {
    return false;
  }
}

/** Devolve [{ file, line, ref }] para cada referencia cujo alvo nao existe. */
export async function findMissingPaths(root = DEFAULT_ROOT) {
  const kit = path.join(root, "kit");
  const arquivos = await listarTextos(kit);
  const faltando = [];
  for (const abs of arquivos) {
    const text = await fs.readFile(abs, "utf8");
    for (const ref of extractReferences(text)) {
      if (!(await existe(path.join(root, ref.target)))) {
        faltando.push({ file: path.relative(root, abs).split(path.sep).join("/"), line: ref.line, ref: ref.ref });
      }
    }
  }
  return faltando;
}

async function main() {
  const root = path.resolve(process.argv[2] ?? DEFAULT_ROOT);
  const kit = path.join(root, "kit");
  if (!(await existe(kit))) {
    console.error(`⛔ pasta kit/ não encontrada em ${root}`);
    process.exit(1);
  }
  if ((await listarTextos(kit)).length === 0) {
    console.error(`⛔ nenhum .md ou .mdc encontrado em ${kit}`);
    process.exit(1);
  }
  const faltando = await findMissingPaths(root);
  if (faltando.length > 0) {
    console.error(`⛔ ${faltando.length} referencia(s) a arquivo inexistente no kit:\n`);
    for (const f of faltando) console.error(`  - ${f.file}:${f.line} ${f.ref}`);
    process.exit(1);
  }
  console.log("✅ todas as referencias .cursor/scripts e .cursor/skills no kit existem.");
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  await main();
}
