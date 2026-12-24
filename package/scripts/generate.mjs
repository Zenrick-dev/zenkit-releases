#!/usr/bin/env node
/**
 * ZenKit dual-target generator (ADR-0001 guard-rail #3).
 *
 * Single source of truth = `kit/`. Emits consumable trees:
 *   - `<target>/.cursor/{rules,agents,skills,workflows,commands}`  (Cursor)
 *   - `<target>/.claude/{skills,agents,commands}` + CLAUDE.md       (Claude Code)
 *   - `<target>/AGENTS.md` ROOT                                    (Codex / Agent Skills; skipped when target is $HOME)
 *   - `<target>/.codex/AGENTS.md`                                 (Codex global)
 *   - `<target>/.agents/skills`  (Agent Skills spec — Codex, Gemini CLI,
 *     Copilot, OpenCode, Windsurf lêem este path ou um alias dele)
 *
 * No external deps. Pure copy + light frontmatter adaptation so the same
 * authored content serves Cursor, Claude Code, Codex and the Agent Skills spec
 * without duplicating the source in `kit/`.
 *
 * Cursor cost policy (hard): every agent under `.cursor/agents/` is rewritten
 * to `model: composer-2.5`. Fable / premium ids in kit source must never reach
 * Cursor (they burn included tokens). Claude agents keep kit frontmatter as-is.
 *
 * Usage: node scripts/generate.mjs [--target <dir>] [--bundle <nome>] [--plugins]
 *   sem --bundle: emite o kit inteiro (comportamento histórico)
 *   com --bundle: emite só skills/agentes daquele recorte (kit/bundles/<nome>.yaml)
 *   --plugins: emite pacotes nativos (Cursor + Claude + Agent Plugins) em plugins/
 */
import { existsSync } from "node:fs";
import { promises as fs } from "node:fs";
import { appendFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadBundleFiles, resolveBundle } from "./bundle.mjs";
import {
  activeLedger,
  beforeRemoveTracked,
  settleMode,
  copyFileTracked,
  lstatOrNull,
  mkdirTracked,
  writeFileTracked,
} from "./home-ledger.mjs";
import { extractRulesetCore } from "./ruleset-core.mjs";
import { applySlots, layerDirsFromEnv, loadLayers, loadModules, mergeSources } from "./layers.mjs";
import { resolveLayerSpecs } from "./layer-remote.mjs";
import {
  backupPathBeforeReplace,
  dirContentEqual,
  listFilesRecursive,
  writeFileWithBackup,
} from "./install-backup.mjs";
import {
  AGENT_PLUGIN_SCHEMA,
  AUTHOR,
  kitVersion,
  pluginId,
  storefrontBundles,
} from "./product.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const KIT = path.join(ROOT, "kit");
/** Only allowed Cursor agent model — see kit/rules/model-routing.mdc. */
const CURSOR_AGENT_MODEL = "composer-2.5";

/** Timing traces file-system cleanup, which is where Windows watchers bite. */
const dbg = (...parts) => {
  if (process.env.GEN_DEBUG) {
    try {
      appendFileSync(path.join(ROOT, "gen-debug.log"), `[gen ${Date.now() % 100000}] ${parts.join(" ")}\n`);
    } catch {
      // Diagnostics only: never fail the run.
    }
  }
};
dbg("module body loaded");

/**
 * Windows watchers (IDE/LSP/dev servers) pin handles on freshly generated
 * subtrees, so plain rm() fails with EPERM for minutes. fs.rm's own maxRetries
 * wedges indefinitely on this Windows/Node 20 combo, so fail fast and escalate:
 *   1. plain rm
 *   2. rename-then-rm — renames detach path-based watchers, and the renamed
 *      tree deletes fine (verified empirically)
 *   3. if even the rename of the parent is blocked (watcher holds the dir
 *      itself), clear every child the same way and reuse the now-empty parent
 */
/**
 * Windows checkouts of `kit/` carry the READONLY bit on directories (origin:
 * checkout artifact), which fs.copyFile propagates into generated trees and
 * fs.rm refuses to delete ("EPERM: operation not permitted, rmdir"). First
 * EPERM: strip the attribute recursively, then retry immediately.
 */
async function clearReadOnly(p) {
  const st = await fs.stat(p);
  // Owner bits only: clearing the read-only attribute never adds a group or other bit.
  await fs.chmod(p, st.isDirectory() ? (st.mode & 0o7777) | 0o700 : (st.mode & 0o7777) | 0o200);
  if (!st.isDirectory()) return;
  for (const entry of await fs.readdir(p, { withFileTypes: true })) {
    await clearReadOnly(path.join(p, entry.name));
  }
}

async function rmTree(p, { bestEffort = false } = {}) {
  let roCleared = false;
  for (let attempt = 0; ; attempt++) {
    dbg("rm", p, "attempt", attempt);
    try {
      await fs.rm(p, { recursive: true, force: true });
      dbg("rm ok", p);
      return true;
    } catch (err) {
      dbg("rm fail", p, err.code, "attempt", attempt);
      if ((err.code !== "EPERM" && err.code !== "EBUSY") || attempt > 7) {
        if (bestEffort) return false;
        throw err;
      }
      if (err.code === "EPERM" && !roCleared) {
        roCleared = true;
        try {
          await clearReadOnly(p);
          dbg("rm clearRO", p);
        } catch {
          // Attribute strip is best effort; the retry loop still applies.
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}

/** Removal the ledger sees first: the original is kept before the generator deletes it. */
async function removeTracked(p) {
  const ledger = activeLedger();
  // A link is replaced, never followed: its target is recorded and only the link goes.
  if (ledger && (await lstatOrNull(p))?.isSymbolicLink()) {
    await ledger.removeLink(p);
    return true;
  }
  await beforeRemoveTracked(p);
  return rmTreeResilient(p);
}

async function rmTreeResilient(p) {
  dbg("rmx enter", p);
  if (await rmTree(p, { bestEffort: true })) return true;

  const stale = `${p}.stale-${Date.now()}`;
  dbg("rmx rename", p, "->", stale);
  try {
    await fs.rename(p, stale);
  } catch {
    dbg("rmx parent-pinned, clearing children of", p);
    // Parent itself is pinned: detach and delete every child instead.
    let entries = [];
    try {
      entries = await fs.readdir(p, { withFileTypes: true });
      dbg("rmx children-of", p, entries.length);
    } catch {
      return true; // unreadable/gone — leave it to the next run
    }
    for (const entry of entries) {
      dbg("rmx child", path.join(p, entry.name));
      if (!(await rmTreeResilient(path.join(p, entry.name)))) {
        console.error(`generate: watcher lock survived cleanup of ${path.join(p, entry.name)}`);
      }
    }
    dbg("rmx final parent rm", p);
    await rmTree(p, { bestEffort: true }); // empty parent is fine to reuse
    return true;
  }
  dbg("rmx rm-stale", stale);
  if (!(await rmTree(stale, { bestEffort: true }))) {
    console.error(`generate: watcher lock held removal of stale tree: ${stale}`);
  }
  return true;
}

function parseArgs(argv) {
  let target = path.join(ROOT, ".preview");
  let bundle = null;
  let plugins = false;
  let dropRuleset = false;
  const layers = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--target" && argv[i + 1]) {
      target = path.resolve(argv[++i]);
    } else if (argv[i] === "--bundle" && argv[i + 1]) {
      bundle = argv[++i];
    } else if (argv[i] === "--layer" && argv[i + 1]) {
      layers.push(path.resolve(argv[++i]));
    } else if (argv[i] === "--plugins") {
      plugins = true;
    } else if (argv[i] === "--drop-ruleset") {
      dropRuleset = true;
    } else if (argv[i].startsWith("-")) {
      throw new Error(`flag desconhecida: ${argv[i]}`);
    }
  }
  return { target, bundle, plugins, layers, dropRuleset };
}

export const OWNED_MANIFEST = ".zenkit-owned.json";

/**
 * Remove the entries this generator is about to write plus the ones its last
 * run recorded in OWNED_MANIFEST, then record the new set. Anything else in the
 * folder belongs to someone else and stays.
 */
async function cleanOwned(dir, names, { preserve = null, backupStamp = null } = {}) {
  let previous = [];
  try {
    previous = JSON.parse(await fs.readFile(path.join(dir, OWNED_MANIFEST), "utf8")).entries ?? [];
  } catch {
    // First run with ownership tracking: only the current names are ours for sure.
  }
  const current = new Set(names);
  for (const name of new Set([...previous, ...names])) {
    if (typeof name !== "string" || !name || name !== path.basename(name) || name === "..") continue;
    if (preserve?.has(name)) continue;
    const entry = path.join(dir, name);
    if (backupStamp) {
      // Current names are rewritten by the writers, which back up the original
      // only when its content differs. Stale names have no writer: back them up here.
      if (current.has(name)) continue;
      // Home runs: the ledger keeps the original inside removeTracked, so no sibling copy.
      if (!activeLedger()) await backupPathBeforeReplace(entry, backupStamp);
    }
    await removeTracked(entry);
  }
  await mkdirTracked(dir, { recursive: true });
  await writeJson(path.join(dir, OWNED_MANIFEST), { generator: "zenkit", entries: [...names].sort() });
}

async function writeJson(file, obj) {
  await mkdirTracked(path.dirname(file), { recursive: true });
  await writeFileTracked(file, JSON.stringify(obj, null, 2) + "\n");
}

async function copyFileMaybeBackup(src, dst, backupStamp) {
  const raw = await fs.readFile(src, "utf8");
  await writeFileWithBackup(dst, raw, backupStamp ?? null);
}

async function copyTree(src, dst, backupStamp = null, { skip = null } = {}) {
  const prevDir = await lstatOrNull(dst);
  await mkdirTracked(dst, { recursive: true });
  // Dest dirs must stay writable: SOURCE dirs can carry READONLY, which would
  // make the next run's cleanup hit EPERM on Windows. Owner bits only, so a 0700
  // folder stays private and a 0500 folder becomes writable by its owner while installed.
  await settleMode(dst, "dir", { created: prevDir === null });
  for (const entry of await fs.readdir(src, { withFileTypes: true })) {
    if (skip?.has(entry.name)) continue;
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) await copyTree(s, d, backupStamp, { skip });
    else if (backupStamp) await copyFileMaybeBackup(s, d, backupStamp);
    else {
      await copyFileTracked(s, d);
    }
  }
}

/** Read frontmatter (--- ... ---) + body from a markdown file. */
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

/** Claude skills need a `description`; Cursor authoring may use `when_to_use`. */
function toClaudeSkill(text, name) {
  const { fm, body } = splitFrontmatter(text);
  const description = fm.description || fm.when_to_use || `ZenKit skill: ${name}`;
  const front = `---\nname: ${fm.name || name}\ndescription: ${description}\n---\n`;
  return front + (body.startsWith("\n") ? body : "\n" + body);
}

/**
 * Pin Cursor agent frontmatter to composer-2.5.
 * Fable (and any other non-composer pin) in kit source is a hard error — the
 * leak that burned Cursor included tokens (2026-07-26) came from agent YAML.
 */
function toCursorAgent(text, fileLabel) {
  const { fm, body, fmRaw } = splitFrontmatter(text);
  if (fmRaw == null) {
    throw new Error(`Cursor agent ${fileLabel}: missing YAML frontmatter`);
  }
  const declared = (fm.model || "").trim();
  if (/fable/i.test(declared)) {
    throw new Error(
      `Cursor policy violation: ${fileLabel} declares model '${declared}'. ` +
        `Fable is forbidden on Cursor (use 'inherit' in kit/; generator pins ${CURSOR_AGENT_MODEL}).`,
    );
  }
  if (declared && declared !== "inherit" && declared !== CURSOR_AGENT_MODEL) {
    throw new Error(
      `Cursor policy violation: ${fileLabel} declares model '${declared}'. ` +
        `Kit agents must use 'inherit' (Claude dual-target) or ${CURSOR_AGENT_MODEL}; ` +
        `generator always emits ${CURSOR_AGENT_MODEL} for .cursor/agents/.`,
    );
  }
  const lines = fmRaw.split("\n").map((line) => {
    if (/^model:\s*/.test(line)) return `model: ${CURSOR_AGENT_MODEL}`;
    return line;
  });
  if (!/^model:\s*/m.test(fmRaw)) {
    lines.push(`model: ${CURSOR_AGENT_MODEL}`);
  }
  const front = `---\n${lines.join("\n")}\n---\n`;
  return front + (body.startsWith("\n") ? body : "\n" + body);
}

/** Core skills (optionally filtered by a bundle) as name -> source dir. */
async function coreSkillSources(allowSkills) {
  const srcSkills = path.join(KIT, "skills");
  const sources = new Map();
  for (const entry of await fs.readdir(srcSkills, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (allowSkills && !allowSkills.has(entry.name)) continue;
    // An empty leftover dir (git keeps no empty dirs) is not a skill.
    if (!existsSync(path.join(srcSkills, entry.name, "SKILL.md"))) continue;
    sources.set(entry.name, path.join(srcSkills, entry.name));
  }
  return sources;
}

/** Core agents (optionally filtered by a bundle) as stem -> source file. */
async function coreAgentSources(allowAgents) {
  const srcAgents = path.join(KIT, "agents");
  const sources = new Map();
  for (const entry of await fs.readdir(srcAgents, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const stem = entry.name.replace(/\.md$/, "");
    if (allowAgents && !allowAgents.has(stem)) continue;
    sources.set(stem, path.join(srcAgents, entry.name));
  }
  return sources;
}

async function emitCursorAgentsTo(dstAgents, agentSources, backupStamp = null) {
  await mkdirTracked(dstAgents, { recursive: true });
  for (const [stem, srcFile] of agentSources) {
    const fileName = `${stem}.md`;
    const raw = await fs.readFile(srcFile, "utf8");
    const out = toCursorAgent(raw, fileName);
    const dest = path.join(dstAgents, fileName);
    if (backupStamp) await writeFileWithBackup(dest, out, backupStamp);
    else await writeFileTracked(dest, out);
    // Belt-and-suspenders: never emit fable into Cursor tree.
    if (/fable/i.test(out)) {
      throw new Error(`Cursor agent emit leaked 'fable' in ${fileName}`);
    }
    const { fm } = splitFrontmatter(out);
    if (fm.model !== CURSOR_AGENT_MODEL) {
      throw new Error(
        `Cursor agent ${fileName}: expected model ${CURSOR_AGENT_MODEL}, got '${fm.model}'`,
      );
    }
  }
}

async function emitCursorAgents(target, agentSources, backupStamp = null) {
  await emitCursorAgentsTo(path.join(target, ".cursor", "agents"), agentSources, backupStamp);
}

function normalizeText(text) {
  return text.replace(/\r\n/g, "\n");
}

async function adaptedSkillUnchanged(srcDir, dstDir, adaptedMd) {
  try {
    const cur = normalizeText(await fs.readFile(path.join(dstDir, "SKILL.md"), "utf8"));
    if (cur !== normalizeText(adaptedMd)) return false;
    for (const rel of await listFilesRecursive(srcDir)) {
      if (rel === "SKILL.md") continue;
      const ca = await fs.readFile(path.join(srcDir, rel));
      const cb = await fs.readFile(path.join(dstDir, rel));
      if (!ca.equals(cb)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function emitAdaptedSkills(dstSkills, skillSources, { backupStamp = null, preserve = null } = {}) {
  await mkdirTracked(dstSkills, { recursive: true });
  for (const [name, srcDir] of skillSources) {
    if (preserve?.has(name)) continue;
    const dstDir = path.join(dstSkills, name);
    const skillMd = path.join(srcDir, "SKILL.md");
    let adaptedMd = null;
    try {
      adaptedMd = toClaudeSkill(await fs.readFile(skillMd, "utf8"), name);
    } catch {
      /* skill without SKILL.md */
    }
    if (adaptedMd !== null && (await adaptedSkillUnchanged(srcDir, dstDir, adaptedMd))) {
      preserve?.add(name);
      continue;
    }
    if (backupStamp) await backupPathBeforeReplace(dstDir, backupStamp);
    await removeTracked(dstDir);
    await copyTree(srcDir, dstDir, backupStamp);
    // The directory was just rebuilt (and backed up above): the raw SKILL.md copied
    // by copyTree is not a user file, so overwrite it without a second backup.
    if (adaptedMd !== null) {
      await writeFileWithBackup(path.join(dstDir, "SKILL.md"), adaptedMd, null);
    }
  }
}

async function emitClaudeSkills(target, skillSources, opts = {}) {
  await emitAdaptedSkills(path.join(target, ".claude", "skills"), skillSources, opts);
}

async function emitAgentsSkills(target, skillSources, opts = {}) {
  await emitAdaptedSkills(path.join(target, ".agents", "skills"), skillSources, opts);
}

async function readRulesetAppend() {
  const rulesetSource = process.env.ZENKIT_RULESET_SOURCE;
  if (!rulesetSource) return "";
  try {
    await fs.access(rulesetSource);
  } catch {
    // A set variable is an intent: a missing file must not silently drop the ruleset.
    throw new Error(`ZENKIT_RULESET_SOURCE aponta para um arquivo que não existe: ${rulesetSource}`);
  }
  const sourceBody = await fs.readFile(rulesetSource, "utf8");
  const lockPath = path.join(path.dirname(rulesetSource), "ruleset.lock.json");
  let version = "unknown";
  try {
    const lock = JSON.parse(await fs.readFile(lockPath, "utf8"));
    if (lock.version != null && lock.version !== "") version = String(lock.version);
  } catch {
    /* lock optional */
  }
  const basename = path.basename(rulesetSource);
  const core = extractRulesetCore(sourceBody);
  if (core === null) {
    process.stderr.write(
      `[generate] ${basename}: seção esperada do núcleo não encontrada; anexando o ruleset inteiro.\n`,
    );
  }
  return (
    `\n\n---\n\n## Ruleset global (NexusCore v${version})\n\n` +
    (core === null
      ? `> Copiado de ${basename} pelo gerador. Fonte canônica: NexusCore \`agents/ruleset\`.\n\n`
      : `> Núcleo de ${basename} extraído pelo gerador. Fonte canônica: NexusCore \`agents/ruleset\`.\n\n`) +
    (core ?? sourceBody)
  );
}

/** Source named in the header of every entry point ZenKit writes: the full master or the public one. */
const GENERATED_FROM_FULL = "Gerado de `kit/rules/ZENKIT.mdc`";
const GENERATED_FROM_PUBLIC = "Gerado de `kit/masters/publico.mdc`";

/** True when the text carries a header ZenKit wrote, whichever master it was rendered from. */
export function isGeneratedByZenKit(text) {
  return text.includes(GENERATED_FROM_FULL) || text.includes(GENERATED_FROM_PUBLIC);
}

const MAPA_DEPLOY_TABLE_HEADING = "### Mapa de ambientes por serviço";
const MAPA_DEPLOY_RULESET_LINE =
  `${MAPA_DEPLOY_TABLE_HEADING}\n\n` +
  "Ambientes por serviço: Regra 15 do ruleset global (mapa completo e IaC).\n";

/** With ruleset inline, the deploy map table duplicates Regra 15 (DEM-NEX-FEA-257). */
export function shrinkMapaDeployForRuleset(body, rulesetAppend) {
  if (!rulesetAppend) return body;
  const start = body.indexOf(MAPA_DEPLOY_TABLE_HEADING);
  if (start < 0) return body;
  const afterHeading = start + MAPA_DEPLOY_TABLE_HEADING.length;
  const tail = body.slice(afterHeading);
  const nextSection = tail.search(/\n## |\n<!-- zenkit:slot/);
  const end = nextSection < 0 ? body.length : afterHeading + nextSection;
  return body.slice(0, start) + MAPA_DEPLOY_RULESET_LINE + body.slice(end);
}

function samePath(a, b) {
  const norm = (p) => path.resolve(p).replace(/[\\/]+$/, "");
  return process.platform === "win32"
    ? norm(a).toLowerCase() === norm(b).toLowerCase()
    : norm(a) === norm(b);
}

/**
 * A $HOME target must not get root AGENTS.md or GEMINI.md. Codex reads its
 * global from ~/.codex/AGENTS.md and Antigravity/Gemini reads ~/.gemini/GEMINI.md
 * (both emitted below), while Claude Code and OpenCode load ~/AGENTS.md as the
 * "project" file of any session opened in $HOME, next to ~/.claude/CLAUDE.md:
 * ZENKIT entered the context twice (DEM-ZEN-BUG-153).
 * Stale copies from older runs are removed only if this generator wrote them.
 */
async function dropHomeRootAgents(target) {
  for (const name of ["AGENTS.md", "GEMINI.md"]) {
    const rootFile = path.join(target, name);
    let content;
    try {
      content = await fs.readFile(rootFile, "utf8");
    } catch {
      continue;
    }
    if (isGeneratedByZenKit(content)) {
      await beforeRemoveTracked(rootFile);
      await fs.rm(rootFile, { force: true });
    }
  }
}

/**
 * A skill reference the install cannot resolve becomes the plain name: a recipe
 * (kit-lite, kit-engenharia) does not carry every skill the master rule cites,
 * and an agent should not go looking for a skill that is not there. `installed`
 * null means "no filter" (the full kit resolves every reference).
 */
export function unlinkAbsentSkills(text, installed) {
  if (!installed) return text;
  return text.replace(/@\[skills\/([a-z0-9-]+)\]/g, (ref, name) => (installed.has(name) ? ref : name));
}

const MASTER_FULL = path.join(KIT, "rules", "ZENKIT.mdc");
const MASTER_PUBLIC = path.join(KIT, "masters", "publico.mdc");

/**
 * Which master rule an install gets. A storefront kit (kind: storefront) with no
 * layers, no modules and no ruleset gets the short public text; every other
 * install keeps the full kit/rules/ZENKIT.mdc.
 */
export function masterFile({ bundleMeta = null, loadedLayers = [], rulesetAppend = "" } = {}) {
  const storefront = bundleMeta?.kind === "storefront";
  return storefront && loadedLayers.length === 0 && !rulesetAppend ? MASTER_PUBLIC : MASTER_FULL;
}

/** Cursor reads ZENKIT.mdc itself: write it with the slots filled, never with the markers. */
async function writeCursorMasterRule(rulesDir, layers = [], installed = null, backupStamp = null, masterPath = MASTER_FULL) {
  const master = await fs.readFile(masterPath, "utf8");
  // Layer sections arrive with their own line endings; keep the file in the kit's one.
  const rendered = unlinkAbsentSkills(applySlots(master.replace(/\r\n/g, "\n"), layers), installed);
  const eol = master.includes("\r\n") ? "\r\n" : "\n";
  const file = path.join(rulesDir, "ZENKIT.mdc");
  const out = rendered.replace(/\n/g, eol);
  if (backupStamp) await writeFileWithBackup(file, out, backupStamp);
  else await writeFileTracked(file, out);
}

const RULESET_HEADING = "\n## Ruleset global (";

/** Generated files that carry the ruleset section for this target. */
function rulesetCarriers(target, homeDir) {
  const files = [path.join(target, ".claude", "CLAUDE.md"), path.join(target, ".codex", "AGENTS.md")];
  if (samePath(target, homeDir)) files.push(path.join(target, ".gemini", "GEMINI.md"));
  return files;
}

/**
 * Refuses a run that would erase an installed ruleset section: without
 * ZENKIT_RULESET_SOURCE the section is simply not rendered, and the old silent
 * behavior wiped it from every agent's global rules (2026-12-01).
 */
export async function assertRulesetKept({ target, homeDir = os.homedir(), rulesetAppend, dropRuleset = false }) {
  if (rulesetAppend || dropRuleset) return;
  for (const file of rulesetCarriers(target, homeDir)) {
    const content = await fs.readFile(file, "utf8").catch(() => "");
    if (content.includes(RULESET_HEADING)) {
      throw new Error(
        `${file} tem a seção "Ruleset global", e esta rodada a apagaria: ZENKIT_RULESET_SOURCE não está definida. ` +
          "Defina a variável com o caminho do ruleset.source.md, ou passe --drop-ruleset para remover de propósito.",
      );
    }
  }
}

async function writeClaudeMd(
  target,
  homeDir = os.homedir(),
  layers = [],
  installed = null,
  rulesetAppend = "",
  backupStamp = null,
  masterPath = MASTER_FULL,
) {
  const atHome = samePath(target, homeDir);
  if (atHome) await dropHomeRootAgents(target);
  const master = await fs.readFile(masterPath, "utf8");
  let body = unlinkAbsentSkills(applySlots(splitFrontmatter(master).body, layers), installed);
  body = shrinkMapaDeployForRuleset(body, rulesetAppend);
  await mkdirTracked(path.join(target, ".claude"), { recursive: true });
  await mkdirTracked(path.join(target, ".codex"), { recursive: true });
  if (atHome) await mkdirTracked(path.join(target, ".gemini"), { recursive: true });
  // One rendered body, several consumer entry points (every platform reads the
  // same master): Claude Code reads .claude/CLAUDE.md; Codex and the Agent
  // Skills ecosystem read AGENTS.md at the target root; Codex global reads
  // ~/.codex/AGENTS.md and Antigravity/Gemini global reads ~/.gemini/GEMINI.md
  // when generate --target points at the home directory.
  const headers = [
    {
      file: path.join(target, ".claude", "CLAUDE.md"),
      title: "ZenKit — Claude Code",
      append: rulesetAppend,
    },
    ...(atHome ? [] : [{ file: path.join(target, "AGENTS.md"), title: "ZenKit — Codex" }]),
    ...(atHome
      ? [
          {
            file: path.join(target, ".gemini", "GEMINI.md"),
            title: "ZenKit \u2014 Antigravity / Gemini (global)",
            append: rulesetAppend,
          },
        ]
      : [{ file: path.join(target, "GEMINI.md"), title: "ZenKit \u2014 Antigravity / Gemini" }]),
    {
      file: path.join(target, ".codex", "AGENTS.md"),
      title: "ZenKit — Codex (global)",
      append: rulesetAppend,
    },
  ];
  const generatedFrom = masterPath === MASTER_PUBLIC ? GENERATED_FROM_PUBLIC : GENERATED_FROM_FULL;
  for (const { file, title, append } of headers) {
    const header =
      `# ${title}\n\n` +
      `> ${generatedFrom} (fonte única). Não editar à mão.\n\n`;
    const extra = append ?? "";
    const text = header + body.trimStart() + extra;
    if (backupStamp) await writeFileWithBackup(file, text, backupStamp);
    else await writeFileTracked(file, text);
  }
}

async function copySelectedSkillDirs(dstSkills, skillSources, { backupStamp = null, preserve = null } = {}) {
  await mkdirTracked(dstSkills, { recursive: true });
  for (const [name, srcDir] of skillSources) {
    const dest = path.join(dstSkills, name);
    if (preserve?.has(name) || (await dirContentEqual(srcDir, dest))) {
      preserve?.add(name);
      continue;
    }
    if (backupStamp) await backupPathBeforeReplace(dest, backupStamp);
    await removeTracked(dest);
    await copyTree(srcDir, dest, backupStamp);
  }
}

async function copySelectedAgents(dstAgents, agentSources, backupStamp = null) {
  await mkdirTracked(dstAgents, { recursive: true });
  for (const [stem, srcFile] of agentSources) {
    const dest = path.join(dstAgents, `${stem}.md`);
    const raw = await fs.readFile(srcFile, "utf8");
    if (backupStamp) await writeFileWithBackup(dest, raw, backupStamp);
    else await copyFileTracked(srcFile, dest);
  }
}

/**
 * Pacote nativo por recorte. Cursor e Claude não compartilham agents/:
 * Cursor pinna composer-2.5; Claude mantém o frontmatter do kit.
 */
export async function emitPluginPackage({ dest, bundle }) {
  if (!bundle) throw new Error("emitPluginPackage exige bundle");
  const byName = await loadBundleFiles();
  const meta = resolveBundle(bundle, byName);
  const id = pluginId(bundle);
  const version = await kitVersion();
  const description = meta.description || meta.title;
  const cursorDest = path.join(dest, "cursor");
  const claudeDest = path.join(dest, "claude");

  await removeTracked(dest);

  await writeJson(path.join(cursorDest, ".cursor-plugin", "plugin.json"), {
    name: id,
    description,
    version,
    author: AUTHOR,
  });
  for (const layer of ["rules", "workflows", "commands"]) {
    await copyTree(path.join(KIT, layer), path.join(cursorDest, layer));
  }
  await writeCursorMasterRule(path.join(cursorDest, "rules"), [], new Set(meta.skills));
  // Plugin packages ship the public core only: user layers stay private.
  const skillSources = await coreSkillSources(meta.skills);
  const agentSources = await coreAgentSources(meta.agents);
  await copySelectedSkillDirs(path.join(cursorDest, "skills"), skillSources);
  await emitCursorAgentsTo(path.join(cursorDest, "agents"), agentSources);

  await writeJson(path.join(claudeDest, ".claude-plugin", "plugin.json"), {
    name: id,
    description,
    version,
    author: AUTHOR,
  });
  await writeJson(path.join(claudeDest, "plugin.json"), {
    $schema: AGENT_PLUGIN_SCHEMA,
    name: id,
    description,
    version,
    author: AUTHOR,
  });
  await emitAdaptedSkills(path.join(claudeDest, "skills"), skillSources);
  await copySelectedAgents(path.join(claudeDest, "agents"), agentSources);
  await copyTree(path.join(KIT, "commands"), path.join(claudeDest, "commands"));

  // Third-party licenses require their notices to travel with every copy.
  for (const pkg of [cursorDest, claudeDest]) {
    for (const file of ["LICENSE", "NOTICE", "THIRD-PARTY-NOTICES.md"]) {
      await copyFileTracked(path.join(ROOT, file), path.join(pkg, file));
    }
    await copyTree(path.join(ROOT, "licenses"), path.join(pkg, "licenses"));
  }

  return { id, title: meta.title, description, cursorDest, claudeDest, meta };
}

export async function emitStorefrontPlugins(destRoot = path.join(ROOT, "plugins")) {
  const byName = await loadBundleFiles();
  const list = storefrontBundles(byName);
  if (list.length === 0) {
    throw new Error("nenhum bundle kind: storefront — nada a emitir como plugin");
  }
  await removeTracked(destRoot);
  const emitted = [];
  for (const b of list) {
    const one = await emitPluginPackage({
      dest: path.join(destRoot, b.name),
      bundle: b.name,
    });
    emitted.push(one);
    process.stdout.write(
      `  plugin ${one.id} (${b.name}) → ${path.join(destRoot, b.name)}\n`,
    );
  }
  return emitted;
}

export async function generateKit({
  target,
  bundle,
  homeDir = os.homedir(),
  layers,
  dropRuleset = false,
  backupStamp = null,
  quiet = false,
}) {
  // Check the ruleset before touching the target: a refusal must leave the install intact.
  const rulesetAppend = await readRulesetAppend();
  await assertRulesetKept({ target, homeDir, rulesetAppend, dropRuleset });

  let allowSkills = null;
  let allowAgents = null;
  let bundleMeta = null;
  if (bundle) {
    const byName = await loadBundleFiles();
    bundleMeta = resolveBundle(bundle, byName);
    allowSkills = bundleMeta.skills;
    allowAgents = bundleMeta.agents;
  }

  // Resolve layers before touching the target: a conflict must fail while the
  // existing install is still intact.
  const layerSpecs = layers === undefined ? layerDirsFromEnv() : layers;
  const userLayers = await loadLayers(await resolveLayerSpecs(layerSpecs));
  const { modules, unknown: unknownModules } = await loadModules(path.join(KIT, "modules"), userLayers);
  const loadedLayers = [...modules, ...userLayers];
  const skillSources = mergeSources(await coreSkillSources(allowSkills), loadedLayers, "skills");
  const agentSources = mergeSources(await coreAgentSources(allowAgents), loadedLayers, "agents");
  const coreRules = new Map(
    (await fs.readdir(path.join(KIT, "rules")))
      .filter((f) => f.endsWith(".mdc"))
      .map((f) => [f.slice(0, -".mdc".length), path.join(KIT, "rules", f)]),
  );
  const ruleSources = mergeSources(coreRules, loadedLayers, "rules");
  const masterPath = masterFile({ bundleMeta, loadedLayers, rulesetAppend });

  // Sweep rename-fallback detritus from previous runs (best effort).
  try {
    for (const entry of await fs.readdir(target, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.includes(".stale-")) {
        await removeTracked(path.join(target, entry.name));
      }
    }
  } catch {
    // Clean checkout: nothing to sweep yet.
  }

  // Clean only what this generator wrote. Never wipe the whole .claude/.cursor/
  // .agents dir (at $HOME it holds transcripts, settings, credentials, MCP config),
  // and not even a whole subtree: other tools share them (Cursor drops its own
  // skills in ~/.agents/skills).
  const kitEntries = async (dir) => fs.readdir(path.join(KIT, dir));
  const skillNames = [...skillSources.keys()];
  const agentFiles = [...agentSources.keys()].map((stem) => `${stem}.md`);
  const ruleFiles = [...new Set([...(await kitEntries("rules")), ...[...ruleSources.keys()].map((n) => `${n}.mdc`)])];
  const skillPreserveCursor = new Set();
  const skillPreserveAdapted = new Set();
  for (const [name, srcDir] of skillSources) {
    if (await dirContentEqual(srcDir, path.join(target, ".cursor", "skills", name))) {
      skillPreserveCursor.add(name);
    }
    const skillMd = path.join(srcDir, "SKILL.md");
    try {
      const adaptedMd = toClaudeSkill(await fs.readFile(skillMd, "utf8"), name);
      if (await adaptedSkillUnchanged(srcDir, path.join(target, ".claude", "skills", name), adaptedMd)) {
        skillPreserveAdapted.add(name);
      }
    } catch {
      /* sem SKILL.md */
    }
  }
  const owned = [
    [[".cursor", "rules"], ruleFiles],
    ...(await Promise.all(
      ["workflows", "commands"].map(async (d) => [[".cursor", d], await kitEntries(d)]),
    )),
    [[".cursor", "skills"], skillNames],
    [[".cursor", "agents"], agentFiles],
    [[".claude", "skills"], skillNames],
    [[".claude", "agents"], agentFiles],
    [[".claude", "commands"], await kitEntries("commands")],
    [[".agents", "skills"], skillNames],
  ];
  for (const [parts, names] of owned) {
    let preserve = null;
    if (parts[parts.length - 1] === "skills") {
      preserve = parts[0] === ".cursor" ? skillPreserveCursor : skillPreserveAdapted;
    }
    await cleanOwned(path.join(target, ...parts), names, { preserve, backupStamp });
  }
  await mkdirTracked(path.join(target, ".claude"), { recursive: true });
  await mkdirTracked(path.join(target, ".agents"), { recursive: true });

  // Cursor: rules/workflows/commands sempre; skills/agentes filtrados pelo bundle.
  for (const layer of ["rules", "workflows", "commands"]) {
    const skip = layer === "rules" ? new Set(["ZENKIT.mdc"]) : null;
    await copyTree(path.join(KIT, layer), path.join(target, ".cursor", layer), backupStamp, { skip });
  }
  for (const [name, src] of ruleSources) {
    if (src !== coreRules.get(name)) {
      const dest = path.join(target, ".cursor", "rules", `${name}.mdc`);
      const raw = await fs.readFile(src, "utf8");
      if (backupStamp) await writeFileWithBackup(dest, raw, backupStamp);
      else await copyFileTracked(src, dest);
    }
  }
  const installed = new Set(skillSources.keys());
  await writeCursorMasterRule(path.join(target, ".cursor", "rules"), loadedLayers, installed, backupStamp, masterPath);
  const adaptedOpts = { backupStamp, preserve: skillPreserveAdapted };
  await copySelectedSkillDirs(path.join(target, ".cursor", "skills"), skillSources, {
    backupStamp,
    preserve: skillPreserveCursor,
  });
  await emitCursorAgents(target, agentSources, backupStamp);
  await emitClaudeSkills(target, skillSources, adaptedOpts);
  await emitAgentsSkills(target, skillSources, adaptedOpts);
  await copySelectedAgents(path.join(target, ".claude", "agents"), agentSources, backupStamp);
  await copyTree(path.join(KIT, "commands"), path.join(target, ".claude", "commands"), backupStamp);
  await writeClaudeMd(target, homeDir, loadedLayers, installed, rulesetAppend, backupStamp, masterPath);

  const count = async (p) =>
    (await fs.readdir(p).catch(() => [])).filter((n) => n !== OWNED_MANIFEST).length;
  const bundleLine = bundleMeta
    ? `  bundle: ${bundleMeta.name} (${bundleMeta.title}) — ${allowSkills.size} skills, ${allowAgents.size} agents\n`
    : "  bundle: (kit inteiro)\n";
  const layerLine =
    (userLayers.length ? `  camadas: ${userLayers.map((l) => l.name).join(", ")}\n` : "") +
    (modules.length ? `  módulos: ${modules.map((m) => m.name).join(", ")}\n` : "") +
    (unknownModules.length
      ? `  módulos pedidos que o kit não traz (ignorados): ${unknownModules.join(", ")}\n`
      : "");
  if (!quiet) {
    process.stdout.write(
      `ZenKit generated -> ${target}\n` +
        bundleLine +
        layerLine +
        `  .cursor/skills: ${await count(path.join(target, ".cursor/skills"))}` +
        ` agents: ${await count(path.join(target, ".cursor/agents"))}` +
        ` rules: ${await count(path.join(target, ".cursor/rules"))}\n` +
        `  .claude/skills: ${await count(path.join(target, ".claude/skills"))}` +
        ` agents: ${await count(path.join(target, ".claude/agents"))}` +
        ` + CLAUDE.md\n` +
        `  .agents/skills: ${await count(path.join(target, ".agents/skills"))}` +
        ` (Codex / Gemini / Copilot / OpenCode / Windsurf)\n` +
        `  cursor agent model: ${CURSOR_AGENT_MODEL} (forced)\n`,
    );
  }
}

async function main() {
  dbg("main: parsed target/bundle start");
  const args = parseArgs(process.argv.slice(2));
  dbg("main: args parsed", JSON.stringify(args));
  if (args.plugins) {
    if (args.bundle) {
      const dest = path.join(ROOT, "plugins", args.bundle);
      process.stdout.write(`ZenKit plugin ${args.bundle} → ${dest}\n`);
      await emitPluginPackage({ dest, bundle: args.bundle });
      return;
    }
    process.stdout.write("ZenKit plugins → plugins/\n");
    await emitStorefrontPlugins();
    return;
  }
  await generateKit(args);
}

const invokedDirectly =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  main().catch((e) => {
    process.stderr.write(String(e?.stack || e) + "\n");
    process.exit(1);
  });
}
