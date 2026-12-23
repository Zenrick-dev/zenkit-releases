/**
 * Decide whether a Codex Stop should signal aguardando_pessoa (DEM-NEX-FEA-246).
 */
import fs from "node:fs";

const QUESTION_TOOL_RE = /question|askuserquestion|ask_question|ask_user/i;

export function isQuestionToolName(name) {
  return QUESTION_TOOL_RE.test(String(name ?? ""));
}

function assistantText(payload) {
  if (payload?.type !== "message" || payload.role !== "assistant") return "";
  return (payload.content ?? []).map((part) => part?.text ?? "").join("").trim();
}

export function endsWithHumanQuestion(text) {
  if (!text) return false;
  const trimmed = text.trimEnd();
  return trimmed.endsWith("?") || trimmed.endsWith("？");
}

/** @returns {"aguardando_pessoa" | "turno_encerrado"} */
export function codexStopSinalState(transcriptPath, tailBytes = 524_288) {
  if (!transcriptPath) return "turno_encerrado";
  let fd;
  try {
    fd = fs.openSync(transcriptPath, "r");
    const size = fs.fstatSync(fd).size;
    const length = Math.min(size, tailBytes);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, size - length);
    const lines = buffer
      .toString("utf8")
      .split("\n")
      .filter((line) => line.trim());
    const answeredCalls = new Set();
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      let row;
      try {
        row = JSON.parse(lines[i]);
      } catch {
        continue;
      }
      if (row.type !== "response_item") continue;
      const payload = row.payload ?? {};
      if (payload.type === "function_call_output" || payload.type === "custom_tool_call_output") {
        if (payload.call_id) answeredCalls.add(payload.call_id);
        continue;
      }
      if (payload.type === "function_call" || payload.type === "custom_tool_call") {
        const name = payload.name ?? "";
        if (isQuestionToolName(name) && !answeredCalls.has(payload.call_id)) {
          return "aguardando_pessoa";
        }
        return "turno_encerrado";
      }
      if (payload.type === "message" && payload.role === "assistant") {
        return endsWithHumanQuestion(assistantText(payload)) ? "aguardando_pessoa" : "turno_encerrado";
      }
    }
    return "turno_encerrado";
  } catch {
    return "turno_encerrado";
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}