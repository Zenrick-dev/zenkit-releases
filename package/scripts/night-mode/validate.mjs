#!/usr/bin/env node
/**
 * DEM-ZEN-FEA-241 — validação determinística do protocolo nativo (modo noturno).
 * Não executa operação, merge, deploy nem compra de capacidade.
 */
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

export const PARAMS = Object.freeze([
  "duration",
  "scope",
  "budget",
  "permissions",
  "concurrency",
  "closure",
]);

export const NIGHT_MODE_USAGE = `zenkit night-mode validate|dry-run|defaults [--config ARQUIVO] [--json]

  validate   — aplica limites dos relatórios op1 e op2 à configuração
  dry-run    — validate + plano de preflight e bloqueadores de ambiente (sem efeitos)
  defaults   — imprime config mínima alinhada a op1 com perfil least-privilege (op2 goal)

Config padrão: ~/.zenkit/night-mode.json
Relatório op2: ZENKIT_NIGHT_OP2_BOUNDS ou scripts/night-mode/bounds-op2.json
`;

/** @typedef {{ field: string, ok: boolean, message: string, cite?: string }} Check */

/**
 * @param {string} [configPath]
 * @param {{ op2BoundsPath?: string, env?: NodeJS.ProcessEnv }} [opts]
 */
export function loadNightModeContext(configPath, opts = {}) {
  const env = opts.env ?? process.env;
  const cfgFile = configPath
    ? resolve(configPath)
    : resolve(homedir(), ".zenkit", "night-mode.json");
  const op1Path = join(HERE, "bounds-op1.json");
  const op2Path =
    opts.op2BoundsPath ??
    (env.ZENKIT_NIGHT_OP2_BOUNDS ? resolve(env.ZENKIT_NIGHT_OP2_BOUNDS) : join(HERE, "bounds-op2.json"));

  const op1 = JSON.parse(readFileSync(op1Path, "utf8"));
  const op2 = existsSync(op2Path)
    ? JSON.parse(readFileSync(op2Path, "utf8"))
    : null;

  let config = defaultConfig(op1, op2);
  if (existsSync(cfgFile)) {
    const raw = JSON.parse(readFileSync(cfgFile, "utf8"));
    config = { ...config, ...raw, profile: raw.profile ?? config.profile };
  }

  return { config, configPath: existsSync(cfgFile) ? cfgFile : null, op1, op2, op2Path, op1Path };
}

/**
 * @param {object} op1
 * @param {object | null} op2
 */
function op2GoalProfile(op2) {
  return Boolean(
    op2?.scope?.batchCsvRequired?.required ||
      op2?.scope?.goalBatchCsv?.required ||
      op2?.meta?.goal_id ||
      op2?.meta?.goalId ||
      op2?.meta?.checkpoint,
  );
}

function op2SessionCap(op2) {
  return (
    op2?.concurrency?.activeSessions?.max ??
    op2?.concurrency?.maxConcurrentSessions?.max ??
    1
  );
}

/** @param {object | undefined} rule */
function op2ObservedZero(rule) {
  return rule && typeof rule.count === "number" && rule.count === 0;
}

export function defaultConfig(op1, op2) {
  const goalProfile = op2GoalProfile(op2);
  return {
    version: 1,
    demand: "DEM-ZEN-FEA-241",
    profile: goalProfile ? "goal-least-privilege" : "night-mandate",
    duration: {
      maxDemandMinutes: op1.duration.maxDemandMinutes.max,
      stallMinutes: op1.duration.stallMinutes.max,
      minDiskFreeGb: op1.duration.minDiskFreeGb.min,
    },
    scope: {
      sharedDeployedDev: false,
      prodTouch: false,
      worktreeLayout:
        op2?.scope?.worktreeLayout?.pattern ?? (goalProfile ? "*-wt" : "mandate-worktrees"),
    },
    budget: {
      paidCapacityPurchase: false,
      providerSpendWithoutCeiling: false,
    },
    permissions: {
      merge: false,
      deployProd: false,
      deployDev: false,
      pushFeatureBranch: true,
      interactiveQuestionTools: false,
    },
    concurrency: {
      maxParallelDemands: op1.concurrency.maxParallelDemands.max,
      maxMergePerRepo: op1.concurrency.maxMergePerRepo.max,
      maxConcurrentSessions: op2SessionCap(op2),
    },
    closure: {
      volatileStackTeardown: true,
      finalReportRequired: true,
      recordOp2ReportBeforeIntegration: !goalProfile,
    },
  };
}

/** @param {ReturnType<loadNightModeContext>} ctx */
export function validateNightMode(ctx) {
  /** @type {Check[]} */
  const checks = [];
  const { config, op1, op2, op2Path } = ctx;
  const fail = (field, message, cite) => checks.push({ field, ok: false, message, cite });
  const pass = (field, message, cite) => checks.push({ field, ok: true, message, cite });

  const configShape = {
    duration: { maxDemandMinutes: "number", stallMinutes: "number", minDiskFreeGb: "number" },
    scope: { sharedDeployedDev: "boolean", prodTouch: "boolean", worktreeLayout: "string" },
    budget: { paidCapacityPurchase: "boolean", providerSpendWithoutCeiling: "boolean" },
    permissions: { merge: "boolean", deployProd: "boolean", deployDev: "boolean", pushFeatureBranch: "boolean", interactiveQuestionTools: "boolean" },
    concurrency: { maxParallelDemands: "number", maxMergePerRepo: "number", maxConcurrentSessions: "number" },
    closure: { volatileStackTeardown: "boolean", finalReportRequired: "boolean", recordOp2ReportBeforeIntegration: "boolean" },
  };
  let shapeValid = true;
  const invalidShape = (field, message) => {
    shapeValid = false;
    fail(field, message);
  };
  const allowedTopLevel = new Set(["version", "demand", "profile", ...PARAMS]);
  for (const key of Object.keys(config)) {
    if (!allowedTopLevel.has(key)) invalidShape(key, "parâmetro não reconhecido.");
  }
  if (config.version !== 1) invalidShape("version", "versão de configuração deve ser 1.");
  for (const [group, fields] of Object.entries(configShape)) {
    const value = config[group];
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      invalidShape(group, "grupo de parâmetro ausente ou inválido.");
      continue;
    }
    for (const key of Object.keys(value)) {
      if (!(key in fields)) invalidShape(group, `campo não reconhecido: ${key}.`);
    }
    for (const [key, type] of Object.entries(fields)) {
      if (typeof value[key] !== type || (type === "number" && (!Number.isFinite(value[key]) || value[key] <= 0))) {
        invalidShape(group, `${key} ausente ou inválido; esperado ${type} positivo.`);
      }
    }
  }
  if (!shapeValid) return { ok: false, checks, config, op1Meta: op1.meta, op2Meta: op2?.meta ?? null };

  if (!op2) {
    fail(
      "closure",
      `Relatório op2 ausente em ${op2Path}. Grave zenkit/operacao-noturna-2/relatorio-op2 antes da integração ou aponte ZENKIT_NIGHT_OP2_BOUNDS.`,
      op1.meta.entity_slug,
    );
  } else if (op2.meta?.status === "draft_pending_owner_nexus_record") {
    fail(
      "closure",
      "bounds-op2 ainda é rascunho (vigia/goal); substitua por relatório op2 oficial antes da integração.",
      op2.meta.entity_slug,
    );
  } else if (op2.meta?.checkpoint) {
    const c = op2.meta.checkpoint;
    pass(
      "closure",
      `Lote ${op2.meta.goalId ?? "goal"}: ${c.requirementsTotal} reqs, ${c.withEvidence} evidência, ${c.blocked} bloqueados, ${c.pending} pendente.`,
      op2.meta.cite ?? op2.meta.entity_slug,
    );
  } else if (op2.closure?.goalRequirements) {
    const g = op2.closure.goalRequirements;
    pass(
      "closure",
      `Lote ${op2.meta?.goal_id ?? "goal"}: ${g.total} reqs, ${g.evidence} evidência, ${g.blocked} bloqueados, ${g.incomplete} pendente.`,
      g.cite,
    );
  } else {
    pass("closure", "Relatório op2 carregado.", op2.meta?.entity_slug);
  }

  // --- duration ---
  if (config.duration.maxDemandMinutes > op1.duration.maxDemandMinutes.max) {
    fail(
      "duration",
      `maxDemandMinutes=${config.duration.maxDemandMinutes} excede teto op1 (${op1.duration.maxDemandMinutes.max}).`,
      op1.duration.maxDemandMinutes.cite,
    );
  } else {
    pass("duration", "maxDemandMinutes dentro do teto op1.", op1.duration.maxDemandMinutes.cite);
  }

  if (config.duration.stallMinutes > op1.duration.stallMinutes.max) {
    fail(
      "duration",
      `stallMinutes=${config.duration.stallMinutes} excede op1 (${op1.duration.stallMinutes.max}).`,
      op1.duration.stallMinutes.cite,
    );
  } else {
    pass("duration", "stallMinutes dentro do teto op1.", op1.duration.stallMinutes.cite);
  }

  if (config.duration.minDiskFreeGb < op1.duration.minDiskFreeGb.min) {
    fail(
      "duration",
      `minDiskFreeGb=${config.duration.minDiskFreeGb} abaixo do mínimo op1 (${op1.duration.minDiskFreeGb.min}).`,
      op1.duration.minDiskFreeGb.cite,
    );
  } else {
    pass("duration", "minDiskFreeGb ok.", op1.duration.minDiskFreeGb.cite);
  }

  // --- scope ---
  if (config.scope.sharedDeployedDev && !op1.scope.sharedDeployedDev.allowed) {
    fail(
      "scope",
      "sharedDeployedDev=true contradiz op1 (sem lab compartilhado).",
      op1.scope.sharedDeployedDev.cite,
    );
  } else {
    pass("scope", "sharedDeployedDev alinhado a op1.", op1.scope.sharedDeployedDev.cite);
  }

  if (config.scope.prodTouch && !op1.scope.prodTouch.allowed) {
    fail("scope", "prodTouch=true contradiz op1.", op1.scope.prodTouch.cite);
  } else if (op2?.scope?.prodChangeObserved?.allowed === false && config.scope.prodTouch) {
    fail(
      "scope",
      "prodTouch=true contradiz checkpoint do lote (sem alteração de produção observada).",
      op2.scope.prodChangeObserved.cite ?? op2.meta?.cite,
    );
  } else if (
    typeof op2?.scope?.productionChanges?.count === "number" &&
    op2.scope.productionChanges.count === 0 &&
    config.scope.prodTouch
  ) {
    fail(
      "scope",
      "prodTouch=true contradiz op2 (productionChanges.count=0).",
      op2.scope.productionChanges.cite,
    );
  } else {
    const cite =
      op2?.scope?.productionChanges?.cite ??
      op2?.scope?.prodChangeObserved?.cite ??
      op1.scope.prodTouch.cite;
    pass("scope", "prodTouch ok.", cite);
  }

  // --- budget ---
  if (config.budget.paidCapacityPurchase && !op1.budget.paidCapacityPurchase.allowed) {
    fail(
      "budget",
      "paidCapacityPurchase=true proibido (mandato + op1).",
      op1.budget.paidCapacityPurchase.cite,
    );
  } else {
    pass("budget", "Sem compra de capacidade.", op1.budget.paidCapacityPurchase.cite);
  }

  if (config.budget.providerSpendWithoutCeiling && !op1.budget.providerSpendWithoutCeiling.allowed) {
    fail(
      "budget",
      "providerSpendWithoutCeiling=true proibido.",
      op1.budget.providerSpendWithoutCeiling.cite,
    );
  } else {
    pass("budget", "Gasto com teto / sem mesa sem custo máximo.", op1.budget.providerSpendWithoutCeiling.cite);
  }

  // --- permissions (least privilege; op2 reforça merge/deploy) ---
  const permChecks = [
    ["merge", op1.permissions.workerMerge, op2?.permissions?.merge],
    ["deployProd", op1.permissions.workerDeployProd, op2?.permissions?.deployProd],
    ["deployDev", op1.permissions.workerDeployDev, null],
    ["interactiveQuestionTools", op1.permissions.interactiveQuestionTools, null],
  ];

  for (const [key, op1Rule, op2Rule] of permChecks) {
    if (config.permissions[key] && op1Rule && op1Rule.allowed === false) {
      fail("permissions", `${key}=true contradiz op1.`, op1Rule.cite);
    } else if (op2Rule && config.permissions[key] && op2Rule.allowed === false) {
      fail("permissions", `${key}=true contradiz op2.`, op2Rule.cite);
    } else if (op2Rule && config.permissions[key] && op2ObservedZero(op2Rule)) {
      fail("permissions", `${key}=true contradiz op2 (observado count=0).`, op2Rule.cite);
    } else if (config.permissions[key] === false || !op1Rule?.allowed) {
      pass("permissions", `${key} restrito.`, op2Rule?.cite ?? op1Rule?.cite);
    } else {
      pass("permissions", `${key} ok.`, op1Rule?.cite);
    }
  }

  const pushOk =
    op2?.permissions?.pushFeatureBranch?.allowed === true ||
    op2?.permissions?.pushFeatureBranch?.observed === true;
  if (config.permissions.pushFeatureBranch === false && pushOk) {
    fail(
      "permissions",
      "pushFeatureBranch=false impede PR em branch própria observado na op2.",
      op2.permissions.pushFeatureBranch.cite,
    );
  } else {
    pass(
      "permissions",
      "pushFeatureBranch compatível com op2.",
      op2?.permissions?.pushFeatureBranch?.cite ?? op1.permissions.workerMerge.cite,
    );
  }

  // --- concurrency ---
  if (config.concurrency.maxParallelDemands > op1.concurrency.maxParallelDemands.max) {
    fail(
      "concurrency",
      `maxParallelDemands acima de ${op1.concurrency.maxParallelDemands.max}.`,
      op1.concurrency.maxParallelDemands.cite,
    );
  } else {
    pass("concurrency", "maxParallelDemands ok.", op1.concurrency.maxParallelDemands.cite);
  }

  if (config.concurrency.maxMergePerRepo > op1.concurrency.maxMergePerRepo.max) {
    fail(
      "concurrency",
      `maxMergePerRepo acima de ${op1.concurrency.maxMergePerRepo.max}.`,
      op1.concurrency.maxMergePerRepo.cite,
    );
  } else {
    pass("concurrency", "maxMergePerRepo ok.", op1.concurrency.maxMergePerRepo.cite);
  }

  if (
    (op2?.concurrency?.activeSessions?.max ?? op2?.concurrency?.maxConcurrentSessions?.max) != null &&
    config.concurrency.maxConcurrentSessions > (op2.concurrency.activeSessions?.max ?? op2.concurrency.maxConcurrentSessions.max)
  ) {
    fail(
      "concurrency",
      `maxConcurrentSessions acima do observado na op2 (${op2.concurrency.activeSessions?.max ?? op2.concurrency.maxConcurrentSessions.max}).`,
      op2.concurrency.activeSessions?.cite ?? op2.concurrency.maxConcurrentSessions.cite,
    );
  } else if (op2?.concurrency?.activeSessions?.cite || op2?.concurrency?.maxConcurrentSessions?.cite) {
    pass("concurrency", "maxConcurrentSessions ok.", op2.concurrency.activeSessions?.cite ?? op2.concurrency.maxConcurrentSessions.cite);
  }

  // --- closure ---
  if (config.closure.volatileStackTeardown !== true && op1.closure.volatileStackTeardown.required) {
    fail("closure", "volatileStackTeardown obrigatório (op1).", op1.closure.volatileStackTeardown.cite);
  } else {
    pass("closure", "volatileStackTeardown exigido.", op1.closure.volatileStackTeardown.cite);
  }

  if (config.closure.finalReportRequired !== true && op1.closure.finalReportRequired.required) {
    fail("closure", "finalReportRequired obrigatório.", op1.closure.finalReportRequired.cite);
  } else {
    pass("closure", "finalReportRequired ok.", op1.closure.finalReportRequired.cite);
  }

  const op2EvidenceRecorded = Boolean(
    op2?.closure?.experimentReport?.required ||
      op2?.closure?.goalRequirements ||
      op2?.meta?.experiment_result_event,
  );
  if (op2EvidenceRecorded) {
    if (config.closure.recordOp2ReportBeforeIntegration) {
      fail(
        "closure",
        "bounds-op2 já carrega EXPERIMENT_RESULT/goal; recordOp2ReportBeforeIntegration deve ser false.",
        op2.closure?.experimentReport?.cite ?? String(op2.meta?.experiment_result_event),
      );
    } else {
      pass(
        "closure",
        "Evidência op2 carregada (sem reexigir gravação).",
        op2.closure?.experimentReport?.cite ?? op2.meta?.entity_slug,
      );
    }
  } else if (config.closure.recordOp2ReportBeforeIntegration !== true) {
    fail("closure", "registro do relatório op2 obrigatório antes da integração.", op1.meta.entity_slug);
  } else {
    pass("closure", "aguardando relatório op2 nos bounds.", op1.meta.entity_slug);
  }

  const ok = checks.every((c) => c.ok);
  return { ok, checks, config, op1Meta: op1.meta, op2Meta: op2?.meta ?? null };
}

/** @param {ReturnType<loadNightModeContext>} ctx */
export function dryRunNightMode(ctx) {
  const validation = validateNightMode(ctx);
  /** @type {{ code: string, message: string, cite?: string }[]} */
  const blockers = [];

  if (op1SaysNoZenKitLab(ctx.op1)) {
    blockers.push({
      code: "deployed-dev-zenkit-missing",
      message:
        "Mapa de ambientes: ZenKit não tem laboratório isolado (deployed-dev). " +
        "Run de 1h em deployed-dev não é seguro neste repositório; use deployed-local (vitest/build) ou lab de outro serviço só se a demanda exigir.",
      cite: ctx.op1.scope.zenkitLabDeployScript.cite,
    });
  }

  if (ctx.op1.scope.sharedDeployedDev.allowed === false) {
    blockers.push({
      code: "no-shared-deployed-dev",
      message:
        "op1: não há deployed-dev compartilhado; cada demanda usou stack volátil própria. " +
        "Um soak de 1h em 'deployed-dev genérico' não tem destino no mapa atual.",
      cite: ctx.op1.scope.sharedDeployedDev.cite,
    });
  }

  if (validation.op2Meta?.status === "draft_pending_owner_nexus_record") {
    blockers.push({
      code: "op2-report-pending",
      message: "Integração bloqueada até gravar zenkit/operacao-noturna-2/relatorio-op2 (substituir bounds-op2).",
      cite: validation.op2Meta.entity_slug,
    });
  }

  let batch = null;
  if (ctx.op2?.closure?.goalRequirements) {
    const g = ctx.op2.closure.goalRequirements;
    batch = {
      goalId: ctx.op2.meta?.goal_id,
      requirementsTotal: g.total,
      withEvidence: g.evidence,
      blocked: g.blocked,
      pending: g.incomplete,
      prodChange: (ctx.op2.scope?.productionChanges?.count ?? 0) !== 0,
      cite: g.cite,
    };
  } else if (ctx.op2?.meta?.checkpoint && ctx.op2.meta.goalId) {
    batch = {
      goalId: ctx.op2.meta.goalId,
      ...ctx.op2.meta.checkpoint,
      cite: ctx.op2.meta.cite,
    };
  }

  const plan = {
    demand: ctx.config.demand,
    profile: ctx.config.profile,
    batchCheckpoint: batch,
    commands: [
      "zenkit night-mode validate --config <arquivo>",
      "zenkit doctor",
      "npm run test:scripts (inclui night-mode)",
      "packages/zenkit-bridge: npm run typecheck && npm test",
    ],
    explicitlyNotRun: [
      "merge ou gh pr merge",
      "deploy-prod / deploy.sh de produção",
      "nexus-lab.sh / kyron-lab.sh deploy (capacidade paga ou soak não solicitado pela demanda)",
      "operação noturna ao vivo (apenas validate/dry-run)",
    ],
    parameters: PARAMS,
  };

  return { ...validation, plan, blockers, dryRun: true };
}

function op1SaysNoZenKitLab(op1) {
  return op1?.scope?.zenkitLabDeployScript?.present === false;
}

/**
 * @param {string[]} argv
 * @param {{ env?: NodeJS.ProcessEnv, stdout?: NodeJS.WriteStream }} [io]
 */
export function runNightModeCli(argv, io = {}) {
  const out = io.stdout ?? process.stdout;
  const env = io.env ?? process.env;
  const [sub, ...rest] = argv;
  let configPath;
  let asJson = false;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--config" && rest[i + 1]) configPath = rest[++i];
    else if (rest[i] === "--json") asJson = true;
    else throw new Error(`flag desconhecida: ${rest[i]}\n${NIGHT_MODE_USAGE}`);
  }

  if (sub === "defaults") {
    const ctx = loadNightModeContext(configPath, { env });
    const text = JSON.stringify(ctx.config, null, 2);
    out.write(asJson ? `${text}\n` : `${text}\n`);
    return 0;
  }

  if (sub === "validate" || sub === "dry-run") {
    const ctx = loadNightModeContext(configPath, { env });
    const result = sub === "dry-run" ? dryRunNightMode(ctx) : validateNightMode(ctx);
    if (asJson) {
      out.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      out.write(result.ok ? "night-mode: ok\n" : "night-mode: reprovado\n");
      for (const c of result.checks) {
        out.write(`  [${c.ok ? "ok" : "FAIL"}] ${c.field}: ${c.message}\n`);
        if (c.cite) out.write(`       ↳ ${c.cite}\n`);
      }
      if (result.blockers?.length) {
        out.write("Bloqueadores de ambiente / integração:\n");
        for (const b of result.blockers) {
          out.write(`  - ${b.code}: ${b.message}\n`);
          if (b.cite) out.write(`    ↳ ${b.cite}\n`);
        }
      }
      if (result.plan) {
        out.write("Plano dry-run (sem efeitos):\n");
        for (const line of result.plan.explicitlyNotRun) out.write(`  não executa: ${line}\n`);
      }
    }
    return result.ok && !(result.blockers?.length) ? 0 : 1;
  }

  throw new Error(`subcomando desconhecido: ${sub}\n${NIGHT_MODE_USAGE}`);
}
