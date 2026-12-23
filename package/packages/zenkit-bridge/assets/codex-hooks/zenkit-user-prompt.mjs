#!/usr/bin/env node
import { hierarchyGuard, guidance } from "./zenkit-hierarchy.mjs";
/** Codex UserPromptSubmit: the turn starts, so the session is `trabalhando` (DEM-NEX-FEA-201). */
import { createInterface } from "node:readline";
import { sendSinal } from "./zenkit-sinal-lib.mjs";
import { codexSessionId } from "./zenkit-usage-lib.mjs";

import { lintMandate } from "./zenkit-mandate-lint.mjs";

const lines = [];
for await (const line of createInterface({ input: process.stdin })) lines.push(line);
let payload = {};
try {
  payload = JSON.parse(lines.join("\n").trim() || "{}");
} catch {
  payload = {};
}
try {
  const issues = typeof payload.prompt === "string" ? lintMandate(payload.prompt) : [];
  if (issues.length) {
    process.stdout.write(JSON.stringify({ decision: "block", reason: issues.join("; ") }));
    process.exit(0);
  }
  if (hierarchyGuard("UserPromptSubmit",payload)) process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:"UserPromptSubmit",additionalContext:guidance}}));
  sendSinal(codexSessionId(payload), "trabalhando");
} catch (err) {
  process.stderr.write(`[zenkit-sinal] skipped: ${err instanceof Error ? err.message : String(err)}\n`);
}
