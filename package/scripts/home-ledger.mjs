/**
 * Ledger of what a home install changed (DEM-ZNK-FEA-526).
 *
 * While a ledger is active (withHomeLedger) every change the generator makes is
 * recorded before it happens, and the record is appended to a journal next to the
 * manifest, so a killed process leaves a usable trail. Originals and user edits are
 * copied under ~/.zenkit/home-backups/<stamp>/<relative path>, a folder the generator
 * never removes, and every copy is hash-checked before its source is removed or
 * overwritten. Outside a home run the primitives are plain fs calls.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { appendFileSync, promises as fs, readFileSync } from "node:fs";
import path from "node:path";

export const STATE_DIR = ".zenkit";
export const JOURNAL_FILE = ".zenkit/home-install.journal";
export const BACKUP_ROOT = ".zenkit/home-backups";
/** Temporary file a write creates beside its target: `<target>.zenkit-tmp-<pid>`. */
export const TEMP_SUFFIX = ".zenkit-tmp-";
/** Folders the generator writes into; a link here is recorded as a root, not refused. */
export const ROOT_NAMES = [".cursor", ".claude", ".codex", ".gemini", ".agents"];

const storage = new AsyncLocalStorage();

export function withHomeLedger(ledger, fn) {
  return storage.run(ledger, fn);
}

export function activeLedger() {
  return storage.getStore() ?? null;
}

export function sha256Of(data) {
  return createHash("sha256").update(data).digest("hex");
}

export async function sha256File(abs) {
  return sha256Of(await fs.readFile(abs));
}

export async function lstatOrNull(abs) {
  try {
    return await fs.lstat(abs);
  } catch (err) {
    if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return null;
    throw err;
  }
}

export function samePath(a, b) {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** Relative path from home with forward slashes; throws when the path is not strictly below home. */
export function relativeInHome(home, abs) {
  const rel = path.relative(home, abs);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`caminho fora da home: ${abs}`);
  }
  return rel.split(path.sep).join("/");
}

/** Link type to recreate a link to st's target (dir links are junctions on Windows). */
export function linkTypeFor(isDirectory) {
  if (!isDirectory) return "file";
  return process.platform === "win32" ? "junction" : "dir";
}

/**
 * Refuses a path whose ancestors include a link. A recorded root link is the only
 * exception: below it, the chain is checked against the root's resolved target.
 */
export async function assertNoLinkedAncestors(home, roots, rel) {
  const segs = rel.split("/");
  const root = roots?.[segs[0]];
  const parts = root ? segs.slice(1) : segs;
  const realBase = root ? root.target : await fs.realpath(home);
  let lex = root ? root.target : home;
  for (let i = 0; i < parts.length - 1; i++) {
    lex = path.join(lex, parts[i]);
    const st = await lstatOrNull(lex);
    if (!st) return;
    if (st.isSymbolicLink()) throw new Error(`caminho passa por link: ${lex}`);
    const real = await fs.realpath(lex);
    const expected = path.join(realBase, ...parts.slice(0, i + 1));
    if (!samePath(real, expected)) throw new Error(`caminho resolve para fora da home: ${lex}`);
  }
}

export async function unlinkLink(abs) {
  try {
    await fs.unlink(abs);
  } catch (err) {
    if (!["EPERM", "EISDIR", "EACCES"].includes(err?.code)) throw err;
    // A Windows junction is removed with rmdir, which never follows it.
    await fs.rmdir(abs);
  }
}

export class HomeLedger {
  /**
   * @param {object} opts
   * @param {string} opts.home absolute home directory
   * @param {string} opts.stamp backup stamp of this install (kept across a resumed run)
   * @param {Record<string, object>} [opts.records] records so far (manifest + journal)
   * @param {object[]} [opts.edits] user edits preserved so far
   * @param {Record<string, object>} [opts.roots] linked root folders so far
   */
  constructor({ home, stamp, records = {}, edits = [], roots = {} }) {
    this.home = home;
    this.stamp = stamp;
    this.records = { ...records };
    this.edits = [...edits];
    this.roots = { ...roots };
    this.journalPath = path.join(home, JOURNAL_FILE);
  }

  /** Records what this run starts with, and any linked root folders, before any change. */
  async start({ originsProven }) {
    // The journal lives in this folder, so its own creation is recorded right after it is made.
    const stateDir = path.join(this.home, STATE_DIR);
    if (!(await lstatOrNull(stateDir))) {
      await fs.mkdir(stateDir, { mode: 0o700 });
      this.records[STATE_DIR] = { existedBefore: false, kind: "dir", backup: null, originalSha256: null, sha256: null, mode: 0o700 };
      this.journal({ op: "rec", rel: STATE_DIR, entry: this.records[STATE_DIR] });
    }
    this.terminateTornLine();
    await this.discoverRoots();
    await this.recoverPending();
    this.journal({ op: "meta", stamp: this.stamp, originsProven });
  }

  /** A line the killed run left without its newline must not be glued to the next event. */
  terminateTornLine() {
    let raw;
    try {
      raw = readFileSync(this.journalPath);
    } catch (err) {
      if (err?.code === "ENOENT") return;
      throw err;
    }
    if (raw.length > 0 && raw[raw.length - 1] !== 0x0a) appendFileSync(this.journalPath, "\n", { mode: 0o644 });
  }

  journal(event) {
    appendFileSync(this.journalPath, JSON.stringify(event) + "\n", { mode: 0o644 });
  }

  rel(abs) {
    return relativeInHome(this.home, abs);
  }

  async guard(rel) {
    await assertNoLinkedAncestors(this.home, this.roots, rel);
  }

  /** A root folder that is a link is recorded once, with its resolved target. */
  async discoverRoots() {
    for (const name of ROOT_NAMES) {
      const abs = path.join(this.home, name);
      const st = await lstatOrNull(abs);
      const known = this.roots[name];
      if (!st?.isSymbolicLink()) {
        if (known) throw new Error(`a pasta ${name} era um link e não é mais; não instalo por ela`);
        continue;
      }
      const target = await fs.realpath(abs);
      const isDir = (await fs.stat(abs)).isDirectory();
      if (known) {
        if (!samePath(known.target, target)) throw new Error(`a pasta ${name} agora aponta para outro lugar`);
        continue;
      }
      this.roots[name] = { target, linkType: linkTypeFor(isDir) };
      this.journal({ op: "root", name, root: this.roots[name] });
    }
  }

  /** Records a path the first time it is touched: what it was, and a backup of its content if a file. */
  async snapshot(abs) {
    const rel = this.rel(abs);
    if (this.records[rel]) return rel;
    await this.guard(rel);
    const st = await lstatOrNull(abs);
    const entry = { existedBefore: st !== null, kind: null, backup: null, originalSha256: null, sha256: null };
    // The original mode comes back on uninstall; links carry no mode of their own.
    if (st && !st.isSymbolicLink()) entry.mode = st.mode & 0o7777;
    if (st?.isSymbolicLink()) {
      entry.kind = "link";
      entry.target = await fs.readlink(abs);
      entry.linkType = linkTypeFor((await fs.stat(abs).catch(() => null))?.isDirectory() ?? false);
    } else if (st?.isDirectory()) {
      entry.kind = "dir";
    } else if (st?.isFile()) {
      entry.kind = "file";
      const data = await fs.readFile(abs);
      entry.originalSha256 = sha256Of(data);
      entry.backup = `${BACKUP_ROOT}/${this.stamp}/${rel}`;
      await this.mkdirs(path.dirname(path.join(this.home, entry.backup)), 0o700);
      await fs.writeFile(path.join(this.home, entry.backup), data, { mode: 0o600 });
      const copied = await sha256File(path.join(this.home, entry.backup));
      if (copied !== entry.originalSha256) throw new Error(`cópia do original não confere: ${rel}`);
    }
    this.records[rel] = entry;
    this.journal({ op: "rec", rel, entry });
    return rel;
  }

  /**
   * Before a write or removal of a path that already has a record: if what is on disk
   * is not ours (not the hash we wrote, not the original), keep it as a user edit.
   */
  async preserve(abs) {
    const rel = this.rel(abs);
    const entry = this.records[rel];
    if (!entry) return this.snapshot(abs);
    if (entry.kind !== "file") return;
    await this.guard(rel);
    const st = await lstatOrNull(abs);
    if (!st?.isFile()) return;
    const data = await fs.readFile(abs);
    const current = sha256Of(data);
    if (current === entry.sha256 || current === entry.originalSha256 || current === entry.pending?.sha256) return;
    // The same content already kept for this path in this run: one copy, one listing.
    if (this.edits.some((e) => e.rel === rel && e.sha256 === current)) return;
    let backup = `${BACKUP_ROOT}/${this.stamp}/${rel}`;
    for (let n = 1; await lstatOrNull(path.join(this.home, backup)); n++) {
      backup = `${BACKUP_ROOT}/${this.stamp}/${rel}.${n}`;
    }
    await this.mkdirs(path.dirname(path.join(this.home, backup)), 0o700);
    await fs.writeFile(path.join(this.home, backup), data, { mode: 0o600 });
    if ((await sha256File(path.join(this.home, backup))) !== current) {
      throw new Error(`cópia da edição do usuário não confere: ${rel}`);
    }
    const edit = { rel, backup, sha256: current, stamp: this.stamp };
    this.edits.push(edit);
    this.journal({ op: "edit", edit });
  }

  /**
   * Writes data at abs atomically. The pending hash and the temporary file are journaled
   * before the temporary file exists; the temporary file is created already at the final mode,
   * written beside the target and renamed over it; only then is the new hash committed. Until
   * the rename the target keeps its previous content, which the record still holds in sha256.
   */
  async write(abs, data) {
    const rel = this.rel(abs);
    await this.preserve(abs);
    await this.guard(rel);
    const entry = this.records[rel] ?? (await this.recordNew(rel));
    const st = await lstatOrNull(abs);
    if (st?.isSymbolicLink()) throw new Error(`não escreve através de link: ${rel}`);
    await settleMode(path.dirname(abs), "dir", { ledger: this });
    const mode = targetMode("file", st, entry, st === null);
    const tmpRel = `${rel}${TEMP_SUFFIX}${process.pid}`;
    entry.kind = "file";
    entry.pending = { tmp: tmpRel, sha256: sha256Of(data) };
    this.journal({ op: "rec", rel, entry });
    const tmpAbs = path.join(this.home, tmpRel);
    await fs.writeFile(tmpAbs, data, { mode });
    await fs.chmod(tmpAbs, mode);
    // A read-only target (Windows) gets its owner write bit back only to be replaced.
    if (st?.isFile() && !(st.mode & 0o200)) await fs.chmod(abs, (st.mode & 0o7777) | 0o200);
    await fs.rename(tmpAbs, abs);
    const after = await fs.stat(abs);
    if ((after.mode & 0o7777) !== mode) await fs.chmod(abs, mode);
    entry.sha256 = entry.pending.sha256;
    entry.pending = null;
    this.journal({ op: "rec", rel, entry });
  }

  /** A run killed mid-write left a temporary file and a pending hash: remove the file, settle the hash. */
  async recoverPending() {
    for (const [rel, entry] of Object.entries(this.records)) {
      if (!entry.pending) continue;
      await fs.rm(path.join(this.home, entry.pending.tmp), { force: true });
      const abs = path.join(this.home, rel);
      if ((await lstatOrNull(abs))?.isFile() && (await sha256File(abs)) === entry.pending.sha256) {
        entry.sha256 = entry.pending.sha256;
      }
      entry.pending = null;
      this.journal({ op: "rec", rel, entry });
    }
  }

  async recordNew(rel) {
    const entry = { existedBefore: false, kind: "file", backup: null, originalSha256: null, sha256: null };
    this.records[rel] = entry;
    return entry;
  }

  /**
   * Creates folders one by one, recording each one this run creates before it is made.
   * A created folder gets the mode given (0755 by default, 0700 for backups), exactly.
   */
  async mkdirs(dir, mode = 0o755) {
    const rel = this.rel(dir);
    await this.guard(`${rel}/_`);
    const created = [];
    let cur = dir;
    while (cur !== this.home && !(await lstatOrNull(cur))) {
      created.unshift(cur);
      cur = path.dirname(cur);
    }
    for (const d of created) {
      const r = this.rel(d);
      const prev = this.records[r];
      // A placeholder for a path that did not exist yet (kind null) is ours to make into a folder.
      if (!prev || (prev.kind === null && !prev.existedBefore)) {
        // The mode is recorded so a later sweep of older records leaves it alone.
        this.records[r] = { existedBefore: false, kind: "dir", backup: null, originalSha256: null, sha256: null, mode };
        this.journal({ op: "rec", rel: r, entry: this.records[r] });
      } else if (prev.kind === "link" && !prev.dirCreated) {
        prev.dirCreated = true;
        this.journal({ op: "rec", rel: r, entry: prev });
      }
      await fs.mkdir(d, { mode });
      await fs.chmod(d, mode);
    }
  }

  /** Before a removal the generator is about to do: keeps what is in the tree, never following links. */
  async snapshotTree(abs) {
    const st = await lstatOrNull(abs);
    if (!st || st.isSymbolicLink()) return;
    await this.preserve(abs);
    if (st.isDirectory()) {
      for (const name of await fs.readdir(abs)) await this.snapshotTree(path.join(abs, name));
    }
  }

  /** A link the generator replaces: its target is recorded, and only the link is removed. */
  async removeLink(abs) {
    await this.snapshot(abs);
    await unlinkLink(abs);
  }
}

const OWNER_BITS = { file: 0o200, dir: 0o700 };
const DEFAULT_MODE = { file: 0o644, dir: 0o755 };

/**
 * The mode a path ends with. ZenKit never adds a group or other bit. A new path gets the
 * default. A path that existed keeps its recorded original mode plus the owner bits. A record
 * without a mode (written by an older build) drops the group and other write bits.
 */
export function targetMode(kind, st, entry, created) {
  if (created || !st) return DEFAULT_MODE[kind];
  if (entry?.existedBefore && typeof entry.mode === "number") return (entry.mode | OWNER_BITS[kind]) & 0o7777;
  return (((st.mode & 0o7777) & ~0o022) | OWNER_BITS[kind]) & 0o7777;
}

/** Sets abs to its target mode when it differs, recording the original first when a ledger is active. */
export async function settleMode(abs, kind, { created = false, ledger = activeLedger() } = {}) {
  const st = await lstatOrNull(abs);
  if (!st || st.isSymbolicLink()) return;
  if (ledger && samePath(abs, ledger.home)) return;
  if (ledger) await ledger.snapshot(abs);
  const entry = ledger ? ledger.records[ledger.rel(abs)] : undefined;
  const want = targetMode(kind, st, entry, created);
  if ((st.mode & 0o7777) !== want) await fs.chmod(abs, want);
}

/**
 * Brings the records an older build wrote to their target modes (0.7.2 left our files at 0666).
 * Only paths whose content is still the one ZenKit wrote are touched.
 */
export async function settleRecordedModes(ledger) {
  for (const [rel, entry] of Object.entries(ledger.records)) {
    if (typeof entry.mode === "number" || (entry.kind !== "file" && entry.kind !== "dir")) continue;
    const abs = path.join(ledger.home, rel);
    const st = await lstatOrNull(abs);
    if (!st || st.isSymbolicLink()) continue;
    if (entry.kind === "file") {
      if (!st.isFile() || !entry.sha256 || (await sha256File(abs)) !== entry.sha256) continue;
    } else if (!st.isDirectory()) {
      continue;
    }
    const want = targetMode(entry.kind, st, entry, false);
    if ((st.mode & 0o7777) !== want) await fs.chmod(abs, want);
  }
}

export async function writeFileTracked(abs, data) {
  const ledger = activeLedger();
  if (!ledger) {
    const prev = await lstatOrNull(abs);
    await fs.writeFile(abs, data, { mode: DEFAULT_MODE.file });
    return settleMode(abs, "file", { created: prev === null, ledger: null });
  }
  return ledger.write(abs, data);
}

export async function copyFileTracked(src, dst) {
  const ledger = activeLedger();
  if (!ledger) {
    const prev = await lstatOrNull(dst);
    await fs.copyFile(src, dst);
    return settleMode(dst, "file", { created: prev === null, ledger: null });
  }
  return ledger.write(dst, await fs.readFile(src));
}

export async function mkdirTracked(dir) {
  const ledger = activeLedger();
  if (!ledger) return fs.mkdir(dir, { recursive: true, mode: DEFAULT_MODE.dir });
  return ledger.mkdirs(dir);
}

/** Snapshots a path (file or tree) before the generator removes it. */
export async function beforeRemoveTracked(abs) {
  const ledger = activeLedger();
  if (ledger) await ledger.snapshotTree(abs);
}
