#!/usr/bin/env node
// Summarize the egress guard decision log (ADR-0047 shadow phase): what it would have
// confirmed or blocked, per day, runtime and host. Reads ~/.cache/zenkit/egress-guard/decisions.jsonl.
// Usage: node scripts/egress-guard-report.mjs [--since YYYY-MM-DD] [--file path]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const file = opt("--file") ?? path.join(os.homedir(), ".cache", "zenkit", "egress-guard", "decisions.jsonl");
const since = opt("--since") ?? "0000-00-00";

if (!fs.existsSync(file)) {
  console.log(`no decisions logged yet (${file})`);
  process.exit(0);
}

const byDay = new Map();
const byHost = new Map();
const byUnresolved = new Map();
const byRuntime = new Map();
let total = 0;
for (const line of fs.readFileSync(file, "utf8").split("\n")) {
  if (!line.trim()) continue;
  let r;
  try {
    r = JSON.parse(line);
  } catch {
    continue;
  }
  const day = String(r.ts ?? "").slice(0, 10);
  if (day < since) continue;
  total += 1;
  const key = `${day} ${r.decision}`;
  byDay.set(key, (byDay.get(key) ?? 0) + 1);
  byRuntime.set(r.runtime, (byRuntime.get(r.runtime) ?? 0) + 1);
  for (const f of r.findings ?? []) {
    const h = `${f.host} (${f.effect}${f.hasData ? ", with data" : ""})`;
    if (f.kind === "unresolved") byUnresolved.set(h, (byUnresolved.get(h) ?? 0) + 1);
    else byHost.set(h, (byHost.get(h) ?? 0) + 1);
  }
}

const top = (m, n = 15) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
console.log(`decisions that would not be allowed: ${total} (since ${since})`);
console.log("per day:");
for (const [k, v] of [...byDay.entries()].sort()) console.log(`  ${k}: ${v}`);
console.log("per runtime:");
for (const [k, v] of top(byRuntime)) console.log(`  ${k}: ${v}`);
console.log("top destinations (candidates for the allowlist if legitimate):");
for (const [k, v] of top(byHost)) console.log(`  ${v}  ${k}`);
console.log("unresolved destinations (variables/unparsable):");
for (const [k, v] of top(byUnresolved)) console.log(`  ${v}  ${k}`);
