#!/usr/bin/env node
/**
 * skill-heldout.mjs — medida final em conjunto retido (evals/<skill>/heldout.json).
 *
 * POR QUE ISTO EXISTE
 *   O `run` do skill-eval decide aceitar ou recusar uma edição com o conjunto de
 *   validação (eval.json). Este script mede o resultado em tarefas que a edição
 *   nunca viu, sem gravar nada no scoreboard: é medida, não portão.
 *
 * COMO
 *   Mesmas funções do skill-eval (modelo, flags, checks determinísticos). Lados
 *   intercalados por repetição: "before" = texto de origin/main, "after" = árvore
 *   de trabalho. Guarda o custo (total_cost_usd) e os tokens de saída de cada
 *   chamada, e a resposta crua em --dump (fora do repositório, fora do ciclo).
 *
 * USO
 *   node scripts/skill-heldout.mjs --skill <nome> [--reps 3] [--base origin/main]
 *        [--dump <pasta>] [--out <arquivo.json>] [--expect-sha <sha256>]
 */

import { spawnSync } from "node:child_process";
import { envForCwd } from "./workdir-env.mjs";
import { existsSync, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildArgs,
  evaluateTask,
  MODEL,
  normalizeText,
  sha256Text,
  TIMEOUT_MS,
  validateEvalSet,
} from "./skill-eval.mjs";

const ROOT_DEFAULT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SIDES = ["before", "after"];

/** Interpreta a saída JSON do claude. Erro de resposta vira { ok:false }. */
export function parseCallOutput(stdout) {
  let data;
  try {
    data = JSON.parse(stdout);
  } catch {
    return { ok: false, reason: "saída não é JSON" };
  }
  if (data.is_error || typeof data.result !== "string") return { ok: false, reason: "resposta com erro" };
  return {
    ok: true,
    text: data.result,
    cost: typeof data.total_cost_usd === "number" ? data.total_cost_usd : null,
    outputTokens: typeof data.usage?.output_tokens === "number" ? data.usage.output_tokens : null,
  };
}

export function median(values) {
  const v = values.filter((x) => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/** Uma chamada headless com o texto de sistema dado. Mesmas flags do skill-eval. */
export async function callOnce({ systemText, prompt, spawn = spawnSync }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "skill-heldout-"));
  try {
    const sysFile = path.join(dir, "system.md");
    const work = path.join(dir, "work");
    await fs.mkdir(work);
    await fs.writeFile(sysFile, normalizeText(systemText), "utf8");
    const r = spawn("claude", buildArgs(sysFile), {
      input: prompt,
      cwd: work,
      env: envForCwd(work),
      encoding: "utf8",
      timeout: TIMEOUT_MS,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
    });
    if (r.error) return { ok: false, reason: `falha ao iniciar/timeout: ${r.error.code ?? r.error.message}`, stdout: "" };
    if (r.status !== 0) return { ok: false, reason: `saída ${r.status}`, stdout: r.stdout ?? "" };
    return { ...parseCallOutput(r.stdout), stdout: r.stdout };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

function gitShow(root, ref, rel) {
  const r = spawnSync("git", ["show", `${ref}:${rel}`], { cwd: root, encoding: "utf8", windowsHide: true });
  if (r.error || r.status !== 0) throw new Error(`git show ${ref}:${rel} falhou: ${(r.stderr || r.error?.message || "").trim()}`);
  return normalizeText(r.stdout);
}

export async function runHeldout({
  skill,
  root = ROOT_DEFAULT,
  base = "origin/main",
  reps = 3,
  dump = null,
  expectSha = null,
  spawn = spawnSync,
  log = (m) => process.stderr.write(m + "\n"),
} = {}) {
  const file = path.join(root, "evals", skill, "heldout.json");
  const raw = await fs.readFile(file, "utf8");
  const set = JSON.parse(raw);
  const problems = validateEvalSet(set, { targetExists: (t) => existsSync(path.join(root, t)) });
  if (problems.length) throw new Error(`conjunto retido inválido: ${problems.join("; ")}`);
  const sha = sha256Text(raw);
  if (expectSha && expectSha !== sha) {
    throw new Error(`conjunto retido mudou: sha ${sha} != esperado ${expectSha}. Nada foi medido.`);
  }
  const texts = {
    before: gitShow(root, base, set.target.replace(/\\/g, "/")),
    after: normalizeText(await fs.readFile(path.join(root, set.target), "utf8")),
  };

  const rows = [];
  for (let rep = 0; rep < reps; rep++) {
    for (const task of set.tasks) {
      const order = rep % 2 === 0 ? SIDES : [...SIDES].reverse();
      for (const side of order) {
        const res = await callOnce({ systemText: texts[side], prompt: task.prompt, spawn });
        const pass = res.ok ? evaluateTask(task, res.text).pass : null;
        rows.push({
          side, task: task.id, rep: rep + 1, pass,
          cost: res.ok ? res.cost : null, outputTokens: res.ok ? res.outputTokens : null,
          reason: res.ok ? null : res.reason,
        });
        if (dump) {
          const dir = path.join(dump, skill);
          await fs.mkdir(dir, { recursive: true });
          const body = res.ok ? res.text : `ERRO: ${res.reason}`;
          await fs.writeFile(path.join(dir, `${side}-${task.id}-${rep + 1}.txt`), body, "utf8");
        }
        log(`[rep ${rep + 1}] ${side} ${task.id}: ${pass === null ? `erro (${res.reason})` : pass ? "passou" : "falhou"}`);
      }
    }
  }

  const summary = {};
  for (const side of SIDES) {
    const mine = rows.filter((r) => r.side === side);
    const valid = mine.filter((r) => r.pass !== null);
    const passed = valid.filter((r) => r.pass).length;
    summary[side] = {
      passed, valid: valid.length, errors: mine.length - valid.length,
      successPct: valid.length ? (100 * passed) / valid.length : null,
      medianCost: median(valid.map((r) => r.cost)),
      medianOutputTokens: median(valid.map((r) => r.outputTokens)),
    };
  }
  return { skill, sha, reps, base, summary, rows };
}

function parseArgs(argv) {
  const opts = { reps: 3, base: "origin/main" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} precisa de valor`);
      return argv[++i];
    };
    if (a === "--skill") opts.skill = next();
    else if (a === "--reps") opts.reps = Number(next());
    else if (a === "--base") opts.base = next();
    else if (a === "--dump") opts.dump = next();
    else if (a === "--out") opts.out = next();
    else if (a === "--expect-sha") opts.expectSha = next();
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
  if (!opts.skill) {
    console.error("⛔ uso: node scripts/skill-heldout.mjs --skill <nome> [--reps 3] [--dump <pasta>] [--out <arquivo.json>]");
    return 1;
  }
  if (!(Number.isInteger(opts.reps) && opts.reps >= 1)) {
    console.error("⛔ --reps precisa ser inteiro >= 1");
    return 1;
  }
  try {
    const res = await runHeldout({
      skill: opts.skill, base: opts.base, reps: opts.reps, dump: opts.dump ?? null,
      expectSha: opts.expectSha ?? null,
    });
    console.log(`skill ${res.skill} · conjunto retido sha ${res.sha} · modelo ${MODEL} · ${res.reps} repetições · antigo = ${res.base}`);
    for (const side of SIDES) {
      const s = res.summary[side];
      console.log(
        `${side}: acerto ${s.passed}/${s.valid} (${s.successPct === null ? "-" : s.successPct.toFixed(1)}%) · erros ${s.errors} · custo mediano ${s.medianCost ?? "-"} · tokens de saída medianos ${s.medianOutputTokens ?? "-"}`,
      );
    }
    if (opts.out) await fs.writeFile(opts.out, JSON.stringify(res, null, 2) + "\n", "utf8");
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
