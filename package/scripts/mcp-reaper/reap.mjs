#!/usr/bin/env node
/**
 * MCP reaper — dry-run by default. --apply kills planned PIDs on Windows.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { applyReap, classifyMcpServer, planReap } from './plan.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function usage(line) {
  process.stderr.write(`${line}\n`);
  process.exit(2);
}

function parseArgs(argv) {
  const opts = {
    apply: false,
    keep: 1,
    graceMinutes: 10,
    spawnGraceMinutes: 5,
    json: false,
    input: null,
    quiet: false,
    protect: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') opts.apply = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--quiet') opts.quiet = true;
    else if (a === '--keep') {
      const v = argv[++i];
      if (v === undefined) usage('missing value for --keep');
      opts.keep = Number(v);
    } else if (a === '--grace-minutes') {
      const v = argv[++i];
      if (v === undefined) usage('missing value for --grace-minutes');
      opts.graceMinutes = Number(v);
    } else if (a === '--input') {
      const v = argv[++i];
      if (v === undefined) usage('missing value for --input');
      opts.input = v;
    } else if (a === '--protect') {
      const v = argv[++i];
      if (v === undefined) usage('missing value for --protect');
      opts.protect = v.split(',').map((x) => Number(x.trim())).filter(Boolean);
    }
  }
  return opts;
}

function truncateCmd(line, max = 200) {
  const s = String(line ?? '');
  if (s.length <= max) return s;
  return `${s.slice(0, max)}...`;
}

function fetchProcessesWin(pid) {
  const filter = pid === undefined ? '' : ` -Filter "ProcessId = ${Number(pid)}"`;
  const ps = `
$now = Get-Date
$byPid = @{}
Get-Process | ForEach-Object { $byPid[[int]$_.Id] = $_ }
Get-CimInstance Win32_Process${filter} | ForEach-Object {
  $gp = $byPid[[int]$_.ProcessId]
  $priv = if ($gp) { [int64]$gp.PrivateMemorySize64 } else { 0 }
  [pscustomobject]@{
    pid = [int]$_.ProcessId
    ppid = [int]$_.ParentProcessId
    name = [string]$_.Name
    commandLine = [string]$_.CommandLine
    createdAtMs = [DateTimeOffset]::new($_.CreationDate).ToUnixTimeMilliseconds()
    privateBytes = $priv
  }
} | ConvertTo-Json -Compress -Depth 3
`;
  const r = spawnSync(
    'powershell',
    ['-NoProfile', '-NonInteractive', '-Command', ps],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  if (r.status !== 0) throw new Error(r.stderr || 'PowerShell process list failed');
  const text = (r.stdout ?? '').trim();
  if (!text) return [];
  const parsed = JSON.parse(text);
  return Array.isArray(parsed) ? parsed : [parsed];
}

function loadInput(file) {
  const raw = fs.readFileSync(file, 'utf8');
  const data = JSON.parse(raw);
  return Array.isArray(data) ? data : data.processes ?? [];
}

function countOpencodeWindows(processes) {
  const names = /^(OpenCode|opencode|opencode-cli)\.exe$/i;
  const byPid = new Map(processes.map((p) => [p.pid, p]));
  let count = 0;
  for (const p of processes) {
    if (!names.test(p.name)) continue;
    const parent = byPid.get(p.ppid);
    const parentIsAgent = parent && /^(claude|opencode)\.exe$/i.test(parent.name);
    if (parentIsAgent) continue;
    if (/\sserve(\s|$)|--type=/.test(p.commandLine ?? '')) count++;
    else if (!parent || !names.test(parent.name)) count++;
  }
  return count;
}

function appendAudit(entry) {
  const dir = path.join(process.env.LOCALAPPDATA ?? os.homedir(), 'zenkit', 'mcp-reaper');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `reap-${new Date().toISOString().slice(0, 10)}.jsonl`);
  fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, 'utf8');
  return file;
}

function killPid(pid) {
  if (pid <= 4) return { pid, ok: false, error: 'protected pid' };
  const r = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { encoding: 'utf8' });
  return { pid, ok: r.status === 0, detail: (r.stdout || r.stderr || '').trim() };
}

const opts = parseArgs(process.argv.slice(2));
const processes = opts.input ? loadInput(opts.input) : fetchProcessesWin();
const plan = planReap(processes, {
  now: Date.now(),
  keep: opts.keep,
  graceMinutes: opts.graceMinutes,
  spawnGraceMinutes: opts.spawnGraceMinutes,
  protectPids: opts.protect,
  reaperPid: process.pid,
});

const proxyCount = processes.filter((p) => classifyMcpServer(p.commandLine, p.name) === 'nexus-mcp-proxy').length;
const opencodeWindows = countOpencodeWindows(processes);
const criterionOk = proxyCount <= opencodeWindows;

const audit = {
  ts: new Date().toISOString(),
  dryRun: !opts.apply,
  stats: plan.stats,
  actions: plan.actions,
  criterion: {
    nexus_mcp_proxy: proxyCount,
    opencode_windows: opencodeWindows,
    ok: criterionOk,
  },
};

const auditPath = appendAudit(audit);

if (opts.json) {
  console.log(JSON.stringify({ plan, auditPath, criterion: audit.criterion }, null, 2));
} else if (!opts.quiet) {
  console.log('MCP reaper plan (dry-run=%s)', !opts.apply);
  console.log('stats:', JSON.stringify(plan.stats));
  if (plan.actions.length === 0) console.log('(no actions)');
  for (const a of plan.actions) {
    const p = processes.find((x) => x.pid === a.pid);
    console.log(
      `  pid=${a.pid} server=${a.server} reason=${a.reason} age_min=${a.ageMinutes} cmd=${truncateCmd(p?.commandLine)}`,
    );
  }
}

if (opts.apply && plan.actions.length > 0) {
  const results = applyReap(plan.actions, processes, {
    lookup: (pid) => fetchProcessesWin(pid)[0],
    kill: killPid,
  });
  if (!opts.quiet) for (const result of results) console.log('kill', result);
}

console.log(
  `criterion: nexus-mcp-proxy=${proxyCount} opencode_windows=${opencodeWindows} ok=${criterionOk}`,
);
process.exit(0);