import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const OPEN_OPTION =
  /\[\s*(?:A\s+ou\s+B|preencher|escolher)\s*\]/giu;
const JANELA_LABEL =
  /^\s*(?:[-*]\s*)?(?:janela(?:\s+(?:do\s+teto|autorizada))?|(?:início|fim)\s+da\s+janela)\s*:\s*(.*)$/iu;
const PRODUCAO_LABEL = /^\s*(?:[-*]\s*)?produção autorizada\s*:\s*(.*)$/iu;
const CONDICIONAL_SEM_FONTE =
  /\bse\s+(?:estiver(?:em)?|for(?:em)?)\s+autorizad[ao]s?\b(?!\s+(?:(?:pel[oa]s?|por)\s+[\p{L}\p{N}]|no\s+mandato))/iu;

function hasFollowingListValue(lines, startIdx) {
  for (let j = startIdx + 1; j < lines.length; j++) {
    const line = lines[j];
    if (/^\s*[-*]\s+\S/u.test(line)) return true;
    if (/^\s*$/u.test(line)) continue;
    if (/^```/u.test(line.trim())) break;
    break;
  }
  return false;
}

function inlineProseSlice(line) {
  return line.replace(/`[^`]*`/gu, " ").replace(/"[^"]*"/gu, " ");
}

function bracketFieldEmpty(valuePart) {
  const trimmed = valuePart.trim();
  if (!trimmed) return true;
  if (/^(?:_{2,}|[-–—]+)$/u.test(trimmed)) return true;
  const bracketOnly = /^\[([^\]]*)\]$/u.exec(trimmed);
  if (!bracketOnly) return false;
  const inner = bracketOnly[1].trim();
  if (!inner) return true;
  if (/^(?:\.{2,}|…)$/u.test(inner)) return true;
  if (/preencher|escolher/iu.test(inner)) return true;
  if (/\d/u.test(inner)) return false;
  return true;
}

function labeledFieldMissingValue(lines, index, labelPattern) {
  const match = labelPattern.exec(lines[index]);
  if (!match) return false;
  const rest = match[1] ?? "";
  if (!rest.trim()) return !hasFollowingListValue(lines, index);
  return bracketFieldEmpty(rest);
}

function lineHasOpenOption(line) {
  const prose = inlineProseSlice(line);
  let m;
  OPEN_OPTION.lastIndex = 0;
  while ((m = OPEN_OPTION.exec(prose)) !== null) {
    const idx = m.index;
    const before = prose.slice(0, idx);
    const after = prose.slice(idx + m[0].length);
    if (after.startsWith("(")) continue;
    if (/[\w)\]]$/u.test(before)) continue;
    return true;
  }
  return false;
}

export function lintMandate(text) {
  const lines = text.split(/\r?\n/u);
  const issues = [];
  let inFence = false;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (/^```/u.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (lineHasOpenOption(lines[i], false)) {
      issues.push(`${i + 1}: opção em aberto`);
    }
    if (labeledFieldMissingValue(lines, i, JANELA_LABEL)) {
      issues.push(`${i + 1}: janela sem valor`);
    }
    if (labeledFieldMissingValue(lines, i, PRODUCAO_LABEL)) {
      issues.push(`${i + 1}: produção sem valor`);
    }
    if (CONDICIONAL_SEM_FONTE.test(lines[i])) {
      issues.push(`${i + 1}: condicional sem fonte`);
    }
  }
  return issues;
}

if (import.meta.url.endsWith("/zenkit-mandate-lint.mjs") && process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const issues = lintMandate(readFileSync(process.argv[2] ?? 0, "utf8"));
  if (issues.length) {
    process.stderr.write(issues.join("\n") + "\n");
    process.exitCode = 1;
  }
}