#!/usr/bin/env node
/**
 * Codex PostToolUse: session guard (DEM-ZEN-PER-21). Fail-open: any error here lets the
 * call through, because a broken guard must never break the agent.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { emptyState, readInputTokens, renderPostToolUse, step } from "./zenkit-guard-lib.mjs";

async function readStdin() {
  const rl = createInterface({ input: process.stdin });
  const chunks = [];
  for await (const line of rl) chunks.push(line);
  const raw = chunks.join("\n").trim();
  if (!raw) return { ok: true, value: {} };
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return { ok: false, error: "payload must be a JSON object" };
    }
    return { ok: true, value };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function stateFile(sessionId) {
  const safe = String(sessionId).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80);
  return path.join(os.homedir(), ".cache", "zenkit", "codex-guard", `${safe}.json`);
}

function incidentFile() {
  return path.join(os.homedir(), ".cache", "zenkit", "codex-guard", "incidents.log");
}

/** Best-effort incident record: stderr + one JSON line in incidents.log. Never throws. */
function recordIncident(kind, detail) {
  const record = { at: new Date().toISOString(), kind, ...detail };
  try {
    process.stderr.write(`[zenkit-guard] ${kind}: ${detail.error ?? detail.file ?? ""}\n`);
  } catch {
    // stderr unavailable
  }
  try {
    const file = incidentFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(record)}\n`);
  } catch {
    // logging must never break the agent
  }
}

function loadState(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") return emptyState();
    recordIncident("corrupt_state", { file, error: err instanceof Error ? err.message : String(err) });
    return emptyState();
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("state is not a JSON object");
    }
    return { ...emptyState(), ...parsed };
  } catch (err) {
    recordIncident("corrupt_state", { file, error: err instanceof Error ? err.message : String(err) });
    return emptyState();
  }
}

try {
  const parsed = await readStdin();
  if (!parsed.ok) {
    recordIncident("invalid_payload", { error: parsed.error });
    process.exit(0);
  }
  const payload = parsed.value;
  if (!payload.session_id) process.exit(0);
  const file = stateFile(payload.session_id);
  const { state, action } = step(loadState(file), {
    turnId: payload.turn_id,
    toolName: payload.tool_name,
    toolInput: payload.tool_input,
    toolResponse: payload.tool_response,
    inputTokens: readInputTokens(payload.transcript_path),
  });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(state));
  const out = renderPostToolUse(action);
  if (out) process.stdout.write(JSON.stringify(out));
} catch (err) {
  process.stderr.write(`[zenkit-guard] skipped: ${err instanceof Error ? err.message : String(err)}\n`);
}
process.exit(0);
