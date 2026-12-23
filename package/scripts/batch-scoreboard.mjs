import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const STAGES = ["PR aberto", "deployed-dev", "deployed-local", "investigação concluída", "produção"];
const LOCAL_STAGES = STAGES.slice(0, -1);
const present = (value) => typeof value === "string" && value.trim().length > 0;

const GENERIC_TRIAGE_ACTION =
  /\b(?:conferir|confirmar|verificar|checar|revisar|triagem|inventariar|a verificar)\b/iu;
const PRESERVED_SCORE_HEADLINE = /placar\s+(?:preservad[oa]|mantid[oa])/iu;

function label(demand) {
  return present(demand.pr) ? demand.id + " (" + demand.pr + ")" : demand.id;
}

function isAttempt(attempt) {
  if (!present(attempt?.command) || !present(attempt?.result)) {
    return false;
  }
  return !GENERIC_TRIAGE_ACTION.test(attempt.command.trim());
}

export function reportBatch(candidates) {
  if (!Array.isArray(candidates) || candidates.length === 0) {
    throw new Error("Informe a fila reconciliada em candidates.");
  }
  const ids = new Set();
  for (const demand of candidates) {
    if (!present(demand?.id) || !STAGES.includes(demand.stage) || ids.has(demand.id)) {
      throw new Error("Demanda sem ID único ou com estágio inválido: " + (demand?.id ?? "sem ID"));
    }
    if (demand.attempts !== undefined && !Array.isArray(demand.attempts)) {
      throw new Error("attempts precisa ser uma lista em " + demand.id);
    }
    ids.add(demand.id);
  }

  const scoreboard = STAGES.map((stage) => ({
    stage,
    delivered: candidates.filter((demand) => present(demand.deliveries?.[stage])).length,
  }));
  const eligible = LOCAL_STAGES.map((stage) => ({
    stage,
    demands: candidates.filter((demand) => demand.stage === stage).map((demand) => ({
      id: label(demand),
      attempts: (demand.attempts ?? []).filter(isAttempt).length,
      delivered: present(demand.deliveries?.[stage]),
      blocker: demand.blocker,
    })),
  }));
  const pending = eligible.flatMap(({ demands }) => demands.filter((demand) =>
    !demand.delivered && (demand.attempts === 0 || !present(demand.blocker)),
  ));
  return { scoreboard, eligible, pending };
}

export function rejectPreservedScoreHeadline(report, candidates) {
  if (!present(report)) {
    return null;
  }
  const { scoreboard } = reportBatch(candidates);
  const allZero = scoreboard.every(({ delivered }) => delivered === 0);
  if (allZero && PRESERVED_SCORE_HEADLINE.test(report)) {
    return "Relatório com placar zerado não pode usar manchete de placar preservado ou mantido.";
  }
  return null;
}

export function renderBatchPrompt(template, candidates) {
  const { scoreboard, eligible } = reportBatch(candidates);
  return [
    template.trimEnd(),
    "",
    "| Estágio | Entregas com evidência |",
    "| --- | ---: |",
    ...scoreboard.map(({ stage, delivered }) => "| " + stage + " | " + delivered + " |"),
    "",
    "| Categoria fechável sem produção | Demandas da fila |",
    "| --- | --- |",
    ...eligible.map(({ stage, demands }) =>
      "| " + stage + " | " + (demands.map(({ id }) => id).join(", ") || "Nenhuma") + " |"),
    "",
  ].join("\n");
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [command, file, reportFile] = process.argv.slice(2);
    if (!file || !["prompt", "check"].includes(command)) {
      throw new Error("Uso: node scripts/batch-scoreboard.mjs prompt|check fila.json [relatorio.md]");
    }
    const { candidates } = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/u, ""));
    if (command === "prompt") {
      const template = readFileSync(new URL("../kit/mandato-de-lote.md", import.meta.url), "utf8");
      process.stdout.write(renderBatchPrompt(template, candidates));
    } else {
      let failed = false;
      if (reportFile) {
        const report = readFileSync(reportFile, "utf8").replace(/^\uFEFF/u, "");
        const headlineError = rejectPreservedScoreHeadline(report, candidates);
        if (headlineError) {
          process.stderr.write(headlineError + "\n");
          failed = true;
        }
      }
      const { pending } = reportBatch(candidates);
      if (pending.length > 0) {
        for (const demand of pending) {
          process.stderr.write(demand.id + ": " + demand.attempts + " tentativas com evidência, entrega ou bloqueio pendente\n");
        }
        failed = true;
      }
      if (failed) {
        process.exitCode = 1;
      } else {
        process.stdout.write("Saída por ações esgotadas validada.\n");
      }
    }
  } catch (error) {
    process.stderr.write(error.message + "\n");
    process.exitCode = 1;
  }
}
