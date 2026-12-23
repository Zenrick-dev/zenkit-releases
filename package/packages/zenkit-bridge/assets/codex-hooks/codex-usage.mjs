/**
 * Extended Codex rollout parsing and quota reporting (DEM-ZNK-FEA-483).
 * Complements zenkit-usage-lib readCodexUsage without modifying that module.
 */
import fs from "node:fs";

const TAIL_BYTES = 262_144;

function readTailLines(transcriptPath, tailBytes = TAIL_BYTES) {
  let fd;
  try {
    fd = fs.openSync(transcriptPath, "r");
    const size = fs.fstatSync(fd).size;
    const length = Math.min(size, tailBytes);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, size - length);
    return buffer.toString("utf8").split("\n");
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function modelFromPayload(payload) {
  if (!payload || typeof payload !== "object") return null;
  if (payload.type === "turn_context") {
    const model = payload.model ?? payload.turn_context?.model;
    return typeof model === "string" && model.trim() ? model.trim() : null;
  }
  if (payload.type === "task_started") {
    const model = payload.model;
    return typeof model === "string" && model.trim() ? model.trim() : null;
  }
  return null;
}

/**
 * Last token_count event in the rollout tail plus model from turn_context / task_started.
 * @returns {null | {
 *   inputTokens: number,
 *   outputTokens: number,
 *   cacheReadTokens?: number,
 *   cacheWriteTokens?: number,
 *   reasoningTokens?: number,
 *   totalTokens?: number,
 *   rateLimits: object | null,
 *   model: string | null
 * }}
 */
export function readCodexRollout(transcriptPath, tailBytes = TAIL_BYTES) {
  if (!transcriptPath) return null;
  const lines = readTailLines(transcriptPath, tailBytes);
  if (!lines) return null;

  let model = null;
  let tokenEvent = null;

  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      const payload = row?.payload;
      const fromPayload = modelFromPayload(payload);
      if (fromPayload) model = fromPayload;
    } catch {
      // skip malformed lines in the tail window
    }
  }

  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i].includes("token_count")) continue;
    try {
      const payload = JSON.parse(lines[i])?.payload;
      if (payload?.type !== "token_count") continue;
      const total = payload?.info?.total_token_usage;
      if (!Number.isFinite(total?.input_tokens)) continue;
      tokenEvent = { total, rateLimits: payload.rate_limits ?? null };
      break;
    } catch {
      // first line of tail window may be truncated
    }
  }

  if (!tokenEvent) return null;

  const { total, rateLimits } = tokenEvent;
  const out = {
    inputTokens: total.input_tokens,
    outputTokens: Number(total.output_tokens) || 0,
    rateLimits: rateLimits === undefined ? null : rateLimits,
    model,
  };

  if (Number.isFinite(total.cached_input_tokens)) out.cacheReadTokens = total.cached_input_tokens;
  if (Number.isFinite(total.cache_write_input_tokens)) out.cacheWriteTokens = total.cache_write_input_tokens;
  if (Number.isFinite(total.reasoning_output_tokens)) out.reasoningTokens = total.reasoning_output_tokens;
  if (Number.isFinite(total.total_tokens)) out.totalTokens = total.total_tokens;

  return out;
}

/** NexusCore POST /v1/sessions/usage body (DEM-NEX-FEA-476). */
export function buildUsageReport(rollout, filesChanged, demandId = null) {
  const report = {
    runtime: "codex",
    input_tokens: rollout.inputTokens,
    output_tokens: rollout.outputTokens,
    files_changed: filesChanged,
    provider: "codex",
    source: "hook",
    cost_source: "unknown",
  };
  if (demandId) report.demand_id = demandId;
  if (rollout.model) report.model = rollout.model;
  if (rollout.cacheReadTokens !== undefined) report.cache_read_tokens = rollout.cacheReadTokens;
  if (rollout.cacheWriteTokens !== undefined) report.cache_write_tokens = rollout.cacheWriteTokens;
  if (rollout.reasoningTokens !== undefined) report.reasoning_tokens = rollout.reasoningTokens;
  return report;
}

/** NexusCore POST /v1/sessions/quota body when rollout rate_limits is present. */
export function buildQuotaPayload(rateLimits, fetchedAt = new Date()) {
  if (rateLimits == null) return null;
  const primary = rateLimits.primary;
  const secondary = rateLimits.secondary;
  if (!primary && !secondary) return null;

  const windows = [];
  if (primary && typeof primary === "object") {
    windows.push({
      label: "five_hour",
      used_percent: primary.used_percent,
      resets_at: primary.resets_at,
      detail: "window_minutes=300",
    });
  }
  if (secondary && typeof secondary === "object") {
    windows.push({
      label: "seven_day",
      used_percent: secondary.used_percent,
      resets_at: secondary.resets_at,
      detail: "window_minutes=10080",
    });
  }
  if (windows.length === 0) return null;

  return {
    provider: "openai-codex",
    plan: rateLimits.plan_type ?? null,
    windows,
    source: "rollout_token_count",
    fetched_at: fetchedAt.toISOString(),
  };
}

function sessionHeaders(config, session, client) {
  const headers = {
    authorization: `Bearer ${config.apiKey}`,
    "content-type": "application/json",
    "x-client-ref": client,
    "x-session-client-id": session,
  };
  if (config.host) headers["x-host-ref"] = config.host;
  return headers;
}

export async function sendQuota({ config, session, client, body, fetchImpl = fetch, timeoutMs = 4000 }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${config.apiUrl}/v1/sessions/quota`, {
      method: "POST",
      headers: sessionHeaders(config, session, client),
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    return res.ok;
  } finally {
    clearTimeout(timer);
  }
}