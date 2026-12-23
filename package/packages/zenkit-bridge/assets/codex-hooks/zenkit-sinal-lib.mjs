/**
 * Fire-and-forget session_signal for the Codex hooks (DEM-NEX-FEA-201). The bridge CLI owns
 * throttling (5 s floor, 60 s heartbeat) and the HTTP call; a missing bridge or a dead
 * NexusCore never blocks the hook.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function resolveBridge(env = process.env, home = os.homedir()) {
  if (env.ZENKIT_BRIDGE_BIN) return env.ZENKIT_BRIDGE_BIN;
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(home, ".config", "zenkit", "board.json"), "utf8"));
    return typeof cfg.bridgePath === "string" ? cfg.bridgePath : undefined;
  } catch {
    return undefined;
  }
}

/** Batch wake is only advertised while the session is actively working (not idle-waiting). */
export function batchSignalArgs(state, env = process.env, cwd = process.cwd()) {
  if (state !== "trabalhando") return [];
  const root = env.ZENKIT_CODEX_RESUME_ROOT?.trim();
  if (!root || !path.isAbsolute(root)) return [];
  const here = path.relative(root, cwd);
  if (here === ".." || here.startsWith(".." + path.sep) || path.isAbsolute(here)) return [];
  try {
    const directory = path.join(root, ".zenkit", "goal");
    const id = fs.readFileSync(path.join(directory, "active"), "utf8").trim();
    if (!/^goal-\d{8}-\d{6}$/u.test(id)) return [];
    const goal = JSON.parse(fs.readFileSync(path.join(directory, id + ".json"), "utf8"));
    if (goal.batch === true && goal.status === "active") return ["--target", "lote-" + id, "--wake", "codex-resume"];
  } catch (error) {
    if (error.code !== "ENOENT") process.stderr.write("[zenkit-sinal] batch state unavailable.\n");
  }
  return [];
}

export function sendSinal(session, state, run = execFile, env = process.env) {
  const bridge = resolveBridge(env);
  if (!bridge || !session) return false;
  run(
    process.execPath,
    [
      bridge,
      "board",
      "sinal",
      "--client",
      "codex",
      "--session",
      session,
      "--state",
      state,
      ...batchSignalArgs(state, env),
    ],
    { timeout: 8000, windowsHide: true },
    () => {},
  );
  return true;
}