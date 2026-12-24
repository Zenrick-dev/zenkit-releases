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

/** Pointer written by bridge-pin under the home folder: the build the Stop hook runs. */
export const BRIDGE_POINTER_REL = join(".zenkit", "bridge-current.json");

/**
 * Index path of the build named by the pointer text, or null when the text is missing, unparseable, has
 * no dir, or its dist/index.js is gone. fileExists is injected so the rule stays pure.
 */
export function pointerBridgeIndex(pointerText, fileExists) {
  if (typeof pointerText !== "string") return null;
  let pointer;
  try {
    pointer = JSON.parse(pointerText);
  } catch {
    return null;
  }
  if (!pointer || typeof pointer !== "object" || typeof pointer.dir !== "string" || !pointer.dir) return null;
  const index = join(pointer.dir, "dist", "index.js");
  return fileExists(index) ? index : null;
}

/** Bridge the Stop hook runs: the pinned build when it is valid, else the argv path, else null. */
export function chooseStopBridge(pointerText, argvBridge, fileExists) {
  return pointerBridgeIndex(pointerText, fileExists) ?? (argvBridge || null);
}

/** Pointer text under home, or null when the file is absent or unreadable. */
export function readBridgePointer(home) {
  try {
    return readFileSync(join(home, BRIDGE_POINTER_REL), "utf8");
  } catch {
    return null;
  }
}
