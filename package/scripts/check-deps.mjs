#!/usr/bin/env node
/**
 * check-deps.mjs — every dependency needs an upper bound on its major version
 * and every project needs a lockfile. A floating `mcp>=1.0` once took Kyron
 * down on a cold build (DEM-ZNK-DEP-01); this gate fails before that happens.
 *
 * Usage: node scripts/check-deps.mjs [repoDir...]   (default: cwd)
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const NPM_LOCKS = ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"];
const PY_LOCKS = ["uv.lock", "poetry.lock", "pdm.lock", "Pipfile.lock", "requirements.lock"];
const NPM_SECTIONS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".venv", "venv", "__pycache__"]);

/** True when an npm range cannot float to a new major. */
export function npmSpecBounded(spec) {
  const s = String(spec).trim();
  if (/^(workspace:|file:|link:|git|github:|https?:|npm:)/.test(s)) return true;
  if (s === "" || s === "*" || /^(latest|next|x)$/i.test(s)) return false;
  return s.split("||").every((part) => {
    const p = part.trim();
    if (p === "" || p === "*" || /^x$/i.test(p)) return false;
    if (/^[~^]/.test(p)) return true;
    if (/</.test(p)) return true;
    if (/^>/.test(p)) return false;
    // Bare versions: 1, 1.x, 1.2.x, 1.2.3 all stay inside one major.
    return /^=?v?\d+(\.(\d+|x|\*))*([-+].*)?$/i.test(p) || /^\d+(\.\d+)*\s+-\s+\d/.test(p);
  });
}

/** True when a PEP 508 requirement cannot float to a new major. */
export function pySpecBounded(req) {
  const r = String(req).split(";")[0].trim();
  if (r === "" || r.startsWith("#") || r.startsWith("-")) return true;
  if (/\s@\s/.test(r)) return true; // direct URL reference
  const spec = r.replace(/^[A-Za-z0-9._-]+(\[[^\]]*\])?/, "").trim();
  if (spec === "") return false;
  return /<|~=|===?/.test(spec);
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function workspaceDirs(root, pkg) {
  const globs = Array.isArray(pkg?.workspaces) ? pkg.workspaces : pkg?.workspaces?.packages ?? [];
  const dirs = [];
  for (const g of globs) {
    if (!g.endsWith("/*")) {
      dirs.push(join(root, g));
      continue;
    }
    const base = join(root, g.slice(0, -2));
    if (!existsSync(base)) continue;
    for (const d of readdirSync(base)) {
      const full = join(base, d);
      if (statSync(full).isDirectory()) dirs.push(full);
    }
  }
  return dirs;
}

/** Quoted strings inside every `<key> = [ ... ]` array of a pyproject. */
export function pyprojectRequirements(text) {
  const reqs = [];
  const arrays = text.matchAll(/^\s*([A-Za-z0-9_-]+)\s*=\s*\[((?:[^\[\]"'#]|"[^"]*"|'[^']*'|#[^\n]*)*)\]/gm);
  for (const m of arrays) {
    const before = text.slice(0, m.index);
    const header = [...before.matchAll(/^\s*\[([^\]]+)\]\s*$/gm)].pop()?.[1] ?? "";
    const isDeps =
      (header === "project" && m[1] === "dependencies") ||
      header === "project.optional-dependencies" ||
      header === "dependency-groups";
    if (!isDeps) continue;
    for (const q of m[2].replace(/#[^\n]*/g, "").matchAll(/"([^"]+)"|'([^']+)'/g)) reqs.push(q[1] ?? q[2]);
  }
  return reqs;
}

function requirementsFiles(root) {
  return readdirSync(root).filter((f) => /^requirements.*\.(txt|in)$/.test(f));
}

function isPinnedRequirementsFile(path) {
  const lines = readFileSync(path, "utf8")
    .split("\n")
    .map((l) => l.split("#")[0].trim())
    .filter((l) => l && !l.startsWith("-"));
  return lines.length > 0 && lines.every((l) => /==/.test(l) || /\s@\s/.test(l));
}

/** Returns a list of human-readable problems for one repository. */
export function checkRepo(root) {
  const problems = [];
  const rel = (p) => relative(root, p) || ".";

  const rootPkg = readJson(join(root, "package.json"));
  if (rootPkg) {
    if (!NPM_LOCKS.some((f) => existsSync(join(root, f)))) {
      problems.push(`package.json: missing lockfile (${NPM_LOCKS.join(" | ")})`);
    }
    for (const dir of [root, ...workspaceDirs(root, rootPkg)]) {
      const pkg = dir === root ? rootPkg : readJson(join(dir, "package.json"));
      if (!pkg) continue;
      for (const section of NPM_SECTIONS) {
        for (const [name, spec] of Object.entries(pkg[section] ?? {})) {
          if (!npmSpecBounded(spec)) {
            problems.push(`${rel(join(dir, "package.json"))}: ${section}.${name} "${spec}" has no major cap`);
          }
        }
      }
    }
  }

  const pyproject = join(root, "pyproject.toml");
  const reqFiles = requirementsFiles(root);
  if (existsSync(pyproject)) {
    for (const req of pyprojectRequirements(readFileSync(pyproject, "utf8"))) {
      if (!pySpecBounded(req)) problems.push(`pyproject.toml: "${req}" has no major cap`);
    }
  }
  for (const f of reqFiles) {
    for (const line of readFileSync(join(root, f), "utf8").split("\n")) {
      const req = line.split("#")[0].trim();
      if (req && !pySpecBounded(req)) problems.push(`${f}: "${req}" has no major cap`);
    }
  }
  if (existsSync(pyproject) || reqFiles.length > 0) {
    const locked =
      PY_LOCKS.some((f) => existsSync(join(root, f))) ||
      reqFiles.some((f) => f.endsWith(".txt") && isPinnedRequirementsFile(join(root, f)));
    if (!locked) problems.push(`python: missing lockfile (${PY_LOCKS.join(" | ")} or fully pinned requirements*.txt)`);
  }
  return problems;
}

/** Nested projects (e.g. ops/<tool>/package.json) are checked too. */
export function projectRoots(root, depth = 3) {
  const roots = [];
  const walk = (dir, d) => {
    const names = readdirSync(dir);
    if (names.includes("package.json") || names.includes("pyproject.toml")) roots.push(dir);
    if (d === 0) return;
    for (const n of names) {
      if (SKIP_DIRS.has(n) || n.startsWith(".")) continue;
      const full = join(dir, n);
      if (statSync(full).isDirectory()) walk(full, d - 1);
    }
  };
  walk(root, depth);
  // Workspace members are covered by their root's check.
  return roots.filter((r) => !roots.some((o) => o !== r && r.startsWith(o) && readJson(join(o, "package.json"))?.workspaces));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const targets = process.argv.slice(2).length ? process.argv.slice(2) : ["."];
  let total = 0;
  for (const t of targets) {
    const repo = resolve(t);
    for (const root of projectRoots(repo)) {
      const problems = checkRepo(root);
      total += problems.length;
      for (const p of problems) console.error(`  - ${relative(repo, root) || "."}: ${p}`);
    }
  }
  if (total > 0) {
    console.error(`⛔ ${total} dependency problem(s). Cap every dependency below its next major and commit a lockfile.`);
    process.exit(1);
  }
  console.log("✅ every dependency has a major cap and every project has a lockfile.");
}
