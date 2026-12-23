#!/usr/bin/env node
/**
 * bridge-pin (DEM-ZNK-DEB-228): points the Claude, Cursor and Codex hooks and MCP entries of one
 * machine at one versioned zenkit-bridge build, and returns them to the previous state in one command.
 *
 *   node scripts/bridge-pin.mjs                          plan only (default, changes nothing)
 *   node scripts/bridge-pin.mjs --target <build-dir>     plan for that build
 *   node scripts/bridge-pin.mjs --target <dir> --apply   validate the build, back up, write, read back
 *   node scripts/bridge-pin.mjs --restore <backup-dir>   put every file back from a backup
 *   node scripts/bridge-pin.mjs status                   version of each pinned location vs origin/main
 *
 * Rules: no symlink or junction is ever written (the pointer is a plain JSON file with the active sha;
 * settings carry the versioned path directly). Writes are atomic (temp file + rename) and every JSON file
 * is parsed again after writing. --apply refuses unless the target answers --mcp initialize, each hook
 * subcommand, and the hook benchmark. Open sessions keep their old MCP process until they restart; this
 * command does not stop anything.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const STALE_DAYS = 7;
export const HOOK_SUBCOMMANDS = [
  "arg-guard-hook",
  "egress-guard-hook",
  "delete-guard-hook",
  "rule-contract-hook",
  "usage-hook",
  "cursor-usage-hook",
];

/** Settings files that can hold bridge paths, relative to the home folder. */
export const PIN_FILES = [
  { id: "claude-hooks", rel: ".claude/settings.json", kind: "json" },
  { id: "claude-mcp", rel: ".claude.json", kind: "json" },
  { id: "cursor-hooks", rel: ".cursor/hooks.json", kind: "json" },
  { id: "cursor-mcp", rel: ".cursor/mcp.json", kind: "json" },
  { id: "codex-hooks", rel: ".codex/hooks.json", kind: "json" },
  { id: "codex-config", rel: ".codex/config.toml", kind: "toml" },
];

export const POINTER_REL = ".zenkit/bridge-current.json";
export const BACKUP_REL = ".zenkit/backups";

/** Paths this command does not change, with the reason. Printed in every plan and status. */
export const NOT_PINNED = [
  {
    what: "daemon (tarefa agendada ZenKitDaemonLoop)",
    path: "<home>/AppData/Local/ZenKit/loop-dist/dist/index.js",
    why: "a tarefa agendada guarda o caminho fora dos JSON: trocar exige schtasks, fora deste comando",
  },
  {
    what: "MCP de projeto (.mcp.json dentro de cada repositorio)",
    path: "<cada repositorio>/.mcp.json",
    why: "nao varrido: so os arquivos de PIN_FILES na pasta do usuario",
  },
  {
    what: "config TOML do Codex",
    path: ".codex/config.toml",
    why: "sem leitor TOML no repositorio: nao e reescrito, so listado quando referencia o bridge",
  },
];

// A path that ends in zenkit-bridge/dist/index.js (any separator, any drive). loop-dist paths do not match.
const BRIDGE_INDEX_RE = /((?:[A-Za-z]:)?[\\/][^\s"'<>|]*?zenkit-bridge[^\s"'<>|]*?)[\\/]dist[\\/]index\.js/g;

/** Every bridge path (dist/index.js) found in the string values of a parsed JSON document. */
export function findBridgeRefs(value, out = []) {
  if (typeof value === "string") {
    for (const m of value.matchAll(BRIDGE_INDEX_RE)) out.push(m[0].replace(/\\/g, "/"));
  } else if (Array.isArray(value)) {
    for (const item of value) findBridgeRefs(item, out);
  } else if (value && typeof value === "object") {
    for (const item of Object.values(value)) findBridgeRefs(item, out);
  }
  return out;
}

/** Rewrites every bridge path of a parsed JSON document to the target index path. */
export function rewriteBridgeRefs(value, targetIndex) {
  if (typeof value === "string") return value.replace(BRIDGE_INDEX_RE, () => targetIndex);
  if (Array.isArray(value)) return value.map((item) => rewriteBridgeRefs(item, targetIndex));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, rewriteBridgeRefs(item, targetIndex)]));
  }
  return value;
}

/** Key order and indent of the original file are kept, so the diff is only the path change. */
function detectIndent(text) {
  const m = text.match(/^[ \t]+(?=")/m);
  return m ? m[0] : 2;
}

export function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

/** Writes through a temp file in the same folder, then renames it over the target. */
export function writeFileAtomic(file, content) {
  const tmp = `${file}.bridge-pin-${process.pid}-${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, content, "utf8");
    renameSync(tmp, file);
  } catch (error) {
    try {
      unlinkSync(tmp);
    } catch {
      // The temp file may not exist; the original error is what matters.
    }
    throw error;
  }
}

function isLink(file) {
  try {
    return lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Reads the locations that exist under home. Missing files are reported, not created. */
export function readLocations(home) {
  return PIN_FILES.map((loc) => {
    const file = path.join(home, loc.rel);
    if (!existsSync(file)) return { ...loc, file, present: false };
    const text = readFileSync(file, "utf8");
    const parsed = loc.kind === "json" ? JSON.parse(text) : null;
    const refs = loc.kind === "json" ? findBridgeRefs(parsed) : [...text.matchAll(BRIDGE_INDEX_RE)].map((m) => m[0]);
    return { ...loc, file, present: true, text, parsed, refs: [...new Set(refs)] };
  });
}

/** Target build must be a real folder (not a link) with dist/index.js and package.json. */
export function checkTarget(target) {
  const dir = path.resolve(target);
  if (!existsSync(dir)) return { ok: false, reason: `pasta do build nao existe: ${dir}` };
  if (isLink(dir)) return { ok: false, reason: `o build e um link; use a pasta versionada real: ${dir}` };
  const index = path.join(dir, "dist", "index.js");
  if (!existsSync(index)) return { ok: false, reason: `falta dist/index.js em ${dir}` };
  return { ok: true, dir, index: index.replace(/\\/g, "/"), version: buildVersion(dir), sha: path.basename(dir) };
}

function buildVersion(dir) {
  try {
    return JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")).version ?? "sem versao";
  } catch {
    return "sem package.json";
  }
}

/** Plan: what would change, per location, and what stays as it is. */
export function planPin(home, target) {
  const build = checkTarget(target);
  if (!build.ok) throw new Error(build.reason);
  const locations = readLocations(home).map((loc) => {
    if (!loc.present) return { id: loc.id, file: loc.file, state: "nao existe", changes: [] };
    if (loc.kind === "toml") {
      return loc.refs.length
        ? { id: loc.id, file: loc.file, state: "not pinned (TOML)", refs: loc.refs, changes: [] }
        : { id: loc.id, file: loc.file, state: "sem referencia", changes: [] };
    }
    const changes = [...new Set(loc.refs)].filter((ref) => ref.replace(/\//g, "/") !== build.index).map((ref) => ({
      from: ref,
      to: build.index,
    }));
    if (!loc.refs.length) return { id: loc.id, file: loc.file, state: "sem referencia", changes: [] };
    return { id: loc.id, file: loc.file, state: changes.length ? "a fixar" : "ja no alvo", changes };
  });
  return { build, locations, notPinned: NOT_PINNED, pointer: path.join(home, POINTER_REL) };
}

export function formatPlan(plan, { applied = false } = {}) {
  const lines = [];
  lines.push(`bridge-pin ${applied ? "APLICADO" : "plano (dry run: nada foi escrito)"}`);
  lines.push(`alvo: ${plan.build.index}  versao ${plan.build.version}  sha ${plan.build.sha}`);
  for (const loc of plan.locations) {
    lines.push(`- ${loc.id}: ${loc.file} [${loc.state}]`);
    for (const change of loc.changes) lines.push(`    ${change.from}  ->  ${change.to}`);
  }
  lines.push(`ponteiro (JSON, sem link): ${plan.pointer}`);
  lines.push("nao fixado:");
  for (const item of plan.notPinned) lines.push(`  - ${item.what}: ${item.path} (${item.why})`);
  lines.push("Sessoes abertas mantem o processo MCP antigo ate reiniciar. Nada foi encerrado por este comando.");
  return lines.join("\n");
}

/** Real validation: MCP initialize, each hook subcommand, and the hook benchmark (median of 5). */
export async function validateBuild(index) {
  const checks = [];
  checks.push(await mcpInitialize(index));
  for (const hook of HOOK_SUBCOMMANDS) checks.push(await runChild(index, [hook], "{}", `hook ${hook}`));
  const bench = await benchHook(index);
  checks.push(bench);
  return { ok: checks.every((c) => c.ok), checks };
}

function runChild(index, args, input, label, timeoutMs = 30_000) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [index, ...args], { stdio: ["pipe", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => {
      child.kill();
      resolve({ ok: false, label, detail: "tempo esgotado" });
    }, timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ ok: false, label, detail: error.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, label, detail: code === 0 ? "exit 0" : `exit ${code}: ${stderr.slice(0, 200)}` });
    });
    child.stdin.end(input);
  });
}

function mcpInitialize(index) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [index, "--mcp"], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      resolve({ label: "mcp initialize", ...result });
    };
    const timer = setTimeout(() => finish({ ok: false, detail: "sem resposta do initialize em 20 s" }), 20_000);
    child.stdout.on("data", (chunk) => {
      out += chunk;
      for (const line of out.split("\n")) {
        if (!line.trim().startsWith("{")) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.id === 1 && msg.result?.protocolVersion) {
            finish({ ok: true, detail: `protocolo ${msg.result.protocolVersion}` });
            return;
          }
        } catch {
          // A partial line; wait for the rest.
        }
      }
    });
    child.on("error", (error) => finish({ ok: false, detail: error.message }));
    child.on("close", () => finish({ ok: false, detail: "processo encerrou antes do initialize" }));
    child.stdin.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "bridge-pin", version: "0" } },
      }) + "\n",
    );
  });
}

async function benchHook(index) {
  const times = [];
  for (let i = 0; i < 5; i++) {
    const start = Date.now();
    const run = await runChild(index, ["egress-guard-hook"], "{}", "bench egress-guard-hook");
    if (!run.ok) return { ok: false, label: "benchmark egress-guard-hook", detail: run.detail };
    times.push(Date.now() - start);
  }
  times.sort((a, b) => a - b);
  return { ok: true, label: "benchmark egress-guard-hook", detail: `mediana ${times[2]} ms em 5 execucoes` };
}

/** Writes the plan. Every JSON file is parsed again from disk; any mismatch throws. */
export function applyPin(home, target, { validate, now = () => new Date() } = {}) {
  return validate ? Promise.resolve(validate(checkTarget(target))).then((v) => writeAll(home, target, v, now)) : Promise.reject(new Error("validate obrigatorio"));
}

function writeAll(home, target, validation, now) {
  if (!validation.ok) {
    const failed = validation.checks.filter((c) => !c.ok).map((c) => `${c.label}: ${c.detail}`);
    throw new Error(`alvo reprovado, nada foi escrito:\n  ${failed.join("\n  ")}`);
  }
  const plan = planPin(home, target);
  const stamp = now().toISOString().replace(/[:.]/g, "-");
  const backupDir = path.join(home, BACKUP_REL, `bridge-pin-${stamp}`);
  mkdirSync(backupDir, { recursive: true });
  const manifest = { createdAt: now().toISOString(), files: [], pointerBefore: null };
  const pointerFile = plan.pointer;
  manifest.pointerBefore = existsSync(pointerFile) ? readFileSync(pointerFile, "utf8") : null;

  const jsonTargets = plan.locations.filter((loc) => loc.state === "a fixar");
  for (const loc of jsonTargets) {
    const backup = path.join(backupDir, `${loc.id}.bak`);
    copyFileSync(loc.file, backup);
    manifest.files.push({ id: loc.id, file: loc.file, backup, sha256: sha256(readFileSync(loc.file, "utf8")) });
  }
  writeFileSync(path.join(backupDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");

  const written = [];
  for (const loc of jsonTargets) {
    const current = readLocations(home).find((l) => l.id === loc.id);
    const indent = detectIndent(current.text);
    const next = JSON.stringify(rewriteBridgeRefs(current.parsed, plan.build.index), null, indent) + "\n";
    writeFileAtomic(loc.file, next);
    const back = JSON.parse(readFileSync(loc.file, "utf8"));
    if (JSON.stringify(back) !== JSON.stringify(rewriteBridgeRefs(current.parsed, plan.build.index))) {
      throw new Error(`releitura de ${loc.file} nao bateu com o esperado; restaure com --restore ${backupDir}`);
    }
    written.push(loc.file);
  }

  const pointer = { sha: plan.build.sha, version: plan.build.version, dir: plan.build.dir, pinnedAt: now().toISOString() };
  mkdirSync(path.dirname(pointerFile), { recursive: true });
  writeFileAtomic(pointerFile, JSON.stringify(pointer, null, 2) + "\n");
  JSON.parse(readFileSync(pointerFile, "utf8"));
  return { plan, written, backupDir, pointer: pointerFile };
}

/** Puts every file back from a backup made by applyPin, and restores the previous pointer content. */
export function restorePin(home, backupDir) {
  const manifest = JSON.parse(readFileSync(path.join(backupDir, "manifest.json"), "utf8"));
  const restored = [];
  for (const entry of manifest.files) {
    const bytes = readFileSync(entry.backup, "utf8");
    writeFileAtomic(entry.file, bytes);
    JSON.parse(readFileSync(entry.file, "utf8"));
    restored.push(entry.file);
  }
  const pointerFile = path.join(home, POINTER_REL);
  const pointerBytes = manifest.pointerBefore ?? JSON.stringify({ sha: null, restoredAt: new Date().toISOString() }, null, 2) + "\n";
  writeFileAtomic(pointerFile, pointerBytes);
  JSON.parse(readFileSync(pointerFile, "utf8"));
  return { restored, pointer: pointerFile };
}

/**
 * Status: the build behind each pinned location against origin/main. Exit 1 when the builds differ,
 * when a build is more than STALE_DAYS behind main, or when a date cannot be read (fail closed).
 */
export function statusPin(home, { mainInfo, buildCommitTime }) {
  const locations = readLocations(home);
  const rows = [];
  for (const loc of locations) {
    if (!loc.present || loc.kind !== "json") continue;
    const dirs = [...new Set(loc.refs.map((ref) => ref.replace(/[\\/]dist[\\/]index\.js$/, "")))];
    for (const dir of dirs) rows.push({ id: loc.id, file: loc.file, dir, sha: path.basename(dir) });
  }
  const main = mainInfo();
  const problems = [];
  if (rows.length === 0) problems.push("nenhuma referencia ao bridge nos arquivos fixados");
  const distinct = new Set(rows.map((r) => r.dir));
  if (distinct.size > 1) problems.push(`versoes diferentes: ${[...distinct].join(", ")}`);
  for (const row of rows) {
    const ts = buildCommitTime(row.sha);
    if (ts === null) {
      row.status = "data do build desconhecida";
      problems.push(`${row.id}: nao foi possivel ler a data do build ${row.sha}`);
      continue;
    }
    const days = (main.ts - ts) / 86400;
    row.status = days > STALE_DAYS ? `${Math.floor(days)} dias atras do main` : "em dia";
    if (days > STALE_DAYS) problems.push(`${row.id}: ${Math.floor(days)} dias atras do main (limite ${STALE_DAYS})`);
  }
  return { rows, main, problems, exit: problems.length ? 1 : 0, notPinned: NOT_PINNED };
}

export function formatStatus(result) {
  const lines = [`origin/main ${result.main.sha} versao ${result.main.version} (${new Date(result.main.ts * 1000).toISOString().slice(0, 10)})`];
  for (const row of result.rows) lines.push(`- ${row.id} (${row.file}): ${row.sha} ${row.status}`);
  lines.push("nao fixado:");
  for (const item of result.notPinned) lines.push(`  - ${item.what}: ${item.path}`);
  if (result.problems.length) lines.push(`PROBLEMAS (exit 1):\n  ${result.problems.join("\n  ")}`);
  else lines.push("ok (exit 0)");
  return lines.join("\n");
}

/** Real git lookups for status. Returns null for a commit that is not in the repository. */
export function gitInfo(repo) {
  const git = (args) => spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  return {
    mainInfo() {
      const sha = git(["rev-parse", "--short", "origin/main"]).stdout.trim();
      const ts = Number(git(["log", "-1", "--format=%ct", "origin/main"]).stdout.trim());
      const version = JSON.parse(git(["show", "origin/main:packages/zenkit-bridge/package.json"]).stdout || "{}").version ?? "?";
      return { sha, ts, version };
    },
    buildCommitTime(sha) {
      const out = git(["log", "-1", "--format=%ct", sha]);
      const ts = Number(out.stdout.trim());
      return out.status === 0 && Number.isFinite(ts) && ts > 0 ? ts : null;
    },
  };
}

function parseArgs(argv) {
  const opts = { cmd: "plan", target: null, apply: false, restore: null, home: os.homedir(), repo: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..") };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "status") opts.cmd = "status";
    else if (a === "--apply") opts.apply = true;
    else if (a === "--target") opts.target = argv[++i];
    else if (a === "--restore") opts.restore = argv[++i];
    else if (a === "--home") opts.home = argv[++i];
    else if (a === "--repo") opts.repo = argv[++i];
    else throw new Error(`argumento desconhecido: ${a}`);
  }
  return opts;
}

export async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.restore) {
    const r = restorePin(opts.home, opts.restore);
    console.log(`restaurado: ${r.restored.join(", ")}\nponteiro: ${r.pointer}\nSessoes abertas mantem o processo antigo ate reiniciar.`);
    return 0;
  }
  if (opts.cmd === "status") {
    const git = gitInfo(opts.repo);
    const result = statusPin(opts.home, git);
    console.log(formatStatus(result));
    return result.exit;
  }
  if (!opts.target) {
    console.error("uso: bridge-pin [status] | --target <build-dir> [--apply] | --restore <backup-dir>");
    return 2;
  }
  if (!opts.apply) {
    console.log(formatPlan(planPin(opts.home, opts.target)));
    return 0;
  }
  const build = checkTarget(opts.target);
  if (!build.ok) throw new Error(build.reason);
  const result = await applyPin(opts.home, opts.target, { validate: () => validateBuild(build.index) });
  console.log(formatPlan(result.plan, { applied: true }));
  console.log(`escritos: ${result.written.join(", ") || "nenhum"}\nbackup: ${result.backupDir}\nrestauracao: node scripts/bridge-pin.mjs --restore "${result.backupDir}"`);
  return 0;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(`bridge-pin: ${error.message}`);
      process.exit(1);
    },
  );
}
