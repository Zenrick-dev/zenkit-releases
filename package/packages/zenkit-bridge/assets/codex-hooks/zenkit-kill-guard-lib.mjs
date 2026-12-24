/**
 * Kill guard (DEM-NEX-SEC-244). Pure: no I/O. Denies shell commands that stop programs BY NAME
 * (node, python, chrome...), because those names also match other sessions' services.
 * Does not see: a name built in a variable, a script file, an alias.
 * Source of truth. The OpenCode egress-guard plugin keeps a byte-identical copy (drift-checked in tests).
 * ZENKIT_KILL_GUARD=off in the hook's own environment turns it off; the command text cannot.
 */

export const KILL_GUARD_PROGRAMS = new Set([
  "node", "npm", "npx", "python", "python3", "pythonw", "py", "claude", "opencode", "opencode-cli",
  "codex", "cursor", "chrome", "msedge", "brave", "bash", "pwsh", "powershell", "cmd",
]);

const MAX_DEPTH = 5;
const ENV_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
const KILL_VERBS = new Set(["kill", "killall", "pkill", "taskkill", "fkill", "fkill-cli"]);
const KILL_TOOLS = new Set(["fkill", "fkill-cli"]);
// Package runners that start a tool: `npx fkill`, `npm exec fkill`, `pnpm dlx fkill`.
const RUNNERS = new Set(["npx", "pnpx", "bunx"]);
const PKG_MANAGERS = new Set(["npm", "pnpm", "yarn"]);
const KILL_WORD_RE = /^(taskkill|taskkill\.exe|kill|pkill|killall|fkill|fkill-cli)$/i;
const SHELL_VERBS = new Set(["bash", "sh", "zsh", "dash", "ksh", "cmd", "powershell", "pwsh", "ssh"]);
const PREFIX_WRAPPERS = new Set(["nohup", "sudo", "exec", "command", "time", "env", "nice", "timeout"]);
// Shell and PowerShell words that can sit in front of a command.
const KEYWORDS = new Set([
  "do", "then", "else", "elif", "if", "while", "until", "!", "&", "try", "catch", "finally",
  "foreach", "for", "switch", "{", "(",
]);
// PowerShell commands that list processes or connections: their names are a source of a kill.
const SOURCE_VERBS = new Set(["get-process", "gps", "get-ciminstance", "get-wmiobject"]);
// Filters that narrow a list to one process or port: the list is then no longer "by name".
const NARROW_RE = /commandline|parentprocessid|processid|executablepath|\bpath\b|starttime|creationdate|localport|\.id\b|-id\b/i;
const SSH_VALUE_FLAGS = new Set(["-p", "-i", "-o", "-l", "-J", "-F", "-E", "-b", "-c", "-D", "-L", "-R", "-W", "-w"]);
// Flags of pkill/killall/pgrep whose next word is a value, not the pattern.
const VALUE_FLAGS = new Set(["P", "g", "s", "u", "U", "t", "G"]);
const HEREDOC_RE = /(?<!<)<<(?!<)-?\s*(["']?)([A-Za-z_]\w*)\1/;
const SUB_RE = /^__SUB(\d+)__$/;

function reasonFor(target) {
  return (
    `ZenKit kill-guard: encerrar programas pelo nome (${target}) pararia também os de outras sessões. ` +
    `Guarde o PID que você abriu, ou ache pela porta (netstat -ano | grep ":4556 ") e encerre só esse PID.`
  );
}

/** Joins continued lines (bash `\`, PowerShell backtick, trailing `|`/`&&`/`||`, leading `|`) and drops `#` comment lines. */
function joinLines(text) {
  return text
    .replace(/\\\r?\n/g, " ")
    .replace(/`\r?\n/g, " ")
    .replace(/(\|\||&&|\|)[ \t]*\r?\n/g, "$1 ")
    .replace(/\r?\n[ \t]*(?=\|)/g, " ")
    .split(/\r?\n/)
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");
}

/**
 * Replaces each `$(...)` and backtick substitution with a placeholder and returns the inner texts.
 * Single-quoted text is not a substitution; double quotes do not hide one. Only outermost
 * substitutions are returned; nested ones are found when the outer text is checked (linear scan).
 */
function extractSubstitutions(text) {
  const pairs = [];
  const stack = [];
  let inSingle = false;
  let inDouble = false;
  let tick = -1;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (inSingle) continue;
    if (ch === "$" && text[i + 1] === "(") {
      stack.push({ start: i, body: i + 2 });
      i += 1;
    } else if (ch === ")" && stack.length) {
      const open = stack.pop();
      pairs.push({ start: open.start, end: i + 1, body: text.slice(open.body, i) });
    } else if (ch === "`") {
      if (tick < 0) tick = i;
      else {
        pairs.push({ start: tick, end: i + 1, body: text.slice(tick + 1, i) });
        tick = -1;
      }
    }
  }
  for (const open of stack) pairs.push({ start: open.start, end: text.length, body: text.slice(open.body) });
  pairs.sort((a, b) => a.start - b.start);

  const subs = [];
  let out = "";
  let last = 0;
  for (const p of pairs) {
    if (p.start < last) continue;
    out += text.slice(last, p.start) + `__SUB${subs.length}__`;
    subs.push(p.body);
    last = p.end;
  }
  out += text.slice(last);
  return { text: out, subs };
}

/** Command scopes: split on `;`, newlines, `&&`, `||` and `&`. Braces and parentheses are transparent. */
function splitScopes(text) {
  const scopes = [];
  let cur = "";
  let quote = null;
  const flush = () => {
    if (cur.trim()) scopes.push(cur.trim());
    cur = "";
  };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === ";" || ch === "\n") {
      flush();
      continue;
    }
    if ((ch === "&" || ch === "|") && text[i + 1] === ch) {
      flush();
      i += 1;
      continue;
    }
    // A lone & backgrounds; 2>&1 and &> are redirections.
    if (ch === "&" && text[i - 1] !== ">" && text[i - 1] !== "<" && text[i + 1] !== ">") {
      flush();
      continue;
    }
    cur += ch;
  }
  flush();
  return scopes;
}

/** Pipe stages of one scope (single `|`, quote-aware). */
function splitPipes(scope) {
  const stages = [];
  let cur = "";
  let quote = null;
  for (const ch of scope) {
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === "|") {
      stages.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  stages.push(cur);
  return stages.filter((s) => s.trim());
}

/** Words of one stage with their position in the stage text. Parentheses and braces separate words. */
function wordSpans(stage) {
  const out = [];
  let cur = "";
  let start = -1;
  let quote = null;
  for (let i = 0; i < stage.length; i += 1) {
    const ch = stage[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      if (start < 0) start = i;
      quote = ch;
      continue;
    }
    // `${NAME}` is one word; other braces and parentheses separate words.
    if (ch === "{" && stage[i - 1] === "$") {
      if (start < 0) start = i - 1;
      cur += ch;
      continue;
    }
    if (ch === "}" && cur.startsWith("${") && !cur.includes("}")) {
      cur += ch;
      continue;
    }
    if (/[\s(){}]/.test(ch)) {
      if (start >= 0) out.push({ v: cur, s: start, e: i });
      cur = "";
      start = -1;
      continue;
    }
    if (start < 0) start = i;
    cur += ch;
  }
  if (start >= 0) out.push({ v: cur, s: start, e: stage.length });
  return out;
}

/** Drops redirections (`2>/dev/null`, `>`, `2>&1`) and the target word after a bare operator. */
function dropRedirects(list) {
  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    const w = list[i].v;
    if (/^\d*[<>]/.test(w)) {
      if (/^\d*[<>]+$/.test(w)) i += 1;
      continue;
    }
    out.push(list[i]);
  }
  return out;
}

function verbOf(word) {
  return String(word ?? "")
    .split(/[\\/]/)
    .pop()
    .replace(/\.exe$/i, "")
    .toLowerCase();
}

/**
 * One command. `verb` is the command, `args` its arguments, `words` the verb and its arguments,
 * `spans` the same words with positions in `raw` (spans[k + 1] is args[k]).
 */
function makeStage(raw) {
  const all = dropRedirects(wordSpans(raw));
  let i = 0;
  while (i < all.length && (ENV_RE.test(all[i].v) || KEYWORDS.has(all[i].v.toLowerCase()))) i += 1;
  const spans = all.slice(i);
  const w = spans.map((x) => x.v);
  let verb = verbOf(w[0]);
  let args = w.slice(1);
  // `npx fkill node` runs the kill tool itself: judge the tool, not the runner.
  const isRunner = RUNNERS.has(verb) || (PKG_MANAGERS.has(verb) && /^(exec|dlx)$/i.test(args[0] ?? ""));
  if (isRunner) {
    const k = args.findIndex((x) => !x.startsWith("-") && !/^(exec|dlx)$/i.test(x));
    if (k >= 0 && KILL_TOOLS.has(verbOf(args[k]))) {
      verb = verbOf(args[k]);
      args = args.slice(k + 1);
    }
  }
  return { raw, verb, args, words: w, spans };
}

/**
 * The original text from word `j` of a stage to its end, outer quotes removed and inner quotes kept.
 * A wrapper evaluates this text, so `"pkill -f "bash x""` stays one command with its quotes.
 */
function rawRest(st, j) {
  if (j >= st.spans.length) return null;
  const s = st.spans[j].s;
  const e = st.spans[st.spans.length - 1].e;
  let t = st.raw.slice(s, e);
  const q = t[0];
  if ((q === '"' || q === "'") && t.indexOf(q, 1) === t.length - 1) t = t.slice(1, -1);
  return t;
}

/** Normalised program name: no path, no .exe, no wildcard, no regex anchors. `$node` stays a variable. */
function programName(s) {
  const t = String(s ?? "")
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .replace(/^\^|\$$/g, "");
  // A text with a space is a pattern or a command, not one program name.
  if (/\s/.test(t)) return t.toLowerCase();
  return t
    .split(/[\\/]/)
    .pop()
    .replace(/^\*+|\*+$/g, "")
    .replace(/\.exe$/i, "")
    .toLowerCase();
}

/** The denied program name a word refers to, or null. */
function named(s) {
  const n = programName(s);
  return KILL_GUARD_PROGRAMS.has(n) ? n : null;
}

function splitWord(w) {
  return String(w ?? "").split(/[,=|]/);
}

function patternOf(args) {
  for (let i = 0; i < args.length; i += 1) {
    const w = args[i];
    if (w.startsWith("-")) {
      if (VALUE_FLAGS.has(w.slice(1))) i += 1;
      continue;
    }
    return w;
  }
  return "";
}

function taskkillNames(args) {
  const out = [];
  args.forEach((w, i) => {
    const flag = w.replace(/^[\/-]{1,2}/, "").toLowerCase();
    if (flag === "im" && i + 1 < args.length) out.push(...args[i + 1].split(","));
    const glued = w.match(/^[\/-]{1,2}im[=:](.+)$/i);
    if (glued) out.push(glued[1]);
    if (flag === "fi" && i + 1 < args.length) {
      const m = args[i + 1].match(/imagename\s+eq\s+(\S+)/i);
      if (m) out.push(m[1]);
    }
  });
  return out;
}

/** The command a wrapper runs (`bash -c`, `cmd /c`, `ssh host`, `Start-Process`...), or null. */
function innerCommand(st) {
  const { verb, args } = st;
  if (verb === "bash" || verb === "sh" || verb === "zsh" || verb === "dash" || verb === "ksh") {
    const k = args.findIndex((w) => /^-[a-z]*c[a-z]*$/i.test(w));
    return k >= 0 ? rawRest(st, k + 2) : null;
  }
  if (verb === "cmd") {
    const k = args.findIndex((w) => /^\/\/?c$/i.test(w));
    return k >= 0 ? rawRest(st, k + 2) : null;
  }
  if (verb === "powershell" || verb === "pwsh") {
    const k = args.findIndex((w) => /^-(c|command)$/i.test(w));
    return k >= 0 ? rawRest(st, k + 2) : null;
  }
  if (verb === "start-process") {
    const f = args.findIndex((w) => /^-(argumentlist|args)$/i.test(w));
    const list = f >= 0 && f + 1 < args.length ? args[f + 1] : "";
    const target = args.find((w, i) => !w.startsWith("-") && i !== f + 1);
    return target ? `${target} ${list}`.trim() : null;
  }
  if (verb === "ssh") {
    let i = 0;
    while (i < args.length && args[i].startsWith("-")) i += SSH_VALUE_FLAGS.has(args[i]) ? 2 : 1;
    return i + 1 < args.length ? rawRest(st, i + 2) : null;
  }
  if (PREFIX_WRAPPERS.has(verb)) {
    let i = 0;
    while (
      i < args.length &&
      (args[i].startsWith("-") || ENV_RE.test(args[i]) || (verb === "timeout" && /^[\d.]+[smhd]?$/.test(args[i])))
    ) {
      i += 1;
    }
    return i < args.length ? rawRest(st, i + 1) : null;
  }
  return null;
}

function taskkillHit(args) {
  for (const n of taskkillNames(args)) {
    const hit = named(n);
    if (hit) return hit;
  }
  return null;
}

/** A single command that stops a named program (taskkill, pkill, killall, wmic, Stop-Process by name). */
function stageHit(st) {
  const { verb, args, raw } = st;
  if (verb === "taskkill") return taskkillHit(args);
  if (KILL_TOOLS.has(verb)) {
    for (const w of args) {
      const hit = w.startsWith("-") ? null : named(w);
      if (hit) return hit;
    }
    return null;
  }
  if (verb === "pkill" || verb === "killall") return named(patternOf(args));
  if (verb === "stop-process" || verb === "spps") {
    for (const w of args) {
      const hit = splitWord(w).map(named).find(Boolean);
      if (hit) return hit;
    }
    return null;
  }
  if (verb === "wmic" && /\b(?:delete|terminate)\b/i.test(raw)) {
    const m = raw.match(/name\s*=\s*["']?\s*([^"'\s]+)/i);
    return m ? named(m[1]) : null;
  }
  return null;
}

/** A PowerShell stage that stops processes: Stop-Process, kill with -Name or pipeline input, .Kill(), Terminate. */
function isPsKiller(st) {
  if (st.verb === "stop-process" || st.verb === "spps") return true;
  if (st.verb === "kill" && (st.args.length === 0 || st.args.some((w) => /^-name$/i.test(w)))) return true;
  if (st.words.some((w) => /^(stop-process|spps)$/i.test(w))) return true;
  if (st.words.some((w) => /\.kill$/i.test(w))) return true;
  // A kill command inside a block (`ForEach-Object { taskkill /PID $_.Id }`) counts too.
  if (st.words.some((w) => KILL_WORD_RE.test(w))) return true;
  const t = st.words.findIndex((w) => /^-methodname$/i.test(w));
  return t >= 0 && /^terminate$/i.test(st.words[t + 1] ?? "");
}

/** A kill by literal PID (`Stop-Process -Id 71908`, `taskkill /PID 77`) is never a kill by name. */
function literalPid(st) {
  return st.args.some((w, i) => /^[-/]{1,2}(id|processid|pid)$/i.test(w) && /^\d+(,\d+)*$/.test(st.args[i + 1] ?? ""));
}

function killsSomething(st) {
  return KILL_VERBS.has(st.verb) || isPsKiller(st);
}

/** A filter stage: Where-Object, `?`, a -Filter, or a source given an id. Property reads (`.Id`) are not filters. */
function isFilterStage(st) {
  if (st.verb === "where-object" || st.verb === "where" || st.verb === "?") return true;
  if (st.words.some((w) => /^-filter$/i.test(w))) return true;
  return SOURCE_VERBS.has(st.verb) && st.args.some((w) => /^-(id|processid)$/i.test(w));
}

/** Narrowed: a filter on command line, id, path, start time or port. The list is then not a list by name. */
function narrowed(stages) {
  return stages.some((st) => !isPsKiller(st) && isFilterStage(st) && NARROW_RE.test(st.raw));
}

/**
 * Names a PowerShell statement lists by name: the words of a source chain (a pipeline that starts with
 * Get-Process / Get-CimInstance, or a stage that names one), and the name of a killer (-Name, or the
 * arguments of Stop-Process / kill).
 */
function psNames(stages) {
  const chain = stages.length > 0 && SOURCE_VERBS.has(stages[0].verb);
  const out = [];
  for (const st of stages) {
    // A source inside a larger statement lists only its own arguments; a comparison next to it does not count.
    const at = st.words.findIndex((w) => SOURCE_VERBS.has(w.toLowerCase()));
    const sourceWords = chain ? st.words : at >= 0 ? st.words.slice(at + 1) : [];
    const killer = isPsKiller(st);
    const ownNames = killer
      ? (["stop-process", "spps", "kill"].includes(st.verb) ? st.args : st.args.filter((w, i) => i > 0 && /^-name$/i.test(st.args[i - 1])))
      : [];
    const pool = [...sourceWords, ...ownNames];
    for (const w of pool) {
      for (const piece of splitWord(w)) {
        const n = named(piece);
        if (n) out.push(n);
      }
    }
  }
  return out;
}

/**
 * Name flow in a bash pipeline: `pgrep <name>`, or `ps|tasklist|pgrep|pidof` piped to `grep <name>`.
 * A grep pattern counts only when it is just the program name; `grep -v grep` keeps the state.
 * Returns the name, and `kill: true` when the flow reaches `xargs kill|taskkill|...`.
 */
function nameFlow(stages) {
  let state = null;
  let name = null;
  for (const st of stages) {
    if (st.verb === "pgrep" || st.verb === "pidof") {
      name = named(patternOf(st.args));
      state = name ? "named" : "lookup";
      continue;
    }
    if (st.verb === "ps" || st.verb === "tasklist") {
      state = "lookup";
      name = null;
      continue;
    }
    if (st.verb === "grep" && state) {
      const pattern = patternOf(st.args).replace(/^\[(.)\](.*)$/, "$1$2");
      if (pattern === "grep") continue;
      const n = st.args.includes("-v") ? null : named(pattern);
      state = n ? "named" : null;
      name = n;
      continue;
    }
    if (st.verb === "xargs" && name && st.args.some((w) => KILL_VERBS.has(w.toLowerCase()))) {
      return { name, kill: true };
    }
  }
  return { name: state === "named" ? name : null, kill: false };
}

function nameOf(text) {
  const stages = splitScopes(text).flatMap((sc) => splitPipes(sc).map(makeStage));
  return nameFlow(stages).name;
}

/** Variables assigned from a name list that is not narrowed (`$procs = Get-Process node`). */
function collectTaints(scopes) {
  const taints = new Set();
  for (const scope of scopes) {
    const m = scope.match(/^\s*\$(\w+)\s*=\s*([\s\S]*)$/);
    if (!m) continue;
    const stages = splitPipes(m[2]).map(makeStage);
    if (!stages.length || narrowed(stages)) continue;
    if (psNames(stages).length) taints.add(m[1].toLowerCase());
  }
  return taints;
}

/**
 * PowerShell scope: a killer that is not a literal PID, a listed name in the same statement, and no
 * narrowing filter. A variable from a name list counts the same way.
 */
function psScopeHit(stages, taints) {
  const killers = stages.filter((st) => isPsKiller(st) && !literalPid(st));
  if (!killers.length || narrowed(stages)) return null;
  const names = psNames(stages);
  if (names.length) return names[0];
  for (const st of stages) {
    for (const w of st.words) {
      const v = w.match(/^\$(\w+)/);
      if (v && taints.has(v[1].toLowerCase())) return v[1];
    }
  }
  return null;
}

function scopeHit(scope, ctx) {
  const stages = splitPipes(scope).map(makeStage);
  for (const st of stages) {
    const inner = innerCommand(st);
    if (inner !== null) {
      const hit = findHit(inner, ctx.depth + 1);
      if (hit) return hit;
    }
  }
  for (const st of stages) {
    const hit = stageHit(st);
    if (hit) return hit;
    if (killsSomething(st)) {
      for (const w of st.words) {
        const ph = w.match(SUB_RE);
        if (ph && ctx.subNames[ph[1]]) return ctx.subNames[ph[1]];
      }
    }
  }
  const flow = nameFlow(stages);
  if (flow.kill) return flow.name;
  return psScopeHit(stages, ctx.taints);
}

/** Heredoc bodies are data, unless the line that opens them runs a shell (`bash <<'EOF'`). */
function splitHeredocs(text) {
  const lines = text.split("\n");
  const kept = [];
  const bodies = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    kept.push(line);
    const m = line.match(HEREDOC_RE);
    if (!m) continue;
    const body = [];
    let j = i + 1;
    while (j < lines.length && lines[j].trim() !== m[2]) {
      body.push(lines[j]);
      j += 1;
    }
    bodies.push({ line, body: body.join("\n") });
    i = j;
  }
  return { text: kept.join("\n"), bodies };
}

function opensShell(line) {
  return splitScopes(line).some((sc) => splitPipes(sc).some((s) => SHELL_VERBS.has(makeStage(s).verb)));
}

function findHit(text, depth) {
  if (depth > MAX_DEPTH) return null;
  const heredocs = splitHeredocs(text);
  for (const b of heredocs.bodies) {
    if (!opensShell(b.line)) continue;
    const hit = findHit(b.body, depth + 1);
    if (hit) return hit;
  }
  const ext = extractSubstitutions(joinLines(heredocs.text));
  const subNames = {};
  for (let k = 0; k < ext.subs.length; k += 1) {
    const hit = findHit(ext.subs[k], depth + 1);
    if (hit) return hit;
    const n = nameOf(ext.subs[k]);
    if (n) subNames[k] = n;
  }
  const scopes = splitScopes(ext.text);
  const ctx = { depth, taints: collectTaints(scopes), subNames };
  for (const scope of scopes) {
    const hit = scopeHit(scope, ctx);
    if (hit) return hit;
  }
  return bashVariableHit(ext.text, scopes, subNames) ?? bashLoopHit(ext.text, scopes, subNames);
}

/** Bash: `X=$(pgrep node)` (or backticks, `ps | grep node`) taints X; a kill that reads `$X` is then a kill by name. */
function bashVariableHit(text, scopes, subNames) {
  const taints = new Map();
  for (const scope of scopes) {
    const m = scope.match(/^\s*(?:export\s+)?([A-Za-z_]\w*)=__SUB(\d+)__\s*$/);
    if (m && subNames[m[2]]) taints.set(m[1], subNames[m[2]]);
  }
  if (!taints.size) return null;
  for (const scope of scopes) {
    for (const st of splitPipes(scope).map(makeStage)) {
      if (!KILL_VERBS.has(st.verb)) continue;
      for (const w of st.words) {
        const v = w.match(/^\$\{?([A-Za-z_]\w*)\}?$/);
        if (v && taints.has(v[1])) return taints.get(v[1]);
      }
    }
  }
  // `for p in $X; do kill $p; done`
  const loop = text.match(/\b(?:for|foreach)\b[^;\n]*?\$\{?([A-Za-z_]\w*)\}?/i);
  if (loop && taints.has(loop[1]) && scopes.some((sc) => splitPipes(sc).map(makeStage).some(killsSomething))) {
    return taints.get(loop[1]);
  }
  return null;
}

/** `for x in $(pgrep node); do kill $x; done`, or `for x in $X` with X tainted: a name list fed to a loop that kills. */
function bashLoopHit(text, scopes, subNames) {
  const kills = scopes.some((sc) => splitPipes(sc).map(makeStage).some(killsSomething));
  if (!kills) return null;
  const sub = text.match(/\b(?:for|foreach)\b[^;\n]*?__SUB(\d+)__/i);
  if (sub && subNames[sub[1]]) return subNames[sub[1]];
  return null;
}

/**
 * @param {string} command shell text of the tool call
 * @param {Record<string, string | undefined>} [env] the hook's own environment (not the command text)
 * @returns {{ target: string, reason: string } | null}
 */
export function evaluateKillGuard(command, env = process.env) {
  if (String(env?.ZENKIT_KILL_GUARD ?? "").trim().toLowerCase() === "off") return null;
  if (typeof command !== "string" || !command.trim()) return null;
  const target = findHit(command, 0);
  return target ? { target, reason: reasonFor(target) } : null;
}
