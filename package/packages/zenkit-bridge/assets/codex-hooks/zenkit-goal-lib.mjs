import { existsSync, readFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";

/** Git repo root for `cwd`, matching `goal on-stop` (does not walk to filesystem root). */
export function resolveRoot(cwd) {
  const base = typeof cwd === "string" && cwd ? cwd : process.cwd();
  const result = spawnSync("git", ["rev-parse", "--show-toplevel"], {
    cwd: base,
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.status === 0) {
    const top = result.stdout.trim();
    if (top) return resolve(top);
  }
  return resolve(base);
}

function goalDir(root) {
  return join(root, ".zenkit", "goal");
}

export function activePointerPath(root) {
  return join(goalDir(root), "active");
}

/** Same semantics as zenkit-bridge `loadActiveGoal`: pointer + readable goal file. */
export function loadActiveGoal(root) {
  const pointer = activePointerPath(root);
  if (!existsSync(pointer)) return null;
  const id = readFileSync(pointer, "utf8").trim();
  if (!id) return null;
  try {
    const raw = JSON.parse(readFileSync(join(goalDir(root), `${id}.json`), "utf8"));
    if (!raw || typeof raw !== "object" || typeof raw.status !== "string") return null;
    return raw;
  } catch {
    return null;
  }
}

export function goalPointerPresent(root) {
  return existsSync(activePointerPath(root));
}