#!/usr/bin/env node
/**
 * zenkit doctor — o kit está pronto para alguém se servir sozinho?
 * Falha fechada: ausência de recorte lite, skill proibida no lite, ou
 * carimbo de validade faltando em fiscal/LGPD reprova.
 *
 *   node scripts/doctor.mjs
 */
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateKit, emitPluginPackage, isGeneratedByZenKit, masterFile } from "./generate.mjs";
import { loadBundleFiles, resolveBundle } from "./bundle.mjs";
import { applySlots } from "./layers.mjs";
import { levelTwoHeadings, missingHeadings } from "./ruleset-core.mjs";
import { STAMPED, stampProblems } from "./content-checks.mjs";
import { expectedMarketplaces, marketplacePaths } from "./marketplace.mjs";
import { pluginId } from "./product.mjs";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { installedHookProblems } from "./doctor-hooks.mjs";

// doctor checks the public core: the operator's own layers stay out of its scratch installs.
delete process.env.ZENKIT_LAYERS;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LITE_FORBIDDEN = [
  "negocio-fiscal",
  "negocio-privacidade",
  "negocio-agenda",
  "rust-pro",
];

let failed = 0;

function ok(msg) {
  process.stdout.write(`  [OK ] ${msg}\n`);
}
function fail(msg) {
  process.stdout.write(`  [FALHA] ${msg}\n`);
  failed += 1;
}
function warn(msg) {
  process.stdout.write(`  [AVISO] ${msg}\n`);
}

async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

const norm = (s) => s.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");

/** Every file the generator WOULD emit must exist in the target and match. */
async function compareTree(expectedDir, actualDir) {
  const missing = [];
  const differ = [];
  let expectedCount = 0;

  async function countFiles(dir) {
    let n = 0;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return 0;
    }
    for (const e of entries) {
      if (e.isDirectory()) n += await countFiles(path.join(dir, e.name));
      else n += 1;
    }
    return n;
  }

  async function walk(dir, rel) {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const r = rel ? path.join(rel, e.name) : e.name;
      if (e.isDirectory()) {
        await walk(path.join(dir, e.name), r);
        continue;
      }
      expectedCount += 1;
      const actual = path.join(actualDir, r);
      if (!(await exists(actual))) {
        missing.push(r);
        continue;
      }
      const a = norm(await fs.readFile(path.join(dir, e.name), "utf8").catch(() => "\u0000"));
      const b = norm(await fs.readFile(actual, "utf8").catch(() => "\u0001"));
      if (a !== b) differ.push(r);
    }
  }
  await walk(expectedDir, "");
  return { missing, differ, expectedCount, actualCount: await countFiles(actualDir) };
}

/**
 * Reverse check: every file DEPLOYED that the kit also defines must match what
 * the generator would emit for that same path. Files the kit does not define are
 * not ours (synced skills); kit files that are not deployed are not a drift —
 * the target may legitimately run a smaller bundle. This is what covers agents
 * that arrive outside a bundle.
 */
async function compareDeployed(actualDir, expectedDir) {
  const differ = [];
  const outside = [];
  let compared = 0;

  async function walk(dir, rel) {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const r = rel ? path.join(rel, e.name) : e.name;
      if (e.isDirectory()) {
        await walk(path.join(dir, e.name), r);
        continue;
      }
      const exp = path.join(expectedDir, r);
      if (!(await exists(exp))) {
        outside.push(r);
        continue;
      }
      compared += 1;
      const a = norm(await fs.readFile(exp, "utf8").catch(() => "\u0000"));
      const b = norm(await fs.readFile(path.join(dir, e.name), "utf8").catch(() => "\u0001"));
      if (a !== b) differ.push(r);
    }
  }
  await walk(actualDir, "");
  return { differ, outside, compared };
}

// Drift guard: a deployed copy that claims to be the source but is not is the
// failure mode this kit already paid for twice (2026-11-04: ZENKIT.mdc 2 weeks
// stale, social-automation.mdc missing 38 lines, model-routing.mdc ahead of kit).
// Opt-in, because only the caller knows where the target lives and which
// bundle it was installed with.
//   node scripts/doctor.mjs --drift <target-dir> [--layer <dir>]... [--bundle <nome>]
// Regras são sempre comparadas. Agents/skills exigem --bundle, porque o alvo
// pode ter recebido um recorte menor (lite) ou skills extras legítimas.
// The public core must not carry the owner's infrastructure (ADR-0004): that
// lives in their private layer. Zenrick product names may appear only in the
// product modules (kit/modules/, off by default). The owner's own hosts and
// accounts must appear nowhere in what ships, and that list is itself private:
// it is read from ZENKIT_BRAND_BLOCKLIST or ~/.zenkit/brand-blocklist.txt (one
// term per line), never written in this file, which is published.
const PRODUCT_NAMES = /NexusCore|Kyron/gi;
const BRAND_CEILING = {};

async function personalBlocklist() {
  const file = process.env.ZENKIT_BRAND_BLOCKLIST || path.join(os.homedir(), ".zenkit", "brand-blocklist.txt");
  const raw = await fs.readFile(file, "utf8").catch(() => null);
  const terms = (raw ?? "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith("#"));
  if (!terms.length) return null;
  return new RegExp(terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "gi");
}

async function kitTextFiles(dir, rel = "kit") {
  const out = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    const r = `${rel}/${entry.name}`;
    if (entry.isDirectory()) out.push(...(await kitTextFiles(p, r)));
    else if (/\.(md|mdc|mjs|js|ts|json|ya?ml|txt|sh|ps1|py)$/i.test(entry.name)) out.push([r, p]);
  }
  return out;
}

/** What the npm package ships besides kit/: scripts (minus tests) and the root documents. */
async function shippedNonKitFiles() {
  const scripts = (await kitTextFiles(path.join(ROOT, "scripts"), "scripts")).filter(
    ([rel]) => !/\.test\.mjs$|\.sh$|\/fixtures\//.test(rel),
  );
  const root = [];
  for (const f of ["README.md", "INSTALL.md", "TERMS.md", "NOTICE", "THIRD-PARTY-NOTICES.md"]) {
    if (await exists(path.join(ROOT, f))) root.push([f, path.join(ROOT, f)]);
  }
  return [...scripts, ...root];
}

async function checkPersonalBrands() {
  let total = 0;
  let clean = true;
  const seen = new Set();
  const personal = await personalBlocklist();
  if (!personal) {
    warn("lista privada de marcas pessoais ausente (ZENKIT_BRAND_BLOCKLIST ou ~/.zenkit/brand-blocklist.txt); só nomes de produto conferidos");
  }
  for (const [rel, file] of await shippedNonKitFiles()) {
    const hits = personal ? ((await fs.readFile(file, "utf8")).match(personal) ?? []).length : 0;
    if (hits) {
      clean = false;
      fail(`${rel}: ${hits} menção(ões) à infraestrutura do dono num arquivo que vai no pacote`);
    }
  }
  for (const [rel, file] of await kitTextFiles(path.join(ROOT, "kit"))) {
    const text = await fs.readFile(file, "utf8");
    const inModule = rel.startsWith("kit/modules/");
    const productText = rel === "kit/base-manifest.json" ? text.replace(/kit\/modules\/nexuscore/gi, "") : text;
    const hits =
      (personal ? (text.match(personal) ?? []).length : 0) +
      (inModule ? 0 : (productText.match(PRODUCT_NAMES) ?? []).length);
    if (hits === 0) continue;
    total += hits;
    seen.add(rel);
    const ceiling = BRAND_CEILING[rel];
    if (!ceiling) {
      clean = false;
      fail(`${rel}: ${hits} menção(ões) à infraestrutura do dono no núcleo público (vai na camada privada)`);
    } else if (hits > ceiling.max) {
      clean = false;
      fail(`${rel}: ${hits} menções, teto ${ceiling.max} (${ceiling.plan}); o teto só desce`);
    } else if (hits < ceiling.max) {
      warn(`${rel}: ${hits} menções, abaixo do teto ${ceiling.max}; baixe o teto em BRAND_CEILING`);
    }
  }
  for (const rel of Object.keys(BRAND_CEILING)) {
    if (!seen.has(rel)) warn(`${rel}: sem menções; remova a entrada de BRAND_CEILING`);
  }
  if (clean) {
    ok(`núcleo sem marca pessoal (nomes de produto só em kit/modules; ${total} fora disso)`);
  }

  const modulesDir = path.join(ROOT, "kit", "modules");
  const names = (await fs.readdir(modulesDir, { withFileTypes: true }).catch(() => []))
    .filter((e) => e.isDirectory())
    .map((e) => e.name);
  const broken = [];
  for (const name of names) {
    const manifest = await fs.readFile(path.join(modulesDir, name, "zenkit-layer.yaml"), "utf8").catch(() => "");
    if (!new RegExp(`^name:\\s*${name}\\s*$`, "m").test(manifest)) broken.push(name);
  }
  if (broken.length) fail(`módulo sem zenkit-layer.yaml com name igual à pasta: ${broken.join(", ")}`);
  else ok(`módulos do produto: ${names.join(", ") || "nenhum"}`);
}

/** Every rule the kit can install: core rules plus each product module's rules. */
async function kitRuleSources() {
  const sources = new Map();
  const core = path.join(ROOT, "kit", "rules");
  for (const f of await fs.readdir(core)) if (f.endsWith(".mdc")) sources.set(f, { file: path.join(core, f), module: null });
  const modulesDir = path.join(ROOT, "kit", "modules");
  for (const e of await fs.readdir(modulesDir, { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory()) continue;
    const dir = path.join(modulesDir, e.name, "rules");
    for (const f of await fs.readdir(dir).catch(() => [])) {
      if (f.endsWith(".mdc")) sources.set(f, { file: path.join(dir, f), module: e.name });
    }
  }
  return sources;
}

/**
 * The master a target should carry when no layers are declared. A storefront
 * target (kind: storefront, no layers, no ruleset) carries kit/masters/publico.mdc.
 * With --bundle the bundle's kind decides. Without it, a live ZENKIT.mdc that is
 * byte-equal to the public text is the storefront signal.
 */
async function expectedMasterPath(argv, dstDir, targetRoot) {
  const bi = argv.indexOf("--bundle");
  const bundleName = bi === -1 ? null : argv[bi + 1];
  const claudeMd = await fs.readFile(path.join(targetRoot, ".claude", "CLAUDE.md"), "utf8").catch(() => "");
  const rulesetAppend = claudeMd.includes("## Ruleset global (NexusCore v") ? "installed" : "";
  if (bundleName) {
    const bundleMeta = resolveBundle(bundleName, await loadBundleFiles());
    return masterFile({ bundleMeta, loadedLayers: [], rulesetAppend });
  }
  // No bundle named: the live copy decides. Byte-equal public text means a storefront install.
  const publicPath = masterFile({ bundleMeta: { kind: "storefront" }, loadedLayers: [], rulesetAppend });
  const live = await fs.readFile(path.join(dstDir, "ZENKIT.mdc"), "utf8").catch(() => null);
  const publicText = await fs.readFile(publicPath, "utf8");
  const isPublic = !rulesetAppend && live !== null && norm(applySlots(live)) === norm(applySlots(publicText));
  return isPublic ? publicPath : masterFile({});
}

async function checkRuleDrift(argv) {
  const i = argv.indexOf("--drift");
  if (i === -1) return;
  const target = argv[i + 1];
  if (!target) {
    fail("--drift sem diretório alvo");
    return;
  }
  const targetRoot = path.resolve(target);

  const dstDir = path.join(targetRoot, ".cursor", "rules");
  if (!(await exists(dstDir))) {
    fail(`drift: ${dstDir} não existe (alvo não instalado?)`);
    return;
  }
  const sources = await kitRuleSources();
  const srcFiles = [...sources].filter(([, s]) => !s.module).map(([f]) => f).sort();
  // --drift honors layers only when declared via repeatable --layer DIR. The
  // generate.mjs CLI ignores ZENKIT_LAYERS, so a target generated without --layer
  // is compared against the unlayered core master regardless of the environment.
  const layerArgs = [];
  for (let j = 0; j < argv.length; j++) {
    if (argv[j] !== "--layer") continue;
    const value = argv[j + 1];
    if (!value || value.startsWith("--")) {
      fail("--layer sem diretório");
      return;
    }
    layerArgs.push(value);
    j += 1;
  }
  const layerSpecs = layerArgs;
  const layered = layerSpecs.length > 0;

  const dstFiles = (await fs.readdir(dstDir)).filter((f) => f.endsWith(".mdc")).sort();
  // Ownership manifest: extra .mdc files outside the manifest belong to another
  // generator (e.g. the NexusCore ruleset carrier) and must not fail the drift.
  // Without a readable manifest we stay fail-closed: every extra is ZenKit drift.
  let ownedEntries = null;
  try {
    const manifest = JSON.parse(await fs.readFile(path.join(dstDir, ".zenkit-owned.json"), "utf8"));
    if (Array.isArray(manifest?.entries)) ownedEntries = new Set(manifest.entries);
  } catch {
    // No manifest or malformed JSON: keep treating every extra rule as drift.
  }
  let expectedTmp = null;
  let expectedMaster;
  let missing;
  let extra;
  let foreign = [];
  let differ;
  if (layered) {
    // A layered target renders ZENKIT.mdc with its layer sections and may replace
    // rules listed in override. The reference is what the generator emits for the
    // same declared layers, compared against the whole live .cursor/rules tree.
    expectedTmp = await fs.mkdtemp(path.join(os.tmpdir(), "zenkit-drift-layers-"));
    await generateKit({ target: expectedTmp, layers: layerSpecs, quiet: true });
    const expectedDir = path.join(expectedTmp, ".cursor", "rules");
    const expectedFiles = (await fs.readdir(expectedDir)).filter((f) => f.endsWith(".mdc")).sort();
    expectedMaster = await fs.readFile(path.join(expectedDir, "ZENKIT.mdc"), "utf8");
    missing = expectedFiles.filter((f) => !dstFiles.includes(f));
    const extraCandidates = dstFiles.filter((f) => !expectedFiles.includes(f));
    if (ownedEntries) {
      extra = extraCandidates.filter((f) => ownedEntries.has(f));
      foreign = extraCandidates.filter((f) => !ownedEntries.has(f));
    } else {
      extra = extraCandidates;
    }
    differ = [];
    for (const f of expectedFiles.filter((f) => dstFiles.includes(f))) {
      const a = norm(await fs.readFile(path.join(expectedDir, f), "utf8"));
      const b = norm(await fs.readFile(path.join(dstDir, f), "utf8"));
      if (a !== b) differ.push(f);
    }
    if (!missing.length && !extra.length && !differ.length) {
      ok(`drift: ${expectedFiles.length} regras idênticas entre kit+camadas e ${dstDir}`);
    }
  } else {
    // Without declared layers the reference is the public core: core rules plus the
    // master with its slot markers rendered (applySlots). The live ZENKIT.mdc is
    // compared like any other rule, never used as its own reference.
    expectedMaster = applySlots(await fs.readFile(await expectedMasterPath(argv, dstDir, targetRoot), "utf8"));
    // Core rules must be installed; a module rule shows up only when a layer turns its module on.
    missing = srcFiles.filter((f) => !dstFiles.includes(f));
    const extraCandidates = dstFiles.filter((f) => !sources.has(f));
    if (ownedEntries) {
      extra = extraCandidates.filter((f) => ownedEntries.has(f));
      foreign = extraCandidates.filter((f) => !ownedEntries.has(f));
    } else {
      extra = extraCandidates;
    }
    differ = [];
    for (const f of dstFiles.filter((f) => sources.has(f))) {
      const src = await fs.readFile(sources.get(f).file, "utf8");
      // The master rule is installed rendered (slot markers removed, core defaults kept).
      const a = norm(f === "ZENKIT.mdc" ? expectedMaster : src);
      const b = norm(await fs.readFile(path.join(dstDir, f), "utf8"));
      if (a !== b) differ.push(f);
    }
    if (!missing.length && !extra.length && !differ.length) {
      ok(`drift: ${srcFiles.length} regras idênticas entre kit e ${dstDir}`);
    }
  }

  try {
    if (foreign.length) {
      ok(`drift: regra no alvo de outro gerador, fora do ZenKit (ignorada): ${foreign.join(", ")}`);
    }
    if (missing.length) fail(`drift: regra no kit e ausente no alvo: ${missing.join(", ")}`);
    if (extra.length) fail(`drift: regra no alvo que não existe no kit: ${extra.join(", ")}`);
    if (differ.length) {
      const hint =
        !layered && differ.length
          ? " (alvo pode ter sido gerado com camadas; passe --layer DIR)"
          : "";
      fail(`drift: cópia viva diverge da fonte: ${differ.join(", ")}${hint}`);
    }

    // The generated carriers project the same master. Comparing only .cursor/rules
    // missed two stale carriers on this machine: AGENTS.md and .claude/CLAUDE.md
    // without §2a for two weeks (2026-12). Heading parity is NOT layer-agnostic:
    // the reference is the master EXPECTED for this target — rendered from the
    // declared layers, or applySlots of the core master when none are declared —
    // never the live ZENKIT.mdc copy, which may itself be stale.
    const master = norm(expectedMaster);
    const sectionCount = levelTwoHeadings(master).length;
    for (const rel of ["AGENTS.md", path.join(".claude", "CLAUDE.md"), path.join(".codex", "AGENTS.md")]) {
      const file = path.join(targetRoot, rel);
      if (!(await exists(file))) {
        warn(`drift: ${rel} não existe no alvo (carrier não gerado?)`);
        continue;
      }
      const absent = missingHeadings(master, await fs.readFile(file, "utf8"));
      if (absent.length) fail(`drift: ${rel} sem seção do master: ${absent.join(", ")}`);
      else ok(`drift: ${rel} cobre as ${sectionCount} seções do master`);
    }
  } finally {
    if (expectedTmp) await fs.rm(expectedTmp, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }

  const bi = argv.indexOf("--bundle");
  const bundle = bi === -1 ? null : argv[bi + 1];
  const full = argv.includes("--full");
  if (!bundle && !full) {
    ok("drift: agents/skills não comparados (passe --bundle <nome> ou --full)");
    return;
  }
  if (bundle && full) {
    fail("drift: use --bundle OU --full, não os dois");
    return;
  }

  // Compare against what the generator itself would emit for this bundle:
  // both sides went through the same adaptation (model pin, frontmatter), so
  // any difference left is real drift — no heuristic normalisation.
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "zenkit-drift-"));
  try {
    await generateKit({ target: tmp, bundle: bundle ?? undefined, quiet: true });
    const TREES = [
      [".cursor/agents", "agents Cursor"],
      [".claude/agents", "agents Claude"],
      [".cursor/skills", "skills Cursor"],
      [".claude/skills", "skills Claude"],
      [".agents/skills", "skills .agents"],
    ];

    if (full) {
      for (const [rel, label] of TREES) {
        const { differ, outside, compared } = await compareDeployed(path.join(targetRoot, rel), path.join(tmp, rel));
        if (differ.length) {
          fail(
            `drift: ${label} — ${differ.length} divergente(s) de ${compared}: ` +
              `${differ.slice(0, 4).join(", ")}${differ.length > 4 ? "…" : ""}`,
          );
        } else {
          ok(`drift: ${label} — ${compared} comparados${outside.length ? `, ${outside.length} fora do kit` : ""}`);
        }
      }
      return;
    }

    for (const [rel, label] of TREES) {
      const expectedDir = path.join(tmp, rel);
      if (!(await exists(expectedDir))) continue;
      const r = await compareTree(expectedDir, path.join(targetRoot, rel));
      // Reporting "identical" over an empty expected set would be a claim with
      // no evidence behind it — the exact defect this kit now forbids (§9).
      if (r.expectedCount === 0) {
        if (r.actualCount > 0) {
          ok(`drift: ${label} — bundle não emite; ${r.actualCount} no alvo ficam sem cobertura`);
        } else {
          ok(`drift: ${label} — vazio nos dois lados`);
        }
        continue;
      }
      if (!r.missing.length && !r.differ.length) {
        ok(`drift: ${label} idênticos (${r.expectedCount} arquivos, ${bundle})`);
      } else {
        const parts = [];
        if (r.missing.length) {
          parts.push(`${r.missing.length} ausente(s): ${r.missing.slice(0, 4).join(", ")}${r.missing.length > 4 ? "…" : ""}`);
        }
        if (r.differ.length) {
          parts.push(`${r.differ.length} divergente(s): ${r.differ.slice(0, 4).join(", ")}${r.differ.length > 4 ? "…" : ""}`);
        }
        fail(`drift: ${label} — ${parts.join(" | ")}`);
      }
    }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}


/**
 * Without long paths, removing a worktree with deep node_modules stops halfway and leaves an
 * orphan folder (DEM-ZEN-BUG-215). Warning only: it is the machine, not the kit.
 */
function checkWindowsLongPaths() {
  if (process.platform !== "win32") return;
  const reg = spawnSync("reg", ["query", "HKLM\\SYSTEM\\CurrentControlSet\\Control\\FileSystem", "/v", "LongPathsEnabled"], {
    encoding: "utf8",
    windowsHide: true,
  });
  const windowsOn = /LongPathsEnabled\s+REG_DWORD\s+0x1\b/.test(reg.stdout ?? "");
  const gitCfg = spawnSync("git", ["config", "--get", "core.longpaths"], { encoding: "utf8", windowsHide: true });
  const gitOn = (gitCfg.stdout ?? "").trim() === "true";
  if (windowsOn && gitOn) ok("caminhos longos ligados (Windows e git)");
  if (!windowsOn) warn("Windows sem caminhos longos (LongPathsEnabled=0): worktrees com node_modules podem sobrar pela metade");
  if (!gitOn) warn("git sem core.longpaths: rode git config --global core.longpaths true");
}

async function main() {
  process.stdout.write("zenkit doctor\n");

  const major = Number(process.versions.node.split(".")[0]);
  if (major >= 18) ok(`Node ${process.versions.node} (>= 18)`);
  else fail(`Node ${process.versions.node} — precisa >= 18`);
  checkWindowsLongPaths();

  for (const rel of [
    "INSTALL.md",
    "TERMS.md",
    "LICENSE",
    "NOTICE",
    "THIRD-PARTY-NOTICES.md",
    "kit/bundles/kit-lite.yaml",
    "kit/masters/publico.mdc",
    "scripts/cli.mjs",
  ]) {
    if (await exists(path.join(ROOT, rel))) ok(`${rel} presente`);
    else fail(`${rel} ausente`);
  }
  const license = await fs.readFile(path.join(ROOT, "LICENSE"), "utf8").catch(() => "");
  if (/Apache License\s+Version 2\.0/.test(license)) ok("LICENSE é Apache-2.0");
  else fail("LICENSE não é o texto da Apache-2.0");

  let pkg;
  try {
    pkg = JSON.parse(await fs.readFile(path.join(ROOT, "package.json"), "utf8"));
  } catch {
    fail("package.json ilegível");
    pkg = {};
  }
  if (pkg.bin && pkg.bin.zenkit) ok("package.json bin.zenkit");
  else fail("package.json sem bin.zenkit — npx não acha o comando");
  if (pkg.license === "Apache-2.0") ok("package.json license Apache-2.0");
  else fail(`package.json license '${pkg.license ?? ""}', esperado Apache-2.0`);


  const byName = await loadBundleFiles();
  let lite;
  try {
    lite = resolveBundle("kit-lite", byName);
    ok(`kit-lite resolve: ${lite.skills.size} skills`);
  } catch (e) {
    fail(`kit-lite não resolve: ${e.message}`);
    process.exit(1);
  }

  const hit = [...lite.skills].filter((s) => LITE_FORBIDDEN.includes(s));
  if (hit.length) fail(`kit-lite contém ofício/clínica: ${hit.join(", ")}`);
  else ok("kit-lite sem fiscal, LGPD, agenda, rust-pro");

  if (lite.skills.size < 4 || lite.skills.size > 8) {
    fail(`kit-lite deveria ter 4–8 skills, tem ${lite.skills.size}`);
  } else ok(`tamanho do lite (${lite.skills.size}) na faixa de porta de entrada`);

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "zenkit-doctor-"));
  try {
    await generateKit({ target: tmp, bundle: "kit-lite" });
    const cursorSkills = path.join(tmp, ".cursor", "skills");
    const claudeSkills = path.join(tmp, ".claude", "skills");
    const agentsSkills = path.join(tmp, ".agents", "skills");
    const emitted = await fs.readdir(cursorSkills);
    const extra = emitted.filter((s) => LITE_FORBIDDEN.includes(s));
    if (extra.length) fail(`generate kit-lite emitiu ${extra.join(", ")}`);
    else ok(`generate kit-lite emitiu ${emitted.length} skills, nenhuma proibida`);
    const nClaude = (await fs.readdir(claudeSkills)).length;
    const nAgents = (await fs.readdir(agentsSkills)).length;
    if (nClaude !== emitted.length || nAgents !== emitted.length) {
      fail(`contagem diverge: cursor=${emitted.length} claude=${nClaude} agents=${nAgents}`);
    } else ok("Cursor, Claude e Codex (.agents) receberam o mesmo recorte");
    if (!(await exists(path.join(tmp, ".claude", "CLAUDE.md")))) {
      fail("generate kit-lite não emitiu .claude/CLAUDE.md");
    } else ok("Claude Code: CLAUDE.md no lite");
    if (!(await exists(path.join(tmp, ".codex", "AGENTS.md")))) {
      fail("Codex global: .codex/AGENTS.md no lite");
    } else ok("Codex global: .codex/AGENTS.md no lite");
    if (!(await exists(path.join(tmp, "GEMINI.md")))) {
      fail("generate kit-lite n\u00e3o emitiu GEMINI.md");
    } else ok("Antigravity / Gemini: GEMINI.md no lite");

    const plug = path.join(tmp, "plugin-lite");
    const emittedPlug = await emitPluginPackage({ dest: plug, bundle: "kit-lite" });
    if (emittedPlug.id !== pluginId("kit-lite")) {
      fail(`plugin id ${emittedPlug.id} ≠ ${pluginId("kit-lite")}`);
    } else ok(`plugin nativo ${emittedPlug.id}`);
    const cursorManifest = JSON.parse(
      await fs.readFile(
        path.join(plug, "cursor", ".cursor-plugin", "plugin.json"),
        "utf8",
      ),
    );
    const agentManifest = JSON.parse(
      await fs.readFile(path.join(plug, "claude", "plugin.json"), "utf8"),
    );
    if (cursorManifest.name !== emittedPlug.id) {
      fail("Cursor plugin.json name diverge");
    } else ok("Cursor plugin.json");
    if (!agentManifest.$schema || agentManifest.name !== emittedPlug.id) {
      fail("Agent Plugins plugin.json incompleto");
    } else ok("Agent Plugins plugin.json");
    const plugSkills = await fs.readdir(path.join(plug, "cursor", "skills"));
    const plugForbidden = plugSkills.filter((s) => LITE_FORBIDDEN.includes(s));
    if (plugForbidden.length) fail(`plugin lite emitiu ${plugForbidden.join(", ")}`);
    else ok("plugin lite sem skill proibida");
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }

  const homeEntryPoints = [
    { label: "~/.codex/AGENTS.md", file: path.join(os.homedir(), ".codex", "AGENTS.md"), tool: "Codex" },
    { label: "~/.claude/CLAUDE.md", file: path.join(os.homedir(), ".claude", "CLAUDE.md"), tool: "Claude Code" },
    { label: "~/.gemini/GEMINI.md", file: path.join(os.homedir(), ".gemini", "GEMINI.md"), tool: "Antigravity / Gemini" },
  ];
  for (const { label, file, tool } of homeEntryPoints) {
    if (!(await exists(file))) {
      ok(`${label} ausente (ok se ${tool} não usa home)`);
      continue;
    }
    const homeBody = await fs.readFile(file, "utf8");
    if (!isGeneratedByZenKit(homeBody)) {
      warn(
        `${label} não foi gerado pelo ZenKit: o ${tool} roda com regras defasadas. Rode o generate com target na home.`,
      );
    } else if (!homeBody.includes("## Ruleset global (NexusCore v")) {
      warn(`${label} sem o ruleset do NexusCore: gere com ZENKIT_RULESET_SOURCE apontando para rules/ruleset.source.md.`);
    } else {
      ok(`${label} gerado pelo ZenKit com o ruleset do NexusCore`);
    }
  }

  try {
    const expected = await expectedMarketplaces();
    const paths = marketplacePaths();
    // Compare EOL-normalized: with core.autocrlf=true the checkout carries CRLF
    // while fresh generation emits LF, so a byte-wise compare fails spuriously
    // on Windows (content always matches).
    const normalize = (s) => s.replace(/\r\n/g, "\n");
    for (const side of ["claude", "cursor"]) {
      const onDisk = normalize(await fs.readFile(paths[side], "utf8"));
      const want = normalize(JSON.stringify(expected[side], null, 2) + "\n");
      if (onDisk === want) ok(`catálogo ${side} bate com os storefronts`);
      else fail(`catálogo ${side} divergiu — rode: zenkit generate --plugins`);
    }
    if (expected.storefronts.length < 1) fail("nenhum bundle storefront");
    else ok(`${expected.storefronts.length} recortes de vitrine no catálogo`);
  } catch (e) {
    fail(`catálogo: ${e.message}`);
  }

  for (const name of STAMPED) {
    const file = path.join(ROOT, "kit", "skills", name, "SKILL.md");
    if (!(await exists(file))) {
      warn(`${name} não está no núcleo (camada paga); o carimbo é conferido no zenkit layer pack --bundle`);
      continue;
    }
    const problems = stampProblems(name, await fs.readFile(file, "utf8"));
    if (problems.length === 0) ok(`carimbo de validade em ${name} e rascunho a validar`);
    for (const p of problems) fail(p);
  }

  // §2c (P0): o encerramento tem de entregar as opções pelo MENU do runtime, não em
  // texto puro. Régua: se a redação perder o menu, o fallback, o marcador "Recomendada"
  // ou a proibição, o kit reprova — foi exatamente esse o defeito corrigido.
  const regra = await fs.readFile(path.join(ROOT, "kit", "rules", "ZENKIT.mdc"), "utf8");
  const secao2c = regra.split(/^## 2c\./m)[1]?.split(/^## /m)[0] ?? "";
  if (/ferramenta de pergunta interativa/i.test(secao2c)) {
    ok("§2c manda entregar as opções pelo menu do runtime");
  } else fail("§2c não manda usar o menu (ferramenta de pergunta interativa)");
  const MENU_TOOLS = ["AskUserQuestion", "AskQuestion", "ask_question", "ask_user", "`question`"];
  const semFerramenta = MENU_TOOLS.filter((t) => !secao2c.includes(t));
  if (semFerramenta.length === 0) ok(`§2c nomeia os menus por runtime (${MENU_TOOLS.length})`);
  else fail(`§2c não cita o menu de: ${semFerramenta.join(", ")}`);
  if (/fallback/i.test(secao2c)) ok("§2c marca a lista em texto como fallback");
  else fail("§2c não diz quando a lista em texto vale (fallback)");
  if (secao2c.includes("(Recomendada)")) ok("§2c mantém a recomendada marcada");
  else fail("§2c perdeu o marcador (Recomendada)");
  if (/Proibido/i.test(secao2c)) ok("§2c mantém a proibição de encerramento genérico");
  else fail("§2c perdeu a proibição de frase genérica");

  // §9 (P0): a régua de pronto. Se a redação perder a tabela por tipo, as
  // invariantes fail-closed ou a saída honesta, o kit reprova — "concluído"
  // volta a ser frase de encerramento em vez de afirmação verificável.
  const secao9 = regra.split(/^## 9\./m)[1]?.split(/^## /m)[0] ?? "";
  if (secao9 && /DEFINI[ÇC][ÃA]O DE PRONTO/i.test(regra)) ok("§9 define a régua de pronto");
  else fail("§9 (definição de pronto) ausente");
  const TIPOS = ["Código", "Config", "Doc", "Schema", "Deploy", "UI", "Investigação"];
  const semTipo = TIPOS.filter((t) => !secao9.includes(t));
  if (semTipo.length === 0) ok(`§9 cobre os tipos de tarefa (${TIPOS.length})`);
  else fail(`§9 não cobre: ${semTipo.join(", ")}`);
  if (/Verificador que n[ãa]o executou n[ãa]o é evidência/i.test(secao9)) {
    ok("§9 trata verificador que não executou como BLOCKED");
  } else fail("§9 perdeu a invariante do verificador que não executou");
  if (/n[ãa]o verificado:\s*<motivo>/i.test(secao9)) ok("§9 aceita declarar o que não foi verificado");
  else fail("§9 perdeu a saída honesta 'não verificado: <motivo>'");
  if (/comando de efeito/i.test(secao9)) ok("§9 exige comando de efeito para afirmar deploy/merge");
  else fail("§9 não exige comando de efeito");

  // §10 (P0): a unidade de trabalho é a demanda. Se a redação perder a lista de
  // forks legítimos, o agente volta a pedir permissão a cada passo — o defeito
  // medido em 1.267 perguntas (344 delas travando trabalho reversível).
  const secao10 = regra.split(/^## 10\./m)[1]?.split(/^## /m)[0] ?? "";
  if (secao10 && /UNIDADE DE TRABALHO/i.test(regra)) ok("§10 define a unidade de trabalho (demanda)");
  else fail("§10 (unidade de trabalho) ausente");
  if (/bloqueio real/i.test(secao10)) ok("§10 manda continuar até bloqueio real");
  else fail("§10 perdeu 'continue até bloqueio real'");
  const FORKS = ["Credencial", "irrevers", "Dinheiro", "Spec", "Informação"];
  const semFork = FORKS.filter((f) => !new RegExp(f, "i").test(secao10));
  if (semFork.length === 0) ok(`§10 lista os forks legítimos (${FORKS.length})`);
  else fail(`§10 não lista: ${semFork.join(", ")}`);
  if (/j[áa] est[áa] escrita no processo/i.test(secao10)) ok("§10 exige o teste do menu antes de perguntar");
  else fail("§10 perdeu o teste 'a recomendada já está no processo?'");
  if (/n[ãa]o pergunte — execute/i.test(secao2c)) ok("§2c proíbe pedido de permissão disfarçado");
  else fail("§2c perdeu 'não pergunte, execute'");
  if (/unidade de trabalho/i.test(secao2c)) ok("§2c aponta para a unidade de trabalho (§10)");
  else fail("§2c não aponta para §10");
  if (/Encerrar por aqui/i.test(secao2c) && /post-deploy-cleanup/i.test(secao2c)) {
    ok("§2c proíbe encerrar com demanda aberta antes de post-deploy-cleanup");
  } else fail("§2c perdeu a proibição de 'Encerrar por aqui' com demanda aberta");

  const preco = path.join(ROOT, "kit", "skills", "negocio-preco", "scripts", "preco.mjs");
  const r = spawnSync(process.execPath, [preco, "--self-test"], { encoding: "utf8" });
  if (r.status === 0) ok("negocio-preco/scripts/preco.mjs --self-test");
  else fail(`preco.mjs self-test: ${(r.stderr || r.stdout || "").trim() || "exit " + r.status}`);

  await checkPersonalBrands();
  await checkRuleDrift(process.argv.slice(2));
  if (!process.argv.includes("--skip-installed-hooks")) {
    const problems = await installedHookProblems(os.homedir(), process.env.CODEX_HOME);
    for (const problem of problems) fail(problem);
  }
  checkDefenderHost();
  checkAvatarHost();

  process.stdout.write("\n");
  if (failed === 0) {
    process.stdout.write("kit pronto para instalar sozinho.\n");
    process.exit(0);
  }
  process.stderr.write(`doctor reprovou em ${failed} checagem(ns).\n`);
  process.exit(1);
}

/**
 * Windows host advisory (DEM-CLA-PER-28): Defender rescanning agent binaries on every launch
 * freezes PowerShell. Warns only; the kit itself is not at fault.
 */
function checkDefenderHost() {
  if (process.platform !== "win32") return;
  const cli = path.join(ROOT, "packages", "zenkit-bridge", "dist", "index.js");
  if (!existsSync(cli)) return;
  const r = spawnSync(process.execPath, [cli, "defender", "check", "--json"], { encoding: "utf8", timeout: 60000 });
  if (r.status !== 0) {
    warn(`defender check did not run (${(r.stderr || "").trim().split("\n")[0] || "exit " + r.status})`);
    return;
  }
  try {
    const j = JSON.parse(r.stdout.trim().split("\n").pop());
    const missing = (j.missing ?? []).map((b) => path.win32.basename(b.path));
    const pending = j.churn?.pending ?? [];
    const slow = (j.drives?.slow ?? []).map((t) => t.drive);
    if (slow.length > 0) {
      const who = (j.drives?.providers ?? []).join(", ");
      warn(`slow drive(s) ${slow.join(", ")}: every PowerShell start waits on them${who ? ` (running: ${who})` : ""}; restart the program behind that drive`);
    }
    if (missing.length === 0 && pending.length === 0) ok("defender: agent binaries excluded and Claude spawn churn trimmed");
    else warn(`defender: not excluded [${missing.join(", ") || "-"}], stdio MCPs per Claude launch [${pending.join(", ") || "-"}]; run: zenkit-bridge defender fix`);
  } catch {
    warn("defender check returned unreadable output");
  }
}

/**
 * Kyron avatar (DEM-ZNK-FEA-569): warns when the avatar is closed, disconnected or has an update
 * waiting. Silent when this machine has no record. Never fails the doctor.
 */
function checkAvatarHost() {
  const cli = path.join(ROOT, "packages", "zenkit-bridge", "dist", "index.js");
  if (!existsSync(cli)) return;
  const r = spawnSync(process.execPath, [cli, "host", "avatar", "--json"], { encoding: "utf8", timeout: 30000 });
  if (r.status !== 0) {
    warn(`avatar check did not run (${(r.stderr || "").trim().split("\n")[0] || "exit " + r.status})`);
    return;
  }
  try {
    const j = JSON.parse(r.stdout.trim().split("\n").pop());
    if (j.state === "sem-registro") return;
    if (j.state === "aberto") ok(`avatar do Kyron aberto, versão ${j.version}`);
    else if (j.state === "fechado") warn("avatar do Kyron fechado: pedidos de aprovação não chegam até ele abrir");
    else if (j.state === "desconectado") warn("avatar do Kyron sem conexão: pedidos de aprovação podem não chegar");
    else if (j.state === "desatualizado") warn(`avatar do Kyron com a versão ${j.updateVersion ?? "nova"} pronta e não instalada`);
  } catch {
    warn("avatar check returned unreadable output");
  }
}

main().catch((e) => {
  process.stderr.write(String(e?.stack || e) + "\n");
  process.exit(1);
});
