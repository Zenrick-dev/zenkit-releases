/**
 * Pure MCP reap planner (dry-run safe). No process termination.
 */

const SPAWN_GRACE_DEFAULT_MS = 5 * 60 * 1000;
const GRACE_DEFAULT_MS = 10 * 60 * 1000;
const ORPHAN_MIN_MS = 60 * 1000;

const SCRIPT_RUNNERS = /^(node|bun|deno|python[\d.]*|pythonw|py|pyw|npx|bunx|uv|uvx)$/;
const PACKAGE_RUNNERS = /^(npx|npx-cli\.js|bunx)$/;
const NODE_VALUE_FLAGS = /^(-r|--require|--import|--loader|--experimental-loader|-C|--conditions|--env-file)$/;
const INLINE_CODE_FLAGS = /^(-e|-p|-c|--eval|--print)$/;
/** The bridge entry itself: the zenkit-bridge command or its built dist/index.js, never another file of the package. */
const BRIDGE_ENTRY = /(^|[\\/])zenkit-bridge(\.(cmd|exe|js|mjs))?([\\/]dist)?([\\/]index\.m?js)?$/i;

function baseName(file) {
  return String(file ?? '').split(/[\\/]/).pop().toLowerCase().replace(/\.(exe|cmd|bat)$/, '');
}

function tokenize(commandLine) {
  const tokens = commandLine.match(/(?:"(?:\\"|[^"])*"|[^\s"])+/g) ?? [];
  return tokens.map((t) => t.replace(/(?<!\\)"/g, ''));
}

/** Script (or package) a runtime was asked to run, plus the arguments after it. */
function scriptTarget(args, packageRunner) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    // For npx and "npm exec", -p names a package to install, not code to print.
    if (packageRunner && /^(-p|--package)$/.test(a)) i++;
    else if (INLINE_CODE_FLAGS.test(a) || (packageRunner && a === '--call')) return null;
    else if (NODE_VALUE_FLAGS.test(a)) i++;
    else if (a.startsWith('-') || a === 'run') continue;
    else if (PACKAGE_RUNNERS.test(baseName(a))) packageRunner = true;
    else if (/^npm(-cli\.js)?$/.test(baseName(a)) && /^(exec|x)$/.test(args[i + 1] ?? '')) {
      packageRunner = true;
      i++;
    } else return { script: a, rest: args.slice(i + 1) };
  }
  return null;
}

/**
 * Matches the executable and the script path only, never the free text of the
 * arguments: an agent whose prompt quotes a server name is not a server.
 *
 * @param {string | null | undefined} commandLine
 * @param {string} [name] process image name; defaults to the first argument
 * @returns {'nexus-mcp-proxy'|'zenkit-bridge'|'obsidian'|'other-mcp'|null}
 */
export function classifyMcpServer(commandLine, name) {
  const cmd = String(commandLine ?? '');
  const [first, ...args] = tokenize(cmd);
  if (!first) return null;
  const exe = baseName(name || first);

  if (exe === 'cmd') {
    const inner = /\s\/c\s+(.*)$/is.exec(cmd)?.[1].trim();
    return inner ? classifyMcpServer(inner.replace(/^"(.*)"$/s, '$1')) : null;
  }

  const target = SCRIPT_RUNNERS.test(exe)
    ? scriptTarget(args, PACKAGE_RUNNERS.test(exe))
    : { script: exe, rest: args };
  if (!target) return null;
  const { script, rest } = target;
  if (/nexus-mcp-proxy/i.test(script)) return 'nexus-mcp-proxy';
  if (/zenkit-bridge/i.test(script)) {
    // Only the bridge entry started as MCP is a server; its other scripts (the Probe's cleanup, board commands) are not.
    return BRIDGE_ENTRY.test(script) && rest.includes('--mcp') ? 'zenkit-bridge' : null;
  }
  if (/obsidian-mcp-server/i.test(script)) return 'obsidian';
  if (/desktop-commander|mcp-server|obsidian-mcp/i.test(script)) return 'other-mcp';
  if (/^mcp_server\w*$/i.test(script)) return 'other-mcp'; // a Python module name, not a file path
  return null;
}

/**
 * Terminates planned pids only while each is still the process that was planned.
 *
 * @param {Array<{pid:number}>} actions
 * @param {Array<{pid:number,createdAtMs:number,commandLine:string}>} planned
 * @param {{lookup:(pid:number)=>object|undefined,kill:(pid:number)=>object}} io
 */
export function applyReap(actions, planned, { lookup, kill }) {
  const byPid = new Map(planned.map((p) => [p.pid, p]));
  return actions.map(({ pid }) => {
    const before = byPid.get(pid);
    const now = lookup(pid);
    const same = before && now
      && now.createdAtMs === before.createdAtMs
      && now.commandLine === before.commandLine;
    if (!same) return { pid, ok: false, skipped: true, error: 'process changed or exited since planning' };
    return kill(pid);
  });
}

/**
 * @param {Array<{pid:number,ppid:number,name:string,commandLine:string,createdAtMs:number,privateBytes:number}>} processes
 * @param {{now:number,keep?:number,graceMinutes?:number,spawnGraceMinutes?:number,protectPids?:number[],reaperPid?:number}} options
 */
export function planReap(processes, options = {}) {
  const now = options.now ?? Date.now();
  const keep = options.keep ?? 1;
  const graceMs = (options.graceMinutes ?? 10) * 60 * 1000;
  const spawnGraceMs = (options.spawnGraceMinutes ?? 5) * 60 * 1000;
  const protect = new Set((options.protectPids ?? []).map((p) => Number(p)));
  const reaperPid = options.reaperPid ?? 0;

  const byPid = new Map(processes.map((p) => [p.pid, p]));
  const actions = [];
  const kept = [];
  const orphans = [];

  const candidates = processes.filter((p) => {
    if (p.pid === reaperPid) return false;
    if (protect.has(p.pid)) return false;
    return classifyMcpServer(p.commandLine, p.name) != null;
  });

  const byServer = {};
  for (const c of candidates) {
    const server = classifyMcpServer(c.commandLine, c.name);
    byServer[server] = (byServer[server] ?? 0) + 1;
  }

  const seenDupKeys = new Set();

  for (const proc of candidates) {
    const ageMs = now - proc.createdAtMs;
    const server = classifyMcpServer(proc.commandLine, proc.name);
    const parentAlive = byPid.has(proc.ppid);

    if (!parentAlive && ageMs >= ORPHAN_MIN_MS && ageMs >= spawnGraceMs) {
      orphans.push(proc);
      actions.push({
        pid: proc.pid,
        server,
        reason: 'orphan-parent-gone',
        ageMinutes: Math.round(ageMs / 60000),
      });
      continue;
    }

    if (!parentAlive) continue;

    const groupKey = `${server}\0${proc.ppid}`;
    if (seenDupKeys.has(groupKey)) continue;
    seenDupKeys.add(groupKey);

    const siblings = candidates
      .filter((p) => classifyMcpServer(p.commandLine, p.name) === server && p.ppid === proc.ppid)
      .sort((a, b) => b.createdAtMs - a.createdAtMs || a.pid - b.pid);

    const toKeep = siblings.slice(0, keep);
    for (const k of toKeep) {
      kept.push({ pid: k.pid, server, reason: 'newest-wave' });
    }

    const newest = toKeep[0];
    if (!newest) continue;
    const newestAge = now - newest.createdAtMs;

    for (const older of siblings.slice(keep)) {
      const olderAge = now - older.createdAtMs;
      const gap = newest.createdAtMs - older.createdAtMs;
      if (olderAge <= graceMs) continue;
      if (gap <= graceMs) continue;
      if (now - older.createdAtMs < spawnGraceMs) continue;
      actions.push({
        pid: older.pid,
        server,
        reason: 'duplicate-wave',
        ageMinutes: Math.round(olderAge / 60000),
      });
    }
  }

  actions.sort((a, b) => {
    const ageDiff = b.ageMinutes - a.ageMinutes;
    if (ageDiff !== 0) return ageDiff;
    return a.pid - b.pid;
  });

  const stats = {
    candidates: candidates.length,
    orphans: orphans.length,
    duplicates: actions.filter((a) => a.reason === 'duplicate-wave').length,
    keepable: kept.length,
    byServer,
  };

  return { actions, kept, orphans, stats };
}