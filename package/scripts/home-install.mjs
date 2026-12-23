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
import { HomeLedger, JOURNAL_FILE, settleRecordedModes, withHomeLedger } from "./home-ledger.mjs";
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
export async function runHomeInstall({
  homeDir = os.homedir(),
  bundle = null,
  layers = [],
  backupStamp = installBackupStamp(),
} = {}) {
  const target = path.resolve(homeDir);
  const manifestPath = homeInstallManifestPath(target);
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

  await withHomeLedger(ledger, () =>
    generateKit({ target, homeDir: target, bundle: bundle ?? undefined, layers, backupStamp: stamp }),
  );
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
