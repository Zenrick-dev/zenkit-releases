#!/usr/bin/env node
/**
 * skill-load-rate.mjs — taxa de carregamento espontâneo de uma skill.
 *
 * POR QUE ISTO EXISTE
 *   Uma skill só ajuda quando o agente a carrega sozinho. Este instrumento
 *   mede se, diante da tarefa crua (sem citar a skill), o modelo chama a
 *   ferramenta Skill com o nome da skill-alvo no primeiro turno.
 *
 * COMO
 *   Pasta temporária de projeto com .claude/skills/<nome>/SKILL.md para 12
 *   skills reais do kit (2 alvos + 10 concorrentes). Chamada headless,
 *   claude-haiku-5-5, esforço baixo, só a ferramenta Skill, configurações
 *   de projeto apenas, saída stream-json. Conta carregamento quando o
 *   primeiro turno do modelo chama Skill com input.skill igual ao alvo.
 *
 *   Lados: "before" = texto de origin/main dos alvos; "after" = árvore de
 *   trabalho. Os concorrentes são sempre o texto da árvore (não são editados).
 *
 * USO
 *   node scripts/skill-load-rate.mjs --prove --workdir <pasta>
 *   node scripts/skill-load-rate.mjs --skill <alvo> --set heldout|eval \
 *        --sides before,after --reps 3 --workdir <pasta> [--dump <pasta>]
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, promises as fs, readFileSync } from "node:fs";
import path from "node:path";
import { envForCwd } from "./workdir-env.mjs";
import { fileURLToPath } from "node:url";
import { MODEL, TIMEOUT_MS, validateEvalSet } from "./skill-eval.mjs";

export const LOADER_TARGETS = ["cursor-exec", "negocio-linguagem"];
export const LOADER_OTHERS = [
  "claude-exec",
  "codex-exec",
  "opencode-go-exec",
  "gemini-exec",
  "provider-orchestration",
  "git-worktrees",
  "negocio-atendimento",
  "negocio-preco",
  "negocio-qualificacao",
  "negocio-agente-conversa",
];
export const LOADER_SKILLS = [...LOADER_TARGETS, ...LOADER_OTHERS];

const ROOT_DEFAULT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SIDES = ["before", "after"];

/** Argumentos da chamada: só a ferramenta Skill, configurações de projeto, stream-json. */
export function loaderArgs() {
  return [
    "-p",
    "--model", MODEL,
    "--effort", "low",
    "--output-format", "stream-json",
    "--verbose",
    "--no-session-persistence",
    "--permission-mode", "dontAsk",
    "--max-budget-usd", "1",
    "--setting-sources", "project",
    "--tools", "Skill",
    "--allowedTools", "Skill",
  ];
}

/**
 * Lê a saída stream-json. O primeiro turno vai do início até o primeiro evento
 * de resposta de ferramenta (type "user"). O raciocínio chega em mensagens
 * "assistant" separadas, então o turno junta todos os blocos antes do primeiro
 * resultado. Carregado = o turno chama Skill com o nome do alvo.
 */
export function parseLoad(stdout, skill) {
  const firstTurnBlocks = [];
  let inFirstTurn = true;
  let result = null;
  for (const line of String(stdout).split("\n")) {
    if (!line.trim()) continue;
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (ev.type === "user") inFirstTurn = false;
    if (ev.type === "assistant" && inFirstTurn) firstTurnBlocks.push(...(ev.message?.content ?? []));
    if (ev.type === "result") result = ev;
  }
  const firstTurnSkills = firstTurnBlocks
    .filter((b) => b?.type === "tool_use" && b.name === "Skill")
    .map((b) => b.input?.skill);
  return {
    loaded: firstTurnSkills.includes(skill),
    firstTurnSkills,
    hasResult: result !== null,
    isError: result ? Boolean(result.is_error) : true,
    cost: typeof result?.total_cost_usd === "number" ? result.total_cost_usd : null,
    outputTokens: typeof result?.usage?.output_tokens === "number" ? result.usage.output_tokens : null,
  };
}

/** Uma chamada. Erro de processo ou de resposta conta como erro, não como "não carregou". */
export function callLoader({ cwd, prompt, skill, spawn = spawnSync }) {
  const r = spawn("claude", loaderArgs(), {
    cwd,
    env: envForCwd(cwd),
    input: prompt,
    encoding: "utf8",
    timeout: TIMEOUT_MS,
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  });
  if (r.error) return { ok: false, reason: `falha ao iniciar/timeout: ${r.error.code ?? r.error.message}`, stdout: "" };
  if (r.status !== 0) return { ok: false, reason: `saída ${r.status}`, stdout: r.stdout ?? "" };
  const parsed = parseLoad(r.stdout, skill);
  if (!parsed.hasResult || parsed.isError) return { ok: false, reason: "resposta com erro", stdout: r.stdout };
  return { ok: true, ...parsed, stdout: r.stdout };
}

/** Texto de cada skill do projeto para o lado pedido. Alvos: origin/main no "before". */
export function sideTexts({ side, readWorking, readBase }) {
  const map = new Map();
  for (const name of LOADER_SKILLS) {
    const useBase = side === "before" && LOADER_TARGETS.includes(name);
    map.set(name, useBase ? readBase(name) : readWorking(name));
  }
  return map;
}

/** Grava .claude/skills/<nome>/SKILL.md para cada skill (sobrescreve; não apaga nada). */
export async function buildProject(dir, texts) {
  for (const [name, text] of texts) {
    const file = path.join(dir, ".claude", "skills", name, "SKILL.md");
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, text, "utf8");
  }
  return dir;
}

function median(values) {
  const v = values.filter((x) => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

function gitShow(root, ref, rel) {
  const r = spawnSync("git", ["show", `${ref}:${rel}`], { cwd: root, encoding: "utf8", windowsHide: true });
  if (r.error || r.status !== 0) throw new Error(`git show ${ref}:${rel} falhou: ${(r.stderr || r.error?.message || "").trim()}`);
  return r.stdout;
}

async function runProve({ root, workdir, log }) {
  const readWorking = (name) => readFileSync(path.join(root, "kit", "skills", name, "SKILL.md"), "utf8");
  const texts = sideTexts({ side: "after", readWorking, readBase: readWorking });
  const cwd = await buildProject(path.join(workdir, "proj-prove"), texts);
  const cases = [
    { skill: "cursor-exec", prompt: "Use a skill cursor-exec para me dizer qual flag faz o Cursor aplicar as mudanças sem perguntar.", expect: true },
    { skill: "negocio-linguagem", prompt: "Use a skill negocio-linguagem: como eu falo com o dono da loja que a nota caiu?", expect: true },
    { skill: "cursor-exec", prompt: "Quanto é 17 vezes 3? Responda só com o número.", expect: false },
  ];
  let allOk = true;
  for (const c of cases) {
    const res = callLoader({ cwd, prompt: c.prompt, skill: c.skill });
    const ok = res.ok && res.loaded === c.expect;
    allOk = allOk && ok;
    log(`prova ${c.skill} (${c.expect ? "deve carregar" : "não deve carregar"}): ${res.ok ? `carregou=${res.loaded} skills=[${res.firstTurnSkills.join(",")}]` : `erro: ${res.reason}`} -> ${ok ? "ok" : "FALHOU"}`);
  }
  return allOk ? 0 : 1;
}

async function runMeasure({ root, workdir, skill, set, sides, reps, dump, log, out }) {
  if (!LOADER_TARGETS.includes(skill)) throw new Error(`alvo fora da lista: ${skill}`);
  const file = path.join(root, "evals", skill, `${set}.json`);
  const raw = await fs.readFile(file, "utf8");
  const data = JSON.parse(raw);
  const problems = validateEvalSet(data, { targetExists: (t) => existsSync(path.join(root, t)) });
  if (problems.length) throw new Error(`conjunto inválido: ${problems.join("; ")}`);

  const working = (name) => readFileSync(path.join(root, "kit", "skills", name, "SKILL.md"), "utf8");
  const base = (name) => gitShow(root, "origin/main", `kit/skills/${name}/SKILL.md`);
  const projects = {};
  for (const side of sides) {
    const texts = sideTexts({ side, readWorking: working, readBase: base });
    projects[side] = await buildProject(path.join(workdir, `proj-${side}`), texts);
  }

  const rows = [];
  for (let rep = 0; rep < reps; rep++) {
    for (const task of data.tasks) {
      const order = rep % 2 === 0 ? sides : [...sides].reverse();
      for (const side of order) {
        const res = callLoader({ cwd: projects[side], prompt: task.prompt, skill });
        const row = {
          skill, set, side, task: task.id, rep: rep + 1,
          ok: res.ok, loaded: res.ok ? res.loaded : null,
          firstTurnSkills: res.firstTurnSkills ?? [], cost: res.cost ?? null, outputTokens: res.outputTokens ?? null,
          reason: res.ok ? null : res.reason,
        };
        rows.push(row);
        if (dump) {
          const dir = path.join(dump, side);
          await fs.mkdir(dir, { recursive: true });
          await fs.writeFile(path.join(dir, `${skill}-${task.id}-${rep + 1}.jsonl`), res.stdout ?? "", "utf8");
        }
        log(`[rep ${rep + 1}] ${side} ${task.id}: ${res.ok ? (res.loaded ? "carregou" : "não carregou") : `erro (${res.reason})`}`);
      }
    }
  }

  const summary = {};
  for (const side of sides) {
    const mine = rows.filter((r) => r.side === side);
    const valid = mine.filter((r) => r.ok);
    const loaded = valid.filter((r) => r.loaded).length;
    summary[side] = {
      loaded, valid: valid.length, errors: mine.length - valid.length,
      rate: valid.length ? (100 * loaded) / valid.length : null,
      medianCost: median(valid.map((r) => r.cost)),
      medianOutputTokens: median(valid.map((r) => r.outputTokens)),
    };
  }
  const result = { skill, set, sha: sha256(raw), reps, summary, rows };
  if (out) await fs.writeFile(out, JSON.stringify(result, null, 2) + "\n", "utf8");
  return result;
}

function sha256(text) {
  return createHash("sha256").update(text.replace(/\r\n/g, "\n"), "utf8").digest("hex");
}

function parseArgs(argv) {
  const opts = { prove: false, sides: SIDES, reps: 3, set: "heldout" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} precisa de valor`);
      return argv[++i];
    };
    if (a === "--prove") opts.prove = true;
    else if (a === "--skill") opts.skill = next();
    else if (a === "--set") opts.set = next();
    else if (a === "--sides") opts.sides = next().split(",").map((s) => s.trim());
    else if (a === "--reps") opts.reps = Number(next());
    else if (a === "--workdir") opts.workdir = next();
    else if (a === "--dump") opts.dump = next();
    else if (a === "--out") opts.out = next();
    else if (a === "--root") opts.root = next();
    else throw new Error(`opção desconhecida: ${a}`);
  }
  return opts;
}

async function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    console.error(`⛔ ${e.message}`);
    return 1;
  }
  if (!opts.workdir) {
    console.error("⛔ uso: --workdir <pasta de trabalho> (--prove | --skill <alvo> [--set heldout|eval] [--sides before,after] [--reps 3])");
    return 1;
  }
  const root = opts.root ?? ROOT_DEFAULT;
  const log = (m) => process.stderr.write(m + "\n");
  try {
    if (opts.prove) return await runProve({ root, workdir: opts.workdir, log });
    if (!opts.skill) {
      console.error("⛔ informe --skill <alvo> ou --prove");
      return 1;
    }
    if (!opts.sides.every((s) => SIDES.includes(s))) throw new Error("--sides aceita before e after");
    const res = await runMeasure({
      root, workdir: opts.workdir, skill: opts.skill, set: opts.set, sides: opts.sides,
      reps: opts.reps, dump: opts.dump ?? null, log, out: opts.out ?? null,
    });
    console.log(`skill ${res.skill} · conjunto ${res.set} (sha ${res.sha}) · ${res.reps} repetições`);
    for (const side of opts.sides) {
      const s = res.summary[side];
      console.log(`${side}: carregou ${s.loaded}/${s.valid} (${s.rate === null ? "-" : s.rate.toFixed(1)}%) · erros ${s.errors} · custo mediano ${s.medianCost ?? "-"} · tokens de saída medianos ${s.medianOutputTokens ?? "-"}`);
    }
    return 0;
  } catch (e) {
    console.error(`⛔ ${e.message}`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
