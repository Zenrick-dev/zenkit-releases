/**
 * Destructive-delete guard (DEM-CLA-FEA-157 R8). Pure evaluation; filesystem via injected adapter (defaults to node:fs).
 * Catches recursive deletes whose real target is outside allow roots, and any delete of a link whose
 * realpath escapes those roots (junction/symlink incident class).
 */

import nodeFs from "node:fs";
import path from "node:path";

const SHELL_TOOL_RE =
  /^(?:bash|shell|exec|exec_command|local_shell|powershell|terminal|run_command|js|execute_code)$/i;

/** Split a shell line on && ; | outside quotes. */
export function splitChain(command) {
  const parts = [];
  let cur = "";
  let quote = null;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote) {
      if (ch === quote && command[i - 1] !== "\\") quote = null;
      cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === "&" && command[i + 1] === "&") {
      if (cur.trim()) parts.push(cur.trim());
      cur = "";
      i += 1;
      continue;
    }
    if (ch === ";" || ch === "|") {
      if (cur.trim()) parts.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts.length ? parts : [String(command ?? "").trim()];
}

function tokenize(segment) {
  const tokens = [];
  let cur = "";
  let quote = null;
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i];
    if (quote) {
      if (ch === quote && segment[i - 1] !== "\\") quote = null;
      cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur) tokens.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur) tokens.push(cur);
  return tokens;
}

function stripQuotes(s) {
  const t = String(s ?? "").trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}

function hasFlag(tokens, flags) {
  return tokens.some((t) => flags.has(t.replace(/^-+/, "").toLowerCase()) || flags.has(t.toLowerCase()));
}

/** Map Git-Bash `/c/Users/...` → `C:/Users/...`. */
export function normalizeWinPath(p, platform = process.platform) {
  let s = String(p ?? "").replace(/\\/g, "/");
  if (platform === "win32") {
    const m = s.match(/^\/([a-zA-Z])\/(.*)$/);
    if (m) s = `${m[1].toUpperCase()}:/${m[2]}`;
  }
  return s;
}

export function normalizePath(p, platform = process.platform) {
  const win = normalizeWinPath(p, platform);
  const resolved = path.win32.isAbsolute(win) || /^[a-zA-Z]:\//.test(win)
    ? path.win32.normalize(win)
    : path.normalize(win.replace(/\//g, path.sep));
  if (platform === "win32") return resolved.replace(/\//g, "\\").toLowerCase();
  // Canonical posix form: Windows-style inputs still normalize to "/" so `underRoot`
  // compares with the same separator it uses on this platform.
  const out = resolved.replace(/\\/g, "/");
  // Drive-letter paths are Windows paths: case-insensitive even when evaluated off-Windows
  // (the guard is tested against Windows vectors on Linux).
  return /^[a-zA-Z]:\//.test(out) ? out.toLowerCase() : out;
}

export function isShellTool(toolName) {
  return SHELL_TOOL_RE.test(String(toolName ?? ""));
}

export function commandText(toolName, toolInput) {
  if (typeof toolInput === "string") return toolInput;
  if (toolInput && typeof toolInput === "object") {
    const o = toolInput;
    return String(o.command ?? o.script ?? o.cmd ?? o.input ?? JSON.stringify(o));
  }
  return String(toolInput ?? "");
}

export function detectShellKind(command) {
  const c = String(command ?? "");
  if (/\b(?:Remove-Item|Get-Item)\b/i.test(c) || /\s-(?:Recurse|Force)\b/i.test(c)) return "powershell";
  if (/\bcmd(?:\.exe)?\s+(?:\/\/c|\/c)\b/i.test(c)) return "cmd";
  if (/\b(?:rmdir|rd|del|erase)\s+\/[sq]/i.test(c)) return "cmd";
  return "bash";
}

function pushTarget(out, target, recursive, tool) {
  const t = stripQuotes(target);
  if (!t || t.startsWith("-")) return;
  out.push({ target: t, recursive: !!recursive, tool });
}

function parseBashSegment(segment, out) {
  const tokens = tokenize(segment);
  if (tokens.length === 0) return;
  const cmd = tokens[0];
  const lower = cmd.toLowerCase();

  if (lower === "find") {
    const delIdx = tokens.findIndex((t) => t === "-delete");
    if (delIdx >= 0) {
      for (let i = 1; i < delIdx; i += 1) {
        if (!tokens[i].startsWith("-")) {
          pushTarget(out, tokens[i], true, "find");
          break;
        }
      }
    }
    return;
  }

  if (lower === "git" && tokens[1] === "clean") {
    const flags = tokens.slice(2).filter((t) => t.startsWith("-")).join("");
    const recursive = /[dx]/.test(flags);
    if (/f/.test(flags)) pushTarget(out, ".", recursive, "git-clean");
    return;
  }

  if (lower === "rm" || lower === "rmdir" || lower === "unlink") {
    const recursive =
      lower === "rmdir"
        ? hasFlag(tokens, new Set(["p", "parents", "ignore-fail-on-non-empty"]))
        : tokens.some((t) => {
            if (!t.startsWith("-")) return false;
            const body = t.slice(1);
            return body.includes("r") || body.includes("R") || /^-+recursive$/i.test(t);
          });
    for (let i = 1; i < tokens.length; i += 1) {
      if (tokens[i].startsWith("-")) continue;
      pushTarget(out, tokens[i], recursive || lower === "rmdir", "rm");
    }
    return;
  }

  const cmdWrap = segment.match(/\bcmd(?:\.exe)?\s+(?:\/\/c|\/c)\s+(.+)$/i);
  if (cmdWrap) parseCmdSegment(cmdWrap[1], out);
}

function parseCmdSegment(segment, out) {
  const tokens = tokenize(segment);
  if (tokens.length === 0) return;
  const verb = tokens[0].toLowerCase();
  if (verb === "rmdir" || verb === "rd" || verb === "del" || verb === "erase") {
    const flags = tokens.filter((t) => t.startsWith("/")).join("").toLowerCase();
    const recursive = /s/.test(flags);
    for (let i = 1; i < tokens.length; i += 1) {
      if (tokens[i].startsWith("/")) continue;
      pushTarget(out, tokens[i], recursive, verb);
    }
  }
}

function parsePowerShellSegment(segment, out) {
  const getItemDel = segment.match(/\(Get-Item\s+([^)]+)\)\.Delete\(\)/i);
  if (getItemDel) {
    pushTarget(out, getItemDel[1], false, "Get-Item.Delete");
    return;
  }
  const tokens = tokenize(segment);
  if (tokens.length === 0) return;
  const verbs = new Set(["remove-item", "ri", "rm", "del", "rmdir", "rd", "erase"]);
  if (!verbs.has(tokens[0].toLowerCase())) return;
  const recursive = tokens.some((t) => /^-Recurse$/i.test(t) || /^-r$/i.test(t));
  for (let i = 1; i < tokens.length; i += 1) {
    if (tokens[i].startsWith("-")) continue;
    pushTarget(out, tokens[i], recursive, "Remove-Item");
  }
}

/**
 * @param {string} command
 * @param {"bash"|"powershell"|"cmd"} [shellKind]
 * @returns {{target:string,recursive:boolean,tool:string}[]}
 */
export function extractDeleteTargets(command, shellKind) {
  const out = [];
  for (const part of splitChain(command)) {
    const kind = shellKind ?? detectShellKind(part);
    if (kind === "powershell") parsePowerShellSegment(part, out);
    else if (kind === "cmd") {
      const inner = part.match(/\bcmd(?:\.exe)?\s+(?:\/\/c|\/c)\s+(.+)$/i);
      parseCmdSegment(inner ? inner[1] : part, out);
    } else {
      parseBashSegment(part, out);
      const inner = part.match(/\bcmd(?:\.exe)?\s+(?:\/\/c|\/c)\s+(.+)$/i);
      if (inner) parseCmdSegment(inner[1], out);
    }
  }
  return out;
}

export function parseExtraRoots(envText) {
  return String(envText ?? "")
    .split(/[,;]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function buildAllowRoots(cwd, tmpdir, extra = [], platform = process.platform) {
  const roots = new Set([cwd, tmpdir, ...extra].filter(Boolean).map((r) => normalizePath(r, platform)));
  return [...roots];
}

function underRoot(resolved, allowRoots, platform = process.platform) {
  const norm = normalizePath(resolved, platform);
  for (const root of allowRoots) {
    const nr = normalizePath(root, platform);
    const sep = platform === "win32" ? "\\" : path.sep;
    if (norm === nr || norm.startsWith(nr + sep)) return true;
  }
  return false;
}

function resolveLexical(target, cwd, platform = process.platform) {
  const expanded = normalizeWinPath(target, platform);
  const winAbs = /^[a-zA-Z]:[\\/]/.test(expanded);
  const posixAbs = expanded.startsWith("/");
  // Resolve with the platform being evaluated, not the host: the guard is tested
  // (and runs) against foreign path styles, so `path.resolve` on Linux would turn
  // "C:/project/repo" into a path under the host cwd and break allow-root matching.
  if (winAbs) return normalizePath(path.win32.normalize(expanded), platform);
  if (posixAbs) return normalizePath(path.posix.normalize(expanded), platform);
  const resolver = platform === "win32" ? path.win32 : path.posix;
  return normalizePath(resolver.resolve(cwd, expanded), platform);
}

function defaultFs(fsIn) {
  // Without an adapter, fall back to the real filesystem: a guard that silently skips realpath allows everything.
  const fs = fsIn && (fsIn.realpathSync || fsIn.lstatSync) ? fsIn : nodeFs;
  const rp = fs.realpathSync;
  return {
    lstatSync: fs.lstatSync?.bind?.(fs) ?? fs.lstatSync,
    realpathSync: rp,
    existsSync: fs.existsSync,
  };
}

function isLinkStat(st) {
  if (!st) return false;
  if (typeof st.isSymbolicLink === "function" && st.isSymbolicLink()) return true;
  if (typeof st.isJunction === "function" && st.isJunction()) return true;
  return false;
}

function safeRealpath(lexical, adapter, platform = process.platform) {
  try {
    const native = adapter.realpathSync?.native;
    const fn = typeof native === "function" ? native.bind(adapter.realpathSync) : adapter.realpathSync;
    if (typeof fn !== "function") return lexical;
    return normalizePath(fn(lexical), platform);
  } catch {
    return lexical;
  }
}

function safeLstat(lexical, adapter) {
  try {
    if (!adapter.lstatSync) return null;
    return adapter.lstatSync(lexical);
  } catch {
    return null;
  }
}

/**
 * @param {{target:string,recursive:boolean,tool:string}[]} targets
 * @param {{cwd:string,allowRoots:string[],fs?:object,platform?:string}} opts
 */
export function evaluate(targets, { cwd, allowRoots, fs: fsIn, platform = process.platform }) {
  const adapter = defaultFs(fsIn);
  const findings = [];

  for (const t of targets ?? []) {
    const lexical = resolveLexical(t.target, cwd, platform);
    const st = safeLstat(lexical, adapter);
    const real = safeRealpath(lexical, adapter, platform);
    const isLink = isLinkStat(st);
    const realDiffers = normalizePath(real, platform) !== normalizePath(lexical, platform);

    if (isLink || realDiffers) {
      if (!underRoot(real, allowRoots, platform)) {
        findings.push({
          target: t.target,
          resolved: real,
          reason: "link_target_outside",
          tool: t.tool,
          recursive: t.recursive,
        });
        continue;
      }
    }

    if (t.recursive && !underRoot(real, allowRoots, platform)) {
      findings.push({
        target: t.target,
        resolved: real,
        reason: "outside_allowed_roots",
        tool: t.tool,
        recursive: true,
      });
    }
  }

  return { decision: findings.length ? "flag" : "allow", findings };
}

export function evaluateDeleteGuard({ toolName, toolInput, cwd, tmpdir, extraRoots = [], fs, env = {}, platform = process.platform }) {
  if (!isShellTool(toolName)) return { decision: "allow", findings: [], targets: [] };
  const command = commandText(toolName, toolInput);
  const targets = extractDeleteTargets(command);
  if (targets.length === 0) return { decision: "allow", findings: [], targets };
  const roots = buildAllowRoots(cwd, tmpdir, [...extraRoots, ...parseExtraRoots(env.ZENKIT_DELETE_GUARD_ROOTS)], platform);
  const result = evaluate(targets, { cwd, allowRoots: roots, fs, platform });
  return { ...result, targets, command };
}

export function logRecord({ runtime, mode, decision, command, findings, now = new Date() }) {
  return {
    ts: now.toISOString(),
    runtime,
    mode,
    decision,
    command: String(command ?? "").slice(0, 500),
    findings: (findings ?? []).map((f) => ({
      target: f.target,
      resolved: f.resolved,
      reason: f.reason,
    })),
  };
}