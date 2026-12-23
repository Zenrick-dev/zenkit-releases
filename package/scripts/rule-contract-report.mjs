#!/usr/bin/env node
// Summarize rule-contract decisions for observe rollout / false-positive triage.
// Usage: node scripts/rule-contract-report.mjs [--since YYYY-MM-DD] [--file path] [--json]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const asJson = args.includes("--json");
const file = opt("--file") ?? path.join(os.homedir(), ".cache", "zenkit", "rule-contract", "decisions.jsonl");
const since = opt("--since") ?? "0000-00-00";

if (!fs.existsSync(file)) {
  console.log(`no decisions logged yet (${file})`);
  process.exit(0);
}

const byDay = new Map();
const byRule = new Map();
const byRuntime = new Map();
const byDecision = new Map();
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
  byDay.set(`${day} ${r.decision}`, (byDay.get(`${day} ${r.decision}`) ?? 0) + 1);
  byRuntime.set(r.runtime, (byRuntime.get(r.runtime) ?? 0) + 1);
  byDecision.set(r.decision, (byDecision.get(r.decision) ?? 0) + 1);
  for (const f of r.findings ?? []) {
    byRule.set(f.ruleId, (byRule.get(f.ruleId) ?? 0) + 1);
  }
}

const summary = {
  total,
  since,
  file,
  byDay: Object.fromEntries([...byDay.entries()].sort()),
  byRuntime: Object.fromEntries(byRuntime),
  byDecision: Object.fromEntries(byDecision),
  byRule: Object.fromEntries([...byRule.entries()].sort((a, b) => b[1] - a[1])),
  nexusEventSkeleton: {
    type: "ZENKIT_RULE_CONTRACT_FP",
    payload: {
      since,
      countsByRule: Object.fromEntries(byRule),
      note: "Manual triage after observe week; register false positives via record_event",
    },
  },
};

if (asJson) {
  console.log(JSON.stringify(summary, null, 2));
  process.exit(0);
}

console.log(`rule-contract decisions: ${total} (since ${since})`);
console.log("per day:");
for (const [k, v] of [...byDay.entries()].sort()) console.log(`  ${k}: ${v}`);
console.log("per runtime:");
for (const [k, v] of byRuntime) console.log(`  ${k}: ${v}`);
console.log("per rule:");
for (const [k, v] of [...byRule.entries()].sort((a, b) => b[1] - a[1])) console.log(`  ${k}: ${v}`);
console.log("\nNexusCore record_event skeleton (ZENKIT_RULE_CONTRACT_FP):");
console.log(JSON.stringify(summary.nexusEventSkeleton, null, 2));