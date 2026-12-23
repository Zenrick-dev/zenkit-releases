import { createHash } from "node:crypto";
import { mkdirSync, existsSync, writeFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const segmenter = new Intl.Segmenter("pt", { granularity: "word" });
const words = (text) =>
  Array.from(segmenter.segment(text.toLowerCase()))
    .filter((x) => x.isWordLike)
    .map((x) => x.segment);
const verbs = new Set([
  "invoque",
  "invocar",
  "acione",
  "acionar",
  "dispare",
  "dispara",
  "disparar",
  "use",
  "usar",
  "rode",
  "rodar",
  "execute",
  "executar",
  "chame",
  "chamar",
]);
export function requiresHierarchy(text) {
  if (typeof text !== "string") return false;
  const tokens = words(text);
  const polite = tokens.includes("pode");
  if (text.trim().endsWith("?") && !polite) return false;
  if (tokens[0] === "quero" && tokens[1] === "que") tokens.splice(0, 2);
  while (
    ["vamos", "por", "favor", "pode", "agora", "então"].includes(tokens[0])
  )
    tokens.shift();
  if (!verbs.has(tokens.shift())) return false;
  if (["a", "uma", "um", "toda"].includes(tokens[0])) tokens.shift();
  if (tokens[0] === "a") tokens.shift();
  const index = tokens.indexOf("hierarquia");
  if (tokens.some((w) => ["sem", "não", "nunca", "evite"].includes(w)))
    return false;
  return (
    index === 0 ||
    (index > 0 &&
      ["incluindo", "com", "pela", "via"].includes(
        tokens[index - 1] === "a" ? tokens[index - 2] : tokens[index - 1],
      )) ||
    (tokens[0] === "coordenador" && tokens.includes("supervisor"))
  );
}
function endsHierarchy(text) {
  const tokens = words(text);
  return (
    [
      "encerrar",
      "encerre",
      "cancelar",
      "cancele",
      "desative",
      "desativar",
    ].includes(tokens[0]) &&
    (tokens[1] === "hierarquia" ||
      (tokens[1] === "a" && tokens[2] === "hierarquia")) &&
    !text.trim().endsWith("?")
  );
}
export function unsafeLaunch(command) {
  if (typeof command !== "string") return false;
  const t = words(command.replaceAll(".", " "));
  const direct = t.some(
    (w, i) => w === "opencode" && t.slice(i + 1).includes("run"),
  );
  const launch = t.some((w, i) => w === "executor" && t[i + 1] === "launch");
  return (
    direct ||
    (launch &&
      !["--fleet-depth 3", "--verify-file", "--read", "--data-home"].every(
        (f) => command.includes(f),
      ))
  );
}
export const guidance =
  "Hierarquia solicitada. Use executor launch --read --fleet-depth 3 --verify-file com contrato work e --data-home isolado. Exija relações pai-filho e recibos. Sessão direta não comprova frota. O mandato permanece até uma ordem explícita de encerramento da hierarquia.";
export function hierarchyGuard(
  event,
  payload,
  dir = join(homedir(), ".zenkit", "hierarchy"),
) {
  const id = payload.session_id ?? payload.sessionId ?? payload.thread_id;
  if (typeof id !== "string" || !id) return false;
  const marker = join(dir, createHash("sha256").update(id).digest("hex"));
  if (event === "UserPromptSubmit") {
    if (requiresHierarchy(payload.prompt)) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(marker, "1", { mode: 0o600 });
      return true;
    }
    if (
      typeof payload.prompt === "string" &&
      endsHierarchy(payload.prompt) &&
      existsSync(marker)
    )
      rmSync(marker, { force: true });
    return existsSync(marker);
  }
  const input = payload.tool_input ?? payload.input ?? payload.arguments;
  return (
    event === "PreToolUse" &&
    existsSync(marker) &&
    unsafeLaunch(input?.command ?? input?.cmd)
  );
}
