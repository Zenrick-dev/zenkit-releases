/**
 * Runtime wrapper for the destructive-delete guard (DEM-CLA-FEA-157 R8).
 * Mode: ZENKIT_DELETE_GUARD_MODE = off | observe | enforce.
 *
 * Default depends on the host (DEM-ZNK-BUG-460):
 * - personal host: observe (log only, fail-open).
 * - shared host (ZENKIT_HOST_ROLE=shared or ZENKIT_SHARED_HOST=1): enforce (deny flagged deletes).
 *   Observing on a shared host requires the explicit opt-in ZENKIT_DELETE_GUARD_MODE=observe.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { evaluateDeleteGuard, logRecord, parseExtraRoots } from "./zenkit-delete-guard-lib.mjs";

const TRUTHY = new Set(["1", "true", "yes", "on"]);

/** Shared hosts fail closed unless the operator explicitly opts into observe. */
export function isSharedHost(env = process.env) {
  const role = String(env.ZENKIT_HOST_ROLE ?? "").trim().toLowerCase();
  if (role === "shared") return true;
  const flag = String(env.ZENKIT_SHARED_HOST ?? "").trim().toLowerCase();
  return TRUTHY.has(flag);
}

function explicitGuardMode(env = process.env) {
  const m = String(env.ZENKIT_DELETE_GUARD_MODE ?? "").trim().toLowerCase();
  if (m === "off" || m === "observe" || m === "enforce") return m;
  return null;
}

export function deleteGuardMode(env = process.env) {
  return explicitGuardMode(env) ?? (isSharedHost(env) ? "enforce" : "observe");
}

export function appendDecision(record, home = os.homedir()) {
  const file = path.join(home, ".cache", "zenkit", "delete-guard", "decisions.jsonl");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(record)}\n`);
}

function denyReason(findings, { sharedDefault = false } = {}) {
  const first = findings[0];
  const link = first?.target ?? "path";
  const resolved = first?.resolved ?? "";
  const base =
    `zenkit delete-guard (DEM-CLA-FEA-157): delete would follow a link or land outside allowed roots ` +
    `(target "${link}" → "${resolved}"). Remove only the link after checking LinkType, e.g. ` +
    `(Get-Item "${link}").Delete() in PowerShell — never recursive delete through a junction.`;
  if (!sharedDefault) return base;
  return (
    `${base} Shared host default is deny (DEM-ZNK-BUG-460): to log only, opt in explicitly with ` +
    `ZENKIT_DELETE_GUARD_MODE=observe.`
  );
}

/**
 * Evaluate a shell tool call. Personal hosts default to observe; shared hosts default to enforce.
 * Observe never blocks; enforce denies flagged deletes.
 */
export function guardCall({
  runtime,
  toolName,
  toolInput,
  cwd = process.cwd(),
  env = process.env,
  home = os.homedir(),
  fsAdapter,
}) {
  const fsImpl = fsAdapter ?? fs;
  const explicitMode = explicitGuardMode(env);
  const sharedDefault = explicitMode === null && isSharedHost(env);
  const mode = explicitMode ?? (sharedDefault ? "enforce" : "observe");
  if (mode === "off") return { mode, decision: "allow", result: null, reason: "" };

  try {
    // Every temp location counts: Git Bash often exports TMPDIR=/tmp while TEMP/TMP hold the real Windows path.
    const tmpdir = os.tmpdir();
    const tempRoots = [env.TMPDIR, env.TEMP, env.TMP].filter((v) => typeof v === "string" && v && v !== "/tmp");
    const extra = [...tempRoots, ...parseExtraRoots(env.ZENKIT_DELETE_GUARD_ROOTS)];
    const result = evaluateDeleteGuard({
      toolName,
      toolInput,
      cwd,
      tmpdir,
      extraRoots: extra,
      fs: fsImpl,
      env,
    });

    if (result.decision === "flag") {
      const record = logRecord({
        runtime,
        mode,
        decision: "flag",
        command: result.command,
        findings: result.findings,
      });
      try {
        appendDecision(record, home);
      } catch {
        // logging must not stop the agent
      }
    }

    if (mode === "enforce" && result.decision === "flag") {
      return { mode, decision: "deny", result, reason: denyReason(result.findings, { sharedDefault }) };
    }
    return { mode, decision: "allow", result, reason: "" };
  } catch (err) {
    if (mode === "enforce") {
      const msg = err instanceof Error ? err.message : String(err);
      return { mode, decision: "deny", result: null, reason: `zenkit delete-guard internal error: ${msg}` };
    }
    return { mode, decision: "allow", result: null, reason: "" };
  }
}