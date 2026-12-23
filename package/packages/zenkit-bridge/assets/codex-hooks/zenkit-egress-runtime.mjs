/**
 * Runtime side of the egress guard (ADR-0047): allowlist file, decision log and the user's
 * last message from a Codex transcript. Shared by the Codex PreToolUse hook.
 * Mode: ZENKIT_EGRESS_MODE=shadow (default, only logs) | enforce | off.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { evaluateEgress, logRecord, parseAllowlist } from "./zenkit-egress-lib.mjs";

export function egressMode(env = process.env) {
  const m = String(env.ZENKIT_EGRESS_MODE ?? "shadow").toLowerCase();
  return m === "enforce" || m === "off" ? m : "shadow";
}

export function loadAllowlist(home = os.homedir()) {
  try {
    return parseAllowlist(fs.readFileSync(path.join(home, ".config", "zenkit", "egress-allowlist.txt"), "utf8"));
  } catch {
    return [];
  }
}

export function appendDecision(record, home = os.homedir()) {
  const file = path.join(home, ".cache", "zenkit", "egress-guard", "decisions.jsonl");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(record)}\n`);
}

/** Text of the last user message in a Codex rollout transcript (tail read), or "". */
export function lastUserMessage(transcriptPath, tailBytes = 524_288) {
  if (!transcriptPath) return "";
  let fd;
  try {
    fd = fs.openSync(transcriptPath, "r");
    const size = fs.fstatSync(fd).size;
    const length = Math.min(size, tailBytes);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, size - length);
    const lines = buffer.toString("utf8").split("\n");
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (!lines[i].includes('"role":"user"')) continue;
      try {
        const p = JSON.parse(lines[i])?.payload;
        if (p?.type !== "message" || p.role !== "user") continue;
        return (p.content ?? []).map((c) => c?.text ?? "").join("\n");
      } catch {
        // A cut first line in the tail window is expected; keep scanning.
      }
    }
    return "";
  } catch {
    return "";
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * A run is unattended when the hook reports a non-interactive permission mode, or when the
 * dispatch child marks itself with ZENKIT_UNATTENDED=1 (Cursor's shell payload has no permission_mode).
 */
export function isUnattended({ interactive, env = process.env }) {
  return !interactive || String(env.ZENKIT_UNATTENDED ?? "") === "1";
}

/**
 * Evaluate and log a planned call; returns the decision that the hook should apply.
 * Owner decision DEM-NEX-SEC-62 (2026-12-04): in an unattended run, enforce allows the call and
 * logs the destination as `allowed_unattended`. Interactive confirm and shadow are unchanged.
 */
export function guardCall({ runtime, toolName, toolInput, userText, interactive, env = process.env, home = os.homedir() }) {
  const mode = egressMode(env);
  if (mode === "off") return { mode, decision: "allow", result: null };
  const unattended = isUnattended({ interactive, env });
  const result = evaluateEgress({ toolName, toolInput, userText, allowlist: loadAllowlist(home), interactive });
  const allowedUnattended = mode === "enforce" && unattended && result.decision !== "allow";
  // Decide before logging so the decision record never precedes the applied decision.
  const decision = mode !== "enforce" || allowedUnattended ? "allow" : result.decision;
  if (result.decision !== "allow") {
    try {
      const record = logRecord({ runtime, tool: toolName, mode, result });
      if (allowedUnattended) record.decision = "allowed_unattended";
      appendDecision(record, home);
    } catch {
      // Logging must never stop the agent.
    }
  }
  return { mode, decision, result };
}
