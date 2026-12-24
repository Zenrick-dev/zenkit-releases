#!/usr/bin/env node
/**
 * skill-eval.mjs — medição antes/depois para skills e regras do kit.
 *
 * POR QUE ISTO EXISTE
 *   Skill e regra mudam sem medida: quem edita não sabe se a instrução nova
 *   ensina melhor ou se só mudou de cara. Este portão roda um conjunto fixo de
 *   tarefas de referência com o texto ANTIGO (git) e com o NOVO (árvore de
 *   trabalho), e recusa a edição que piora a taxa de acerto além da margem.
 *
 * COMO
 *   evals/<skill>/eval.json  { target, tasks: [{ id, prompt, checks: [...] }] }
 *   Checks deterministicos, sem modelo juiz: includes, excludes, matches,
 *   notMatches, maxSentences, maxChars. Cada check traz `why` com a linha da
 *   skill de onde ele vem.
 *
 *   run    roda o conjunto com o modelo barato (claude-haiku-5-5, esforço baixo,
 *          sem ferramentas, pasta vazia), uma chamada por vez, e grava uma linha
 *          em evals/scoreboard.jsonl quando aprova (ou registra a medida-base).
 *   check  offline, sem modelo: confere que cada conjunto é válido e que existe
 *          linha aprovada/base com o hash do texto atual. Falha com o comando exato.
 *
 * SAIDA
 *   run:   0 aprovado ou base · 1 recusado · 2 inconclusivo (erros > 10%)
 *   check: 0 tudo medido · 1 falta medida ou conjunto inválido
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MODEL = "claude-haiku-5-5";
export const MIN_TASKS = 10;
export const ERROR_LIMIT = 0.1;
/** Default rule of `run`; `check` only accepts rows measured with this rule or stricter. */
export const DEFAULT_REPS = 3;
export const DEFAULT_MARGIN = 5;
export const TIMEOUT_MS = 240_000;
export const CHECK_TYPES = ["includes", "excludes", "matches", "notMatches", "maxSentences", "maxChars"];

const ROOT_DEFAULT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EPS = 1e-9;

// ───────────────────────── funções puras ─────────────────────────

export function normalizeText(text) {
  return text.replace(/\r\n/g, "\n");
}

export function sha256Text(text) {
  return createHash("sha256").update(normalizeText(text), "utf8").digest("hex");
}

export function countSentences(text) {
  return text
    .split(/[.!?…]+(?:\s+|$)/)
    .map((s) => s.trim())
    .filter(Boolean).length;
}

/** Avalia UM check contra a saida do modelo. Tipo desconhecido e erro (nao falso). */
export function evaluateCheck(check, output) {
  switch (check.type) {
    case "includes":
      return output.toLowerCase().includes(String(check.value).toLowerCase());
    case "excludes":
      return !output.toLowerCase().includes(String(check.value).toLowerCase());
    case "matches":
      return new RegExp(check.regex, check.flags ?? "").test(output);
    case "notMatches":
      return !new RegExp(check.regex, check.flags ?? "").test(output);
    case "maxSentences":
      return countSentences(output) <= check.max;
    case "maxChars":
      return output.trim().length <= check.max;
    default:
      throw new Error(`check desconhecido: ${check.type}`);
  }
}

/** Uma tarefa passa quando todos os checks passam. */
export function evaluateTask(task, output) {
  const results = task.checks.map((c) => ({ type: c.type, ok: evaluateCheck(c, output) }));
  return { pass: results.every((r) => r.ok), results };
}

/**
 * Valida o conjunto. Devolve lista de problemas (vazia = valido).
 * `targetExists(relPath) -> boolean` e injetado para o teste nao depender do disco.
 */
export function validateEvalSet(set, { targetExists = () => true } = {}) {
  const problems = [];
  if (!set || typeof set !== "object") return ["o eval.json não é um objeto"];
  if (typeof set.target !== "string" || !set.target) {
    problems.push("falta 'target' (caminho do texto medido)");
  } else if (!targetExists(set.target)) {
    problems.push(`target não existe: ${set.target}`);
  }
  if (!Array.isArray(set.tasks)) return [...problems, "falta 'tasks' (lista)"];
  if (set.tasks.length < MIN_TASKS) {
    problems.push(`${set.tasks.length} tarefas; o mínimo é ${MIN_TASKS}`);
  }
  const ids = new Set();
  set.tasks.forEach((task, i) => {
    const where = `tarefa ${task?.id ?? `#${i + 1}`}`;
    if (!task || typeof task.id !== "string" || !task.id) {
      problems.push(`tarefa #${i + 1} sem 'id'`);
      return;
    }
    if (ids.has(task.id)) problems.push(`id duplicado: ${task.id}`);
    ids.add(task.id);
    if (typeof task.prompt !== "string" || !task.prompt.trim()) problems.push(`${where}: sem 'prompt'`);
    if (!Array.isArray(task.checks) || task.checks.length === 0) {
      problems.push(`${where}: sem 'checks'`);
      return;
    }
    task.checks.forEach((c, j) => {
      const cw = `${where}, check #${j + 1}`;
      if (!c || !CHECK_TYPES.includes(c.type)) {
        problems.push(`${cw}: tipo desconhecido '${c?.type}' (aceitos: ${CHECK_TYPES.join(", ")})`);
        return;
      }
      if (typeof c.why !== "string" || !c.why.trim()) problems.push(`${cw}: falta 'why' (linha da skill)`);
      if (c.type === "includes" || c.type === "excludes") {
        if (typeof c.value !== "string" || !c.value) problems.push(`${cw}: '${c.type}' precisa de 'value' texto`);
      } else if (c.type === "matches" || c.type === "notMatches") {
        try {
          new RegExp(c.regex, c.flags ?? "");
        } catch (e) {
          problems.push(`${cw}: regex inválida (${e.message})`);
        }
      } else if (!Number.isInteger(c.max) || c.max < 1) {
        problems.push(`${cw}: '${c.type}' precisa de 'max' inteiro positivo`);
      }
    });
  });
  return problems;
}

/**
 * Decide o veredito. `tasks: [{ id, old: [true|false|null], new: [true|false|null] }]`
 * null = execucao com erro (nao conta como passou nem falhou).
 */
export function decide({ tasks, margin }) {
  const all = tasks.flatMap((t) => [...t.old, ...t.new]);
  const runs = all.length;
  const errors = all.filter((v) => v === null).length;
  const reasons = [];
  if (runs === 0 || errors / runs > ERROR_LIMIT) {
    return { verdict: "inconclusivo", reasons: [`erros em ${errors} de ${runs} execuções`], errors, runs };
  }
  const rate = (side) => {
    const valid = tasks.flatMap((t) => t[side]).filter((v) => v !== null);
    const pass = valid.filter(Boolean).length;
    return { pass, valid: valid.length, pct: valid.length ? (100 * pass) / valid.length : 0 };
  };
  const oldR = rate("old");
  const newR = rate("new");
  if (oldR.valid === 0 || newR.valid === 0) {
    return { verdict: "inconclusivo", reasons: ["sem execução válida em um dos lados"], errors, runs };
  }
  if (oldR.pct - newR.pct > margin + EPS) {
    reasons.push(
      `taxa de acerto caiu de ${oldR.pct.toFixed(1)}% para ${newR.pct.toFixed(1)}% (margem ${margin} pontos)`,
    );
  }
  for (const t of tasks) {
    const oldValid = t.old.filter((v) => v !== null);
    const newValid = t.new.filter((v) => v !== null);
    const oldAllPass = oldValid.length > 0 && oldValid.every(Boolean);
    const newAllFail = newValid.length > 0 && newValid.every((v) => !v);
    if (oldAllPass && newAllFail) {
      reasons.push(`tarefa ${t.id} passava em todas as repetições antigas e falha em todas as novas`);
    }
  }
  const dropOver = oldR.pct - newR.pct > margin + EPS;
  return { verdict: reasons.length ? "recusado" : "aprovado", reasons, errors, runs, old: oldR, new: newR, dropOver };
}

// ───────────────────────── cadeia de aceitação ─────────────────────────

function parseRows(text) {
  const rows = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      // linha quebrada: não entra na cadeia
    }
  }
  return rows;
}

/**
 * Cadeia de aceitação de uma skill, lida em ordem de arquivo.
 *  - baseline: entra se a cadeia está vazia (primeira medição) ou já contém o hash novo.
 *  - aprovado: entra se a cadeia está vazia (entram antigo e novo) ou contém o hash antigo (entra o novo).
 *  - recusado: nunca entra.
 * Devolve o conjunto de hashes aceitos e as linhas aceitas.
 */
/** A row counts only when measured with the default rule or a stricter one: margin <= default, reps >= default. */
export function measuredWithDefaultRule(row) {
  return typeof row.margem === "number" && typeof row.reps === "number" && row.margem <= DEFAULT_MARGIN && row.reps >= DEFAULT_REPS;
}

export function chainOf(scoreboardText, skill) {
  const chain = new Set();
  const accepted = [];
  for (const row of parseRows(scoreboardText)) {
    if (row.skill !== skill || !measuredWithDefaultRule(row)) continue;
    if (row.veredito === "baseline") {
      if (chain.size === 0 || chain.has(row.sha_novo)) {
        accepted.push(row);
        chain.add(row.sha_novo);
      }
    } else if (row.veredito === "aprovado") {
      if (chain.size === 0) {
        accepted.push(row);
        chain.add(row.sha_antigo);
        chain.add(row.sha_novo);
      } else if (chain.has(row.sha_antigo)) {
        accepted.push(row);
        chain.add(row.sha_novo);
      }
    }
  }
  return { chain, accepted };
}

/** Passa quando há linha aceita com o texto atual E com o eval.json atual. */
export function isApproved(scoreboardText, skill, textSha, evalSha) {
  return chainOf(scoreboardText, skill).accepted.some((r) => r.sha_novo === textSha && r.sha_eval === evalSha);
}

function baselineDecision(tasks) {
  const all = tasks.flatMap((t) => t.old);
  const runs = all.length;
  const errors = all.filter((v) => v === null).length;
  if (runs === 0 || errors / runs > ERROR_LIMIT) {
    return { verdict: "inconclusivo", reasons: [`erros em ${errors} de ${runs} execuções`], errors, runs, dropOver: false };
  }
  const valid = runs - errors;
  const pass = all.filter(Boolean).length;
  const r = { pass, valid, pct: valid ? (100 * pass) / valid : 0 };
  return { verdict: "baseline", reasons: [], errors, runs, old: r, new: r, dropOver: false };
}

async function readOptional(file) {
  try {
    return await fs.readFile(file, "utf8");
  } catch {
    return "";
  }
}

/** Commit mais recente do histórico do alvo cujo texto está na cadeia (ou null). */
function findAcceptedCommit(root, target, chain, gitSpawn) {
  let commits;
  try {
    commits = git(["log", "--format=%H", "-n", "200", "--", target], root, gitSpawn).split("\n").filter(Boolean);
  } catch {
    return null;
  }
  for (const c of commits) {
    try {
      const text = normalizeText(git(["show", `${c}:${target.replace(/\\/g, "/")}`], root, gitSpawn));
      if (chain.has(sha256Text(text))) return c;
    } catch {
      // commit sem o arquivo: segue
    }
  }
  return null;
}

// ───────────────────────── execução do modelo ─────────────────────────

export function buildArgs(systemFile) {
  return [
    "-p",
    "--model", MODEL,
    "--effort", "low",
    "--output-format", "json",
    "--no-session-persistence",
    "--permission-mode", "dontAsk",
    "--max-budget-usd", "1",
    "--setting-sources", "project",
    "--strict-mcp-config",
    "--tools", "",
    "--system-prompt-file", systemFile,
  ];
}

/**
 * Uma chamada headless. Devolve { ok, text } ou { ok:false, reason }.
 * `spawn` injetado nos testes (mesma assinatura do spawnSync).
 */
export async function callModel({ systemText, prompt, spawn = spawnSync, model = MODEL }) {
  if (model !== MODEL) throw new Error(`modelo não permitido: ${model}. Só ${MODEL}.`);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "skill-eval-"));
  try {
    const sysFile = path.join(dir, "system.md");
    const work = path.join(dir, "work");
    await fs.mkdir(work);
    await fs.writeFile(sysFile, normalizeText(systemText), "utf8");
    const r = spawn("claude", buildArgs(sysFile), {
      input: prompt,
      cwd: work,
      encoding: "utf8",
      timeout: TIMEOUT_MS,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
    });
    if (r.error) return { ok: false, reason: `falha ao iniciar/timeout: ${r.error.code ?? r.error.message}` };
    if (r.status !== 0) return { ok: false, reason: `saída ${r.status}` };
    let data;
    try {
      data = JSON.parse(r.stdout);
    } catch {
      return { ok: false, reason: "saída não é JSON" };
    }
    if (data.is_error || typeof data.result !== "string") return { ok: false, reason: "resposta com erro" };
    return { ok: true, text: data.result };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

// ───────────────────────── CLI: run ─────────────────────────

function git(args, root, spawn = spawnSync) {
  const r = spawn("git", args, { cwd: root, encoding: "utf8", windowsHide: true });
  if (r.error || r.status !== 0) {
    throw new Error(`git ${args.join(" ")} falhou: ${(r.stderr || r.error?.message || "").trim()}`);
  }
  return r.stdout;
}

async function loadSet(root, skill) {
  const file = path.join(root, "evals", skill, "eval.json");
  let raw;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch {
    throw new Error(`conjunto não existe: evals/${skill}/eval.json`);
  }
  const set = JSON.parse(raw);
  const problems = validateEvalSet(set, { targetExists: (t) => existsSync(path.join(root, t)) });
  if (problems.length) throw new Error(`conjunto inválido: ${problems.join("; ")}`);
  return { set, raw };
}

function pad(s, n) {
  const str = String(s);
  return str + " ".repeat(Math.max(0, n - str.length));
}

function renderTable({ skill, base, reps, margin, tasks, result, errors, runs, verdict, reasons, same }) {
  const lines = [];
  lines.push(`skill ${skill} · base ${base} · modelo ${MODEL} · ${reps} repetições · margem ${margin} pp${same ? " · medida-base (antigo = novo)" : ""}`);
  lines.push(`${pad("tarefa", 34)}${pad("antigo", 10)}${same ? "" : "novo"}`);
  for (const t of tasks) {
    const cnt = (arr) => {
      const v = arr.filter((x) => x !== null);
      return `${v.filter(Boolean).length}/${v.length}${arr.length - v.length ? ` (${arr.length - v.length} erro)` : ""}`;
    };
    lines.push(`${pad(t.id, 34)}${pad(cnt(t.old), 10)}${same ? "" : cnt(t.new)}`);
  }
  if (result.old) {
    const tot = (r) => `${r.pass}/${r.valid} (${r.pct.toFixed(0)}%)`;
    lines.push(`${pad("total", 34)}${pad(tot(result.old), 10)}${same ? "" : tot(result.new)}`);
  }
  lines.push(`erros: ${errors} de ${runs} execuções`);
  lines.push(`veredito: ${verdict}`);
  for (const r of reasons) lines.push(`  - ${r}`);
  return lines.join("\n");
}

// ───────────────────────── execução ─────────────────────────

export async function runSkillEval({
  skill,
  root = ROOT_DEFAULT,
  base = "origin/main",
  reps = DEFAULT_REPS,
  margin = DEFAULT_MARGIN,
  model = MODEL,
  spawn = spawnSync,
  gitSpawn = spawnSync,
  dump = null,
  log = (m) => process.stderr.write(m + "\n"),
  out = (m) => process.stdout.write(m + "\n"),
  now = () => new Date(),
} = {}) {
  if (model !== MODEL) throw new Error(`modelo não permitido: ${model}. Só ${MODEL}.`);
  if (!Number.isInteger(reps) || reps < 1) throw new Error("--reps precisa ser inteiro >= 1");
  if (!(typeof margin === "number" && margin >= 0)) throw new Error("--margin precisa ser número >= 0");

  const { set, raw } = await loadSet(root, skill);
  const newText = normalizeText(await fs.readFile(path.join(root, set.target), "utf8"));
  const sbPath = path.join(root, "evals", "scoreboard.jsonl");
  const sbText = await readOptional(sbPath);
  let oldText;
  try {
    oldText = normalizeText(git(["show", `${base}:${set.target.replace(/\\/g, "/")}`], root, gitSpawn));
  } catch (e) {
    throw new Error(`não consegui ler ${set.target} em ${base}: ${e.message}`);
  }
  const baseSha = git(["rev-parse", base], root, gitSpawn).trim();
  const oldSha = sha256Text(oldText);
  const newSha = sha256Text(newText);
  const same = oldSha === newSha;

  // Texto igual ao antigo: só é medida-base se a cadeia ainda não tem nada ou já contém este hash.
  if (same) {
    const { chain } = chainOf(sbText, skill);
    if (chain.size > 0 && !chain.has(newSha)) {
      const commit = findAcceptedCommit(root, set.target, chain, gitSpawn);
      const hint = commit
        ? `rode \`node scripts/skill-eval.mjs run --skill ${skill} --base ${commit}\``
        : `rode \`node scripts/skill-eval.mjs run --skill ${skill} --base <commit da última versão aceita>\``;
      const message =
        `o texto atual de ${set.target} foi commitado sem medição aceita; ` +
        `compare com a última versão aceita: ${hint}.`;
      return { verdict: "bloqueado", exitCode: 1, line: null, message };
    }
  }

  const measure = async (startRep, count) => {
    const tasks = set.tasks.map((t) => ({ id: t.id, old: [], new: [] }));
    for (let i = 0; i < count; i++) {
      const rep = startRep + i;
      const oldFirst = rep % 2 === 0;
      for (let ti = 0; ti < set.tasks.length; ti++) {
        const task = set.tasks[ti];
        const sides = same ? ["old"] : oldFirst ? ["old", "new"] : ["new", "old"];
        for (const side of sides) {
          const text = side === "old" ? oldText : newText;
          const res = await callModel({ systemText: text, prompt: task.prompt, spawn, model });
          const value = res.ok ? evaluateTask(task, res.text).pass : null;
          tasks[ti][side].push(value);
          if (dump) {
            const dir = path.join(dump, skill);
            await fs.mkdir(dir, { recursive: true });
            const body = res.ok ? res.text : `ERRO: ${res.reason}`;
            await fs.writeFile(path.join(dir, `${side}-${task.id}-${rep + 1}.txt`), body, "utf8");
          }
          log(`[rep ${rep + 1}] ${task.id} ${side}: ${value === null ? `erro (${res.reason})` : value ? "passou" : "falhou"}`);
        }
        if (same) tasks[ti].new.push(tasks[ti].old[tasks[ti].old.length - 1]);
      }
    }
    return tasks;
  };

  let tasks = await measure(0, reps);
  let decision = same ? baselineDecision(tasks) : decide({ tasks, margin });
  let confirmed = false;
  // Confirmação: só quando a queda passa da margem na primeira rodada. Uma rodada extra, mesmo
  // número de repetições por lado; a decisão vale para o agregado, com as mesmas regras.
  if (!same && decision.verdict === "recusado" && decision.dropOver) {
    log("queda acima da margem na primeira rodada: rodada de confirmação");
    const second = await measure(reps, reps);
    tasks = tasks.map((t, i) => ({ id: t.id, old: [...t.old, ...second[i].old], new: [...t.new, ...second[i].new] }));
    decision = decide({ tasks, margin });
    confirmed = true;
  }
  const totalReps = confirmed ? 2 * reps : reps;

  const note = confirmed ? `\nconfirmação: sim, ${reps} repetições extras por lado (total ${totalReps})` : "";
  out(
    renderTable({
      skill,
      base,
      reps: totalReps,
      margin,
      tasks,
      result: decision,
      errors: decision.errors,
      runs: decision.runs,
      verdict: decision.verdict,
      reasons: decision.reasons,
      same,
    }) + note,
  );

  if (decision.verdict === "inconclusivo") {
    return { verdict: "inconclusivo", exitCode: 2, line: null };
  }

  const countsOf = (side) =>
    Object.fromEntries(
      tasks.map((t) => {
        const v = t[side];
        return [t.id, { ok: v.filter((x) => x === true).length, n: v.filter((x) => x !== null).length, erro: v.filter((x) => x === null).length }];
      }),
    );
  const oldCounts = countsOf("old");
  const newCounts = same ? oldCounts : countsOf("new");

  const line = {
    data: now().toISOString(),
    skill,
    target: set.target,
    base,
    base_sha: baseSha,
    sha_antigo: oldSha,
    sha_novo: newSha,
    sha_eval: sha256Text(raw),
    modelo: model,
    reps: totalReps,
    rodada_reps: reps,
    confirmacao: confirmed,
    margem: margin,
    tarefas: tasks.map((t) => ({ id: t.id, antigo: oldCounts[t.id], novo: newCounts[t.id] })),
    totais: { antigo: { ok: decision.old.pass, n: decision.old.valid }, novo: { ok: decision.new.pass, n: decision.new.valid } },
    erros: decision.errors,
    execucoes: decision.runs,
    veredito: decision.verdict,
    motivos: decision.reasons,
  };
  await fs.mkdir(path.dirname(sbPath), { recursive: true });
  await fs.appendFile(sbPath, JSON.stringify(line) + "\n", "utf8");
  log(`registrado em evals/scoreboard.jsonl (${line.veredito})`);
  return { verdict: decision.verdict, exitCode: decision.verdict === "recusado" ? 1 : 0, line };
}

// ───────────────────────── CLI: check ─────────────────────────

/** Pastas de evals/ que não medem uma skill: evals/dispatch mede executores (scripts/model-eval.mjs). */
const NOT_SKILL_EVALS = new Set(["dispatch"]);

export async function checkEvals(root = ROOT_DEFAULT) {
  const evalsDir = path.join(root, "evals");
  const problems = [];
  let skills = [];
  try {
    const entries = await fs.readdir(evalsDir, { withFileTypes: true });
    skills = entries.filter((e) => e.isDirectory() && !NOT_SKILL_EVALS.has(e.name)).map((e) => e.name).sort();
  } catch {
    return { problems: ["não existe evals/ com conjuntos de tarefas"], checked: 0 };
  }
  if (skills.length === 0) return { problems: ["evals/ não tem nenhum conjunto"], checked: 0 };

  let sb = "";
  try {
    sb = await fs.readFile(path.join(evalsDir, "scoreboard.jsonl"), "utf8");
  } catch {
    sb = "";
  }
  for (const skill of skills) {
    let raw;
    try {
      raw = await fs.readFile(path.join(evalsDir, skill, "eval.json"), "utf8");
    } catch {
      problems.push(`${skill}: falta evals/${skill}/eval.json`);
      continue;
    }
    let set;
    try {
      set = JSON.parse(raw);
    } catch {
      problems.push(`${skill}: eval.json não é JSON válido`);
      continue;
    }
    const setProblems = validateEvalSet(set, { targetExists: (t) => existsSync(path.join(root, t)) });
    for (const p of setProblems) problems.push(`${skill}: ${p}`);
    if (setProblems.length) continue;
    const newSha = sha256Text(await fs.readFile(path.join(root, set.target), "utf8"));
    if (!isApproved(sb, skill, newSha, sha256Text(raw))) {
      problems.push(
        `A skill ${skill} mudou, ou o conjunto de tarefas mudou, ou nunca foi medida, sem medição aceita: ` +
          `rode \`node scripts/skill-eval.mjs run --skill ${skill} --base origin/main\`.`,
      );
    }
  }
  return { problems, checked: skills.length };
}

// ───────────────────────── entrada ─────────────────────────


function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const opts = { cmd };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    const next = () => {
      if (i + 1 >= rest.length) throw new Error(`${a} precisa de valor`);
      return rest[++i];
    };
    if (a === "--skill") opts.skill = next();
    else if (a === "--base") opts.base = next();
    else if (a === "--reps") opts.reps = Number(next());
    else if (a === "--margin") opts.margin = Number(next());
    else if (a === "--model") opts.model = next();
    else if (a === "--dump") opts.dump = next();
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
  if (opts.cmd === "check") {
    const { problems, checked } = await checkEvals();
    if (problems.length) {
      for (const p of problems) console.error(`⛔ ${p}`);
      return 1;
    }
    console.log(`skill-eval: ${checked} conjunto(s) válido(s), todos com medição aprovada para o texto atual.`);
    return 0;
  }
  if (opts.cmd === "run") {
    if (!opts.skill) {
      console.error("⛔ uso: node scripts/skill-eval.mjs run --skill <nome> [--base <ref>] [--reps 3] [--margin 5]");
      return 1;
    }
    try {
      const res = await runSkillEval({
        skill: opts.skill,
        base: opts.base ?? "origin/main",
        reps: opts.reps ?? DEFAULT_REPS,
        margin: opts.margin ?? DEFAULT_MARGIN,
        model: opts.model ?? MODEL,
        dump: opts.dump ?? null,
      });
      if (res.verdict === "bloqueado") console.error(`⛔ ${res.message}`);
      if (res.verdict === "inconclusivo") console.error("⚠ inconclusivo: muitas execuções com erro. Nada foi registrado.");
      return res.exitCode;
    } catch (e) {
      console.error(`⛔ ${e.message}`);
      return 1;
    }
  }
  console.error("uso: node scripts/skill-eval.mjs <run|check> ...");
  return 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
