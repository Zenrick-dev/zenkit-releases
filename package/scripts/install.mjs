#!/usr/bin/env node
/**
 * Alias estável: node scripts/install.mjs --into <projeto>
 * O comando novo é `zenkit init` (scripts/cli.mjs).
 */
import { runCli } from "./cli.mjs";

runCli(["init", ...process.argv.slice(2)]).catch((e) => {
  process.stderr.write(String(e?.message || e) + "\n");
  process.exit(e.exitCode || 1);
});
