#!/usr/bin/env node
/**
 * opencode-skills-dedup.mjs — builds a duplicate-free view of the machine's
 * external skills so `opencode` stops warning "duplicate skill name".
 *
 * WHY THIS EXISTS
 *   OpenCode auto-loads two external skill roots (`~/.agents/skills` and
 *   `~/.claude/skills`) and scans both recursively. On this machine the two
 *   roots mirror each other, and `~/.agents/skills/synced/<uuid>` holds a
 *   second copy of the marketplace bundle. Result: 290 SKILL.md files for 139
 *   unique names, so every boot logs a duplicate-skill warning per redundant
 *   file and pays the scan cost.
 *
 *   Deleting the duplicates from the home directories is destructive and
 *   irreversible without a backup. This script never deletes: it materializes
 *   an opt-in directory whose entries are junctions (Windows) / symlinks
 *   (POSIX) to exactly one copy of every skill name. OpenCode then scans that
 *   single tree (`skills.paths`) while the external roots stay untouched.
 *
 * USAGE
 *   node scripts/opencode-skills-dedup.mjs                 # dry-run report
 *   node scripts/opencode-skills-dedup.mjs --apply         # (re)build the view
 *   node scripts/opencode-skills-dedup.mjs --check         # exit 1 on duplicate
 *   node scripts/opencode-skills-dedup.mjs --out <dir>
 *   node scripts/opencode-skills-dedup.mjs --roots <a,b>
 *
 * REVERT
 *   rm -rf ~/.zenkit/opencode-lean/skills   (Windows: remove the folder)
 *   Nothing in ~/.agents or ~/.claude is modified.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_OUT = path.join(os.homedir(), ".zenkit", "opencode-lean", "skills");
export const DEFAULT_ROOTS = [
  path.join(os.homedir(), ".agents", "skills"),
  path.join(os.homedir(), ".claude", "skills"),
];

/** Reads the YAML frontmatter `name`, falling back to the directory name. */
export function skillNameFromFile(file) {
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8").slice(0, 4000);
  } catch {
    return null;
  }
  const m = /^---\s*[\r\n]+([\s\S]*?)[\r\n]+---/.exec(text.replace(/^\uFEFF/, ""));
  if (m) {
    const nameLine = /^name:\s*["']?([^\r\n"']+)["']?\s*$/m.exec(m[1]);
    if (nameLine) return nameLine[1].trim();
  }
  return path.basename(path.dirname(file));
}

/** Walks a root collecting every SKILL.md, skipping node_modules and dot dirs. */
export function scanSkills(root) {
  const out = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === "node_modules" || e.name === ".git") continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name === "SKILL.md") out.push(p);
    }
  };
  walk(root);
  return out;
}

/**
 * Groups skills by frontmatter name and keeps exactly one copy per name.
 * Deterministic priority: earlier root wins, then shortest path, then
 * lexicographic path. Returns { kept, duplicates }.
 */
export function planDedup(entries) {
  const groups = new Map();
  for (const entry of entries) {
    if (!entry.name) continue;
    if (!groups.has(entry.name)) groups.set(entry.name, []);
    groups.get(entry.name).push(entry);
  }
  const rank = (e) => [e.rootIndex, e.file.length, e.file];
  const kept = new Map();
  const duplicates = [];
  for (const [name, list] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    const sorted = [...list].sort((a, b) => {
      const ra = rank(a);
      const rb = rank(b);
      for (let i = 0; i < ra.length; i++) {
        if (ra[i] < rb[i]) return -1;
        if (ra[i] > rb[i]) return 1;
      }
      return 0;
    });
    kept.set(name, sorted[0]);
    if (sorted.length > 1) duplicates.push({ name, kept: sorted[0], dropped: sorted.slice(1) });
  }
  return { kept, duplicates };
}

/** Collects skills from roots, tagging each with root order. */
export function collectSkills(roots = DEFAULT_ROOTS) {
  const entries = [];
  roots.forEach((root, rootIndex) => {
    for (const file of scanSkills(root)) {
      entries.push({ root, rootIndex, file, name: skillNameFromFile(file) });
    }
  });
  return entries;
}

/**
 * Rebuilds `outDir` as a duplicate-free skill tree.
 *  - a skill directory with no nested SKILL.md becomes a junction to the source;
 *  - a "parent" skill directory (e.g. game-development, which also holds child
 *    skills) is copied without its child skill dirs, because scanning through a
 *    junction to that parent would rediscover the children as duplicates.
 * Refuses to touch a directory it did not create (no manifest.json) so a
 * mistyped --out cannot destroy real files.
 */
export function materialize(plan, outDir, { log = () => {} } = {}) {
  const manifestPath = path.join(outDir, "manifest.json");
  const previous = fs.existsSync(manifestPath)
    ? JSON.parse(fs.readFileSync(manifestPath, "utf8"))
    : null;

  if (fs.existsSync(outDir) && !previous) {
    const entries = fs.readdirSync(outDir);
    if (entries.length > 0) {
      throw new Error(
        `${outDir} already exists and is not a dedup view (no manifest.json). ` +
          `Refusing to modify it; pick another --out or move it away.`,
      );
    }
  }
  fs.mkdirSync(outDir, { recursive: true });

  // Remove only entries the previous manifest owns.
  if (previous?.skills) {
    for (const item of previous.skills) {
      const link = path.join(outDir, item.name);
      if (fs.lstatSync(link, { throwIfNoEntry: false })) {
        fs.rmSync(link, { recursive: item.type === "dir-copy", force: true });
      }
    }
  }

  const skills = [];
  for (const [name, entry] of [...plan.kept].sort(([a], [b]) => a.localeCompare(b))) {
    const targetDir = path.dirname(entry.file);
    const link = path.join(outDir, name);
    if (fs.lstatSync(link, { throwIfNoEntry: false })) {
      log(`skip existing ${name}`);
      continue;
    }
    const nested = nestedSkillDirs(targetDir, entry.file);
    if (nested.length > 0) {
      copyWithoutNested(targetDir, link, nested);
      skills.push({ name, target: targetDir, type: "dir-copy" });
    } else {
      fs.symlinkSync(targetDir, link, process.platform === "win32" ? "junction" : "dir");
      skills.push({ name, target: targetDir, type: "junction" });
    }
  }

  const manifest = {
    generatedAt: new Date().toISOString(),
    platform: process.platform,
    count: skills.length,
    roots: plan.roots || DEFAULT_ROOTS,
    skills,
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");

  // Fail-closed: a view with its own duplicates is not a dedup view.
  const viewPlan = planDedup(collectSkills([outDir]));
  if (viewPlan.duplicates.length > 0) {
    const names = viewPlan.duplicates.map((d) => d.name).join(", ");
    throw new Error(`dedup view still has duplicate names: ${names}`);
  }
  return manifest;
}

/** Nested skill dirs below `dir`, relative to it, excluding the skill's own file. */
function nestedSkillDirs(dir, ownFile) {
  const found = [];
  const walk = (d) => {
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === "node_modules" || e.name === ".git") continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name === "SKILL.md" && p !== ownFile) {
        found.push(path.relative(dir, path.dirname(p)));
      }
    }
  };
  walk(dir);
  return found;
}

/** Copies a skill directory while skipping the subtrees that hold child skills. */
function copyWithoutNested(srcDir, destDir, nested, base = srcDir) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const e of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".git") continue;
    const src = path.join(srcDir, e.name);
    const rel = path.relative(base, src);
    if (nested.some((d) => rel === d || rel.startsWith(d + path.sep))) continue;
    const dest = path.join(destDir, e.name);
    if (e.isDirectory()) copyWithoutNested(src, dest, nested, base);
    else if (e.isFile()) fs.copyFileSync(src, dest);
  }
}

/** True when `outDir` holds a complete dedup view with a manifest. */
export function hasDedupView(outDir) {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(outDir, "manifest.json"), "utf8"));
    return Array.isArray(manifest.skills) && manifest.skills.length > 0;
  } catch {
    return false;
  }
}

function parseArgs(argv) {
  const args = { apply: false, check: false, out: DEFAULT_OUT, roots: DEFAULT_ROOTS };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--apply") args.apply = true;
    else if (a === "--check") args.check = true;
    else if (a === "--out") args.out = argv[++i];
    else if (a === "--roots") args.roots = argv[++i].split(",").map((r) => r.trim()).filter(Boolean);
    else throw new Error(`unknown argument: ${a}`);
  }
  return args;
}

function isMain() {
  const a = process.argv[1];
  if (!a) return false;
  return fileURLToPath(import.meta.url) === path.resolve(a);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const entries = collectSkills(args.roots);
  const plan = planDedup(entries);
  plan.roots = args.roots;

  console.log(
    `scanned ${entries.length} SKILL.md, ${plan.kept.size} unique names, ` +
      `${plan.duplicates.length} duplicated names`,
  );
  for (const d of plan.duplicates) {
    console.log(`  DUP ${d.name}: keep ${d.kept.file}`);
    for (const x of d.dropped) console.log(`      drop ${x.file}`);
  }

  if (args.check) process.exit(plan.duplicates.length === 0 ? 0 : 1);
  if (!args.apply) {
    console.log(`dry-run only; pass --apply to rebuild ${args.out}`);
    return;
  }

  const manifest = materialize(plan, args.out);
  console.log(`dedup view ready: ${args.out} (${manifest.count} skills)`);
}

if (isMain()) {
  try {
    main();
  } catch (err) {
    console.error(`opencode-skills-dedup: ${err.message}`);
    process.exit(1);
  }
}
