/**
 * Session cost and file changes for the panel (DEM-NEX-PER-23). Used by the Codex hooks:
 * SessionStart records a git baseline, Stop reports cumulative tokens + changed files to
 * NexusCore POST /v1/sessions/usage. Everything here fails open.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Cumulative input/output tokens from the last token_count event of a Codex transcript. */
export function readCodexUsage(transcriptPath, tailBytes = 262_144) {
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
        const total = JSON.parse(lines[i])?.payload?.info?.total_token_usage;
        if (Number.isFinite(total?.input_tokens)) {
          return { inputTokens: total.input_tokens, outputTokens: Number(total.output_tokens) || 0 };
        }
      } catch {
        // The first line of the tail window is usually cut; keep scanning backwards.
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * Cumulative Claude Code usage, read incrementally: only the bytes after `prev.offset` are parsed.
 * Claude writes one line per content block with the same message, so a message counts once
 * (lines of one message are consecutive). Input includes cache reads and writes, like Codex.
 */
export function readClaudeUsage(transcriptPath, prev = {}) {
  const acc = {
    offset: Number(prev.offset) || 0,
    lastId: prev.lastId ?? null,
    inputTokens: Number(prev.inputTokens) || 0,
    outputTokens: Number(prev.outputTokens) || 0,
  };
  if (!transcriptPath) return acc;
  let fd;
  try {
    fd = fs.openSync(transcriptPath, "r");
    const size = fs.fstatSync(fd).size;
    if (size < acc.offset) Object.assign(acc, { offset: 0, lastId: null, inputTokens: 0, outputTokens: 0 });
    if (size === acc.offset) return acc;
    const buffer = Buffer.alloc(size - acc.offset);
    fs.readSync(fd, buffer, 0, buffer.length, acc.offset);
    const text = buffer.toString("utf8");
    const end = text.lastIndexOf("\n");
    if (end < 0) return acc;
    for (const line of text.slice(0, end).split("\n")) {
      if (!line.includes('"usage"')) continue;
      try {
        const row = JSON.parse(line);
        const msg = row?.message;
        const u = msg?.usage;
        if (row?.type !== "assistant" || !u || !msg.id || msg.id === acc.lastId) continue;
        acc.lastId = msg.id;
        acc.inputTokens +=
          (Number(u.input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0) + (Number(u.cache_read_input_tokens) || 0);
        acc.outputTokens += Number(u.output_tokens) || 0;
      } catch {
        // Malformed line: skip it.
      }
    }
    acc.offset += Buffer.byteLength(text.slice(0, end + 1), "utf8");
    return acc;
  } catch {
    return acc;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** Same derivation as zenkit-bridge board/session-id.ts: the id each client uses on MCP calls. */
export function sessionUuid(raw, client) {
  const id = String(raw ?? "");
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) return id.toLowerCase();
  const hex = createHash("sha256").update(`${client}:${id}`).digest("hex").slice(0, 32);
  const versioned = `${hex.slice(0, 12)}5${hex.slice(13)}`;
  const variant = ((parseInt(versioned[16], 16) & 0x3) | 0x8).toString(16);
  const v = `${versioned.slice(0, 16)}${variant}${versioned.slice(17)}`;
  return [v.slice(0, 8), v.slice(8, 12), v.slice(12, 16), v.slice(16, 20), v.slice(20, 32)].join("-");
}

const DEMAND_SEGMENT = /^(dem-[a-z0-9]{2,6}(?:-[a-z0-9]{2,6})?-\d+)/i;

/**
 * Demand stamped on the session, read from the worktree path
 * (`<...>/.cache/zenkit/worktrees/<project>/<demand>`). The deepest matching segment wins, so
 * a project folder named after a demand cannot shadow the real one. Null when none matches.
 */
export function demandFromDirectory(dir) {
  const parts = String(dir ?? "").split(/[\\/]+/).filter(Boolean);
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const m = DEMAND_SEGMENT.exec(parts[i]);
    if (m) return m[1].toUpperCase();
  }
  return null;
}

/**
 * Demand handed down by `dispatch_handoff` in the executor environment. Covers a run whose cwd
 * is not a demand worktree (dispatched from the main checkout). Null when absent or invalid.
 */
export function demandFromEnv(env = {}) {
  const raw = String(env.ZENKIT_DEMAND_ID ?? env.NEXUS_DEMAND_ID ?? "").trim();
  const m = DEMAND_SEGMENT.exec(raw);
  return m ? m[1].toUpperCase() : null;
}

const GIT_TIMEOUT_MS = 20_000;

function git(cwd, args, timeoutMs = GIT_TIMEOUT_MS) {
  // The stop hook must not hang on a broken repo, so each git call is capped. 4 s (then 10 s)
  // was too tight for a cold git.exe spawn on a loaded Windows box under the full vitest suite
  // (dispatch worktrees + usage repos in parallel), which turned a healthy repo into null. The
  // cap is per call and a caller that owns the machine load (the test) can raise it, so a
  // starved runner cannot turn a healthy repo into a false "no changes".
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", timeout: timeoutMs, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
}

/** Paths with uncommitted changes (porcelain v1, renames counted by their new path). */
export function dirtyPaths(cwd, opts = {}) {
  const out = new Set();
  for (const line of git(cwd, ["status", "--porcelain"], opts.gitTimeoutMs).split("\n")) {
    if (line.length < 4) continue;
    const p = line.slice(3).split(" -> ").pop().replace(/^"|"$/g, "");
    if (p) out.add(p);
  }
  return out;
}

export function captureBaseline(cwd, opts = {}) {
  try {
    return { head: git(cwd, ["rev-parse", "HEAD"], opts.gitTimeoutMs).trim(), dirty: [...dirtyPaths(cwd, opts)] };
  } catch {
    return null;
  }
}

/**
 * Distinct files changed since the baseline: committed since its HEAD plus uncommitted now,
 * minus files that were already dirty when the session started.
 */
export function changedSince(cwd, baseline, opts = {}) {
  if (!baseline?.head) return null;
  try {
    const files = dirtyPaths(cwd, opts);
    const head = git(cwd, ["rev-parse", "HEAD"], opts.gitTimeoutMs).trim();
    if (head !== baseline.head) {
      for (const f of git(cwd, ["diff", "--name-only", `${baseline.head}..${head}`], opts.gitTimeoutMs).split("\n")) {
        if (f.trim()) files.add(f.trim());
      }
    }
    for (const f of baseline.dirty ?? []) files.delete(f);
    return files.size;
  } catch {
    return null;
  }
}

export function stateFile(session, home = os.homedir()) {
  const safe = String(session).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80);
  return path.join(home, ".cache", "zenkit", "usage", `${safe}.json`);
}

/** Baselines per working directory, so a session that moves between repos counts each one. */
export function loadState(session, home) {
  try {
    return JSON.parse(fs.readFileSync(stateFile(session, home), "utf8"));
  } catch {
    return { baselines: {} };
  }
}

export function saveState(session, state, home) {
  const file = stateFile(session, home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(state));
}

export function recordBaseline(session, cwd, home) {
  const state = loadState(session, home);
  const key = path.resolve(cwd);
  if (!state.baselines[key]) {
    const b = captureBaseline(cwd);
    if (b) state.baselines[key] = b;
    saveState(session, state, home);
  }
  return state;
}

export function filesChanged(session, cwd, home) {
  const state = recordBaseline(session, cwd, home);
  let total = 0;
  for (const [dir, baseline] of Object.entries(state.baselines)) {
    total += changedSince(dir, baseline) ?? 0;
  }
  return total;
}

/** NexusCore session of a Codex hook: Codex's own session id, else the shared fallback file. */
export function codexSessionId(payload, home = os.homedir()) {
  const own = payload?.session_id;
  if (typeof own === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(own)) {
    return own.toLowerCase();
  }
  return nexusSessionId(home);
}

/** The shared fallback id (zenkit-session-start mints it when the payload has no session_id). */
export function nexusSessionId(home = os.homedir()) {
  try {
    const id = fs.readFileSync(path.join(home, ".config", "nexus-conformance", "session_client_id"), "utf8").trim();
    return /^[0-9a-f-]{36}$/i.test(id) ? id : null;
  } catch {
    return null;
  }
}

export function boardConfig(home = os.homedir(), env = process.env) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(home, ".config", "zenkit", "board.json"), "utf8"));
    const key = (env.NEXUS_API_KEY ?? (cfg.keyFile ? fs.readFileSync(cfg.keyFile, "utf8") : "")).trim();
    if (!cfg.apiUrl || !key) return null;
    return { apiUrl: String(cfg.apiUrl).replace(/\/+$/, ""), apiKey: key, host: cfg.host ?? null };
  } catch {
    return null;
  }
}

export async function sendUsage({ config, session, client, report, fetchImpl = fetch, timeoutMs = 4000 }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers = {
      authorization: `Bearer ${config.apiKey}`,
      "content-type": "application/json",
      "x-client-ref": client,
      "x-session-client-id": session,
    };
    if (config.host) headers["x-host-ref"] = config.host;
    const res = await fetchImpl(`${config.apiUrl}/v1/sessions/usage`, {
      method: "POST",
      headers,
      body: JSON.stringify(report),
      signal: controller.signal,
    });
    return res.ok;
  } finally {
    clearTimeout(timer);
  }
}
