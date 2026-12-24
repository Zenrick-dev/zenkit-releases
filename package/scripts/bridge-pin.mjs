#!/usr/bin/env node
/**
 * bridge-pin (DEM-ZNK-DEB-228): points the Claude, Cursor, Codex and Antigravity hooks and MCP entries, the Codex MCP
 * entry and the background service of one machine at one versioned zenkit-bridge build, and returns them
 * to the previous state in one command.
 *
 * Codex hooks (.codex/hooks.json) are read, never written: Codex trusts a hook by the hash of its registered
 * command, so rewriting it would make Codex skip the hook until the user approves it again. The Stop hook
 * runs the build named by ~/.zenkit/bridge-current.json (the pointer) when the installed hook supports it;
 * status reports that state, and exits 1 when the installed hook still points at a development copy.
 *
 *   node scripts/bridge-pin.mjs                          plan only (default, changes nothing)
 *   node scripts/bridge-pin.mjs --target <build-dir>     plan for that build
 *   node scripts/bridge-pin.mjs --target <dir> --apply   validate the build, back up, write, read back
 *   node scripts/bridge-pin.mjs --restore <backup-dir>   put every file back from a backup
 *   node scripts/bridge-pin.mjs status                   version of each pinned location vs origin/main
 *
 * Rules: no symlink or junction is ever written (the pointer is a plain JSON file with the active sha;
 * settings carry the versioned path directly). Writes are atomic (temp file + rename) and every file is
 * read back after writing. Only the bridge path text changes: JSON is re-serialized with its own indent;
 * the service .cmd and the Codex TOML are edited as bytes (latin1 maps every byte to one char, so CRLF and
 * all other bytes stay). --apply refuses unless the target answers --mcp initialize, each hook subcommand,
 * and the hook benchmark, and refuses when any location cannot be changed safely. Open sessions keep their
 * old MCP process until they restart; the background service keeps its old version until its task restarts.
 * This command does not stop anything.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const STALE_DAYS = 7;
export const SERVICE_TASK = "ZenKitDaemonLoop";
export const HOOK_SUBCOMMANDS = [
  "arg-guard-hook",
  "egress-guard-hook",
  "delete-guard-hook",
  "rule-contract-hook",
  "usage-hook",
  "cursor-usage-hook",
];

/** Files that can hold bridge paths, relative to the home folder. kind: json, cmd (plain text), toml or js (one BRIDGE string). */
export const PIN_FILES = [
  { id: "claude-hooks", rel: ".claude/settings.json", kind: "json" },
  { id: "claude-mcp", rel: ".claude.json", kind: "json" },
  { id: "cursor-hooks", rel: ".cursor/hooks.json", kind: "json" },
  { id: "cursor-mcp", rel: ".cursor/mcp.json", kind: "json" },
  { id: "codex-hooks", rel: ".codex/hooks.json", kind: "json", readOnly: true },
  { id: "codex-config", rel: ".codex/config.toml", kind: "toml" },
  { id: "service-daemon", rel: "AppData/Local/ZenKit/daemon-loop.cmd", kind: "cmd" },
  { id: "service-probe", rel: ".zenkit/probe/run-probe.cmd", kind: "cmd" },
  { id: "antigravity-hooks", rel: ".gemini/config/hooks.json", kind: "json" },
  { id: "board-config", rel: ".config/zenkit/board.json", kind: "json" },
  { id: "opencode-board", rel: ".config/opencode/plugins/zenkit-board.js", kind: "js" },
];

/** latin1 maps every byte to one char, so reading and writing back is byte-exact for cmd and toml files. */
const ENCODING = { json: "utf8", cmd: "latin1", toml: "latin1", js: "latin1" };

// The two locations added for the OpenCode board. A bridge path with a space is not read by BRIDGE_INDEX_RE,
// so these files are refused (never skipped silently) when they hold such a path.
const NEW_LOCATION_IDS = new Set(["board-config", "opencode-board"]);
const SPACED_REASON = "referencia ao bridge com caminho que o pin nao reescreve (espaco no caminho?); arquivo nao alterado";
const JS_BRIDGE_RE = /^([ \t]*const BRIDGE = ")((?:[^"\\\r\n]|\\.)*)(";)/m;

/** The BRIDGE string value of zenkit-board.js, unescaped as JS reads it; null when the line is absent. */
function jsBridgeValue(text) {
  const m = text.match(JS_BRIDGE_RE);
  if (!m) return null;
  try {
    return JSON.parse(`"${m[2]}"`);
  } catch {
    return null;
  }
}

/** Bridge references of zenkit-board.js. */
// A match that does not start a path (a space before it) means the path is not readable: no refs, so it is refused.
function jsRefs(text) {
  const value = jsBridgeValue(text);
  if (value === null) return [];
  const matches = [...value.matchAll(BRIDGE_INDEX_RE)];
  if (matches.some((m) => !startsPath(value, m.index))) return [];
  return matches.map((m) => toSlash(m[0]));
}

/** A new location with no readable reference but a bridge path in its text is refused. */
function unreadableBridgeRef(id, text, refsFound) {
  return NEW_LOCATION_IDS.has(id) && refsFound === 0 && /zenkit-bridge[\\/]+dist[\\/]+index\.js/.test(text);
}

export const POINTER_REL = ".zenkit/bridge-current.json";
export const BACKUP_REL = ".zenkit/backups";

/** Paths this command does not change, with the reason. Printed in every plan and status. */
export const NOT_PINNED = [
  {
    what: "MCP de projeto (.mcp.json dentro de cada repositorio)",
    path: "<cada repositorio>/.mcp.json",
    why: "nao varrido: so os arquivos de PIN_FILES na pasta do usuario",
  },
  {
    what: "ganchos do Codex (.codex/hooks.json): so leitura",
    path: "<home>/.codex/hooks.json",
    why: "o Codex confia no hash do comando registrado; reescrever o comando faz o Codex pular o gancho ate nova aprovacao. O build do Stop vem do ponteiro",
  },
];

// A path that ends in zenkit-bridge/dist/index.js (any drive, any run of separators). loop-dist paths do not match.
// Runs of separators count as one: Codex hooks.json keeps doubled backslashes after JSON parsing. Finder and
// rewriter both use this regex, so they name the same references.
const BRIDGE_INDEX_RE = /((?:[A-Za-z]:)?[\\/]+[^\s"'<>|]*?zenkit-bridge[^\s"'<>|]*?)[\\/]+dist[\\/]+index\.js/g;

// Service line in daemon-loop.cmd: the old daemon path (ZenKit\loop-dist\dist\index.js) or a builds path
// (zenkit-bridge-builds\<sha>\packages\zenkit-bridge\dist\index.js). Nothing else in the file matches.
const CMD_BRIDGE_RE =
  /(?:%(?:USERPROFILE|userprofile)%|[A-Za-z]:)?[\\/]+[^\s"'<>|]*?(?:[\\/]+ZenKit[\\/]+loop-dist|[\\/]+zenkit-bridge-builds[\\/]+[^\s"'<>|\\/]+[\\/]+packages[\\/]+zenkit-bridge)[\\/]+dist[\\/]+index\.js/g;

const CODEX_TABLE_HEADER_RE = /^[ \t]*\[mcp_servers\.zenkit-bridge\][ \t\r]*(?:#[^\n]*)?$/m;
const TOML_HEADER_RE = /^[ \t]*\[/m;
const ARGS_OPEN_RE = /^[ \t]*args[ \t]*=[ \t]*\[/m;

/** Runs of backslashes become one: Codex hooks.json keeps doubled separators after JSON parsing. */
function collapseSeps(text) {
  return text.replace(/\\{2,}/g, "\\");
}

/** A reference with forward slashes, one per run of separators: the form every reference is compared in. */
const toSlash = (text) => text.replace(/[\\/]+/g, "/");

function forEachString(value, fn) {
  if (typeof value === "string") fn(value);
  else if (Array.isArray(value)) for (const item of value) forEachString(item, fn);
  else if (value && typeof value === "object") for (const item of Object.values(value)) forEachString(item, fn);
}

/** Every bridge path (dist/index.js) found in the string values of a parsed JSON document. */
export function findBridgeRefs(value, out = []) {
  forEachString(value, (text) => {
    for (const m of text.matchAll(BRIDGE_INDEX_RE)) out.push(toSlash(m[0]));
  });
  return out;
}

const STOP_SCRIPT_RE = /(?:[A-Za-z]:)?[\\/][^\s"'<>|]*?zenkit-stop\.mjs/g;

/** Paths of the zenkit-stop.mjs scripts a parsed Codex hooks document registers. */
export function findStopScripts(value) {
  const out = [];
  forEachString(value, (text) => {
    for (const m of collapseSeps(text).matchAll(STOP_SCRIPT_RE)) out.push(m[0]);
  });
  return [...new Set(out)];
}

/**
 * A match is a whole path only where a path can start: at the start of the text, or after a quote, '=' or whitespace.
 * Inside `C:/Users/John Doe/...` the match starts after "Doe", so rewriting it would leave a broken path: such
 * matches are left as they are and the leftover check refuses the write.
 */
function startsPath(text, index) {
  return index === 0 || /["'=\s]/.test(text[index - 1]);
}

/** Rewrites every bridge path of a parsed JSON document to the target index path. */
export function rewriteBridgeRefs(value, targetIndex) {
  if (typeof value === "string") {
    return value.replace(BRIDGE_INDEX_RE, (match, _path, offset, text) => (startsPath(text, offset) ? targetIndex : match));
  }
  if (Array.isArray(value)) return value.map((item) => rewriteBridgeRefs(item, targetIndex));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, rewriteBridgeRefs(item, targetIndex)]));
  }
  return value;
}

/** Key order and indent of the original file are kept, so the diff is only the path change. */
function detectIndent(text) {
  const m = text.match(/^[ \t]+(?=")/m);
  return m ? m[0] : 2;
}

export function sha256(content) {
  return createHash("sha256").update(content).digest("hex");
}

/** Writes through a temp file in the same folder, then renames it over the target. */
export function writeFileAtomic(file, content) {
  const tmp = `${file}.bridge-pin-${process.pid}-${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, content);
    renameSync(tmp, file);
  } catch (error) {
    try {
      unlinkSync(tmp);
    } catch {
      // The temp file may not exist; the original error is what matters.
    }
    throw error;
  }
}

function isLink(file) {
  try {
    return lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}

const PROFILE_VAR_RE = /%(?:USERPROFILE|userprofile)%/g;

/** Every bridge path of a cmd file, with forward slashes. %USERPROFILE% reads as the home folder. */
export function cmdRefs(text, home) {
  return [...text.matchAll(CMD_BRIDGE_RE)].map((m) => {
    return toSlash(home ? m[0].replace(PROFILE_VAR_RE, () => home) : m[0]);
  });
}

// ---- TOML: no parser is available, so only string tokens are read and only the target path text changes.

function lineOf(text, pos) {
  return text.slice(0, pos).split("\n").length;
}

/** Reads the TOML string that starts at start. start/end include the quotes; value is the decoded text. */
function readTomlString(text, start) {
  const quote = text[start];
  const fence = quote.repeat(3);
  if (text.startsWith(fence, start)) {
    const close = text.indexOf(fence, start + 3);
    if (close === -1) throw new Error(`string multilinha sem fechamento na linha ${lineOf(text, start)}`);
    return { start, end: close + 3, quote, multiline: true, plain: false, value: text.slice(start + 3, close) };
  }
  let j = start + 1;
  while (j < text.length && text[j] !== quote) {
    if (text[j] === "\n") throw new Error(`string sem fechamento na linha ${lineOf(text, start)}`);
    j += quote === '"' && text[j] === "\\" ? 2 : 1;
  }
  if (j >= text.length) throw new Error(`string sem fechamento na linha ${lineOf(text, start)}`);
  const raw = text.slice(start + 1, j);
  if (quote === "'") return { start, end: j + 1, quote, multiline: false, plain: true, value: raw };
  return {
    start,
    end: j + 1,
    quote,
    multiline: false,
    // Only \\ and \" are escapes this command can write back byte for byte.
    plain: !raw.replace(/\\["\\]/g, "").includes("\\"),
    value: raw.replace(/\\(["\\])/g, "$1"),
  };
}

/** Every string token of a TOML text. Comments are skipped. Throws on an unterminated string. */
function scanTomlStrings(text) {
  const tokens = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "#") {
      const nl = text.indexOf("\n", i);
      i = nl === -1 ? text.length : nl;
    } else if (c === '"' || c === "'") {
      const token = readTomlString(text, i);
      tokens.push(token);
      i = token.end;
    } else {
      i++;
    }
  }
  return tokens;
}

function bridgeMatches(value) {
  return [...value.matchAll(BRIDGE_INDEX_RE)].map((m) => m[0]);
}

/** Every bridge path of a Codex TOML text (any table), with forward slashes. */
export function tomlRefs(text) {
  return scanTomlStrings(text)
    .flatMap((token) => bridgeMatches(token.value))
    .map(toSlash);
}

/** The [mcp_servers.zenkit-bridge] section: text offsets from after its header to the next table header. */
function findCodexTable(text) {
  const head = CODEX_TABLE_HEADER_RE.exec(text);
  if (!head) return null;
  const start = head.index + head[0].length;
  const next = TOML_HEADER_RE.exec(text.slice(start));
  return { start, end: next ? start + next.index : text.length };
}

const closesArray = (gap) => gap.replace(/#[^\n]*/g, "").includes("]");

/** The string tokens inside the args array of the table, or null when the table has no closed args array. */
function argsTokens(text, table, tokens) {
  const open = ARGS_OPEN_RE.exec(text.slice(table.start, table.end));
  if (!open) return null;
  let pos = table.start + open.index + open[0].length;
  const inside = [];
  for (const token of tokens) {
    if (token.start < pos || token.start >= table.end) continue;
    if (closesArray(text.slice(pos, token.start))) return inside;
    inside.push(token);
    pos = token.end;
  }
  return closesArray(text.slice(pos, table.end)) ? inside : null;
}

function encodeBasic(value) {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/**
 * Plan for the Codex config: exactly one bridge path, inside args of [mcp_servers.zenkit-bridge], is
 * replaced by the target. Zero in args (and none elsewhere) is "sem referencia". Anything else that
 * would need a guess (two in args, a path outside args or outside the table) is refused, not touched.
 */
export function planTomlPin(text, build) {
  const unchanged = (state, extra = {}) => ({ state, changes: [], next: text, ...extra });
  const refuse = (reason) => unchanged("recusado", { reason });
  let tokens;
  try {
    tokens = scanTomlStrings(text);
  } catch (error) {
    return refuse(`nao foi possivel ler o TOML: ${error.message}`);
  }
  const total = tokens.reduce((n, token) => n + bridgeMatches(token.value).length, 0);
  if (total === 0) return unchanged("sem referencia");
  const table = findCodexTable(text);
  const args = table ? argsTokens(text, table, tokens) : null;
  if (!args) return refuse("referencia fora de args de [mcp_servers.zenkit-bridge]");
  const hits = args.flatMap((token) => bridgeMatches(token.value).map((match) => ({ token, match })));
  if (hits.length !== total) return refuse("ha referencia fora de args de [mcp_servers.zenkit-bridge]");
  if (hits.length > 1) return refuse(`${hits.length} ocorrencias em args; so uma e aceita`);
  const [{ token, match }] = hits;
  if (toSlash(match) === build.index) return unchanged("ja no alvo");
  if (token.multiline || !token.plain) return refuse("string com escape ou multilinha: nao reescrevo");
  if (!startsPath(token.value, token.value.indexOf(match))) return refuse("caminho com espaco antes da referencia: nao reescrevo");
  const value = token.value.replace(match, () => build.indexWin);
  if (token.quote === "'" && /['\r\n]/.test(value)) return refuse("caminho com aspas simples: nao reescrevo");
  const raw = token.quote === "'" ? value : encodeBasic(value);
  const next = text.slice(0, token.start) + token.quote + raw + token.quote + text.slice(token.end);
  return { state: "a fixar", changes: [{ from: toSlash(match), to: build.indexWin }], next };
}

/** Plan for the service .cmd: every bridge path (old daemon form or builds form) becomes the target. */
export function planCmdPin(text, build, home) {
  const refs = cmdRefs(text, home);
  if (refs.length === 0) return { state: "sem referencia", changes: [], next: text };
  const changes = [...new Set(refs)].filter((ref) => ref !== build.index).map((from) => ({ from, to: build.indexWin }));
  if (changes.length === 0) return { state: "ja no alvo", changes: [], next: text };
  return { state: "a fixar", changes, next: text.replace(CMD_BRIDGE_RE, () => build.indexWin) };
}

/** zenkit-board.js: only the string of the BRIDGE line changes, written as a JS string with doubled backslashes. */
function planJsPin(text, build) {
  const refs = jsRefs(text);
  if (refs.length === 0) return { state: "sem referencia", changes: [], next: text };
  const changes = [...new Set(refs)].filter((ref) => ref !== build.index).map((from) => ({ from, to: build.index }));
  if (changes.length === 0) return { state: "ja no alvo", changes: [], next: text };
  const literal = JSON.stringify(build.indexWin).slice(1, -1);
  return { state: "a fixar", changes, next: text.replace(JS_BRIDGE_RE, (_match, pre, _body, post) => pre + literal + post) };
}

function planJsonPin(refs, build) {
  if (refs.length === 0) return { state: "sem referencia", changes: [] };
  const changes = [...new Set(refs)].filter((ref) => ref !== build.index).map((from) => ({ from, to: build.index }));
  return { state: changes.length ? "a fixar" : "ja no alvo", changes };
}

/** Reads the locations that exist under home. Missing files are reported, not created. */
export function readLocations(home) {
  return PIN_FILES.map((loc) => {
    const file = path.join(home, loc.rel);
    if (!existsSync(file)) return { ...loc, file, present: false };
    const text = readFileSync(file, ENCODING[loc.kind]);
    if (loc.kind === "json") {
      const parsed = JSON.parse(text);
      const refs = [...new Set(findBridgeRefs(parsed))];
      return {
        ...loc,
        file,
        present: true,
        text,
        parsed,
        refs,
        hookScripts: findStopScripts(parsed),
        ...(unreadableBridgeRef(loc.id, text, refs.length) ? { readError: SPACED_REASON } : {}),
      };
    }
    if (loc.kind === "js") {
      const refs = [...new Set(jsRefs(text))];
      return { ...loc, file, present: true, text, refs, ...(unreadableBridgeRef(loc.id, text, refs.length) ? { readError: SPACED_REASON } : {}) };
    }
    if (loc.kind === "cmd") return { ...loc, file, present: true, text, refs: [...new Set(cmdRefs(text, home))] };
    try {
      return { ...loc, file, present: true, text, refs: [...new Set(tomlRefs(text))] };
    } catch (error) {
      return { ...loc, file, present: true, text, refs: [], readError: `nao foi possivel ler o TOML: ${error.message}` };
    }
  });
}

/** Target build must be a real folder (not a link) with dist/index.js and package.json. */
export function checkTarget(target) {
  const dir = path.resolve(target);
  if (!existsSync(dir)) return { ok: false, reason: `pasta do build nao existe: ${dir}` };
  if (isLink(dir)) return { ok: false, reason: `o build e um link; use a pasta versionada real: ${dir}` };
  const index = path.join(dir, "dist", "index.js");
  if (!existsSync(index)) return { ok: false, reason: `falta dist/index.js em ${dir}` };
  const forward = index.replace(/\\/g, "/");
  return {
    ok: true,
    dir,
    index: forward,
    indexWin: forward.replace(/\//g, "\\"),
    version: buildVersion(dir),
    sha: buildSha(dir),
  };
}

const BUILD_SEGMENT_RE = /(?:^|[\\/])zenkit-bridge-builds[\\/]([^\\/]+)/;

/** The folder right after zenkit-bridge-builds (either separator), or null when the path has none. */
function buildSegment(dir) {
  return dir.match(BUILD_SEGMENT_RE)?.[1] ?? null;
}

/** Sha of a build: the segment after zenkit-bridge-builds, else the folder name (flat layouts). */
export function buildSha(dir) {
  return buildSegment(dir) ?? path.basename(dir);
}

/** Two locations are one version when they name the same build, whatever layout or separator they use. */
function versionKey(dir) {
  const segment = buildSegment(dir);
  return segment ? `build:${segment}` : `path:${path.posix.normalize(dir.replace(/\\/g, "/"))}`;
}

function buildVersion(dir) {
  try {
    return JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")).version ?? "sem versao";
  } catch {
    return "sem package.json";
  }
}

/** The pointer under home when it names a build whose dist/index.js exists: { sha, dir }, else null. */
function validPointer(home) {
  let pointer;
  try {
    pointer = JSON.parse(readFileSync(path.join(home, POINTER_REL), "utf8"));
  } catch {
    return null;
  }
  if (!pointer || typeof pointer !== "object" || typeof pointer.dir !== "string" || !pointer.dir) return null;
  if (!existsSync(path.join(pointer.dir, "dist", "index.js"))) return null;
  return { sha: typeof pointer.sha === "string" && pointer.sha ? pointer.sha : buildSha(pointer.dir), dir: pointer.dir };
}

/** True when the installed Stop hook calls chooseStopBridge and its folder's lib exports it. */
function hookSupportsPointer(hookFile) {
  try {
    const stop = readFileSync(hookFile, "utf8");
    const lib = readFileSync(path.join(path.dirname(hookFile), "zenkit-goal-lib.mjs"), "utf8");
    return /\bchooseStopBridge\b/.test(stop) && /export function chooseStopBridge\b/.test(lib);
  } catch {
    return false;
  }
}

/** Codex hooks: a state text and, when the pointer is in use, the pinned build. Never written. */
export function codexHooksReport(loc, home) {
  if (loc.refs.length === 0) return { state: "sem referencia", inUse: null };
  const registered = loc.refs.join(", ");
  const pinned = validPointer(home);
  if (pinned && loc.hookScripts.length > 0 && loc.hookScripts.every(hookSupportsPointer)) {
    return { state: `registrado: ${registered}; em uso: ponteiro ${pinned.sha}`, inUse: pinned };
  }
  const development = loc.refs.some((ref) => buildSegment(ref) === null);
  const state = development
    ? "aponta para a copia de desenvolvimento; atualize os ganchos do Codex"
    : `registrado: ${registered}; atualize os ganchos do Codex`;
  return { state, inUse: null };
}

function planLocation(loc, build, home) {
  const base = { id: loc.id, kind: loc.kind, file: loc.file };
  if (!loc.present) return { ...base, state: "nao existe", changes: [] };
  if (loc.readError) return { ...base, state: "recusado", reason: loc.readError, changes: [] };
  if (loc.readOnly) return { ...base, state: codexHooksReport(loc, home).state, changes: [] };
  const planned =
    loc.kind === "json"
      ? planJsonPin(loc.refs, build)
      : loc.kind === "cmd"
        ? planCmdPin(loc.text, build, home)
        : loc.kind === "js"
          ? planJsPin(loc.text, build)
          : planTomlPin(loc.text, build);
  // The Antigravity command is written unquoted (antigravityStopCommand), so a path with spaces cannot be pinned.
  if (loc.id === "antigravity-hooks" && planned.state === "a fixar" && /\s/.test(build.index)) {
    return { ...base, state: "recusado", reason: "caminho do build tem espaco; o comando do Antigravity nao e entre aspas", changes: [] };
  }
  if (planned.state === "a fixar") {
    const { leftovers } = rewriteLocation(loc, build, home);
    if (leftovers.length) {
      return { ...base, state: "recusado", reason: `referencia que nao pode ser reescrita: ${[...new Set(leftovers)].join(", ")}`, changes: [] };
    }
  }
  return { ...base, state: planned.state, changes: planned.changes, ...(planned.reason ? { reason: planned.reason } : {}) };
}

/** Plan: what would change, per location, and what stays as it is. */
export function planPin(home, target) {
  const build = checkTarget(target);
  if (!build.ok) throw new Error(build.reason);
  const locations = readLocations(home).map((loc) => planLocation(loc, build, home));
  return { build, locations, notPinned: NOT_PINNED, pointer: path.join(home, POINTER_REL) };
}

export function formatPlan(plan, { applied = false } = {}) {
  const lines = [];
  lines.push(`bridge-pin ${applied ? "APLICADO" : "plano (dry run: nada foi escrito)"}`);
  lines.push(`alvo: ${plan.build.index}  versao ${plan.build.version}  sha ${plan.build.sha}`);
  for (const loc of plan.locations) {
    lines.push(`- ${loc.id}: ${loc.file} [${loc.state}${loc.reason ? `: ${loc.reason}` : ""}]`);
    for (const change of loc.changes) lines.push(`    ${change.from}  ->  ${change.to}`);
  }
  lines.push(`ponteiro (JSON, sem link): ${plan.pointer}`);
  lines.push("nao fixado:");
  for (const item of plan.notPinned) lines.push(`  - ${item.what}: ${item.path} (${item.why})`);
  lines.push("Sessoes abertas mantem o processo MCP antigo ate reiniciar. Nada foi encerrado por este comando.");
  return lines.join("\n");
}

/** Shown after --apply wrote the service file. The tool never stops or starts the task. */
export function serviceRestartNote() {
  return [
    `Servico ${SERVICE_TASK}: o agendador ja aponta para o build novo, mas o processo em execucao continua no antigo ate a tarefa reiniciar.`,
    "Reinicie em PowerShell, nesta ordem:",
    `  Stop-ScheduledTask -TaskName ${SERVICE_TASK}`,
    "  (espere o estado da tarefa voltar a Ready: um Start enviado logo apos o Stop e ignorado enquanto a instancia antiga ainda fecha)",
    `  Start-ScheduledTask -TaskName ${SERVICE_TASK}`,
    "Esta ferramenta nao para nem inicia nada.",
  ].join("\n");
}

/** Real validation: MCP initialize, each hook subcommand, and the hook benchmark (median of 5). */
export async function validateBuild(index) {
  const checks = [];
  checks.push(await mcpInitialize(index));
  for (const hook of HOOK_SUBCOMMANDS) checks.push(await runChild(index, [hook], "{}", `hook ${hook}`));
  const bench = await benchHook(index);
  checks.push(bench);
  return { ok: checks.every((c) => c.ok), checks };
}

function runChild(index, args, input, label, timeoutMs = 30_000) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [index, ...args], { stdio: ["pipe", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => {
      child.kill();
      resolve({ ok: false, label, detail: "tempo esgotado" });
    }, timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ ok: false, label, detail: error.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, label, detail: code === 0 ? "exit 0" : `exit ${code}: ${stderr.slice(0, 200)}` });
    });
    child.stdin.end(input);
  });
}

function mcpInitialize(index) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [index, "--mcp"], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      resolve({ label: "mcp initialize", ...result });
    };
    const timer = setTimeout(() => finish({ ok: false, detail: "sem resposta do initialize em 20 s" }), 20_000);
    child.stdout.on("data", (chunk) => {
      out += chunk;
      for (const line of out.split("\n")) {
        if (!line.trim().startsWith("{")) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.id === 1 && msg.result?.protocolVersion) {
            finish({ ok: true, detail: `protocolo ${msg.result.protocolVersion}` });
            return;
          }
        } catch {
          // A partial line; wait for the rest.
        }
      }
    });
    child.on("error", (error) => finish({ ok: false, detail: error.message }));
    child.on("close", () => finish({ ok: false, detail: "processo encerrou antes do initialize" }));
    child.stdin.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "bridge-pin", version: "0" } },
      }) + "\n",
    );
  });
}

async function benchHook(index) {
  const times = [];
  for (let i = 0; i < 5; i++) {
    const start = Date.now();
    const run = await runChild(index, ["egress-guard-hook"], "{}", "bench egress-guard-hook");
    if (!run.ok) return { ok: false, label: "benchmark egress-guard-hook", detail: run.detail };
    times.push(Date.now() - start);
  }
  times.sort((a, b) => a - b);
  return { ok: true, label: "benchmark egress-guard-hook", detail: `mediana ${times[2]} ms em 5 execucoes` };
}

/** The bridge references a text holds, read with the same finders status uses. */
function textRefs(kind, text, home) {
  if (kind === "json") return findBridgeRefs(JSON.parse(text));
  if (kind === "js") return jsRefs(text);
  if (kind === "cmd") return cmdRefs(text, home);
  return tomlRefs(text);
}

/**
 * The new text of one location, built from its current content, and the references that text still holds
 * that are not the target. Writing happens only when leftovers is empty.
 */
function rewriteLocation(loc, build, home) {
  const next =
    loc.kind === "json"
      ? JSON.stringify(rewriteBridgeRefs(loc.parsed, build.index), null, detectIndent(loc.text)) + "\n"
      : loc.kind === "js"
        ? planJsPin(loc.text, build).next
        : (loc.kind === "cmd" ? planCmdPin(loc.text, build, home) : planTomlPin(loc.text, build)).next;
  const leftovers = textRefs(loc.kind, next, home).filter((ref) => ref !== build.index);
  return { next, leftovers };
}

/** Writes the plan. Every file is read back from disk and compared; any mismatch throws. */
export function applyPin(home, target, { validate, now = () => new Date() } = {}) {
  return validate ? Promise.resolve(validate(checkTarget(target))).then((v) => writeAll(home, target, v, now)) : Promise.reject(new Error("validate obrigatorio"));
}

function writeAll(home, target, validation, now) {
  if (!validation.ok) {
    const failed = validation.checks.filter((c) => !c.ok).map((c) => `${c.label}: ${c.detail}`);
    throw new Error(`alvo reprovado, nada foi escrito:\n  ${failed.join("\n  ")}`);
  }
  const plan = planPin(home, target);
  const refused = plan.locations.filter((loc) => loc.state === "recusado");
  if (refused.length) {
    throw new Error(`recusado, nada foi escrito:\n  ${refused.map((loc) => `${loc.id} (${loc.file}): ${loc.reason}`).join("\n  ")}`);
  }
  const toWrite = plan.locations.filter((loc) => loc.state === "a fixar");
  // Every new text is built and checked before the first backup or write, so no file is left half replaced.
  const current = readLocations(home);
  for (const loc of toWrite) {
    const { leftovers } = rewriteLocation(current.find((l) => l.id === loc.id), plan.build, home);
    if (leftovers.length) throw new Error(`referencia que nao pode ser reescrita em ${loc.file}, nada foi escrito: ${leftovers.join(", ")}`);
  }

  const stamp = now().toISOString().replace(/[:.]/g, "-");
  const backupDir = path.join(home, BACKUP_REL, `bridge-pin-${stamp}`);
  mkdirSync(backupDir, { recursive: true });
  const manifest = { createdAt: now().toISOString(), files: [], pointerBefore: null };
  const pointerFile = plan.pointer;
  manifest.pointerBefore = existsSync(pointerFile) ? readFileSync(pointerFile, "utf8") : null;

  // The manifest is on disk before the first write, and each file's entry is added just before that file is written.
  const manifestFile = path.join(backupDir, "manifest.json");
  writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + "\n", "utf8");

  const written = [];
  for (const loc of toWrite) {
    // Read again right before replacing this file: another process may have changed it since the check above.
    let fresh;
    try {
      fresh = readLocations(home).find((l) => l.id === loc.id);
    } catch (error) {
      throw new Error(`nao foi possivel reler ${loc.file} antes de gravar (${error.message}); restaure com --restore ${backupDir}`);
    }
    if (!fresh?.present || fresh.readError) throw new Error(`${loc.file} mudou antes de gravar; restaure com --restore ${backupDir}`);
    const { next, leftovers } = rewriteLocation(fresh, plan.build, home);
    if (leftovers.length) {
      throw new Error(`referencia que nao pode ser reescrita em ${loc.file} ao gravar: ${leftovers.join(", ")}; restaure com --restore ${backupDir}`);
    }
    const backup = path.join(backupDir, `${loc.id}.bak`);
    copyFileSync(loc.file, backup);
    manifest.files.push({ id: loc.id, kind: loc.kind, file: loc.file, backup, sha256: sha256(readFileSync(backup)) });
    writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + "\n", "utf8");

    const encoding = ENCODING[loc.kind];
    writeFileAtomic(loc.file, Buffer.from(next, encoding));
    const back = readFileSync(loc.file, encoding);
    if (back !== next) throw new Error(`releitura de ${loc.file} nao bateu com o esperado; restaure com --restore ${backupDir}`);
    if (loc.kind === "json") JSON.parse(back);
    written.push(loc.file);
  }

  const pointer = { sha: plan.build.sha, version: plan.build.version, dir: plan.build.dir, pinnedAt: now().toISOString() };
  mkdirSync(path.dirname(pointerFile), { recursive: true });
  writeFileAtomic(pointerFile, JSON.stringify(pointer, null, 2) + "\n");
  JSON.parse(readFileSync(pointerFile, "utf8"));
  return { plan, written, backupDir, pointer: pointerFile };
}

/** Puts every file back, byte for byte, from a backup made by applyPin, and restores the previous pointer. */
export function restorePin(home, backupDir) {
  const manifest = JSON.parse(readFileSync(path.join(backupDir, "manifest.json"), "utf8"));
  const restored = [];
  for (const entry of manifest.files) {
    const bytes = readFileSync(entry.backup);
    writeFileAtomic(entry.file, bytes);
    if (!readFileSync(entry.file).equals(bytes)) throw new Error(`restauracao de ${entry.file} nao bateu com o backup`);
    if (entry.kind === "json") JSON.parse(readFileSync(entry.file, "utf8"));
    restored.push(entry.file);
  }
  const pointerFile = path.join(home, POINTER_REL);
  const pointerBytes = manifest.pointerBefore ?? JSON.stringify({ sha: null, restoredAt: new Date().toISOString() }, null, 2) + "\n";
  writeFileAtomic(pointerFile, pointerBytes);
  JSON.parse(readFileSync(pointerFile, "utf8"));
  return { restored, pointer: pointerFile };
}

/**
 * Status: the build behind each pinned location against origin/main. Exit 1 when the builds differ,
 * when a build is more than STALE_DAYS behind main, when a date cannot be read, when a location points
 * to a working checkout instead of a build, or when a file cannot be read (fail closed).
 * isWorkingCheckout is injected.
 */
export function statusPin(home, { mainInfo, buildCommitTime, isWorkingCheckout }) {
  const rows = [];
  const problems = [];
  for (const loc of readLocations(home)) {
    if (!loc.present) continue;
    if (loc.readError) {
      problems.push(`${loc.id}: ${loc.readError}`);
      continue;
    }
    if (loc.readOnly) {
      const report = codexHooksReport(loc, home);
      if (report.inUse) rows.push({ id: loc.id, file: loc.file, dir: report.inUse.dir, sha: report.inUse.sha, note: report.state });
      else if (report.state !== "sem referencia") problems.push(`${loc.id}: ${report.state}`);
      continue;
    }
    const dirs = [...new Set(loc.refs.map((ref) => ref.replace(/[\\/]dist[\\/]index\.js$/, "")))];
    for (const dir of dirs) rows.push({ id: loc.id, file: loc.file, dir, sha: buildSha(dir) });
  }
  const main = mainInfo();
  if (rows.length === 0) problems.push("nenhuma referencia ao bridge nos arquivos fixados");
  const versions = new Map(rows.map((r) => [versionKey(r.dir), r.dir]));
  if (versions.size > 1) problems.push(`versoes diferentes: ${[...versions.values()].join(", ")}`);
  for (const row of rows) {
    if (isWorkingCheckout(row.dir)) {
      row.status = `aponta para uma cópia de trabalho, não para um build: ${row.dir}`;
      problems.push(`${row.id}: aponta para uma cópia de trabalho, não para um build: ${row.dir}`);
      continue;
    }
    const ts = buildCommitTime(row.sha);
    if (ts === null) {
      row.status = `${row.sha} data do build desconhecida: ${row.dir}`;
      problems.push(`${row.id}: data do build desconhecida: ${row.dir}`);
      continue;
    }
    const days = (main.ts - ts) / 86400;
    row.status = `${row.sha} ${days > STALE_DAYS ? `${Math.floor(days)} dias atras do main` : "em dia"}`;
    if (row.note) row.status = `${row.note}; ${row.status}`;
    if (days > STALE_DAYS) problems.push(`${row.id}: ${Math.floor(days)} dias atras do main (limite ${STALE_DAYS})`);
  }
  return { rows, main, problems, exit: problems.length ? 1 : 0, notPinned: NOT_PINNED };
}

export function formatStatus(result) {
  const lines = [`origin/main ${result.main.sha} versao ${result.main.version} (${new Date(result.main.ts * 1000).toISOString().slice(0, 10)})`];
  for (const row of result.rows) lines.push(`- ${row.id} (${row.file}): ${row.status}`);
  lines.push("nao fixado:");
  for (const item of result.notPinned) lines.push(`  - ${item.what}: ${item.path}`);
  if (result.problems.length) lines.push(`PROBLEMAS (exit 1):\n  ${result.problems.join("\n  ")}`);
  else lines.push("ok (exit 0)");
  return lines.join("\n");
}

/**
 * True when a .git entry sits at or above dir, going up to (not past) the zenkit-bridge-builds folder.
 * Builds live under that folder, so a checkout is only found above the bridge, never above the builds.
 */
function hasGitAbove(dir) {
  let current = path.resolve(dir);
  for (;;) {
    if (existsSync(path.join(current, ".git"))) return true;
    const parent = path.dirname(current);
    if (parent === current || path.basename(parent) === "zenkit-bridge-builds") return false;
    current = parent;
  }
}

/** Real git lookups for status. Returns null for a commit that is not in the repository. */
export function gitInfo(repo) {
  const git = (args) => spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  return {
    isWorkingCheckout: (dir) => hasGitAbove(dir),
    mainInfo() {
      const sha = git(["rev-parse", "--short", "origin/main"]).stdout.trim();
      const ts = Number(git(["log", "-1", "--format=%ct", "origin/main"]).stdout.trim());
      const version = JSON.parse(git(["show", "origin/main:packages/zenkit-bridge/package.json"]).stdout || "{}").version ?? "?";
      return { sha, ts, version };
    },
    buildCommitTime(sha) {
      const out = git(["log", "-1", "--format=%ct", sha]);
      const ts = Number(out.stdout.trim());
      return out.status === 0 && Number.isFinite(ts) && ts > 0 ? ts : null;
    },
  };
}

function parseArgs(argv) {
  const opts = { cmd: "plan", target: null, apply: false, restore: null, home: os.homedir(), repo: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..") };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "status") opts.cmd = "status";
    else if (a === "--apply") opts.apply = true;
    else if (a === "--target") opts.target = argv[++i];
    else if (a === "--restore") opts.restore = argv[++i];
    else if (a === "--home") opts.home = argv[++i];
    else if (a === "--repo") opts.repo = argv[++i];
    else throw new Error(`argumento desconhecido: ${a}`);
  }
  return opts;
}

export async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.restore) {
    const r = restorePin(opts.home, opts.restore);
    console.log(`restaurado: ${r.restored.join(", ")}\nponteiro: ${r.pointer}\nSessoes abertas mantem o processo antigo ate reiniciar.`);
    return 0;
  }
  if (opts.cmd === "status") {
    const git = gitInfo(opts.repo);
    const result = statusPin(opts.home, git);
    console.log(formatStatus(result));
    return result.exit;
  }
  if (!opts.target) {
    console.error("uso: bridge-pin [status] | --target <build-dir> [--apply] | --restore <backup-dir>");
    return 2;
  }
  if (!opts.apply) {
    const plan = planPin(opts.home, opts.target);
    console.log(formatPlan(plan));
    return plan.locations.some((loc) => loc.state === "recusado") ? 1 : 0;
  }
  const build = checkTarget(opts.target);
  if (!build.ok) throw new Error(build.reason);
  const result = await applyPin(opts.home, opts.target, { validate: () => validateBuild(build.index) });
  console.log(formatPlan(result.plan, { applied: true }));
  console.log(`escritos: ${result.written.join(", ") || "nenhum"}\nbackup: ${result.backupDir}\nrestauracao: node scripts/bridge-pin.mjs --restore "${result.backupDir}"`);
  const service = result.plan.locations.find((loc) => loc.id === "service-daemon");
  if (service && result.written.includes(service.file)) console.log(serviceRestartNote());
  return 0;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(`bridge-pin: ${error.message}`);
      process.exit(1);
    },
  );
}
