#!/usr/bin/env node
/**
 * Monorepo entry (coordenação §7b) — implementation lives in packages/zenkit-bridge/scripts/.
 */
export { avaliarVigilanciaMandato } from "../packages/zenkit-bridge/scripts/avaliar-vigilancia-mandato.mjs";

import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const impl = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "packages",
  "zenkit-bridge",
  "scripts",
  "avaliar-vigilancia-mandato.mjs",
);

function isMain() {
  try {
    const u = new URL(import.meta.url);
    const a = process.argv[1];
    if (!a) return false;
    return u.pathname.endsWith(a.replace(/\\/g, "/").split("/").pop());
  } catch {
    return false;
  }
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, "/")}` || isMain()) {
  const r = spawnSync(process.execPath, [impl, ...process.argv.slice(2)], {
    stdio: "inherit",
    env: process.env,
    windowsHide: true,
  });
  process.exit(r.status ?? 1);
}
