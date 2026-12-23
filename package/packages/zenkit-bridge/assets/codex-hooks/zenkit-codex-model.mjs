const EXECUTOR_PREFIX = "gpt-6-luna";
const LOW_EFFORTS = new Set(["none", "minimal", "low"]);

const FLAGSHIP_PREFIXES = [
  "gpt-6.2-sol",
  "gpt-6.1-sol",
  "gpt-6-sol",
  "gpt-5.5",
  "gpt-5.4",
  "gpt-5.2",
  "gpt-5.1",
  "gpt-5",
  "o3",
  "o4",
  "o1",
];

const MINI_PREFIXES = [
  "gpt-4.1-mini",
  "gpt-4o-mini",
  "gpt-4.1-nano",
  "gpt-5-mini",
];

/** Reads a top-level quoted value, without interpreting per-profile values as global. */
function topLevelTomlString(text, key) {
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (line.startsWith("[")) return undefined;
    const match = line.match(/^([A-Za-z0-9_]+)\s*=\s*["']([^"']*)["']/u);
    if (match?.[1] === key) return match[2];
  }
  return undefined;
}

function startsWithAny(model, prefixes) {
  return prefixes.some((p) => model === p || model.startsWith(`${p}-`) || model.startsWith(p));
}

export function codexModelEffortTier(model) {
  if (!model) return "unknown";
  if (model.startsWith(EXECUTOR_PREFIX)) return "executor";
  if (startsWithAny(model, MINI_PREFIXES)) return "mini";
  if (startsWithAny(model, FLAGSHIP_PREFIXES)) return "flagship";
  return "unknown";
}

function lowEffortMessage(model, effort) {
  return (
    "config.toml: " +
    model +
    " com model_reasoning_effort=" +
    effort +
    ". Use effort medium ou maior no modelo interativo, conforme ZENKIT §2."
  );
}

/** Doctor / SessionStart: null = ok; string = warn; fail only for flagship + low (DEM-NEX-BUG-277). */
export function codexModelEffortCheck(config) {
  const model = topLevelTomlString(config, "model");
  const effort = topLevelTomlString(config, "model_reasoning_effort");
  if (!model || !effort || !LOW_EFFORTS.has(effort)) return null;
  const tier = codexModelEffortTier(model);
  if (tier === "executor" || tier === "mini") return null;
  const message = lowEffortMessage(model, effort);
  if (tier === "flagship") return { severity: "fail", message };
  return { severity: "warn", message };
}

export function codexModelWarning(config) {
  const check = codexModelEffortCheck(config);
  return check ? check.message : null;
}

/** Doctor: flagship low fails; unknown low warns; mini/executor low ok. */
export function codexModelDoctorProblem(config) {
  return codexModelWarning(config);
}