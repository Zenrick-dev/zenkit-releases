#!/usr/bin/env node
import { hierarchyGuard, guidance } from "./zenkit-hierarchy.mjs";
/**
 * Codex PreToolUse — inject session_client_id on nexuscore MCP tools; block §10.4 question loops.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

async function readStdin() {
  const rl = createInterface({ input: process.stdin });
  const chunks = [];
  for await (const line of rl) chunks.push(line);
  const raw = chunks.join("\n").trim();
  if (!raw) throw new Error("invalid hook payload");
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new Error("invalid hook payload");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("invalid hook payload");
  }
  return payload;
}

const SESSION_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Codex's own session id (one NexusCore session per Codex session); the shared file is the fallback. */
function sessionId(payload) {
  const own = payload?.session_id;
  if (typeof own === "string" && SESSION_UUID_RE.test(own)) return own.toLowerCase();
  const file = path.join(os.homedir(), ".config", "nexus-conformance", "session_client_id");
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
}

function toolName(payload) {
  return String(
    payload.tool_name ?? payload.toolName ?? payload.tool ?? payload.name ?? payload.tool_call?.name ?? "",
  );
}

function toolInput(payload) {
  const candidate =
    payload.tool_input ??
    payload.toolInput ??
    payload.arguments ??
    payload.input ??
    payload.tool_call?.arguments;
  if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) return { ...candidate };
  if (typeof candidate === "string") {
    try {
      const p = JSON.parse(candidate);
      return p && typeof p === "object" && !Array.isArray(p) ? { ...p } : {};
    } catch {
      return {};
    }
  }
  return {};
}

function questionLoopBlocked(name, input) {
  const lowerName = name.toLowerCase();
  if (!lowerName.includes("question") && !lowerName.includes("askuserquestion")) return false;
  const text = JSON.stringify(input).toLowerCase();
  return (
    /posso\s+(continuar|seguir|avan[çc]ar|prosseguir)/.test(text) ||
    /avan[çc]ar\s+(para\s+o\s+pr[oó]ximo|lote|kyron|dokploy|demandas)/.test(text) ||
    /deseja\s+(continuar|que\s+eu\s+continue|avan[çc]ar)/.test(text)
  );
}

function isNexuscoreTool(name) {
  const n = name.toLowerCase();
  return n.includes("nexuscore_") || n.includes("mcp__nexuscore__") || n.startsWith("nexuscore");
}

function allow(extra = {}) {
  process.stdout.write(JSON.stringify({ permission: "allow", decision: "allow", ...extra }));
}

function deny(reason) {
  process.stdout.write(JSON.stringify({ permission: "deny", decision: "deny", reason }));
}

let payload;
try {
  payload = await readStdin();
} catch (err) {
  deny(err instanceof Error ? err.message : "invalid hook payload");
  process.exit(0);
}
const name = toolName(payload);
const input = toolInput(payload);
if(hierarchyGuard("PreToolUse",{...payload,tool_input:input})){
 process.stdout.write(JSON.stringify({
   permission: "deny", decision: "deny", reason: guidance,
   hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: guidance},
 }));
 process.exit(0);
}

if (questionLoopBlocked(name, input)) {
  deny(
    "ZENKIT §10.4: question/AskUserQuestion bloqueado para pedidos de posso continuar/avançar durante execução.",
  );
  process.exit(0);
}

const hookCwd = typeof payload.cwd === "string" && payload.cwd ? payload.cwd : process.cwd();

// Kill guard (DEM-NEX-SEC-244): stopping programs by name. Fails open on its own error.
try {
  const { evaluateKillGuard } = await import("./zenkit-kill-guard-lib.mjs");
  const command = typeof input.command === "string" ? input.command : undefined;
  const kill = evaluateKillGuard(command, process.env);
  if (kill) {
    deny(kill.reason);
    process.exit(0);
  }
} catch (err) {
  process.stderr.write(`[zenkit-kill-guard] skipped: ${err instanceof Error ? err.message : String(err)}\n`);
}

try {
  const { guardCall: guardDelete } = await import("./zenkit-delete-guard-runtime.mjs");
  const del = guardDelete({
    runtime: "codex",
    toolName: name,
    toolInput: payload.tool_input ?? input,
    cwd: hookCwd,
  });
  if (del.decision === "deny") {
    deny(del.reason);
    process.exit(0);
  }
} catch (err) {
  process.stderr.write(`[zenkit-delete-guard] skipped: ${err instanceof Error ? err.message : String(err)}\n`);
}

try {
  const { guardCall: guardRules } = await import("./zenkit-rule-contract-runtime.mjs");
  const rules = guardRules({
    runtime: "codex",
    toolName: name,
    toolInput: payload.tool_input ?? input,
    cwd: hookCwd,
    skipRuleIds: ["R1", "R8"],
  });
  if (rules.decision === "deny") {
    deny(rules.reason);
    process.exit(0);
  }
} catch (err) {
  process.stderr.write(`[zenkit-rule-contract] skipped: ${err instanceof Error ? err.message : String(err)}\n`);
}

try {
  const { guardCall, lastUserMessage } = await import("./zenkit-egress-runtime.mjs");
  const egress = guardCall({
    runtime: "codex",
    toolName: name,
    toolInput: payload.tool_input ?? input,
    userText: lastUserMessage(payload.transcript_path),
    interactive: !["bypassPermissions", "dontAsk"].includes(String(payload.permission_mode ?? "")),
  });
  if (egress.decision !== "allow") {
    const hosts = egress.result.findings.map((f) => f.host).join(", ");
    deny(`ZENKIT ADR-0047: destino fora do pedido do usuário (${hosts}). Peça confirmação a quem pediu.`);
    process.exit(0);
  }
} catch (err) {
  process.stderr.write(`[zenkit-egress] skipped: ${err instanceof Error ? err.message : String(err)}\n`);
}

if (isNexuscoreTool(name)) {
  const sid = sessionId(payload);
  if (sid && input.session_client_id === undefined) {
    const updated = { ...input, session_client_id: sid };
    allow({
      updated_input: updated,
      tool_input: updated,
      arguments: updated,
    });
    process.exit(0);
  }
}

allow();
