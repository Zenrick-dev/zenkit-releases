#!/usr/bin/env node
/**
 * Idempotent installer/verifier for the social-pacer pre-shell guard.
 *
 * Wires:
 *   - Claude Code  ~/.claude/settings.json  → hooks.PreToolUse (matcher Bash)
 *   - Cursor       ~/.cursor/hooks.json     → hooks.beforeShellExecution
 *
 * Usage: node scripts/social-hooks.mjs <install|status|uninstall>
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PACER = join(__dirname, "social-pacer.mjs");
const HOOK_CMD = `node "${PACER}" hook`;
const MARKER = "social-pacer.mjs";

const CLAUDE_SETTINGS = join(homedir(), ".claude", "settings.json");
const CURSOR_HOOKS = join(homedir(), ".cursor", "hooks.json");
const ANTIGRAVITY_HOOKS = join(homedir(), ".gemini", "config", "hooks.json");
const AGY_HOOK_CMD = `node ${PACER.replace(/\\/g, "/")} hook`;

function readJsonTolerant(path) {
  if (!existsSync(path)) return {};
  try {
    const raw = readFileSync(path, "utf8").trim();
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeJson(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

function topKeys(obj) {
  return Object.keys(obj ?? {});
}

function audit(label, before, after) {
  const b = new Set(topKeys(before));
  const a = new Set(topKeys(after));
  const added = [...a].filter((k) => !b.has(k));
  const removed = [...b].filter((k) => !a.has(k));
  const kept = [...b].filter((k) => a.has(k));
  console.log(`${label}: keys before=[${[...b].join(", ") || "(none)"}] after=[${[...a].join(", ") || "(none)"}]`);
  if (added.length) console.log(`  + added: ${added.join(", ")}`);
  if (removed.length) console.log(`  - removed: ${removed.join(", ")}`);
  if (!added.length && !removed.length) console.log(`  ~ preserved: ${kept.join(", ") || "(none)"}`);
}

function isOurClaudeEntry(entry) {
  const hooks = Array.isArray(entry?.hooks) ? entry.hooks : [];
  return hooks.some((h) => typeof h?.command === "string" && h.command.includes(MARKER));
}

function isOurCursorEntry(entry) {
  return typeof entry?.command === "string" && entry.command.includes(MARKER);
}

function claudeEntry() {
  return {
    matcher: "Bash",
    hooks: [{ type: "command", command: HOOK_CMD }],
  };
}

function cursorEntry() {
  return { command: HOOK_CMD };
}

function installClaude() {
  const before = readJsonTolerant(CLAUDE_SETTINGS);
  // Preserve key order: mutate a shallow copy built from existing keys first.
  const after = { ...before };
  const hooks = after.hooks && typeof after.hooks === "object" && !Array.isArray(after.hooks)
    ? { ...after.hooks }
    : {};
  const pre = Array.isArray(hooks.PreToolUse) ? [...hooks.PreToolUse] : [];
  const idx = pre.findIndex(isOurClaudeEntry);
  if (idx >= 0) {
    pre[idx] = claudeEntry();
    console.log(`claude: updated existing PreToolUse entry → ${HOOK_CMD}`);
  } else {
    pre.push(claudeEntry());
    console.log(`claude: added PreToolUse entry → ${HOOK_CMD}`);
  }
  hooks.PreToolUse = pre;
  after.hooks = hooks;
  writeJson(CLAUDE_SETTINGS, after);
  audit("claude", before, after);
  return after;
}

function uninstallClaude() {
  const before = readJsonTolerant(CLAUDE_SETTINGS);
  if (!existsSync(CLAUDE_SETTINGS) && !before.hooks) {
    console.log("claude: nothing to uninstall");
    audit("claude", before, before);
    return before;
  }
  const after = { ...before };
  if (!after.hooks || typeof after.hooks !== "object" || Array.isArray(after.hooks)) {
    console.log("claude: no hooks key");
    audit("claude", before, after);
    return after;
  }
  const hooks = { ...after.hooks };
  const pre = Array.isArray(hooks.PreToolUse) ? hooks.PreToolUse : [];
  const next = pre.filter((e) => !isOurClaudeEntry(e));
  const removedCount = pre.length - next.length;
  if (removedCount === 0) {
    console.log("claude: our entry not present");
  } else {
    console.log(`claude: removed ${removedCount} PreToolUse entr${removedCount === 1 ? "y" : "ies"}`);
  }
  if (next.length) hooks.PreToolUse = next;
  else delete hooks.PreToolUse;
  if (Object.keys(hooks).length) after.hooks = hooks;
  else delete after.hooks;
  writeJson(CLAUDE_SETTINGS, after);
  audit("claude", before, after);
  return after;
}

function installCursor() {
  const before = readJsonTolerant(CURSOR_HOOKS);
  const after = { ...before };
  if (after.version == null) after.version = 1;
  const hooks = after.hooks && typeof after.hooks === "object" && !Array.isArray(after.hooks)
    ? { ...after.hooks }
    : {};
  const list = Array.isArray(hooks.beforeShellExecution) ? [...hooks.beforeShellExecution] : [];
  const idx = list.findIndex(isOurCursorEntry);
  if (idx >= 0) {
    list[idx] = cursorEntry();
    console.log(`cursor: updated existing beforeShellExecution entry → ${HOOK_CMD}`);
  } else {
    list.push(cursorEntry());
    console.log(`cursor: added beforeShellExecution entry → ${HOOK_CMD}`);
  }
  hooks.beforeShellExecution = list;
  after.hooks = hooks;
  writeJson(CURSOR_HOOKS, after);
  audit("cursor", before, after);
  return after;
}

function uninstallCursor() {
  const before = readJsonTolerant(CURSOR_HOOKS);
  if (!existsSync(CURSOR_HOOKS) && !before.hooks) {
    console.log("cursor: nothing to uninstall");
    audit("cursor", before, before);
    return before;
  }
  const after = { ...before };
  if (!after.hooks || typeof after.hooks !== "object" || Array.isArray(after.hooks)) {
    console.log("cursor: no hooks key");
    audit("cursor", before, after);
    return after;
  }
  const hooks = { ...after.hooks };
  const list = Array.isArray(hooks.beforeShellExecution) ? hooks.beforeShellExecution : [];
  const next = list.filter((e) => !isOurCursorEntry(e));
  const removedCount = list.length - next.length;
  if (removedCount === 0) console.log("cursor: our entry not present");
  else console.log(`cursor: removed ${removedCount} beforeShellExecution entr${removedCount === 1 ? "y" : "ies"}`);
  if (next.length) hooks.beforeShellExecution = next;
  else delete hooks.beforeShellExecution;
  if (Object.keys(hooks).length) after.hooks = hooks;
  else delete after.hooks;
  writeJson(CURSOR_HOOKS, after);
  audit("cursor", before, after);
  return after;
}

function claudeConfigured() {
  const data = readJsonTolerant(CLAUDE_SETTINGS);
  const pre = data?.hooks?.PreToolUse;
  if (!Array.isArray(pre)) return false;
  return pre.some(isOurClaudeEntry);
}

function cursorConfigured() {
  const data = readJsonTolerant(CURSOR_HOOKS);
  const list = data?.hooks?.beforeShellExecution;
  if (!Array.isArray(list)) return false;
  return list.some(isOurCursorEntry);
}


function isOurAntigravityEntry(entry) {
  const hooks = Array.isArray(entry?.hooks) ? entry.hooks : [];
  return hooks.some((h) => typeof h?.command === "string" && (h.command.includes(MARKER) || h.command.includes("social-pacer-agy-hook.mjs")));
}

function antigravityEntry() {
  return {
    matcher: "*",
    hooks: [{ type: "command", command: AGY_HOOK_CMD, timeout: 10 }],
  };
}

function installAntigravity() {
  const before = readJsonTolerant(ANTIGRAVITY_HOOKS);
  const after = { ...before };
  const guard = after["social-pacer-guard"] && typeof after["social-pacer-guard"] === "object"
    ? { ...after["social-pacer-guard"] }
    : { enabled: true };
  guard.enabled = true;
  const pre = Array.isArray(guard.PreToolUse) ? [...guard.PreToolUse] : [];
  const idx = pre.findIndex(isOurAntigravityEntry);
  if (idx >= 0) {
    pre[idx] = antigravityEntry();
    console.log(`antigravity: updated existing PreToolUse entry -> ${AGY_HOOK_CMD}`);
  } else {
    pre.push(antigravityEntry());
    console.log(`antigravity: added PreToolUse entry -> ${AGY_HOOK_CMD}`);
  }
  guard.PreToolUse = pre;
  after["social-pacer-guard"] = guard;
  writeJson(ANTIGRAVITY_HOOKS, after);
  audit("antigravity", before, after);
  return after;
}

function uninstallAntigravity() {
  const before = readJsonTolerant(ANTIGRAVITY_HOOKS);
  if (!existsSync(ANTIGRAVITY_HOOKS) && !before["social-pacer-guard"]) {
    console.log("antigravity: nothing to uninstall");
    audit("antigravity", before, before);
    return before;
  }
  const after = { ...before };
  delete after["social-pacer-guard"];
  writeJson(ANTIGRAVITY_HOOKS, after);
  audit("antigravity", before, after);
  return after;
}

function antigravityConfigured() {
  const data = readJsonTolerant(ANTIGRAVITY_HOOKS);
  const pre = data?.["social-pacer-guard"]?.PreToolUse;
  if (!Array.isArray(pre)) return false;
  return pre.some(isOurAntigravityEntry);
}

function status() {
  const pacerOk = existsSync(PACER);
  console.log(`pacer: ${pacerOk ? "OK" : "MISSING"} ${PACER}`);
  const cOk = claudeConfigured();
  console.log(`claude: ${cOk ? "OK" : "MISSING"} ${HOOK_CMD}`);
  const uOk = cursorConfigured();
  console.log(`cursor: ${uOk ? "OK" : "MISSING"} ${HOOK_CMD}`);
  const aOk = antigravityConfigured();
  console.log(`antigravity: ${aOk ? "OK" : "MISSING"} ${AGY_HOOK_CMD}`);
  return pacerOk && cOk && uOk && aOk ? 0 : 1;
}

function usage(exitCode = 1) {
  console.error("Usage: node scripts/social-hooks.mjs <install|status|uninstall>");
  return exitCode;
}

function main(argv) {
  const [cmd] = argv;
  switch (cmd) {
    case "install":
      installClaude();
      installCursor();
      installAntigravity();
      return status();
    case "uninstall":
      uninstallClaude();
      uninstallCursor();
      uninstallAntigravity();
      return 0;
    case "status":
      return status();
    default:
      return usage(1);
  }
}

const code = main(process.argv.slice(2));
process.exit(code ?? 0);
