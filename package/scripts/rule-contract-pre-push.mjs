#!/usr/bin/env node
/**
 * Pre-push helper: R4 push to main/master in enforce mode (observe logs only).
 * Usage: echo "$stdin" | node scripts/rule-contract-pre-push.mjs [remote_name] [remote_url]
 */
import fs from "node:fs";

const mode = String(process.env.ZENKIT_RULE_CONTRACT_MODE ?? "observe").toLowerCase();
const remoteName = process.argv[2] ?? "origin";
const remoteUrl = process.argv[3] ?? "";

function readRefs() {
  let raw = "";
  try {
    raw = fs.readFileSync(0, "utf8");
  } catch {
    return [];
  }
  return raw
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

function parseRefLine(line) {
  const parts = line.trim().split(/\s+/);
  if (parts.length < 4) return null;
  return { localRef: parts[0], localSha: parts[1], remoteRef: parts[2], remoteSha: parts[3] };
}

function pushesProtected(refLine) {
  if (!refLine) return false;
  if (refLine.localSha === "0000000000000000000000000000000000000000") return false;
  return refLine.remoteRef === "refs/heads/main" || refLine.remoteRef === "refs/heads/master";
}

const lines = readRefs();
const violations = lines.map(parseRefLine).filter((r) => pushesProtected(r));

if (violations.length === 0) {
  process.exit(0);
}

const msg = `rule-contract R4: push to protected ${violations.map((v) => v.remoteRef).join(", ")} via ${remoteName}${remoteUrl ? ` (${remoteUrl})` : ""}`;

if (mode === "observe" || mode === "off") {
  console.log(`[rule-contract observe] ${msg}`);
  process.exit(0);
}

if (process.env.AGENT_PUSH_PROTECTED_ALLOWED === "1") {
  console.log(`[rule-contract] ${msg} — allowed: AGENT_PUSH_PROTECTED_ALLOWED=1`);
  process.exit(0);
}

console.error(`==> [rule-contract] ${msg}`);
console.error("--> use a feature branch + PR, or set AGENT_PUSH_PROTECTED_ALLOWED=1 with owner order.");
process.exit(1);