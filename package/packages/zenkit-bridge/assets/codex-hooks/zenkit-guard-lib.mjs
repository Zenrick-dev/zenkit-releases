/**
 * Codex session guard (DEM-ZEN-PER-21). Pure logic, shared by the PostToolUse hook and the
 * rollout replay script.
 *
 * Measured on the 2026-11-13 rollout that motivated it: no call repeated byte for byte, and
 * the waits were never back to back, but the session burned 180M input tokens with 4 file
 * changes. So there are two signals:
 *   - polling: waiting on the same target again and getting the same output (no progress);
 *   - ceiling: cumulative input tokens for the session.
 */
import crypto from "node:crypto";
import fs from "node:fs";

const num = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export function guardLimits(env = process.env) {
  return {
    pollWarn: num(env.ZENKIT_GUARD_POLL_WARN, 5),
    pollBlock: num(env.ZENKIT_GUARD_POLL_BLOCK, 10),
    inputWarn: num(env.ZENKIT_GUARD_INPUT_WARN, 50_000_000),
    inputStop: num(env.ZENKIT_GUARD_INPUT_STOP, 100_000_000),
  };
}

const MUTATING_TOOLS = /^(apply_patch|edit|write|multiedit|notebookedit|create_file|str_replace)$/i;

export function emptyState() {
  return { turnId: null, polls: {}, mutations: 0, inputWarned: false };
}

function asObject(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

/** The process a call is waiting on, or null when the call is not a poll. */
export function pollTarget(toolName, toolInput) {
  const name = String(toolName ?? "").toLowerCase();
  const input = asObject(toolInput);
  if (name === "wait") return input.cell_id ?? input.session_id ?? input.id ?? null;
  if (name === "write_stdin" && !input.chars) return input.session_id ?? null;
  return null;
}

export function isMutation(toolName) {
  return MUTATING_TOOLS.test(String(toolName ?? ""));
}

/** Hash of a tool response with timing noise removed, so "same answer" compares equal. */
export function outputHash(response) {
  let text = typeof response === "string" ? response : JSON.stringify(response ?? null);
  text = text
    .replace(/(wall[ _]?time|elapsed|duration)[^,\n}]*/gi, "")
    .replace(/\d+(\.\d+)?\s?(ms|s)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
}

/**
 * Advance the guard by one tool result. Returns the new state and at most one action:
 * stop (end the session), block (refuse with a reason) or warn (context for the model).
 */
export function step(prev, event, limits = guardLimits()) {
  const state = { ...prev, polls: { ...prev.polls } };
  if (event.turnId !== undefined && event.turnId !== state.turnId) {
    state.turnId = event.turnId;
    state.polls = {};
  }
  if (isMutation(event.toolName)) {
    state.mutations += 1;
    state.polls = {};
  }

  const tokens = Number(event.inputTokens);
  if (Number.isFinite(tokens) && tokens >= limits.inputStop) {
    return {
      state,
      action: {
        kind: "stop",
        reason:
          `ZenKit guard: this session used ${fmt(tokens)} input tokens (limit ${fmt(limits.inputStop)}) ` +
          `with ${state.mutations} file edit(s) seen by the guard (edits made inside exec are not counted). Stopping. Summarize what was delivered and start a fresh session if work remains.`,
      },
    };
  }

  let action = null;
  const target = pollTarget(event.toolName, event.toolInput);
  if (target != null) {
    const key = String(target);
    const hash = outputHash(event.toolResponse);
    const seen = state.polls[key];
    const count = seen && seen.hash === hash ? seen.count + 1 : 1;
    state.polls[key] = { hash, count };
    if (count >= limits.pollBlock) {
      action = {
        kind: "block",
        reason:
          `ZenKit guard: waited ${count} times on ${key} with no new output. ` +
          "Stop polling it: do something else, kill the process, or report that it is stuck.",
      };
    } else if (count === limits.pollWarn) {
      action = {
        kind: "warn",
        reason: `ZenKit guard: ${count} waits on ${key} returned the same output. Polling more will not change it.`,
      };
    }
  }

  if (!action && Number.isFinite(tokens) && tokens >= limits.inputWarn && !state.inputWarned) {
    state.inputWarned = true;
    action = {
      kind: "warn",
      reason:
        `ZenKit guard: this session already used ${fmt(tokens)} input tokens with ${state.mutations} file edit(s) seen by the guard (edits made inside exec are not counted). ` +
        `It stops at ${fmt(limits.inputStop)}. Finish the current deliverable or wrap up.`,
    };
  }
  return { state, action };
}

function fmt(n) {
  return `${Math.round(n / 1_000_000)}M`;
}

/** PostToolUse stdout for an action (Codex hooks schema); null means "say nothing". */
export function renderPostToolUse(action) {
  if (!action) return null;
  if (action.kind === "stop") return { continue: false, stopReason: action.reason, systemMessage: action.reason };
  if (action.kind === "block") return { decision: "block", reason: action.reason };
  return { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: action.reason } };
}

/** Cumulative input tokens from the last token_count event in a Codex transcript, or null. */
export function readInputTokens(transcriptPath, tailBytes = 262_144) {
  if (!transcriptPath) return null;
  let fd;
  try {
    fd = fs.openSync(transcriptPath, "r");
    const size = fs.fstatSync(fd).size;
    const length = Math.min(size, tailBytes);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, size - length);
    const lines = buffer.toString("utf8").split("\n");
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (!lines[i].includes("token_count")) continue;
      try {
        const tokens = JSON.parse(lines[i])?.payload?.info?.total_token_usage?.input_tokens;
        if (Number.isFinite(tokens)) return tokens;
      } catch {
        // A partial first line in the tail window is expected; keep scanning backwards.
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
