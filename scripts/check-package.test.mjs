// Tests for scripts/check-package.mjs: one valid case and one failing case per rule.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkManifest, REPOSITORY_URL } from "./check-package.mjs";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "check-package.mjs");

function validManifest() {
  return {
    name: "@zenrick/zenkit",
    version: "0.7.2",
    repository: { type: "git", url: REPOSITORY_URL },
  };
}

function runCli(dirContents) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "check-package-test-"));
  try {
    if (dirContents !== undefined) {
      fs.writeFileSync(path.join(dir, "package.json"), dirContents);
    }
    return spawnSync(process.execPath, [SCRIPT, dir], { encoding: "utf8" });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("accepts a manifest that meets every rule", () => {
  const pkg = validManifest();

  const errors = checkManifest(pkg);

  assert.deepEqual(errors, []);
});

test("rejects a different package name", () => {
  const pkg = { ...validManifest(), name: "zenkit" };

  const errors = checkManifest(pkg);

  assert.equal(errors.length, 1);
  assert.match(errors[0], /name must be/);
});

test("rejects a version that is not plain x.y.z", () => {
  for (const version of ["0.7", "0.7.2-beta.1", "v0.7.2", "0.7.2 ", undefined]) {
    const pkg = { ...validManifest(), version };

    const errors = checkManifest(pkg);

    assert.equal(errors.length, 1, `version ${JSON.stringify(version)}`);
    assert.match(errors[0], /version must be a plain x\.y\.z/);
  }
});

test("rejects a private package", () => {
  const pkg = { ...validManifest(), private: true };

  const errors = checkManifest(pkg);

  assert.equal(errors.length, 1);
  assert.match(errors[0], /"private" must not be true/);
});

test("accepts private set to false", () => {
  const pkg = { ...validManifest(), private: false };

  assert.deepEqual(checkManifest(pkg), []);
});

test("rejects a repository url other than the release repository", () => {
  const pkg = {
    ...validManifest(),
    repository: { type: "git", url: "git+https://github.com/Zenrick-dev/zenkit.git" },
  };

  const errors = checkManifest(pkg);

  assert.equal(errors.length, 1);
  assert.match(errors[0], /repository\.url must be/);
});

test("rejects a missing repository field", () => {
  const { repository, ...pkg } = validManifest();

  const errors = checkManifest(pkg);

  assert.equal(errors.length, 1);
  assert.match(errors[0], /repository\.url must be/);
});

test("rejects a manifest that is not a JSON object", () => {
  assert.equal(checkManifest(null).length, 1);
  assert.equal(checkManifest(["@zenrick/zenkit"]).length, 1);
});

test("CLI exits 0 for a valid package.json", () => {
  const result = runCli(JSON.stringify(validManifest()));

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /ok, @zenrick\/zenkit@0\.7\.2/);
});

test("CLI exits 1 when package.json is missing", () => {
  const result = runCli(undefined);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /cannot read/);
});

test("CLI exits 1 when package.json is not valid JSON", () => {
  const result = runCli("{ not json");

  assert.equal(result.status, 1);
  assert.match(result.stderr, /not valid JSON/);
});

test("CLI exits 1 and names every failing rule", () => {
  const result = runCli(JSON.stringify({ name: "other", version: "1.0", private: true }));

  assert.equal(result.status, 1);
  assert.match(result.stderr, /name must be/);
  assert.match(result.stderr, /version must be/);
  assert.match(result.stderr, /"private" must not be true/);
  assert.match(result.stderr, /repository\.url must be/);
});

test("CLI exits 2 without a directory argument", () => {
  const result = spawnSync(process.execPath, [SCRIPT], { encoding: "utf8" });

  assert.equal(result.status, 2);
});
