/**
 * Backups before ZenKit overwrites user files (home install / update).
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { activeLedger, lstatOrNull, mkdirTracked, writeFileTracked } from "./home-ledger.mjs";

export function installBackupStamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
}

export function installBackupSuffix(stamp) {
  return `.bak-zenkit-${stamp}`;
}

/** @param {string} absPath @param {string} stamp */
export async function backupPathBeforeReplace(absPath, stamp) {
  // In a home run the ledger keeps the original (and any user edit) in home-backups,
  // never as a sibling copy next to the generated file.
  const ledger = activeLedger();
  if (ledger) {
    await ledger.preserve(absPath);
    return (await lstatOrNull(absPath)) !== null;
  }
  try {
    await fs.lstat(absPath);
  } catch {
    return false;
  }
  const backup = absPath + installBackupSuffix(stamp);
  await fs.cp(absPath, backup, { recursive: true, force: true });
  return true;
}

function normalizeText(text) {
  return text.replace(/\r\n/g, "\n");
}

/** @returns {Promise<boolean>} true when file was written */
export async function writeFileWithBackup(file, content, stamp) {
  const want = normalizeText(content);
  let have = null;
  try {
    have = normalizeText(await fs.readFile(file, "utf8"));
  } catch {
    /* novo */
  }
  if (have === want) return false;
  if (have !== null && stamp) await backupPathBeforeReplace(file, stamp);
  await mkdirTracked(path.dirname(file));
  await writeFileTracked(file, content);
  return true;
}

/** @returns {Promise<string[]>} */
export async function listFilesRecursive(root) {
  const out = [];
  async function walk(dir, rel = "") {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${entry.name}` : entry.name;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(abs, r);
      else out.push(r.replace(/\\/g, "/"));
    }
  }
  await walk(root);
  return out.sort();
}

/** @returns {Promise<boolean>} */
export async function dirContentEqual(a, b) {
  try {
    const [aList, bList] = await Promise.all([listFilesRecursive(a), listFilesRecursive(b)]);
    if (aList.length !== bList.length) return false;
    for (let i = 0; i < aList.length; i++) {
      if (aList[i] !== bList[i]) return false;
      const ca = await fs.readFile(path.join(a, aList[i]));
      const cb = await fs.readFile(path.join(b, bList[i]));
      if (!ca.equals(cb)) return false;
    }
    return true;
  } catch {
    return false;
  }
}