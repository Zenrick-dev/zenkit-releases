/**
 * Home install + update (DEM-ZEN-FEA-125): generate into $HOME via generateKit,
 * record recipe in ~/.zenkit/home-install.json, never touch ~/AGENTS.md (generator).
 *
 * What the install changed is recorded in the manifest (`records`, `edits`, `roots`).
 * Until the run ends, the same facts sit in an append-only journal next to it
 * (~/.zenkit/home-install.journal), so an interrupted run is still undoable and the
 * next run folds the journal in before it touches anything.
 */
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  backupPathBeforeReplace,
  dirContentEqual,
  installBackupStamp,
  installBackupSuffix,
  writeFileWithBackup,
} from "./install-backup.mjs";
import { generateKit } from "./generate.mjs";
import { HomeLedger, JOURNAL_FILE, ROOT_NAMES, STATE_DIR, settleRecordedModes, withHomeLedger } from "./home-ledger.mjs";
import { kitVersion } from "./product.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const HOME_INSTALL_MANIFEST = ".zenkit/home-install.json";

export {
  backupPathBeforeReplace,
  dirContentEqual,
  installBackupStamp,
  installBackupSuffix,
  writeFileWithBackup,
};

export function homeInstallManifestPath(homeDir = os.homedir()) {
  return path.join(homeDir, HOME_INSTALL_MANIFEST);
}

export function homeInstallJournalPath(homeDir = os.homedir()) {
  return path.join(homeDir, JOURNAL_FILE);
}

/** @returns {Promise<object | null>} the parsed manifest, or null when there is none */
export async function readHomeManifest(homeDir = os.homedir()) {
  let raw;
  try {
    raw = await fs.readFile(homeInstallManifestPath(homeDir), "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") return null;
    throw err;
  }
  return JSON.parse(raw);
}

const MANIFEST_TMP_PREFIX = "home-install.json.tmp-";

/** Removes temporary manifests a killed run left behind; they never hold the only copy of anything. */
export async function removeStaleManifestTemps(homeDir = os.homedir(), io = null) {
  const dir = path.dirname(homeInstallManifestPath(homeDir));
  const readdir = io ? io.readdir : (d) => fs.readdir(d);
  const rm = io ? io.rm : (p) => fs.rm(p, { force: true });
  let names;
  try {
    names = await readdir(dir);
  } catch (err) {
    if (err?.code === "ENOENT") return;
    throw err;
  }
  for (const name of names) {
    if (name.startsWith(MANIFEST_TMP_PREFIX)) await rm(path.join(dir, name));
  }
}

/**
 * Current state: the manifest with the journal folded over it. A torn last journal
 * line (the process died while writing it) is skipped.
 */
export async function loadHomeState(homeDir = os.homedir()) {
  const manifest = await readHomeManifest(homeDir);
  let raw = null;
  try {
    raw = await fs.readFile(homeInstallJournalPath(homeDir), "utf8");
  } catch (err) {
    // No journal means the last run finished; any other read error must stop us.
    if (err?.code !== "ENOENT") throw err;
  }
  const state = {
    manifest,
    journalExists: raw !== null,
    records: { ...(manifest?.records ?? {}) },
    edits: [...(manifest?.edits ?? [])],
    roots: { ...(manifest?.roots ?? {}) },
    meta: null,
  };
  for (const line of (raw ?? "").split("\n")) {
    if (!line.trim()) continue;
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (ev.op === "rec") state.records[ev.rel] = ev.entry;
    else if (ev.op === "edit" && !state.edits.some((e) => e.backup === ev.edit.backup)) state.edits.push(ev.edit);
    else if (ev.op === "root") state.roots[ev.name] = ev.root;
    else if (ev.op === "meta") state.meta = { ...state.meta, ...ev };
  }
  return state;
}

/** Whether the install recorded what it changed back when the original state was unknown. */
export function originsProvenOf(state) {
  if (state.meta && state.meta.originsProven !== undefined) return state.meta.originsProven;
  if (state.manifest && !state.manifest.records) return false;
  return state.manifest?.originsProven !== false;
}

/**
 * @param {object} opts
 * @param {string} [opts.homeDir]
 * @param {string | null} [opts.bundle]
 * @param {string[]} [opts.layers] explicit layer specs; empty → ZENKIT_LAYERS / generator default
 * @param {string} [opts.backupStamp]
 */
/**
 * A planning ledger: it writes into a scratch home, and it records what the generator removes whole.
 * The generator removes a folder only to rebuild it (its own skill, agent or rule entries), and every
 * such removal goes through `snapshotTree` or `removeLink`, so the list is the generator's own.
 */
class PlanLedger extends HomeLedger {
  removed = [];
  async snapshotTree(abs) {
    this.removed.push(this.rel(abs));
  }
  async removeLink(abs) {
    this.removed.push(this.rel(abs));
  }
}

/**
 * The paths one install writes, taken from the generator itself: it runs into an empty scratch home
 * under a planning ledger. `files` are the paths it writes; `dirs` are the folders it removes whole
 * (its own entries, not the shared parents they sit in). Nothing is hand-listed.
 */
const writeSets = new Map();

/** The write set for one bundle, layers and ruleset source. It does not depend on the home, so it is computed once per process. */
export function homeWriteSet(opts = {}) {
  const key = JSON.stringify([opts.bundle ?? null, opts.layers ?? [], process.env.ZENKIT_RULESET_SOURCE ?? null]);
  if (!writeSets.has(key)) {
    const pending = planWriteSet(opts);
    writeSets.set(key, pending);
    pending.catch(() => writeSets.delete(key));
  }
  return writeSets.get(key);
}

async function planWriteSet({ bundle = null, layers = [] } = {}) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "zenkit-plan-"));
  try {
    const ledger = new PlanLedger({ home: scratch, stamp: "plan", records: {}, edits: [], roots: {} });
    await ledger.start({ originsProven: true });
    await withHomeLedger(ledger, () =>
      generateKit({ target: scratch, homeDir: scratch, bundle: bundle ?? undefined, layers, backupStamp: "plan", quiet: true }),
    );
    const own = new Set([...ROOT_NAMES, STATE_DIR]);
    return {
      files: Object.keys(ledger.records),
      dirs: [...new Set(ledger.removed)].filter((rel) => !own.has(rel)),
    };
  } finally {
    await fs.rm(scratch, { recursive: true, force: true });
  }
}

/** Why a link at `abs` refuses the install, or null: a broken link, or a link to a file. Folder links are replaced, never refused. */
async function refusedLink(abs) {
  const st = await fs.lstat(abs).catch((err) => {
    if (err.code === "ENOENT" || err.code === "ENOTDIR") return null;
    throw err;
  });
  if (!st || !st.isSymbolicLink()) return null;
  const real = await fs.stat(abs).catch(() => null);
  if (!real) return "link quebrado";
  return real.isDirectory() ? null : "link para um arquivo";
}

/**
 * Refuses, before anything is written, a link the install would write through, or keep when it
 * replaces a folder. Only paths of the write set are looked at: the path of each file it writes (and
 * its parents), and the inside of each folder it creates or replaces. A folder that is not in the write
 * set, such as a plugin's node_modules in ~/.claude, is never read.
 */
export async function assertNoRefusedLinks(target, { files = [], dirs = [] } = {}) {
  const refused = new Set();
  const note = (rel, why) => refused.add(`${rel} (${why})`);

  // The ledger follows a link only for a root folder it records (ROOT_NAMES), and replaces a link only
  // where the install removes that folder first (dirs). Any other folder link on the way is refused.
  const removedFirst = new Set(dirs);
  for (const rel of [...files, ...dirs]) {
    const parts = rel.split("/");
    let cur = target;
    for (let i = 0; i < parts.length; i++) {
      cur = path.join(cur, parts[i]);
      const st = await fs.lstat(cur).catch(() => null);
      if (!st) break;
      // Any link on the path ends the walk: the install never reads through a link.
      if (st.isSymbolicLink()) {
        const prefix = parts.slice(0, i + 1).join("/");
        const why = await refusedLink(cur);
        const isRoot = i === 0 && ROOT_NAMES.includes(parts[0]);
        if (why) note(prefix, why);
        else if (i < parts.length - 1 && !isRoot && !removedFirst.has(prefix)) note(prefix, "caminho passa por link");
        if (!why && isRoot) continue;
        break;
      }
    }
  }

  // A folder the install replaces is removed whole: a broken link or a link to a file inside it would be lost.
  async function insideFolder(rel) {
    const abs = path.join(target, rel);
    const st = await fs.lstat(abs).catch(() => null);
    if (!st || !st.isDirectory()) return;
    let names;
    try {
      names = await fs.readdir(abs);
    } catch (err) {
      note(rel, `não consegui ler a pasta: ${err.code ?? err.message}`);
      return;
    }
    for (const name of names) {
      const child = `${rel}/${name}`;
      const why = await refusedLink(path.join(abs, name));
      if (why) note(child, why);
      else if ((await fs.lstat(path.join(abs, name)).catch(() => null))?.isDirectory()) await insideFolder(child);
    }
  }
  for (const rel of dirs) await insideFolder(rel);

  if (refused.size > 0) {
    throw new Error(
      `não escrevo através de link: ${[...refused].join(", ")}; não mexi em nada. Conserte ou remova o link e rode de novo.`,
    );
  }
}

export async function runHomeInstall({
  homeDir = os.homedir(),
  bundle = null,
  layers = [],
  backupStamp = installBackupStamp(),
} = {}) {
  const target = path.resolve(homeDir);
  const manifestPath = homeInstallManifestPath(target);
  await assertNoRefusedLinks(target, await homeWriteSet({ bundle, layers }));
  await removeStaleManifestTemps(target);
  const state = await loadHomeState(target);
  const originsProven = originsProvenOf(state);
  // A resumed run keeps the stamp of the run that started the backups.
  const stamp = state.meta?.stamp ?? backupStamp;
  const ledger = new HomeLedger({
    home: target,
    stamp,
    records: state.records,
    edits: state.edits,
    roots: state.roots,
  });
  await ledger.start({ originsProven });

  // Every copy this run made, once each, so the person learns where their content went.
  const copiesMade = () => [
    ...Object.entries(ledger.records)
      .filter(([rel, e]) => e.backup && state.records[rel]?.backup !== e.backup)
      .map(([, e]) => path.join(target, e.backup)),
    ...ledger.edits.slice(state.edits.length).map((e) => path.join(target, e.backup)),
  ];
  try {
    await withHomeLedger(ledger, () =>
      generateKit({ target, homeDir: target, bundle: bundle ?? undefined, layers, backupStamp: stamp }),
    );
  } catch (err) {
    // The copies made before the failure are listed ahead of the error (stderr: the launcher shows its tail).
    for (const copy of copiesMade()) process.stderr.write(`zenkit: guardei uma cópia em ${copy}\n`);
    throw err;
  }
  for (const copy of copiesMade()) process.stdout.write(`zenkit: guardei uma cópia em ${copy}\n`);
  // Records written by an older build (0666 files) are brought to their target modes.
  await settleRecordedModes(ledger);

  const version = await kitVersion();
  const now = new Date().toISOString();
  const manifest = {
    generator: "zenkit",
    kind: "home",
    schema: 2,
    bundle,
    layers,
    packageRoot: ROOT,
    packageVersion: version,
    firstInstalledAt: state.manifest?.firstInstalledAt ?? state.manifest?.installedAt ?? now,
    installedAt: now,
    originsProven,
    roots: ledger.roots,
    edits: ledger.edits,
    records: ledger.records,
  };
  // Write beside the manifest and rename over it: a killed write leaves the old manifest intact.
  const tmp = path.join(path.dirname(manifestPath), `${MANIFEST_TMP_PREFIX}${process.pid}`);
  await fs.writeFile(tmp, JSON.stringify(manifest, null, 2) + "\n", { mode: 0o644 });
  await fs.rename(tmp, manifestPath);
  await fs.rm(homeInstallJournalPath(target), { force: true });
  return { manifest, manifestPath, backupStamp: stamp };
}

/**
 * @param {object} opts
 * @param {string} [opts.homeDir]
 */
export async function runHomeUpdate({ homeDir = os.homedir() } = {}) {
  const target = path.resolve(homeDir);
  const manifestPath = homeInstallManifestPath(target);
  const manifest = await readHomeManifest(target);
  if (!manifest) {
    const err = new Error(
      `Nenhuma instalação home registrada em ${manifestPath}.\n` +
        "Execute primeiro: zenkit install --home",
    );
    err.exitCode = 1;
    throw err;
  }
  if (manifest.kind !== "home") {
    const err = new Error(`${manifestPath} não é um manifest de instalação home.`);
    err.exitCode = 1;
    throw err;
  }
  const backupStamp = installBackupStamp();
  const res = await runHomeInstall({
    homeDir: target,
    bundle: manifest.bundle ?? null,
    layers: Array.isArray(manifest.layers) ? manifest.layers : [],
    backupStamp,
  });
  return { ...res, previousVersion: manifest.packageVersion };
}
