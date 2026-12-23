#!/usr/bin/env node
/**
 * Codex SessionStart — mint/persist session_client_id (ADR-0031 / ZENKIT §21b) and inject
 * the NexusCore protocol as session context, in EVERY cwd (DEM-ZEN-BUG-169).
 * Installed by `zenkit-bridge board install --client codex`.
 *
 * Codex appends this hook's stdout to the model context. stderr is operator-only.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { codexModelWarning } from "./zenkit-codex-model.mjs";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const raw = await new Promise((resolve) => {
  let text = "";
  process.stdin.on("data", (c) => (text += c));
  process.stdin.on("end", () => resolve(text));
  process.stdin.on("error", () => resolve(""));
});
let payload = {};
try {
  payload = JSON.parse(raw || "{}");
} catch {
  payload = {};
}

const sessionDir = path.join(os.homedir(), ".config", "nexus-conformance");
const sessionFile = path.join(sessionDir, "session_client_id");

// One NexusCore session per Codex session: Codex's own session_id is a UUID, so it is the id.
// The shared file (also written by Cursor) is only the fallback for payloads without one.
let id = typeof payload.session_id === "string" && UUID_RE.test(payload.session_id) ? payload.session_id.toLowerCase() : "";
if (!id) {
  fs.mkdirSync(sessionDir, { recursive: true });
  try {
    id = fs.readFileSync(sessionFile, "utf8").trim();
  } catch {
    id = "";
  }
  if (!UUID_RE.test(id)) {
    id = randomUUID();
    fs.writeFileSync(sessionFile, `${id}\n`, { mode: 0o600 });
  }
}

const codexHome = process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex");
try {
  const cfg = fs.readFileSync(path.join(codexHome, "config.toml"), "utf8");
  const warning = codexModelWarning(cfg);
  if (warning) process.stdout.write("[zenkit] WARN: " + warning + "\n");
} catch {
  // optional
}

process.stdout.write(
  [
    "[ZenKit/NexusCore: protocolo obrigatório desta sessão]",
    `- session_client_id desta sessão: ${id}. Passe em TODA chamada do MCP nexuscore.`,
    "- Antes de tarefa não trivial (debug, investigação, novo componente, decisão, deploy/infra): `search_memory`, `get_project_state` quando houver projeto, e `board_avisos`.",
    "- Investigue com ferramentas antes de responder. Ação reversível dentro do escopo não se pergunta: execute e reporte (ZENKIT §10). Próximo passo anunciado se faz no mesmo turno.",
    "- Depois: `store_knowledge` ou `record_event` com o resultado; `create_demand` quando houver defeito ou trabalho a acompanhar.",
    "- Se o MCP nexuscore não estiver conectado, diga isso explicitamente em vez de seguir sem ele.",
    "",
  ].join("\n"),
);

try {
  const { sendSinal } = await import("./zenkit-sinal-lib.mjs");
  sendSinal(id, "trabalhando");
} catch (err) {
  process.stderr.write(`[zenkit-sinal] skipped: ${err instanceof Error ? err.message : String(err)}
`);
}

// Git baseline for the session's cost/delivery report (DEM-NEX-PER-23); stdout stays untouched.
try {
  const { recordBaseline } = await import("./zenkit-usage-lib.mjs");
  const cwd = typeof payload.cwd === "string" && payload.cwd ? payload.cwd : process.cwd();
  recordBaseline(id, cwd);
} catch (err) {
  process.stderr.write(`[zenkit-usage] baseline skipped: ${err instanceof Error ? err.message : String(err)}\n`);
}

process.exit(0);
