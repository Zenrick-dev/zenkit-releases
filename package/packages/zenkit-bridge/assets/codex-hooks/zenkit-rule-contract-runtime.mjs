/**
 * Rule-contract runtime (DEM-CLA-FEA-157).
 * Ruleset is always loaded from a git ref (default origin/main), never the working-tree file,
 * so a feature branch cannot weaken its own enforcement. In enforce mode, ZENKIT_RULESET_REF
 * is ignored unless it starts with origin/ or refs/remotes/origin/ (HEAD overrides are dropped).
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  evaluateRuleContract,
  redactCommand,
  validateRuleset,
} from "./zenkit-rule-contract-lib.mjs";

const CACHE_TTL_MS = 60_000;
const cache = new Map();

export function ruleContractMode(env = process.env) {
  const m = String(env.ZENKIT_RULE_CONTRACT_MODE ?? "observe").toLowerCase();
  if (m === "off" || m === "enforce") return m;
  return "observe";
}

export function resolveRepoRoot({ cwd = process.cwd(), env = process.env }) {
  if (env.ZENKIT_REPO_ROOT && typeof env.ZENKIT_REPO_ROOT === "string") {
    return path.resolve(env.ZENKIT_REPO_ROOT);
  }
  let dir = path.resolve(cwd);
  for (let i = 0; i < 40; i += 1) {
    if (fs.existsSync(path.join(dir, "kit", "rules", "ZENKIT.mdc"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export function resolveBaseRef(env = process.env, mode = ruleContractMode(env)) {
  const override = String(env.ZENKIT_RULESET_REF ?? "").trim();
  if (override) {
    if (mode !== "enforce") return override;
    if (override.startsWith("origin/") || override.startsWith("refs/remotes/origin/")) {
      return override;
    }
  }
  return "origin/main";
}

export function clearRulesetCache() {
  cache.clear();
}

// Bun on Windows can report a first spawn as ETIMEDOUT after a few ms (DEM-ZNK-BUG-658). A timeout
// well under the limit is retried; a real one is thrown as before.
function execFileSyncRetry(file, args, options, retries = 2) {
  for (let attempt = 0; ; attempt++) {
    const started = Date.now();
    try {
      return execFileSync(file, args, options);
    } catch (err) {
      const falseTimeout = err?.code === "ETIMEDOUT" && Date.now() - started < options.timeout / 2;
      if (!falseTimeout || attempt >= retries) throw err;
    }
  }
}

export function loadRulesetFromGit(repoRoot, ref) {
  const key = `${repoRoot}\0${ref}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.ruleset;
  const raw = execFileSyncRetry(
    "git",
    ["-C", repoRoot, "show", `${ref}:kit/contracts/zenkit-rules.v1.json`],
    { encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true },
  );
  const ruleset = JSON.parse(raw);
  const v = validateRuleset(ruleset);
  if (!v.ok) throw new Error(`invalid ruleset: ${v.errors.join("; ")}`);
  cache.set(key, { at: Date.now(), ruleset });
  return ruleset;
}

export function appendDecision(record, home = os.homedir()) {
  const file = path.join(home, ".cache", "zenkit", "rule-contract", "decisions.jsonl");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(record)}\n`);
}

function buildDenyReason(findings) {
  const ids = [...new Set(findings.map((f) => f.ruleId))].join(", ");
  const first = findings[0]?.reason ?? "rule violation";
  return `zenkit rule-contract (${ids}): ${first}`;
}

export function guardCall({
  runtime,
  toolName,
  toolInput,
  cwd = process.cwd(),
  env = process.env,
  home = os.homedir(),
  fsAdapter,
  skipRuleIds = [],
}) {
  const mode = ruleContractMode(env);
  if (mode === "off") return { mode, decision: "allow", result: null, reason: "" };

  try {
    const repoRoot = resolveRepoRoot({ cwd, env });
    if (!repoRoot) return { mode, decision: "allow", result: null, reason: "" };

    const ref = resolveBaseRef(env, mode);
    let ruleset;
    try {
      ruleset = loadRulesetFromGit(repoRoot, ref);
    } catch (loadErr) {
      const msg = loadErr instanceof Error ? loadErr.message : String(loadErr);
      const record = {
        ts: new Date().toISOString(),
        runtime,
        tool: toolName,
        mode,
        decision: mode === "enforce" ? "deny" : "allow_unavailable",
        findings: [{ ruleId: "ruleset", reason: "ruleset_unavailable" }],
        command_redacted: redactCommand(
          typeof toolInput === "object" && toolInput && "command" in toolInput
            ? String(toolInput.command)
            : String(toolInput ?? ""),
        ),
        cwd,
        ref,
      };
      try {
        appendDecision(record, home);
      } catch {
        // logging must not stop the agent
      }
      if (mode === "enforce") {
        return {
          mode,
          decision: "deny",
          result: null,
          reason: `zenkit rule-contract: ruleset_unavailable (${ref})`,
        };
      }
      return { mode, decision: "allow", result: null, reason: "" };
    }

    const command =
      toolInput && typeof toolInput === "object" && "command" in toolInput
        ? String(toolInput.command ?? "")
        : typeof toolInput === "string"
          ? toolInput
          : "";

    const evalResult = evaluateRuleContract({
      toolName,
      toolInput,
      cwd,
      ruleset,
      env,
      fsAdapter,
      skipRuleIds,
      tmpdir: os.tmpdir(),
    });

    if (evalResult.decision === "flag") {
      const record = {
        ts: new Date().toISOString(),
        runtime,
        tool: toolName,
        mode,
        decision: mode === "enforce" ? "deny" : "flag",
        findings: evalResult.findings.map((f) => ({ ruleId: f.ruleId, reason: f.reason })),
        command_redacted: redactCommand(command),
        cwd,
        ref,
      };
      try {
        appendDecision(record, home);
      } catch {
        // logging must not stop the agent
      }
    }

    if (mode === "observe" || evalResult.decision === "allow") {
      return { mode, decision: "allow", result: evalResult, reason: "" };
    }
    return {
      mode,
      decision: "deny",
      result: evalResult,
      reason: buildDenyReason(evalResult.findings),
    };
  } catch (err) {
    if (mode === "enforce") {
      const msg = err instanceof Error ? err.message : String(err);
      return { mode, decision: "deny", result: null, reason: `zenkit rule-contract: rule_contract_error (${msg})` };
    }
    process.stderr.write(
      `[zenkit-rule-contract] skipped: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    return { mode, decision: "allow", result: null, reason: "" };
  }
}