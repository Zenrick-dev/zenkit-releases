/**
 * Pure rule-contract evaluator (DEM-CLA-FEA-157). No I/O except optional fs adapter for R3.
 */
import fs from "node:fs";
import path from "node:path";
import {
  commandText,
  evaluateDeleteGuard,
  isShellTool,
  parseExtraRoots,
} from "./zenkit-delete-guard-lib.mjs";

export const KNOWN_MATCHERS = new Set([
  "question_loop",
  "forbidden_model",
  "destructive_git_shared_tree",
  "push_to_main",
  "delete_guard",
  "git_dir_test_leak",
  "force_push_hard_reset",
  "external",
]);

const AGENT_EDIT_TOOLS = new Set(["write", "edit", "multiedit"]);

const ALLOWED_MODELS = new Map([
  ["cursor", new Set(["composer-2.5"])],
  ["codex", new Set(["gpt-6-luna"])],
  ["claude", new Set(["claude-haiku-5-5"])],
  ["opencode-go", new Set(["deepseek-v4.1-flash", "opencode-go/deepseek-v4.1-flash"])],
  ["opencode", new Set(["deepseek-v4.1-flash", "opencode-go/deepseek-v4.1-flash"])],
]);

const TEST_CMD_RE =
  /\b(?:pytest|vitest|npm\s+test|npm\s+run\s+test(?::\w+)?|npx\s+vitest|node\s+--test|bash\s+scripts\/quality\.sh|npm\s+run\s+test:scripts|bash\s+\.githooks\/pre-push)\b/i;

export function validateRuleset(json) {
  const errors = [];
  if (!json || typeof json !== "object") {
    return { ok: false, errors: ["ruleset must be an object"] };
  }
  if (json.version !== 1) errors.push("version must be 1");
  if (!Array.isArray(json.rules)) errors.push("rules must be an array");
  const ids = new Set();
  for (const r of json.rules ?? []) {
    if (!r?.id || typeof r.id !== "string") errors.push("rule missing id");
    else if (ids.has(r.id)) errors.push(`duplicate rule id ${r.id}`);
    else ids.add(r.id);
    if (!r?.matcher || !KNOWN_MATCHERS.has(r.matcher)) errors.push(`unknown matcher on ${r.id}`);
    if (r.matcher === "external" && !r.external) errors.push(`external rule ${r.id} missing external name`);
  }
  return { ok: errors.length === 0, errors };
}

export function questionLoopBlocked(name, input) {
  const lowerName = String(name ?? "").toLowerCase();
  if (!lowerName.includes("question") && !lowerName.includes("askuserquestion")) return false;
  const text = JSON.stringify(input ?? {}).toLowerCase();
  return (
    /posso\s+(continuar|seguir|avan[çc]ar|prosseguir)/.test(text) ||
    /avan[çc]ar\s+(para\s+o\s+pr[oó]ximo|lote|kyron|dokploy|demandas)/.test(text) ||
    /deseja\s+(continuar|que\s+eu\s+continue|avan[çc]ar)/.test(text)
  );
}

export function redactCommand(command) {
  let s = String(command ?? "");
  s = s.replace(
    /\b([A-Z_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASS|PAT)[A-Z_]*)=([^\s'"]+)/gi,
    "$1=[redacted]",
  );
  s = s.replace(/\bsk-[a-zA-Z0-9_-]{8,}\b/g, "sk-[redacted]");
  s = s.replace(/\bghp_[a-zA-Z0-9]{20,}\b/g, "ghp_[redacted]");
  s = s.replace(/\bgithub_pat_[a-zA-Z0-9_]{20,}\b/g, "github_pat_[redacted]");
  s = s.replace(/\bBearer\s+[a-zA-Z0-9._-]{8,}\b/gi, "Bearer [redacted]");
  s = s.replace(/\bxox[baprs]-[a-zA-Z0-9-]{8,}\b/g, "xox[redacted]");
  s = s.replace(/\b[a-f0-9]{32,}\b/gi, "[hex-redacted]");
  s = s.replace(/\b[A-Za-z0-9+/]{40,}={0,2}\b/g, "[b64-redacted]");
  return s.slice(0, 2000);
}

function parseDisableList(env) {
  return String(env?.ZENKIT_RULE_CONTRACT_DISABLE ?? "")
    .split(/[,;]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function isEditLikeTool(toolName) {
  const t = String(toolName ?? "").toLowerCase();
  return AGENT_EDIT_TOOLS.has(t) || t === "write" || t === "edit";
}

function detectAgentFamily(command) {
  const c = String(command ?? "");
  if (/\b(?:cursor-agent|cursor\s+agent)\b/i.test(c)) return "cursor";
  if (/\bcodex\b/i.test(c) && /\s--model\b/.test(c)) return "codex";
  if (/\bclaude\b/i.test(c) && /\s--model\b/.test(c)) return "claude";
  if (/\bopencode(?:-go)?\b/i.test(c) && /\s(?:-m|--model)\b/.test(c)) return "opencode-go";
  if (/\bagent\b/i.test(c) && /\s--model\b/.test(c)) return "cursor";
  return null;
}

function extractModelFlag(command) {
  const m = String(command ?? "").match(/(?:--model|-m)\s+([^\s]+)/);
  return m ? m[1].replace(/^["']|["']$/g, "") : null;
}

function matchForbiddenModelShell(command) {
  const family = detectAgentFamily(command);
  if (!family) return null;
  const model = extractModelFlag(command);
  if (!model) return null;
  const allowed = ALLOWED_MODELS.get(family);
  if (!allowed || allowed.has(model)) return null;
  return `agent CLI --model ${model} not in DEM-ZEN-SEC-35 allowlist for ${family}`;
}

function editToolPath(toolInput) {
  if (!toolInput || typeof toolInput !== "object") return "";
  const o = toolInput;
  return String(o.file_path ?? o.path ?? o.filePath ?? "");
}

function matchForbiddenModelEdit(toolName, toolInput) {
  if (!isEditLikeTool(toolName)) return null;
  const fp = editToolPath(toolInput).replace(/\\/g, "/");
  if (!/(?:^|\/)(?:kit\/agents\/|\.cursor\/agents\/)/.test(fp)) return null;
  const content = String(
    toolInput?.content ??
      toolInput?.new_string ??
      toolInput?.newString ??
      toolInput?.code ??
      "",
  );
  const m = content.match(/^---[\s\S]*?\nmodel:\s*(\S+)/m);
  if (!m) return null;
  const model = m[1].replace(/^["']|["']$/g, "");
  if (model === "composer-2.5" || model === "inherit") return null;
  return `agent frontmatter model:${model} under ${fp} (Cursor must be composer-2.5)`;
}

function sharedGitDir(cwd, fsAdapter) {
  try {
    const gitPath = path.join(cwd, ".git");
    const st = fsAdapter.statSync(gitPath);
    return st.isDirectory();
  } catch {
    return false;
  }
}

function matchDestructiveGitShared(command, cwd, fsAdapter) {
  if (!sharedGitDir(cwd, fsAdapter)) return null;
  const c = String(command ?? "").trim();
  if (/^git\s+clean\b/i.test(c) && /-(?:f|\S*f)/i.test(c)) {
    return "git clean -f on shared main checkout (.git is directory)";
  }
  if (/^git\s+reset\s+--hard\b/i.test(c)) {
    return "git reset --hard on shared main checkout";
  }
  if (/^git\s+checkout\b/i.test(c) && !/\s--\s/.test(c)) {
    return "git checkout on shared main checkout";
  }
  if (/^git\s+stash\b/i.test(c)) return "git stash on shared main checkout";
  if (/^git\s+merge\b/i.test(c)) return "git merge on shared main checkout";
  if (/^git\s+rebase\b/i.test(c)) return "git rebase on shared main checkout";
  return null;
}

function matchPushToMain(command) {
  const c = String(command ?? "").trim();
  if (!/^git\s+push\b/i.test(c)) return null;
  if (/\bHEAD:(?:refs\/heads\/)?(?:main|master)\b/i.test(c)) {
    return "git push targets protected main/master";
  }
  if (/(?:--delete|\s)\S*\s+(?:refs\/heads\/)?(?:main|master)\s*$/i.test(c) && /--delete/.test(c)) {
    return "git push targets protected main/master";
  }
  if (/\borigin\s+:(?:main|master)\b/i.test(c) || /\s:\s*(?:main|master)\b/.test(c)) {
    return "git push targets protected main/master";
  }
  const parts = c.split(/\s+/).slice(2);
  for (const part of parts) {
    if (part.startsWith("-")) continue;
    const remoteSide = part.includes(":") ? part.split(":").pop() : part;
    const bare = remoteSide.replace(/,$/, "");
    if (bare === "main" || bare === "master") return "git push targets protected main/master";
    if (/^refs\/heads\/(main|master)$/.test(bare)) return "git push targets protected main/master";
  }
  return null;
}

function matchForcePushHardReset(command) {
  const c = String(command ?? "").trim();
  if (/^git\s+push\b/i.test(c) && /(?:--force-with-lease|--force|\s-f\b)/i.test(c)) {
    return "git push with force flag";
  }
  if (/^git\s+reset\s+--hard\b/i.test(c)) return "git reset --hard";
  return null;
}

function matchGitDirTestLeak(command) {
  const c = String(command ?? "");
  const hasGitEnv = /(?:^|\s)(?:export\s+)?GIT_(?:DIR|WORK_TREE)=/i.test(c);
  if (!hasGitEnv) return null;
  if (!TEST_CMD_RE.test(c)) return null;
  return "GIT_DIR/GIT_WORK_TREE set while running tests";
}

function defaultFsAdapter(fsIn) {
  const impl = fsIn ?? fs;
  return {
    statSync: impl.statSync?.bind?.(impl) ?? impl.statSync,
    lstatSync: impl.lstatSync?.bind?.(impl) ?? impl.lstatSync,
    realpathSync: impl.realpathSync?.bind?.(impl) ?? impl.realpathSync,
    existsSync: impl.existsSync?.bind?.(impl) ?? impl.existsSync,
  };
}

function activeRules(ruleset, env, skipRuleIds = []) {
  const skip = new Set([...parseDisableList(env), ...skipRuleIds]);
  return (ruleset?.rules ?? []).filter(
    (r) => r.enabled !== false && r.matcher !== "external" && !skip.has(r.id),
  );
}

function ruleByMatcher(rules, matcher) {
  return rules.find((r) => r.matcher === matcher);
}

/**
 * @param {{toolName:string,toolInput:unknown,cwd:string,ruleset:object,env?:object,fsAdapter?:object,skipRuleIds?:string[],tmpdir?:string,platform?:string}} input
 */
export function evaluateRuleContract({
  toolName,
  toolInput,
  cwd,
  ruleset,
  env = {},
  fsAdapter,
  skipRuleIds = [],
  tmpdir = "",
  platform = process.platform,
}) {
  const rules = activeRules(ruleset, env, skipRuleIds);
  const rulesEvaluated = rules.map((r) => r.id);
  const findings = [];
  const name = String(toolName ?? "");
  const input = toolInput;
  const command = isShellTool(name) ? commandText(name, input) : "";
  const fsAd = defaultFsAdapter(fsAdapter);

  const r1 = ruleByMatcher(rules, "question_loop");
  if (r1 && questionLoopBlocked(name, input)) {
    findings.push({
      ruleId: r1.id,
      title: r1.title,
      matcher: r1.matcher,
      reason: "mid-flow question loop",
    });
  }

  const r2 = ruleByMatcher(rules, "forbidden_model");
  if (r2) {
    if (isShellTool(name)) {
      const why = matchForbiddenModelShell(command);
      if (why) findings.push({ ruleId: r2.id, title: r2.title, matcher: r2.matcher, reason: why });
    }
    if (isEditLikeTool(name)) {
      const why = matchForbiddenModelEdit(name, input);
      if (why) findings.push({ ruleId: r2.id, title: r2.title, matcher: r2.matcher, reason: why });
    }
  }

  if (isShellTool(name) || isEditLikeTool(name)) {
    const shellCommand = isShellTool(name) ? command : "";
    if (isShellTool(name)) {
      const r3 = ruleByMatcher(rules, "destructive_git_shared_tree");
      if (r3) {
        const why = matchDestructiveGitShared(shellCommand, cwd, fsAd);
        if (why) findings.push({ ruleId: r3.id, title: r3.title, matcher: r3.matcher, reason: why });
      }

      const r4 = ruleByMatcher(rules, "push_to_main");
      if (r4) {
        const why = matchPushToMain(shellCommand);
        if (why) findings.push({ ruleId: r4.id, title: r4.title, matcher: r4.matcher, reason: why });
      }

      const r9 = ruleByMatcher(rules, "git_dir_test_leak");
      if (r9) {
        const why = matchGitDirTestLeak(shellCommand);
        if (why) findings.push({ ruleId: r9.id, title: r9.title, matcher: r9.matcher, reason: why });
      }

      const r10 = ruleByMatcher(rules, "force_push_hard_reset");
      if (r10) {
        const why = matchForcePushHardReset(shellCommand);
        if (why) findings.push({ ruleId: r10.id, title: r10.title, matcher: r10.matcher, reason: why });
      }
    }

    const r8 = ruleByMatcher(rules, "delete_guard");
    if (r8 && isShellTool(name)) {
      const extra = [env.TMPDIR, env.TEMP, env.TMP].filter((v) => typeof v === "string" && v);
      const dg = evaluateDeleteGuard({
        toolName: name,
        toolInput: input,
        cwd,
        tmpdir: tmpdir || env.TMPDIR || "/tmp",
        extraRoots: [...extra, ...parseExtraRoots(env.ZENKIT_DELETE_GUARD_ROOTS)],
        fs: fsAd,
        env,
        platform,
      });
      if (dg.decision === "flag") {
        const f = dg.findings[0];
        findings.push({
          ruleId: r8.id,
          title: r8.title,
          matcher: r8.matcher,
          reason: f?.reason ?? "delete outside allowed roots",
        });
      }
    }
  }

  return {
    decision: findings.length ? "flag" : "allow",
    findings,
    rulesEvaluated,
  };
}