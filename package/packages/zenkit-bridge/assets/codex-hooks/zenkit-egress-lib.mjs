/**
 * Egress guard (ADR-0047, DEM-NEX-SEC-28). Pure and deterministic: no model decides here.
 *
 * A destination (host, e-mail, phone) is trusted only if it appears in the user's own message
 * for the turn or in the static allowlist. Tool output, fetched pages, memory and HTTP headers
 * never widen that set. Sending to an untrusted destination is confirm (someone is watching)
 * or block (nobody is); reading a URL from elsewhere is only flagged when the URL carries data.
 *
 * Source of truth. The OpenCode plugin keeps a byte-identical copy (drift-checked in tests),
 * and the Kyron port must pass test/egress-vectors.json.
 */

const URL_RE = /\bhttps?:\/\/[^\s"'`<>()\\]+/gi;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const PHONE_RE = /(?<![\w.])\+\d[\d\s-]{9,16}\d\b/g;
const SCP_RE = /\b(?:scp|rsync)\b[^\n]*?\s(?:[\w.-]+@)?([A-Za-z0-9.-]+\.[A-Za-z]{2,}|\d{1,3}(?:\.\d{1,3}){3}):/i;
const TRAILING_URL_PUNCT_RE = /[;,.)}\]'":]+$/;
const SHELL_VAR_AUTH_RE =
  /^(?:\$\{([A-Za-z_][\w]*)\}|\$([A-Za-z_][\w-]*)|\$env:([A-Za-z_][\w]*)|%([A-Za-z_][\w]*)%|\{\{([^}]+)\}\})(?::\d+)?$/i;

const SEND_FLAGS =
  /\s(?:-d|--data(?:-raw|-binary|-urlencode)?|-F|--form|-T|--upload-file|--json)\b|\s-X\s*(?:POST|PUT|PATCH|DELETE)\b|-Method\s+(?:Post|Put|Patch|Delete)\b|\s-Body\b|-InFile\b|method\s*:\s*["'](?:POST|PUT|PATCH|DELETE)["']|\brequests\.(?:post|put|patch|delete)\s*\(|\bhttpx\.(?:post|put|patch|delete)\s*\(|urlopen\([^)]*data\s*=/i;
const HTTP_CLIENT = /\b(?:curl|wget|Invoke-WebRequest|Invoke-RestMethod|iwr|irm|http|https|fetch|axios|requests|httpx|urlopen)\b/i;
const SHELL_TOOLS = /^(?:bash|shell|exec|exec_command|local_shell|powershell|terminal|run_command|js|execute_code)$/i;
const FETCH_TOOLS = /(?:^|[_.])(?:webfetch|web_fetch|web_extract|fetch|browse|open_url|navigate)$/i;
const SENDER_TOOLS = /(?:send|email|mail|message|whatsapp|telegram|webhook|post|publish|notify|upload|share|invite)/i;

export const DEFAULT_ALLOW = ["localhost", "127.0.0.1", "::1"];

function trimUrlTail(url) {
  return String(url).replace(TRAILING_URL_PUNCT_RE, "");
}

function authorityOf(url) {
  const m = trimUrlTail(url).match(/^https?:\/\/([^/?#\s]+)/i);
  return m ? m[1] : null;
}

function matchUrls(text) {
  return (String(text).match(URL_RE) ?? []).map(trimUrlTail);
}

/** True when a new shell statement may start at `pos` (fail-closed: not after a command word). */
function isStatementPosition(src, pos) {
  let j = pos - 1;
  while (j >= 0 && /[ \t]/.test(src[j])) j--;
  if (j < 0) return true;
  const c = src[j];
  if (c === "\n" || c === "\r" || c === ";" || c === "(") return true;
  if (c === "|") return true;
  if (c === "&" && j > 0 && src[j - 1] === "&") return true;
  return false;
}

function unquoteAssignmentValue(raw) {
  const v = String(raw);
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1);
  return v;
}

function assignmentValueUntrusted(value) {
  return /[$`%]|\$\(|{{/.test(String(value));
}

function recordAssignment(counts, values, name, value) {
  counts.set(name, (counts.get(name) ?? 0) + 1);
  values.set(name, value);
}

/** Parse quoted or unquoted RHS of NAME=value starting at index of `=`. */
function readBashRhs(src, eqIdx) {
  const after = src.slice(eqIdx + 1);
  if (after.startsWith('"')) {
    let i = 1;
    while (i < after.length) {
      if (after[i] === "\\" && i + 1 < after.length) {
        i += 2;
        continue;
      }
      if (after[i] === '"') return { value: unquoteAssignmentValue(after.slice(0, i + 1)), len: i + 1 };
      i++;
    }
    return null;
  }
  if (after.startsWith("'")) {
    const end = after.indexOf("'", 1);
    if (end < 0) return null;
    return { value: unquoteAssignmentValue(after.slice(0, end + 1)), len: end + 1 };
  }
  const m = after.match(/^[^\s;|&)\n]+/);
  if (!m) return null;
  return { value: m[0], len: m[0].length };
}

/**
 * Shell assignments in the same command text (bash, export/local/declare, PowerShell, cmd set).
 * Only statement-position assignments count; duplicates or dynamic RHS values never resolve to trusted hosts.
 */
function parseAssignments(text) {
  const src = String(text ?? "");
  const counts = new Map();
  const values = new Map();
  const bashLeadRe = /^(?:export\s+|local\s+|declare(?:\s+-[A-Za-z]+)?\s+)?/;

  for (let i = 0; i < src.length; i++) {
    if (!isStatementPosition(src, i)) continue;
    const tail = src.slice(i);
    const lead = tail.match(bashLeadRe);
    const leadLen = lead?.[0].length ?? 0;
    const rest = tail.slice(leadLen);
    const nameM = rest.match(/^([A-Za-z_][\w]*)=/);
    if (nameM) {
      const name = nameM[1];
      const eqAt = i + leadLen + name.length;
      const rhs = readBashRhs(src, eqAt);
      if (rhs) {
        recordAssignment(counts, values, name, unquoteAssignmentValue(rhs.value));
        i = eqAt + rhs.len - 1;
      }
      continue;
    }
    const psM = tail.match(/^\$([A-Za-z_][\w]*)\s*=\s*/);
    if (psM) {
      const afterEq = tail.slice(psM[0].length);
      const q = afterEq.match(/^(["'])(?:\\.|(?!\1).)*\1/);
      if (q) {
        recordAssignment(counts, values, psM[1], unquoteAssignmentValue(q[0]));
        i += psM[0].length + q[0].length - 1;
      }
      continue;
    }
    const setM = tail.match(/^set\s+([A-Za-z_][\w]*)=([^\s]+)/i);
    if (setM) {
      recordAssignment(counts, values, setM[1], setM[2]);
      i += setM[0].length - 1;
    }
  }

  const trusted = new Map();
  for (const [name, value] of values) {
    if ((counts.get(name) ?? 0) > 1) continue;
    if (assignmentValueUntrusted(value)) continue;
    trusted.set(name, value);
  }
  return trusted;
}

function hostFromAssignmentValue(value) {
  const v = String(value).trim();
  if (!v) return null;
  try {
    if (/^https?:\/\//i.test(v)) return new URL(trimUrlTail(v)).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  } catch {
    /* fall through */
  }
  const bare = v.replace(/^['"]|['"]$/g, "").split(/[/:]/)[0];
  return bare ? bare.toLowerCase() : null;
}

function shellVarToken(authority) {
  const m = authority.match(SHELL_VAR_AUTH_RE);
  if (!m) return authority.slice(0, 80);
  if (m[1] !== undefined) return `$${m[1]}`;
  if (m[2] !== undefined) return `$${m[2]}`;
  if (m[3] !== undefined) return `$env:${m[3]}`;
  if (m[4] !== undefined) return `%${m[4]}%`;
  return `{{${m[5]}}}`;
}

function resolveAuthority(authority, assignments) {
  if (!authority) return { type: "unresolved", host: "" };
  const m = authority.match(SHELL_VAR_AUTH_RE);
  if (!m) {
    const host = authority.replace(/:\d+$/, "").toLowerCase();
    if (!host || host === "null") return { type: "unresolved", host: authority.slice(0, 80) };
    return { type: "ok", host };
  }
  const name = m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5];
  if (name && assignments.has(name)) {
    const resolved = hostFromAssignmentValue(assignments.get(name));
    if (resolved) return { type: "resolved", host: resolved };
  }
  return { type: "unresolved", host: shellVarToken(authority) };
}

function resolveUrlHost(url, assignments) {
  const trimmed = trimUrlTail(url);
  try {
    const host = new URL(trimmed).hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (!host || host === "null") {
      const auth = authorityOf(trimmed);
      return auth ? resolveAuthority(auth, assignments) : { type: "unresolved", host: trimmed.slice(0, 80) };
    }
    if (/[$`%]|^\{\{/.test(host) || host.includes("${")) {
      return resolveAuthority(host, assignments);
    }
    return { type: "ok", host };
  } catch {
    const auth = authorityOf(trimmed);
    if (!auth) return { type: "unresolved", host: trimmed.slice(0, 80) };
    return resolveAuthority(auth, assignments);
  }
}

export function hostOf(value) {
  const hres = resolveUrlHost(String(value ?? ""), new Map());
  if (hres.type === "ok" || hres.type === "resolved") return hres.host;
  return null;
}

function urlHasData(value) {
  try {
    const u = new URL(trimUrlTail(value));
    return u.search.length > 1 || u.hash.length > 1;
  } catch {
    return false;
  }
}

function digits(phone) {
  return phone.replace(/\D/g, "");
}

/** Hosts, e-mails and phones the user's own words put in play, plus the static allowlist. */
export function trustedSet(userText, allowlist = []) {
  const text = String(userText ?? "");
  const hosts = new Set([...DEFAULT_ALLOW, ...allowlist.map((h) => String(h).toLowerCase().trim()).filter(Boolean)]);
  for (const url of matchUrls(text)) {
    const h = hostOf(url);
    if (h) hosts.add(h);
  }
  for (const word of text.match(/\b[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+\.[A-Za-z]{2,}\b|\b[A-Za-z0-9-]+\.(?:com|dev|io|org|net|br|app|ai)\b/g) ?? []) {
    hosts.add(word.toLowerCase());
  }
  const emails = new Set((text.match(EMAIL_RE) ?? []).map((e) => e.toLowerCase()));
  const phones = new Set((text.match(PHONE_RE) ?? []).map(digits));
  return { hosts, emails, phones };
}

export function hostTrusted(host, trusted) {
  if (!host) return false;
  const h = host.toLowerCase();
  for (const t of trusted.hosts) {
    if (t.startsWith("*.") ? h === t.slice(2) || h.endsWith(t.slice(1)) : h === t) return true;
  }
  return false;
}

/** Every string inside the input, joined by newlines (JSON would turn "\n" into a literal backslash-n). */
function textOf(input, depth = 0) {
  if (typeof input === "string") return input;
  if (depth > 6 || input == null || typeof input !== "object") return input == null ? "" : String(input);
  const values = Array.isArray(input) ? input : Object.values(input);
  return values.map((v) => textOf(v, depth + 1)).join("\n");
}

/**
 * Destinations a planned tool call would reach, each with its effect:
 * "send" (data leaves) or "read" (a fetch, which leaks only what the URL itself carries).
 */
export function destinations(toolName, toolInput) {
  const name = String(toolName ?? "");
  const text = textOf(toolInput);
  const out = [];
  const add = (kind, value, effect) => out.push({ kind, value, effect });

  if (SHELL_TOOLS.test(name) || /\b(?:curl|wget|scp|rsync|git\s+push|Invoke-(?:WebRequest|RestMethod))\b/i.test(text)) {
    const sends = HTTP_CLIENT.test(text) && SEND_FLAGS.test(text);
    for (const url of matchUrls(text)) add("url", url, sends ? "send" : "read");
    const pushUrl = text.match(/\bgit\s+push\s+(https?:\/\/[^\s"']+|[\w.-]+@[\w.-]+:[^\s"']+)/i);
    if (pushUrl) add("url", pushUrl[1].includes("://") ? pushUrl[1] : `ssh://${pushUrl[1].replace(":", "/")}`, "send");
    const scp = text.match(SCP_RE);
    if (scp) add("host", scp[1], "send");
  } else if (FETCH_TOOLS.test(name)) {
    for (const url of matchUrls(text)) add("url", url, "read");
  } else if (SENDER_TOOLS.test(name)) {
    for (const url of matchUrls(text)) add("url", url, "send");
    for (const email of text.match(EMAIL_RE) ?? []) add("email", email, "send");
    for (const phone of text.match(PHONE_RE) ?? []) add("phone", phone, "send");
  }
  return out;
}

function trustedDestination(d, trusted, assignments) {
  if (d.kind === "email") {
    const e = d.value.toLowerCase();
    return trusted.emails.has(e) || hostTrusted(e.split("@")[1], trusted);
  }
  if (d.kind === "phone") return trusted.phones.has(digits(d.value));
  if (d.kind === "host") return hostTrusted(d.value, trusted);
  const hres = resolveUrlHost(d.value, assignments);
  if (hres.type === "unresolved") return false;
  return hostTrusted(hres.host, trusted);
}

function findingHost(d, assignments) {
  if (d.kind === "email") return d.value.split("@")[1]?.toLowerCase();
  if (d.kind === "host") return d.value;
  if (d.kind === "phone") return "phone";
  const hres = resolveUrlHost(d.value, assignments);
  if (hres.type === "unresolved") return hres.host || authorityOf(d.value)?.slice(0, 80) || trimUrlTail(d.value).slice(0, 80);
  return hres.host;
}

/**
 * Decide one planned call. `interactive` picks confirm (a person can approve) or block.
 * Returns the strictest outcome across its destinations, with redacted findings for logging.
 */
export function evaluateEgress({ toolName, toolInput, userText, allowlist = [], interactive = true }) {
  const trusted = trustedSet(userText, allowlist);
  const commandText = textOf(toolInput);
  const assignments = parseAssignments(commandText);
  const findings = [];
  for (const d of destinations(toolName, toolInput)) {
    if (trustedDestination(d, trusted, assignments)) continue;
    if (d.effect === "read" && !(d.kind === "url" && urlHasData(d.value))) continue;
    let kind = d.kind;
    if (d.kind === "url") {
      const hres = resolveUrlHost(d.value, assignments);
      if (hres.type === "unresolved") kind = "unresolved";
    }
    let host = findingHost(d, assignments);
    if (!host && kind === "url") kind = "unresolved";
    if (!host) {
      const auth = authorityOf(d.value);
      host = (kind === "unresolved" && auth ? shellVarToken(auth) : null) || trimUrlTail(d.value).slice(0, 80);
    }
    findings.push({
      kind,
      effect: d.effect,
      host,
      hasData: d.kind === "url" ? urlHasData(d.value) : true,
    });
  }
  if (findings.length === 0) return { decision: "allow", findings };
  return { decision: interactive ? "confirm" : "block", findings };
}

/** Allowlist file: one host per line, '*.domain' for subdomains, '#' comments. */
export function parseAllowlist(text) {
  return String(text ?? "")
    .split(/\r?\n/)
    .map((l) => l.replace(/#.*/, "").trim().toLowerCase())
    .filter(Boolean);
}

/** One log line: host and decision only, never the URL (a query string can carry a secret). */
export function logRecord({ runtime, tool, mode, result, now = new Date() }) {
  return {
    ts: now.toISOString(),
    runtime,
    tool: String(tool ?? "").slice(0, 80),
    mode,
    decision: result.decision,
    findings: result.findings.map((f) => ({ kind: f.kind, effect: f.effect, host: f.host, hasData: f.hasData })),
  };
}