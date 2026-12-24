#!/usr/bin/env node
/**
 * Hook for headless Cursor dispatch children (DEM-ZNK-BUG-383, DEM-ZNK-SEC-123).
 * Read tools always pass. Shell commands go to the install guard (argv[2] is the bridge entry).
 * When the guard cannot answer, a command that may install packages is denied as not vetted and
 * every other command passes, as before the guard existed.
 */
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const INSTALL_HINT = /\b(?:npm|pnpm|yarn|npx|bunx|pip3?|uvx?|python3?|py)\b/i;
const GUARD_TIMEOUT_MS = Number(process.env.ZENKIT_INSTALL_GUARD_TIMEOUT_MS) || 35000;

function parse(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

function isShellEvent(payload) {
  return (
    payload.hook_event_name === "beforeShellExecution" ||
    typeof payload.command === "string" ||
    /^(?:Shell|Bash|PowerShell)$/i.test(String(payload.tool_name ?? ""))
  );
}

function commandOf(payload) {
  if (typeof payload.command === "string") return payload.command;
  return typeof payload.tool_input?.command === "string" ? payload.tool_input.command : "";
}

function fallback(command) {
  if (!INSTALL_HINT.test(command)) return { permission: "allow" };
  return { permission: "deny", user_message: "zenkit install-guard: não vistoriado (o guard não respondeu)" };
}

function readStdin() {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

function guardAnswer(raw, cli) {
  const run = spawnSync(process.execPath, [cli, "install-guard-hook", "--cursor"], {
    input: raw,
    encoding: "utf8",
    timeout: GUARD_TIMEOUT_MS,
    windowsHide: true,
  });
  if (run.error || run.status !== 0) return null;
  const answer = parse(String(run.stdout).trim());
  return answer && ["allow", "deny", "ask"].includes(answer.permission) ? answer : null;
}

function main() {
  let command = "";
  try {
    const raw = readStdin();
    const payload = parse(raw);
    if (!payload || !isShellEvent(payload)) return { permission: "allow" };
    command = commandOf(payload);
    const cli = process.argv[2] ?? "";
    return (cli && guardAnswer(raw, cli)) || fallback(command);
  } catch {
    return fallback(command);
  }
}

process.stdout.write(`${JSON.stringify(main())}\n`);
process.exitCode = 0;
