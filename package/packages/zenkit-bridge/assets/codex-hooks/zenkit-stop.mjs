#!/usr/bin/env node
/**
 * Codex Stop: closing reminder, end-of-turn signal and the session's cost/delivery report
 * (DEM-NEX-PER-23). Goal decisions are returned on stdout, separate from telemetry.
 */
import { createInterface } from "node:readline";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { codexStopSinalState } from "./zenkit-sinal-awaiting.mjs";
import { sendSinal } from "./zenkit-sinal-lib.mjs";
import { buildQuotaPayload, buildUsageReport, readCodexRollout, sendQuota } from "./codex-usage.mjs";
import {
  boardConfig,
  codexSessionId,
  demandFromDirectory,
  demandFromEnv,
  filesChanged,
  readCodexUsage,
  sendUsage,
} from "./zenkit-usage-lib.mjs";
import {
  chooseStopBridge,
  goalPointerPresent,
  loadActiveGoal,
  readBridgePointer,
  resolveRoot,
} from "./zenkit-goal-lib.mjs";

const A2C_REMINDER =
  "[zenkit] A2c: encerramentos precisam opções de próximos passos (recomendada primeiro); A9: após edição, rode tsc --noEmit e testes do pacote tocado antes de marcar code-complete.";

async function readStdin() {
  const rl = createInterface({ input: process.stdin });
  const chunks = [];
  for await (const line of rl) chunks.push(line);
  try {
    return JSON.parse(chunks.join("\n").trim() || "{}");
  } catch {
    return {};
  }
}

function parseStopDecision(stdout) {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    const value = JSON.parse(trimmed);
    if (value && typeof value === "object" && typeof value.decision === "string") return value;
  } catch {
    return null;
  }
  return null;
}

function warnStop(message) {
  process.stderr.write(`[zenkit-stop] ${message}\n`);
}

const payload = await readStdin();
const session = codexSessionId(payload);
const cwd = payload.cwd || process.cwd();
const root = resolveRoot(cwd);
const pointerPresent = goalPointerPresent(root);
const activeGoal = loadActiveGoal(root);
const goalActive = activeGoal?.status === "active";

if (pointerPresent && activeGoal === null) {
  warnStop("goal ativo órfão ou id inválido em .zenkit/goal/active; Stop não bloqueia o turno.");
}

// The pinned build (~/.zenkit/bridge-current.json) wins; argv is the fallback. Without either, no spawn.
const bridge = chooseStopBridge(readBridgePointer(homedir()), process.argv[2], existsSync);

let continuation = "";

if (goalActive && bridge) {
  try {
    const result = spawnSync(process.execPath, [bridge, "goal", "on-stop", "--runtime", "codex"], {
      cwd,
      encoding: "utf8",
      input: JSON.stringify(payload),
      timeout: 15_000,
      windowsHide: true,
    });
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.error) {
      warnStop(`goal on-stop falhou (${result.error.message}); fail-open.`);
    } else if (result.status !== 0) {
      warnStop(`goal on-stop saiu com código ${result.status}; fail-open.`);
    } else {
      const decision = parseStopDecision(result.stdout);
      if (decision) continuation = JSON.stringify(decision);
      else if (result.stdout.trim()) {
        warnStop("goal on-stop devolveu saída não-JSON; fail-open.");
      }
    }
  } catch (err) {
    warnStop(`goal on-stop exceção: ${err instanceof Error ? err.message : String(err)}; fail-open.`);
  }
}

if (payload.stop_hook_active === true && continuation) {
  const decision = parseStopDecision(continuation);
  // Keep blocking when an ordered batch still owes a dispatch (DEM-ZNK-BUG-409).
  if (decision?.decision === "block" && !decision.batchUndispatched) continuation = "";
}

if (!continuation) sendSinal(session, codexStopSinalState(payload.transcript_path));

try {
  const config = boardConfig();
  const rollout = readCodexRollout(payload.transcript_path);
  const legacy = rollout ? null : readCodexUsage(payload.transcript_path);
  const tokens = rollout ?? legacy;
  if (session && config && tokens) {
    const files = payload.cwd ? filesChanged(session, payload.cwd) : 0;
    const demandId =
      demandFromEnv() ?? (payload.cwd ? demandFromDirectory(payload.cwd) : null) ?? undefined;
    const report = rollout
      ? buildUsageReport(rollout, files, demandId ?? null)
      : {
          runtime: "codex",
          input_tokens: legacy.inputTokens,
          output_tokens: legacy.outputTokens,
          files_changed: files,
          ...(demandId ? { demand_id: demandId } : {}),
        };
    try {
      await sendUsage({ config, session, client: "codex", report });
    } catch {
      // usage POST must not break Stop
    }
    if (rollout?.rateLimits != null) {
      const quotaBody = buildQuotaPayload(rollout.rateLimits);
      if (quotaBody) {
        try {
          await sendQuota({ config, session, client: "codex", body: quotaBody });
        } catch {
          // quota POST must not break Stop
        }
      }
    }
  }
} catch (err) {
  process.stderr.write(`[zenkit-usage] skipped: ${err instanceof Error ? err.message : String(err)}\n`);
}

if (continuation) {
  process.stdout.write(continuation + "\n");
} else if (!goalActive) {
  process.stderr.write(`${A2C_REMINDER}\n`);
}

process.exit(0);