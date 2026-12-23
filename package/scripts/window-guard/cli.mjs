// `zenkit window-guard` (DEM-ZNK-FEA-532): maps argv to a PowerShell script and runs it.
// Never uses a shell: powershell.exe is spawned with an args array.
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const WINDOW_GUARD_USAGE = `zenkit window-guard — vigia de janelas travadas (Windows)

Uso:
  zenkit window-guard status [--json]   estado da tarefa, do bloqueio do nvm e das janelas
  zenkit window-guard fix               destrava as janelas travadas agora
  zenkit window-guard install           instala a tarefa ZenKit-WindowGuard e o bloqueio do nvm
  zenkit window-guard uninstall         remove a tarefa e o bloqueio do nvm (mantém os logs)
`;

const SUBCOMMANDS = {
  status: "status.ps1",
  fix: "fix.ps1",
  install: "install-task.ps1",
  uninstall: "uninstall-task.ps1",
};

/**
 * Pure: maps argv (after "window-guard") to what to run.
 * Returns { ok: true, script, args } or { ok: false, message }.
 */
export function planWindowGuardCommand(argv) {
  const [sub, ...rest] = argv;
  if (!sub || !Object.hasOwn(SUBCOMMANDS, sub)) {
    return { ok: false, message: sub ? `subcomando desconhecido: ${sub}` : "falta o subcomando" };
  }
  const script = path.join(HERE, SUBCOMMANDS[sub]);
  if (sub === "status") {
    if (rest.length === 0) return { ok: true, script, args: [] };
    if (rest.length === 1 && rest[0] === "--json") return { ok: true, script, args: ["-Json"] };
    return { ok: false, message: `argumento inesperado para status: ${rest.join(" ")}` };
  }
  if (rest.length > 0) {
    return { ok: false, message: `argumento inesperado para ${sub}: ${rest.join(" ")}` };
  }
  return { ok: true, script, args: [] };
}

/**
 * Runs the mapped script with inherited stdio and resolves to its exit code.
 * On a non-Windows platform, prints a message and resolves to 1.
 */
export async function runWindowGuard(
  argv,
  { platform = process.platform, out = process.stdout, err = process.stderr, spawnFn = spawn } = {},
) {
  const plan = planWindowGuardCommand(argv);
  if (!plan.ok) {
    err.write(`${plan.message}\n`);
    out.write(WINDOW_GUARD_USAGE);
    return 1;
  }
  if (platform !== "win32") {
    err.write("zenkit window-guard só funciona no Windows (este sistema não tem janelas travadas do Win32).\n");
    return 1;
  }
  const child = spawnFn(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", plan.script, ...plan.args],
    { stdio: "inherit", windowsHide: true },
  );
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => resolve(code ?? 1));
  });
}
