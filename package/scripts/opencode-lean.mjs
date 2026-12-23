#!/usr/bin/env node
/**
 * opencode-lean.mjs — opt-in lean headless profile for OpenCode (DEM-ZEN-DEB-124).
 *
 * WHAT IT DOES
 *   Launches the real `opencode` binary with a single-invocation overlay:
 *     - keeps only the essential MCP servers (nexuscore, zenkit-bridge);
 *     - disables every other MCP declared in the user's global config;
 *     - loads no external plugins (no usage-report / plugin-bridge TUI noise);
 *     - points skill discovery at the duplicate-free view built by
 *       `opencode-skills-dedup.mjs`, or falls back to skipping the Claude
 *       skills root when that view has not been materialized.
 *   The user's default config and skill directories are never modified. All
 *   overrides live in OPENCODE_CONFIG_CONTENT + env vars for this process only.
 *
 * USAGE
 *   node scripts/opencode-lean.mjs run "Reply with exactly OK"
 *   node scripts/opencode-lean.mjs run --model opencode-go/deepseek-v4.1-flash "..."
 *   node scripts/opencode-lean.mjs --doctor        # show what the profile resolves to
 *   node scripts/opencode-lean.mjs --print-config  # print the injected config JSON
 *
 * REVERT
 *   Nothing to revert: the profile only exists while this process runs.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_OUT, hasDedupView } from "./opencode-skills-dedup.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const FRAGMENT_PATH = path.join(HERE, "opencode-lean.config.json");

/** Removes // and block comments plus trailing commas so JSONC parses as JSON. */
export function parseJsonc(text) {
  let out = "";
  let inString = false;
  let quote = "";
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) inString = false;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = true;
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i++;
      continue;
    }
    out += ch;
  }
  // Strip trailing commas before } or ].
  return out.replace(/,\s*([}\]])/g, "$1");
}

export function readLeanFragment(file = FRAGMENT_PATH) {
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  return {
    essentialMcps: raw.essentialMcps ?? ["nexuscore", "zenkit-bridge"],
    pure: raw.pure !== false,
    disableExternalSkills: raw.disableExternalSkills !== false,
    dedupedSkillsDir: raw.dedupedSkillsDir || DEFAULT_OUT,
  };
}

export function configDir(env = process.env) {
  if (env.OPENCODE_CONFIG_DIR) return env.OPENCODE_CONFIG_DIR;
  if (env.XDG_CONFIG_HOME) return path.join(env.XDG_CONFIG_HOME, "opencode");
  return path.join(os.homedir(), ".config", "opencode");
}

export function globalConfigPath(env = process.env) {
  if (env.OPENCODE_CONFIG_GLOBAL) return env.OPENCODE_CONFIG_GLOBAL;
  const dir = configDir(env);
  for (const name of ["opencode.jsonc", "opencode.json"]) {
    const p = path.join(dir, name);
    if (fs.existsSync(p)) return p;
  }
  return path.join(dir, "opencode.jsonc");
}

export function readGlobalConfig(env = process.env) {
  const p = globalConfigPath(env);
  if (!fs.existsSync(p)) return { path: p, data: {} };
  return { path: p, data: JSON.parse(parseJsonc(fs.readFileSync(p, "utf8"))) };
}

/**
 * Builds the OPENCODE_CONFIG_CONTENT overlay. Only MCP/plugin/skills are
 * touched; model, providers and permissions stay whatever the user configured.
 */
export function buildLeanContent(userConfig, { essentialMcps, dedupedSkillsDir, hasSkillsView }) {
  const mcp = {};
  const present = Object.keys(userConfig?.mcp || {});
  for (const key of present) mcp[key] = { enabled: essentialMcps.includes(key) };
  const content = {
    $schema: "https://opencode.ai/config.json",
    plugin: [],
    mcp,
  };
  if (hasSkillsView) content.skills = { paths: [dedupedSkillsDir] };
  return content;
}

/**
 * Builds the child environment for one lean invocation.
 * Returns { env, flags } so callers can report exactly what was applied.
 */
export function buildLeanEnv(baseEnv = process.env, opts = {}) {
  const fragment = opts.fragment || readLeanFragment();
  const { path: configPath, data } = opts.userConfig
    ? { path: opts.userConfig.path, data: opts.userConfig.data }
    : readGlobalConfig(baseEnv);
  const skillsDir = fragment.dedupedSkillsDir;
  const hasSkillsView = hasDedupView(skillsDir);
  const content = buildLeanContent(data, {
    essentialMcps: fragment.essentialMcps,
    dedupedSkillsDir: skillsDir,
    hasSkillsView,
  });

  const env = { ...baseEnv };
  env.OPENCODE_CONFIG_CONTENT = JSON.stringify(content);
  if (fragment.pure) env.OPENCODE_PURE = "1";
  if (hasSkillsView) {
    // The dedup view is the only skill root; skip auto-loaded external roots.
    env.OPENCODE_DISABLE_EXTERNAL_SKILLS = "1";
    delete env.OPENCODE_DISABLE_CLAUDE_CODE_SKILLS;
  } else {
    // Partial dedup: drops the ~/.claude mirror but keeps ~/.agents.
    env.OPENCODE_DISABLE_CLAUDE_CODE_SKILLS = "1";
    delete env.OPENCODE_DISABLE_EXTERNAL_SKILLS;
  }

  return {
    env,
    flags: {
      configPath,
      essentialMcps: fragment.essentialMcps,
      presentMcps: Object.keys(data?.mcp || {}),
      disabledMcps: Object.keys(data?.mcp || {}).filter((k) => !fragment.essentialMcps.includes(k)),
      pure: fragment.pure,
      skillsDir: hasSkillsView ? skillsDir : null,
      disabledExternalSkills: hasSkillsView && fragment.disableExternalSkills,
      disabledClaudeSkills: !hasSkillsView,
    },
  };
}

export function resolveOpencodeBin(env = process.env) {
  return env.OPENCODE_BIN || env.OPENCODE_BINARY || "opencode";
}

function printDoctor(flags) {
  const lines = [
    `config: ${flags.configPath}`,
    `essential MCPs: ${flags.essentialMcps.join(", ")}`,
    `MCPs seen: ${flags.presentMcps.length}; disabled: ${flags.disabledMcps.join(", ") || "(none)"}`,
    `plugins: ${flags.pure ? "disabled (OPENCODE_PURE=1)" : "left as configured"}`,
    `skills: ${flags.skillsDir ? `dedup view ${flags.skillsDir}` : "no dedup view; OPENCODE_DISABLE_CLAUDE_CODE_SKILLS=1"}`,
  ];
  console.log(lines.join("\n"));
}

function main(argv) {
  const args = argv.slice(2);
  if (args[0] === "--doctor") {
    const { flags } = buildLeanEnv();
    printDoctor(flags);
    return 0;
  }
  if (args[0] === "--print-config") {
    const { env } = buildLeanEnv();
    console.log(env.OPENCODE_CONFIG_CONTENT);
    return 0;
  }
  if (args.length === 0) {
    console.error("usage: node scripts/opencode-lean.mjs <opencode args...>");
    console.error('example: node scripts/opencode-lean.mjs run "Reply with exactly OK"');
    return 2;
  }

  const { env, flags } = buildLeanEnv();
  const bin = resolveOpencodeBin();
  const result = spawnSync(bin, args, {
    cwd: process.cwd(),
    env,
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.error) {
    console.error(`opencode-lean: failed to start ${bin}: ${result.error.message}`);
    return 1;
  }
  if (result.status !== 0) {
    console.error(`opencode-lean: opencode exited ${result.status} (${JSON.stringify(flags)})`);
  }
  return result.status ?? 1;
}

if (fileURLToPath(import.meta.url) === path.resolve(process.argv[1] || "")) {
  process.exit(main(process.argv));
}
