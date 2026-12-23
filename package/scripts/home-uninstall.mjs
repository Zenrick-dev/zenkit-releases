/**
 * Undoes `zenkit install --home` (DEM-ZNK-FEA-526). Works from the records the
 * install wrote (manifest folded with the journal, see home-install.mjs). Nothing
 * outside the recorded paths is touched, and the whole record set is validated
 * before the first change: one bad path refuses the run.
 */
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  homeInstallJournalPath,
  homeInstallManifestPath,
  loadHomeState,
  originsProvenOf,
  removeStaleManifestTemps,
} from "./home-install.mjs";
import {
  assertNoLinkedAncestors,
  lstatOrNull,
  samePath,
  sha256File,
} from "./home-ledger.mjs";

function refusal(message) {
  const err = new Error(message);
  err.exitCode = 1;
  return err;
}

/** Manifest key to absolute path under home; refuses anything that is not plain relative. */
export function recordedAbsPath(home, rel) {
  if (typeof rel !== "string" || rel.length === 0) throw refusal("registro sem caminho no manifesto");
  if (
    rel.includes("\\") ||
    path.posix.isAbsolute(rel) ||
    path.win32.isAbsolute(rel) ||
    /^[A-Za-z]:/.test(rel)
  ) {
    throw refusal(`caminho absoluto no manifesto, recusado: ${rel}`);
  }
  const segs = rel.split("/");
  if (segs.some((s) => s === "" || s === "." || s === "..")) {
    throw refusal(`caminho com '..' ou vazio no manifesto, recusado: ${rel}`);
  }
  return path.join(home, ...segs);
}

const isText = (v) => typeof v === "string" && v.length > 0;

function validateRecord(rel, entry) {
  const ok =
    entry &&
    typeof entry === "object" &&
    typeof entry.existedBefore === "boolean" &&
    (entry.kind === null || ["file", "dir", "link"].includes(entry.kind)) &&
    (entry.backup === null || isText(entry.backup)) &&
    (entry.sha256 === null || isText(entry.sha256)) &&
    (entry.originalSha256 === null || isText(entry.originalSha256)) &&
    (entry.kind !== "link" || (isText(entry.target) && isText(entry.linkType))) &&
    (!entry.pending || (isText(entry.pending.tmp) && isText(entry.pending.sha256)));
  if (!ok) throw refusal(`registro inválido no manifesto: ${rel}`);
}

function validateEdit(edit) {
  if (!edit || !isText(edit.rel) || !isText(edit.backup)) throw refusal("edição registrada inválida no manifesto");
}

async function restoreFromBackup(home, rel, abs, entry) {
  const backupAbs = recordedAbsPath(home, entry.backup);
  const st = await lstatOrNull(backupAbs);
  if (!st || !st.isFile()) throw new Error(`backup do original não existe: ${entry.backup}`);
  if ((await sha256File(backupAbs)) !== entry.originalSha256) {
    throw new Error(`backup do original não confere com o registro: ${entry.backup}`);
  }
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.copyFile(backupAbs, abs);
  if ((await sha256File(abs)) !== entry.originalSha256) {
    throw new Error(`restauração não confere com o original: ${rel}`);
  }
  await fs.rm(backupAbs, { force: true });
}

/** Keeps a file the user changed; names the backup that still holds the original, if any. */
async function keepAction(home, rel, reason, entry) {
  let backup = null;
  if (entry.existedBefore && entry.backup) {
    const bst = await lstatOrNull(recordedAbsPath(home, entry.backup));
    if (bst?.isFile()) backup = entry.backup;
  }
  return { type: "keep", rel, reason, backup };
}

async function planFile(home, rel, abs, entry) {
  const st = await lstatOrNull(abs);
  if (st?.isSymbolicLink()) return keepAction(home, rel, "é um link; não foi seguido", entry);
  if (st?.isDirectory()) return keepAction(home, rel, "virou pasta", entry);
  if (st) {
    const current = await sha256File(abs);
    // Already the original (a retry after a partial failure): nothing to restore from a backup that may be gone.
    if (entry.existedBefore && entry.originalSha256 && current === entry.originalSha256) {
      return { type: "already", rel, abs, entry };
    }
    // Ours: the last committed write, or a pending one whose rename happened before the kill.
    if (current === entry.sha256 || current === entry.pending?.sha256) {
      return entry.existedBefore ? { type: "restore", rel, abs, entry } : { type: "remove", rel, abs };
    }
    return keepAction(home, rel, "alterado depois da instalação", entry);
  }
  // Already gone: the original comes back if there was one.
  return entry.existedBefore ? { type: "restore", rel, abs, entry } : { type: "gone", rel };
}

async function executeAction(home, action, counts) {
  switch (action.type) {
    case "restore":
      await restoreFromBackup(home, action.rel, action.abs, action.entry);
      counts.restored++;
      return;
    case "already":
      if (await lstatOrNull(recordedAbsPath(home, action.entry.backup))) {
        await fs.rm(recordedAbsPath(home, action.entry.backup), { force: true });
      }
      counts.restored++;
      return;
    case "remove":
      await unlinkForce(action.abs);
      counts.removed++;
      return;
    case "tmp": {
      // A temporary file a killed write left beside its target: it never holds the only copy.
      if (await lstatOrNull(action.abs)) {
        await unlinkForce(action.abs);
        counts.removed++;
      }
      return;
    }
    case "mkdir":
      if (!(await lstatOrNull(action.abs))) {
        await fs.mkdir(action.abs, { recursive: true });
        counts.restored++;
      }
      return;
    case "rmdir": {
      const st = await lstatOrNull(action.abs);
      if (!st) return;
      if (st.isSymbolicLink() || !st.isDirectory()) {
        counts.kept.push({ rel: action.rel, reason: "não é pasta comum; não foi seguida", backup: null });
        return;
      }
      if ((await fs.readdir(action.abs)).length > 0) {
        counts.kept.push({ rel: action.rel, reason: "pasta com arquivos que não são do ZenKit", backup: null });
        return;
      }
      await fs.rmdir(action.abs);
      counts.removed++;
      return;
    }
    case "link":
      return executeLink(action, counts);
    default:
      return;
  }
}

async function unlinkForce(abs) {
  try {
    await fs.unlink(abs);
  } catch (err) {
    if (err?.code !== "EPERM" && err?.code !== "EACCES") throw err;
    await fs.chmod(abs, 0o666);
    await fs.unlink(abs);
  }
}

/** Puts back a link the install replaced, if the folder that took its place is empty. */
async function executeLink(action, counts) {
  const { rel, abs, entry } = action;
  const st = await lstatOrNull(abs);
  if (st?.isSymbolicLink()) {
    if (!samePath(await fs.readlink(abs), entry.target)) {
      counts.kept.push({ rel, reason: "o link foi trocado depois da instalação", backup: null });
    }
    return;
  }
  if (st?.isDirectory()) {
    if (!entry.dirCreated || (await fs.readdir(abs)).length > 0) {
      counts.kept.push({ rel, reason: "pasta com arquivos no lugar do link", backup: null });
      return;
    }
    await fs.rmdir(abs);
  } else if (st) {
    counts.kept.push({ rel, reason: "arquivo no lugar do link", backup: null });
    return;
  }
  await fs.symlink(entry.target, abs, entry.linkType);
  counts.restored++;
}

/**
 * @param {object} opts
 * @param {string} [opts.homeDir]
 * @param {boolean} [opts.dryRun] plan only: nothing is changed, the manifest and journal included
 */
export async function runHomeUninstall({ homeDir = os.homedir(), dryRun = false } = {}) {
  const home = path.resolve(homeDir);
  const manifestPath = homeInstallManifestPath(home);
  const journalPath = homeInstallJournalPath(home);
  const state = await loadHomeState(home);
  if (!state.manifest && !state.journalExists) {
    throw refusal(`Nenhuma instalação home registrada em ${manifestPath}.\nNada a desinstalar.`);
  }
  if (state.manifest && state.manifest.kind !== "home") {
    throw refusal(`${manifestPath} não é um manifest de instalação home.`);
  }
  if (state.manifest && !state.manifest.records && !state.journalExists) {
    throw refusal(
      `${manifestPath} é de uma instalação anterior ao registro de arquivos.\n` +
        "Execute primeiro: zenkit update (ele cria o registro). Os arquivos já existentes\n" +
        "passam a ser tratados como originais. Os backups da versão anterior estão em\n" +
        "arquivos *.bak-zenkit-<carimbo>, ao lado de cada arquivo substituído.",
    );
  }
  const originsProven = originsProvenOf(state);

  // A linked root is trusted only if it still points where the install found it.
  const okRoots = {};
  const changedRoots = [];
  for (const [name, root] of Object.entries(state.roots)) {
    const abs = path.join(home, name);
    const st = await lstatOrNull(abs);
    if (st?.isSymbolicLink() && samePath(await fs.realpath(abs), root.target)) okRoots[name] = root;
    else changedRoots.push(name);
  }
  const underChangedRoot = (rel) => changedRoots.some((n) => rel === n || rel.startsWith(n + "/"));

  // Validate everything before the first change: a bad path refuses the whole run.
  const items = [];
  for (const [rel, entry] of Object.entries(state.records)) {
    validateRecord(rel, entry);
    recordedAbsPath(home, rel);
    if (entry.backup) recordedAbsPath(home, entry.backup);
    if (underChangedRoot(rel)) {
      items.push({ rel, entry, keep: true });
      continue;
    }
    await assertNoLinkedAncestors(home, okRoots, rel);
    if (entry.backup) await assertNoLinkedAncestors(home, okRoots, entry.backup);
    if (entry.pending) await assertNoLinkedAncestors(home, okRoots, entry.pending.tmp);
    items.push({ rel, entry, keep: false });
  }
  for (const edit of state.edits) {
    validateEdit(edit);
    recordedAbsPath(home, edit.backup);
  }

  const depth = (rel) => rel.split("/").length;
  const byDepth = (dir) => (a, b) => dir * (depth(b.rel) - depth(a.rel));
  const actions = [];
  const mkdirs = [];
  const createdDirs = [];
  const links = [];
  const temps = [];
  for (const { rel, entry, keep } of items) {
    const abs = recordedAbsPath(home, rel);
    if (entry.pending && !keep) temps.push({ type: "tmp", rel, abs: recordedAbsPath(home, entry.pending.tmp) });
    if (keep) {
      const root = rel.split("/")[0];
      actions.push({ type: "keep", rel, reason: `a pasta ${root} mudou de lugar desde a instalação; não mexi`, backup: null });
    } else if (entry.kind === "link") {
      links.push({ type: "link", rel, abs, entry });
    } else if (entry.kind === "dir") {
      if (entry.existedBefore) mkdirs.push({ type: "mkdir", rel, abs });
      else createdDirs.push({ type: "rmdir", rel, abs });
    } else {
      actions.push(await planFile(home, rel, abs, entry));
    }
  }
  for (const edit of state.edits) {
    actions.push({
      type: "keep",
      rel: edit.rel,
      reason: "versão anterior editada pelo usuário, preservada (substituída por atualização)",
      backup: edit.backup,
    });
  }
  const zenkitDir = createdDirs.find((d) => d.rel === ".zenkit") ?? null;
  const ordered = [
    ...temps,
    ...mkdirs.sort(byDepth(-1)),
    ...actions,
    ...createdDirs.filter((d) => d.rel !== ".zenkit").sort(byDepth(1)),
    ...links,
  ];

  const counts = { restored: 0, removed: 0, kept: [], gone: 0, failed: [] };
  for (const action of ordered) {
    if (action.type === "keep") {
      counts.kept.push({ rel: action.rel, reason: action.reason, backup: action.backup });
      continue;
    }
    if (action.type === "gone") {
      counts.gone++;
      continue;
    }
    if (dryRun) {
      if (["restore", "already", "mkdir", "link"].includes(action.type)) counts.restored++;
      if (action.type === "remove") counts.removed++;
      continue;
    }
    try {
      await executeAction(home, action, counts);
    } catch (err) {
      counts.failed.push({ rel: action.rel, reason: err.message });
    }
  }

  let manifestRemoved = false;
  if (!dryRun && counts.failed.length === 0) {
    await fs.rm(manifestPath, { force: true });
    await fs.rm(journalPath, { force: true });
    await removeStaleManifestTemps(home);
    manifestRemoved = true;
    if (zenkitDir) {
      try {
        await executeAction(home, zenkitDir, counts);
      } catch (err) {
        counts.failed.push({ rel: ".zenkit", reason: err.message });
      }
    }
  }
  return {
    dryRun,
    manifestPath,
    manifestRemoved,
    originsProven,
    restored: counts.restored,
    removed: counts.removed,
    gone: counts.gone,
    kept: counts.kept,
    failed: counts.failed,
  };
}

/** Portuguese summary for the CLI. */
export function formatUninstallReport(res) {
  const lines = [];
  lines.push(res.dryRun ? "Simulação (--dry-run): nada foi alterado." : "ZenKit home desinstalado.");
  lines.push(`  restaurados: ${res.restored}`);
  lines.push(`  removidos: ${res.removed}`);
  lines.push(`  mantidos: ${res.kept.length}`);
  lines.push(`  já ausentes: ${res.gone}`);
  if (!res.originsProven) {
    lines.push(
      "  Aviso: o registro veio de um update sobre instalação antiga. Os arquivos que já existiam\n" +
        "  foram tratados como originais: a restauração pode não voltar ao estado anterior ao ZenKit.",
    );
  }
  if (res.kept.length) {
    lines.push("Mantidos (não foram tocados):");
    for (const k of res.kept) {
      const extra = k.backup ? `; cópia em ${k.backup}` : "";
      lines.push(`  ${k.rel}: ${k.reason}${extra}`);
    }
  }
  if (res.failed.length) {
    lines.push(`Falhas: ${res.failed.length}`);
    for (const f of res.failed) lines.push(`  ${f.rel}: ${f.reason}`);
    lines.push("O manifesto foi mantido: corrija a causa e rode zenkit uninstall --home de novo.");
  } else if (!res.dryRun) {
    lines.push(res.manifestRemoved ? "Manifesto removido." : "Manifesto mantido.");
  }
  return lines.join("\n") + "\n";
}
