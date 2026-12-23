#!/usr/bin/env node
/**
 * opencode-lean-bench.mjs — repeatable before/after measurement for the lean
 * headless profile (DEM-ZEN-DEB-124).
 *
 * It runs the same method for both profiles:
 *   1. `opencode debug startup` N times (default 3) and reports the median;
 *   2. one real `opencode run "<fixed prompt>" --print-logs --log-level WARN`;
 *   3. optional `opencode debug skill` count + `opencode debug config` MCP list.
 *
 * USAGE
 *   node scripts/opencode-lean-bench.mjs --profile full
 *   node scripts/opencode-lean-bench.mjs --profile lean
 *   node scripts/opencode-lean-bench.mjs --profile lean --runs 5 --json
 *
 * The lean profile is applied exactly as `opencode-lean.mjs` would, without
 * modifying any user file.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildLeanEnv, resolveOpencodeBin } from "./opencode-lean.mjs";

function parseArgs(argv) {
  const args = { profile: "lean", runs: 3, prompt: "Reply with exactly OK", smoke: true, skills: true, json: false, log: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--profile") args.profile = argv[++i];
    else if (a === "--runs") args.runs = Number(argv[++i]);
    else if (a === "--prompt") args.prompt = argv[++i];
    else if (a === "--no-smoke") args.smoke = false;
    else if (a === "--no-skills") args.skills = false;
    else if (a === "--json") args.json = true;
    else if (a === "--log") args.log = argv[++i];
    else throw new Error(`unknown argument: ${a}`);
  }
  if (!["full", "lean", "bare"].includes(args.profile)) throw new Error("--profile must be full, lean or bare");
  return args;
}

function runOnce(bin, args, env, { timeout = 300000 } = {}) {
  const started = Date.now();
  const r = spawnSync(bin, args, {
    env,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout,
    windowsHide: true,
  });
  return {
    status: r.status,
    elapsedMs: Date.now() - started,
    stdout: r.stdout || "",
    stderr: r.stderr || "",
    error: r.error?.message || null,
  };
}

function median(values) {
  const s = [...values].sort((a, b) => a - b);
  if (s.length === 0) return null;
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
}

function countMatches(text, re) {
  return (text.match(re) || []).length;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const bin = resolveOpencodeBin();
  const baseEnv = { ...process.env };
  let env = baseEnv;
  let flags = null;
  if (args.profile === "lean") {
    const built = buildLeanEnv(baseEnv);
    env = built.env;
    flags = built.flags;
  } else if (args.profile === "bare") {
    // Floor measurement: no user config, no plugins, no external skills.
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-bare-cfg-"));
    env = { ...baseEnv, OPENCODE_CONFIG_DIR: empty, OPENCODE_PURE: "1", OPENCODE_DISABLE_EXTERNAL_SKILLS: "1" };
    delete env.OPENCODE_CONFIG_CONTENT;
    args.smoke = false;
    args.skills = false;
  }

  const startups = [];
  for (let i = 0; i < args.runs; i++) {
    const r = runOnce(bin, ["debug", "startup"], env, { timeout: 120000 });
    const value = Number.parseFloat((r.stdout || "").trim());
    startups.push(Number.isFinite(value) ? value : null);
    if (!Number.isFinite(value)) {
      throw new Error(`startup run ${i + 1} returned no number (exit ${r.status}): ${r.stderr.slice(0, 300)}`);
    }
  }

  const summary = {
    profile: args.profile,
    binary: bin,
    runs: args.runs,
    startupMs: startups,
    startupMedianMs: median(startups),
    flags,
  };

  if (args.skills) {
    const r = runOnce(bin, ["debug", "skill"], env, { timeout: 120000 });
    if (r.status === 0) {
      const skills = JSON.parse(r.stdout.replace(/^\uFEFF/, ""));
      const names = new Map();
      for (const s of skills) names.set(s.name, (names.get(s.name) || 0) + 1);
      summary.skills = {
        total: skills.length,
        unique: names.size,
        duplicateNames: [...names.values()].filter((n) => n > 1).length,
      };
    } else {
      summary.skills = { error: `debug skill exit ${r.status}` };
    }

    const c = runOnce(bin, ["debug", "config"], env, { timeout: 120000 });
    if (c.status === 0) {
      try {
        const config = JSON.parse(c.stdout.replace(/^\uFEFF/, ""));
        summary.enabledMcps = Object.entries(config.mcp || {})
          .filter(([, v]) => v && v.enabled !== false)
          .map(([k]) => k)
          .sort();
      } catch {
        summary.enabledMcps = { error: "debug config was not JSON" };
      }
    } else {
      summary.enabledMcps = { error: `debug config exit ${c.status}` };
    }
  }

  if (args.smoke) {
    const logPath = args.log || path.join(os.tmpdir(), `opencode-lean-smoke-${args.profile}.log`);
    const r = runOnce(bin, ["run", args.prompt, "--print-logs", "--log-level", "INFO"], env);
    const combined = `--- STDOUT ---\n${r.stdout}\n--- STDERR ---\n${r.stderr}\n--- EXIT ${r.status} ---\n`;
    fs.writeFileSync(logPath, combined, "utf8");
    const mcpConnected = [...combined.matchAll(/message="mcp connected"\s+server=([\w-]+)/g)].map((m) => m[1]);
    const mcpUnavailable = [...combined.matchAll(/message="server unavailable"\s+key=([\w-]+)/g)].map((m) => m[1]);
    summary.smoke = {
      prompt: args.prompt,
      log: logPath,
      exit: r.status,
      elapsedMs: r.elapsedMs,
      answeredOk: /(^|\n)OK\s*(\n|$)/.test(r.stdout),
      duplicateSkillWarnings: countMatches(combined, /duplicate skill name/g),
      pluginLoadFailures: countMatches(combined, /failed to load plugin/g),
      usageReportErrors: countMatches(combined, /\[usage-report\]/g),
      mcpConnected: [...new Set(mcpConnected)],
      mcpUnavailable: [...new Set(mcpUnavailable)],
    };
  }

  if (args.json) console.log(JSON.stringify(summary, null, 2));
  else {
    console.log(`profile: ${summary.profile}`);
    console.log(`startup: ${summary.startupMs.map((v) => v.toFixed(1)).join(", ")} -> median ${summary.startupMedianMs?.toFixed(1)} ms`);
    if (summary.skills) console.log(`skills: ${summary.skills.total} total, ${summary.skills.unique} unique, ${summary.skills.duplicateNames} duplicate names`);
    if (summary.enabledMcps) console.log(`enabled MCPs: ${Array.isArray(summary.enabledMcps) ? summary.enabledMcps.join(", ") : summary.enabledMcps.error}`);
    if (summary.smoke) {
      const s = summary.smoke;
      console.log(`smoke: exit ${s.exit}, OK=${s.answeredOk}, ${s.elapsedMs} ms, dupWarnings=${s.duplicateSkillWarnings}, pluginFailures=${s.pluginLoadFailures}, usageReportErrors=${s.usageReportErrors}`);
      console.log(`mcp connected: ${s.mcpConnected.join(", ") || "(none reported)"}`);
      if (s.mcpUnavailable.length) console.log(`mcp unavailable: ${s.mcpUnavailable.join(", ")}`);
      console.log(`log: ${s.log}`);
    }
    if (flags) console.log(`disabled MCPs: ${flags.disabledMcps.join(", ") || "(none)"}`);
  }
  const failed = summary.smoke && (summary.smoke.exit !== 0 || !summary.smoke.answeredOk);
  process.exit(failed ? 1 : 0);
}

try {
  main();
} catch (err) {
  console.error(`opencode-lean-bench: ${err.message}`);
  process.exit(1);
}
