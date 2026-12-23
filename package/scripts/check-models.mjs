#!/usr/bin/env node
/**
 * check-models.mjs — finds LLM model ids hard-coded in a repository and checks
 * each one against the provider's live model list, so a retired model is
 * reported here instead of as a 404 in production (DEM-ZNK-DEP-01).
 *
 * Usage: node scripts/check-models.mjs [--json] [repoDir...]
 * Keys (optional, read from env, never printed): ANTHROPIC_API_KEY,
 * OPENAI_API_KEY, GEMINI_API_KEY, DEEPSEEK_API_KEY, MOONSHOT_API_KEY.
 * A provider without a key is reported as "unverified", not as a failure.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Tests carry made-up ids on purpose (pricing tables, parser fixtures); only shipped code can 404.
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".venv", "venv", "__pycache__", "coverage", "tests", "test", "__tests__", "fixtures"]);
const TEST_FILE = /(^test_.*\.py$|_test\.py$|\.(test|spec)\.[cm]?[jt]sx?$)/;
const SCAN_EXT = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs", ".py", ".json", ".yaml", ".yml", ".toml", ".env", ".example", ".sh"]);
const SKIP_FILES = /(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|uv\.lock|poetry\.lock|CHANGELOG)/;
const MAX_FILE_BYTES = 512 * 1024;

export const PROVIDERS = {
  anthropic: {
    pattern: /\bclaude-(?:(?:opus|sonnet|haiku|fable)-)?\d[0-9a-z.-]*/g,
    key: "ANTHROPIC_API_KEY",
    list: async (key) =>
      (await getJson("https://api.anthropic.com/v1/models?limit=1000", {
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
      })).data.map((m) => m.id),
  },
  openai: {
    pattern: /\bgpt-\d[0-9a-z.-]*/g,
    key: "OPENAI_API_KEY",
    list: async (key) =>
      (await getJson("https://api.openai.com/v1/models", { authorization: `Bearer ${key}` })).data.map((m) => m.id),
  },
  google: {
    pattern: /\bgemini-\d[0-9a-z.-]*/g,
    key: "GEMINI_API_KEY",
    list: async (key) =>
      (await getJson("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000", {
        "x-goog-api-key": key,
      })).models.map((m) => m.name.replace(/^models\//, "")),
  },
  deepseek: {
    pattern: /\bdeepseek-(?:chat|reasoner|coder|v\d)[0-9a-z.-]*/g,
    key: "DEEPSEEK_API_KEY",
    list: async (key) =>
      (await getJson("https://api.deepseek.com/models", { authorization: `Bearer ${key}` })).data.map((m) => m.id),
  },
  moonshot: {
    pattern: /\b(?:kimi-k\d[0-9a-z.-]*|moonshot-v1-[0-9a-z-]+)/g,
    key: "MOONSHOT_API_KEY",
    list: async (key) =>
      (await getJson("https://api.moonshot.ai/v1/models", { authorization: `Bearer ${key}` })).data.map((m) => m.id),
  },
};

async function getJson(url, headers) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** Model ids per provider found in a text blob (trailing separators trimmed). */
export function extractModelIds(text) {
  const found = {};
  for (const [name, p] of Object.entries(PROVIDERS)) {
    for (const m of text.matchAll(p.pattern)) {
      const id = m[0].replace(/[.-]+$/, "");
      (found[name] ??= new Set()).add(id);
    }
  }
  return found;
}

/** An alias like claude-haiku-4-5 is live when a dated id extends it. */
export function isListed(id, listed) {
  return listed.some((l) => l === id || l.startsWith(`${id}-`));
}

function* files(dir) {
  for (const n of readdirSync(dir)) {
    if (SKIP_DIRS.has(n)) continue;
    const full = join(dir, n);
    const st = statSync(full);
    if (st.isDirectory()) yield* files(full);
    else if (st.size <= MAX_FILE_BYTES && !SKIP_FILES.test(n) && !TEST_FILE.test(n) && (SCAN_EXT.has(extname(n)) || n.startsWith(".env"))) yield full;
  }
}

/** { provider: { id: [file, ...] } } for one repository. */
export function scanRepo(root) {
  const usage = {};
  for (const f of files(root)) {
    const ids = extractModelIds(readFileSync(f, "utf8"));
    for (const [prov, set] of Object.entries(ids)) {
      for (const id of set) ((usage[prov] ??= {})[id] ??= []).push(relative(root, f));
    }
  }
  return usage;
}

export async function checkModels(roots, env = process.env, listFn = (p, key) => PROVIDERS[p].list(key)) {
  const usage = {};
  for (const root of roots) {
    for (const [prov, ids] of Object.entries(scanRepo(root))) {
      for (const [id, fs] of Object.entries(ids)) {
        ((usage[prov] ??= {})[id] ??= []).push(...fs.map((f) => `${root}:${f}`));
      }
    }
  }
  const report = { retired: [], unverified: [], ok: [] };
  for (const [prov, ids] of Object.entries(usage)) {
    const key = env[PROVIDERS[prov].key];
    let listed = null;
    let reason = `no ${PROVIDERS[prov].key}`;
    if (key) {
      try {
        listed = await listFn(prov, key);
      } catch (e) {
        reason = `model list failed: ${e.message}`;
      }
    }
    for (const [id, where] of Object.entries(ids)) {
      const row = { provider: prov, id, where: [...new Set(where)].slice(0, 5) };
      if (!listed) report.unverified.push({ ...row, reason });
      else if (isListed(id, listed)) report.ok.push(row);
      else report.retired.push(row);
    }
  }
  return report;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const args = process.argv.slice(2);
  const json = args.includes("--json");
  const targets = args.filter((a) => a !== "--json");
  const report = await checkModels((targets.length ? targets : ["."]).map((t) => resolve(t)));
  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    for (const r of report.retired) console.error(`  ⛔ ${r.provider} ${r.id} — not in the provider list (${r.where.join(", ")})`);
    for (const r of report.unverified) console.warn(`  ⚠️  ${r.provider} ${r.id} — unverified: ${r.reason}`);
    console.log(`models: ${report.ok.length} live, ${report.retired.length} retired, ${report.unverified.length} unverified`);
  }
  process.exit(report.retired.length > 0 ? 1 : 0);
}
