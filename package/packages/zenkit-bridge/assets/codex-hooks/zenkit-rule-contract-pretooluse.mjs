#!/usr/bin/env node
import { createInterface } from "node:readline";

async function readStdin() {
  const rl = createInterface({ input: process.stdin });
  const chunks = [];
  for await (const line of rl) chunks.push(line);
  const raw = chunks.join("\n").trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function toolName(payload) {
  return String(
    payload.tool_name ?? payload.toolName ?? payload.tool ?? payload.name ?? "",
  );
}

function toolInput(payload) {
  const candidate =
    payload.tool_input ?? payload.toolInput ?? payload.arguments ?? payload.input;
  if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) return { ...candidate };
  if (typeof candidate === "string") {
    try {
      const p = JSON.parse(candidate);
      return p && typeof p === "object" && !Array.isArray(p) ? { ...p } : { command: candidate };
    } catch {
      return { command: candidate };
    }
  }
  if (typeof payload.command === "string") return { command: payload.command };
  return {};
}

const payload = await readStdin();
const name = toolName(payload);
const input = toolInput(payload);
const hookCwd = typeof payload.cwd === "string" && payload.cwd ? payload.cwd : process.cwd();

try {
  const { guardCall } = await import("./zenkit-rule-contract-runtime.mjs");
  const r = guardCall({
    runtime: payload.runtime ?? "cursor",
    toolName: name || (input.command ? "Shell" : ""),
    toolInput: input,
    cwd: hookCwd,
    env: process.env,
  });
  if (r.decision === "deny") {
    const reason = r.reason || "zenkit rule-contract: denied";
    process.stdout.write(
      JSON.stringify({ permission: "deny", decision: "deny", reason, userMessage: reason }),
    );
    process.exit(0);
  }
} catch (err) {
  process.stderr.write(
    `[zenkit-rule-contract] skipped: ${err instanceof Error ? err.message : String(err)}\n`,
  );
}

process.stdout.write(JSON.stringify({ permission: "allow", decision: "allow" }));
process.exit(0);