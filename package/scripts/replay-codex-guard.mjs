#!/usr/bin/env node
// Replay a Codex rollout (.jsonl, decompressed) through the session guard and report where it
// would have acted (DEM-ZEN-PER-21). Prints counts and positions only, never conversation content.
// Usage: node scripts/replay-codex-guard.mjs <rollout.jsonl>
import fs from "node:fs";
import readline from "node:readline";
import { emptyState, guardLimits, step } from "../packages/zenkit-bridge/assets/codex-hooks/zenkit-guard-lib.mjs";

const file = process.argv[2];
if (!file) {
  console.error("usage: replay-codex-guard.mjs <rollout.jsonl>");
  process.exit(2);
}

const limits = guardLimits();
const pending = new Map();
let state = emptyState();
let turn = 0;
let inputTokens = null;
let calls = 0;
const fired = [];

const rl = readline.createInterface({ input: fs.createReadStream(file, "utf8"), crlfDelay: Infinity });
for await (const line of rl) {
  let o;
  try {
    o = JSON.parse(line);
  } catch {
    continue;
  }
  const p = o.payload ?? {};
  if (o.type === "event_msg" && p.type === "task_started") turn += 1;
  if (o.type === "event_msg" && p.type === "token_count") {
    const n = p.info?.total_token_usage?.input_tokens;
    if (Number.isFinite(n)) inputTokens = n;
  }
  if (o.type !== "response_item") continue;
  if (p.type === "custom_tool_call" || p.type === "function_call") {
    pending.set(p.call_id, { name: p.name, input: p.type === "custom_tool_call" ? p.input : p.arguments });
  } else if (p.type === "custom_tool_call_output" || p.type === "function_call_output") {
    const call = pending.get(p.call_id);
    if (!call) continue;
    calls += 1;
    const r = step(
      state,
      { turnId: turn, toolName: call.name, toolInput: call.input, toolResponse: p.output, inputTokens },
      limits,
    );
    state = r.state;
    if (r.action) fired.push({ call: calls, turn, kind: r.action.kind, tokens: inputTokens });
    if (r.action?.kind === "stop") break;
  }
}

const first = (kind) => fired.find((f) => f.kind === kind);
console.log(JSON.stringify({ limits, calls_replayed: calls, final_input_tokens: inputTokens, file_changes: state.mutations }));
for (const kind of ["warn", "block", "stop"]) {
  const f = first(kind);
  console.log(kind, f ? `first at call ${f.call} (turn ${f.turn}, ${Math.round((f.tokens ?? 0) / 1e6)}M input)` : "never", `count=${fired.filter((x) => x.kind === kind).length}`);
}
