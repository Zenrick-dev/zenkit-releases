#!/usr/bin/env node
// Checks that a directory holds a package.json ready to publish as @zenrick/zenkit.
// Usage: node scripts/check-package.mjs <dir>   (exit 0 ok, 1 rejected, 2 usage)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PACKAGE_NAME = "@zenrick/zenkit";
export const REPOSITORY_URL = "git+https://github.com/Zenrick-dev/zenkit-releases.git";
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;

export function readManifest(dir) {
  const file = path.join(dir, "package.json");
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    throw new Error(`cannot read ${file}: ${err.code ?? err.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`${file} is not valid JSON: ${err.message}`);
  }
}

export function checkManifest(pkg) {
  if (typeof pkg !== "object" || pkg === null || Array.isArray(pkg)) {
    return ["package.json must contain a JSON object"];
  }
  const errors = [];
  if (pkg.name !== PACKAGE_NAME) {
    errors.push(`name must be "${PACKAGE_NAME}", got ${JSON.stringify(pkg.name)}`);
  }
  if (typeof pkg.version !== "string" || !VERSION_PATTERN.test(pkg.version)) {
    errors.push(`version must be a plain x.y.z, got ${JSON.stringify(pkg.version)}`);
  }
  if (pkg.private === true) {
    errors.push('"private" must not be true');
  }
  const url = pkg.repository?.url;
  if (url !== REPOSITORY_URL) {
    errors.push(`repository.url must be "${REPOSITORY_URL}", got ${JSON.stringify(url)}`);
  }
  return errors;
}

function main(argv) {
  const [dir] = argv;
  if (!dir) {
    console.error("usage: node scripts/check-package.mjs <dir>");
    return 2;
  }
  let pkg;
  try {
    pkg = readManifest(dir);
  } catch (err) {
    console.error(`check-package: ${err.message}`);
    return 1;
  }
  const errors = checkManifest(pkg);
  if (errors.length > 0) {
    for (const error of errors) console.error(`check-package: ${error}`);
    return 1;
  }
  console.log(`check-package: ok, ${PACKAGE_NAME}@${pkg.version}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
