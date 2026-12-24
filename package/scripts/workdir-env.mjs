// Child env that names its own folder. OpenCode and other CLIs read PWD before the process cwd, so an
// inherited PWD sends the executor to the folder the parent was started from (DEM-ZNK-BUG-657).
import path from "node:path";

const STALE_KEYS = ["pwd", "oldpwd", "init_cwd"];

/** Copy of `base` with PWD = `cwd` (resolved); stale PWD/OLDPWD/INIT_CWD keys in any case are dropped. Never mutates `base`. */
export function envForCwd(cwd, base = process.env) {
  const env = {};
  for (const [key, value] of Object.entries(base)) {
    if (STALE_KEYS.includes(key.toLowerCase())) continue;
    env[key] = value;
  }
  env.PWD = path.resolve(cwd);
  return env;
}
