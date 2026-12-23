import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { codexModelDoctorProblem } from "../packages/zenkit-bridge/assets/codex-hooks/zenkit-codex-model.mjs";

const assets = new URL("../packages/zenkit-bridge/assets/codex-hooks/", import.meta.url);
// The installer and the packaged doctor must validate the same files.
export const managedAssets = JSON.parse(await readFile(new URL("manifest.json",assets),"utf8"));
const STOP_HOOK_CMD_RE = /zenkit-stop\.mjs(?:["']|\s)+(?:(?:"[^"]*"|'[^']*')\s*)?$/u;
const hash = (contents) => createHash("sha256").update(contents.replace(/\r\n/gu, "\n")).digest("hex");

async function readOptional(file) {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function stopCommands(settings) {
  const entries = settings?.hooks?.Stop;
  return Array.isArray(entries) ? entries.flatMap((entry) =>
    Array.isArray(entry?.hooks) ? entry.hooks.map((hook) => hook?.command).filter((command) => typeof command === "string") : [],
  ) : [];
}

export async function installedHookProblems(home, codexHome = path.join(home, ".codex")) {
  const problems = [];
  const codexConfig = await readOptional(path.join(codexHome, "config.toml"));
  const modelProblem = codexConfig && codexModelDoctorProblem(codexConfig);
  if (modelProblem) problems.push(modelProblem);

  const codexHooks = await readOptional(path.join(codexHome, "hooks.json"));
  if (codexHooks !== null) {
    try {
      const settings = JSON.parse(codexHooks.replace(/^\uFEFF/u, ""));
      const managed = stopCommands(settings).filter((command) => command.includes("zenkit-stop.mjs"));
      const hasZenkit = managed.length > 0 || JSON.stringify(settings.hooks?.SessionStart ?? []).includes("zenkit-session-start.mjs");
      if (hasZenkit) {
        if (managed.length !== 1 || !STOP_HOOK_CMD_RE.test(managed[0])) {
          problems.push("Codex Stop aponta para instalação divergente; execute zenkit-bridge board install --client codex.");
        }
        for (const name of managedAssets) {
          const expected = hash(await readFile(new URL(name, assets), "utf8"));
          const installed = await readOptional(path.join(codexHome, "hooks", name));
          const actual = installed === null ? "ausente" : hash(installed);
          if (actual !== expected) {
            problems.push("Codex hook " + name + ": SHA-256 instalado " + actual + ", esperado " + expected + ". Reinstale os hooks.");
          }
        }
      }
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      problems.push("Codex hooks.json: JSON inválido.");
    }
  }

  const claudeSettings = await readOptional(path.join(home, ".claude", "settings.json"));
  if (claudeSettings !== null) {
    try {
      const commands = stopCommands(JSON.parse(claudeSettings.replace(/^\uFEFF/u, "")));
      if (commands.some((c) => c.endsWith(" board sinal --client claude")) &&
          commands.filter((c) => c.endsWith(" goal on-stop --runtime claude")).length !== 1) {
        problems.push("Claude Code Stop diverge: reinstale com zenkit-bridge board install --client claude.");
      }
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      problems.push("Claude Code settings.json: JSON inválido.");
    }
  }
  return problems;
}
