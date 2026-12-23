#!/usr/bin/env node
// Imports an npm tarball (from `npm pack`) into this repository's package/ directory.
// Usage: node scripts/import-package.mjs <tarball.tgz>
// Nothing in package/ is replaced unless the extracted manifest passes check-package.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkManifest, readManifest } from "./check-package.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const target = path.join(repoRoot, "package");

// GNU tar reads "C:" in an archive path as a remote host, so tar only ever sees
// a plain file name: the tarball is copied next to the extraction folder first.
function extractTarball(tarball, work) {
  const archive = "package.tgz";
  const extractDir = "extracted";
  fs.copyFileSync(tarball, path.join(work, archive));
  fs.mkdirSync(path.join(work, extractDir));
  execFileSync("tar", ["-xzf", archive, "-C", extractDir], {
    cwd: work,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return path.join(work, extractDir, "package");
}

function replacePackageDir(source) {
  if (path.basename(target) !== "package" || path.dirname(target) !== repoRoot) {
    throw new Error(`refusing to replace ${target}`);
  }
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(source, target, { recursive: true, errorOnExist: true, force: false });
}

export function importPackage(tarball) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "zenkit-import-"));
  try {
    const extracted = extractTarball(path.resolve(tarball), work);
    const errors = checkManifest(readManifest(extracted));
    if (errors.length > 0) {
      throw new Error(`package rejected:\n  ${errors.join("\n  ")}`);
    }
    replacePackageDir(extracted);
    return readManifest(target);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

function main(argv) {
  const [tarball] = argv;
  if (!tarball) {
    console.error("usage: node scripts/import-package.mjs <tarball.tgz>");
    return 2;
  }
  try {
    const pkg = importPackage(tarball);
    console.log(`import-package: ${pkg.name}@${pkg.version} imported into ${target}`);
    return 0;
  } catch (err) {
    console.error(`import-package: ${err.message}`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
