#!/usr/bin/env node
/**
 * social-pacer.mjs — the only sanctioned way for an agent to drive a social
 * account through adb (DEM-NEX-DEB-06). On 11/10/2026 @natal.facil was
 * suspended after 14 publications in a few hours via raw `adb input tap`
 * with 1-3 s gaps and identical sequences on a one-day-old account.
 *
 *   social-pacer register --account A --created YYYY-MM-DD
 *   social-pacer check    --account A          exit 0 = may publish now
 *   social-pacer record   --account A          after a publication went out
 *   social-pacer tap      --serial S X Y       2-15 s pause, ±6 px jitter
 *   social-pacer swipe    --serial S X1 Y1 X2 Y2
 *   social-pacer screenshot --serial S [--out PATH]
 *                                        local PNG via `exec-out screencap -p`
 *                                        (never /sdcard — a PNG there enters
 *                                        MediaStore and precedes the target
 *                                        photo in the app picker)
 *   social-pacer combo    --serial S K1 K2 [K3 ...]
 *                                        `input keycombination` after the
 *                                        2-15 s pause (no jitter — not positional)
 *   social-pacer hook                          IDE pre-shell hook (stdin JSON)
 *
 * Rules (kit/rules/social-automation.mdc): accounts younger than 21 days are
 * manual only; at most 2 publications per 24 h and never two within 4 h;
 * the "confirm you are human" screen is always solved by the owner.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const RULES = {
  minAccountAgeDays: 21,
  maxPublicationsPer24h: 2,
  minHoursBetweenPublications: 4,
  minPauseMs: 2_000,
  maxPauseMs: 15_000,
  jitterPx: 6,
};

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

export function ledgerPath() {
  return process.env.ZENKIT_SOCIAL_LEDGER ?? join(homedir(), ".zenkit", "social-ledger.json");
}

export function loadLedger(path = ledgerPath()) {
  if (!existsSync(path)) return { accounts: {} };
  return JSON.parse(readFileSync(path, "utf8"));
}

export function saveLedger(ledger, path = ledgerPath()) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(ledger, null, 2));
}

/** May this account publish at `now`? Returns { ok, reason }. */
export function canPublish(ledger, account, now = Date.now()) {
  const acc = ledger.accounts[account];
  if (!acc) return { ok: false, reason: `conta ${account} não registrada: rode 'register --account ${account} --created AAAA-MM-DD'` };
  const ageDays = (now - Date.parse(acc.created)) / DAY_MS;
  if (!(ageDays >= RULES.minAccountAgeDays)) {
    return { ok: false, reason: `conta com ${Math.floor(ageDays)} dia(s): abaixo de ${RULES.minAccountAgeDays} dias é só manual` };
  }
  const recent = (acc.publications ?? []).map(Date.parse).filter((t) => now - t < DAY_MS);
  if (recent.length >= RULES.maxPublicationsPer24h) {
    return { ok: false, reason: `já houve ${recent.length} publicação(ões) nas últimas 24 h (máximo ${RULES.maxPublicationsPer24h})` };
  }
  const last = Math.max(-Infinity, ...recent);
  if (now - last < RULES.minHoursBetweenPublications * HOUR_MS) {
    return { ok: false, reason: `última publicação há menos de ${RULES.minHoursBetweenPublications} h — nunca em sequência` };
  }
  return { ok: true, reason: "dentro do ritmo" };
}

export function randomPauseMs(rand = Math.random) {
  return Math.round(RULES.minPauseMs + rand() * (RULES.maxPauseMs - RULES.minPauseMs));
}

export function jitter(value, rand = Math.random) {
  return Math.round(Number(value) + (rand() * 2 - 1) * RULES.jitterPx);
}

const RAW_ADB_INPUT = /\badb(?:\.exe)?\b[^|;&\n]*\binput\s+(?:tap|swipe|text|keyevent|draganddrop|keycombination|keypress)\b/i;

/** True when a shell command drives the screen through raw adb input. */
export function isRawAdbInput(command) {
  return RAW_ADB_INPUT.test(command) && !/social-pacer/.test(command) && !/ZENKIT_ADB_INPUT_OK=1/.test(command);
}

const HOOK_REASON =
  "adb input direto está bloqueado (DEM-NEX-DEB-06: @natal.facil foi suspensa por toques rápidos via adb). " +
  "Use `node <zenkit>/scripts/social-pacer.mjs tap|swipe --serial S ...` depois de `check --account`. " +
  "Fora de rede social, prefixe o comando com ZENKIT_ADB_INPUT_OK=1 e diga por quê.";

/** Pre-shell hook for Claude Code (PreToolUse/Bash), Cursor (beforeShellExecution), and Antigravity (PreToolUse). */
export function hookDecision(input) {
  const command = input?.toolCall?.args?.CommandLine ?? input?.tool_input?.command ?? input?.command ?? "";
  if (!isRawAdbInput(command)) return null;
  if (input?.toolCall) {
    return { decision: "deny", reason: HOOK_REASON };
  }
  if (input?.tool_input) {
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: HOOK_REASON } };
  }
  return { permission: "deny", userMessage: HOOK_REASON, agentMessage: HOOK_REASON };
}

function arg(args, name) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

function adbSpawn(serial, adbArgs, opts = {}) {
  return spawnSync("adb", [...(serial ? ["-s", serial] : []), ...adbArgs], opts);
}

function adbInput(serial, subcommand, ...rest) {
  const r = adbSpawn(serial, ["shell", "input", subcommand, ...rest], { stdio: "inherit" });
  if (r.status !== 0) throw new Error(`adb input ${subcommand} falhou (status ${r.status})`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main(argv) {
  const [cmd, ...args] = argv;
  const positional = args.filter((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));
  switch (cmd) {
    case "register": {
      const account = arg(args, "account");
      const created = arg(args, "created");
      if (!account || !/^\d{4}-\d{2}-\d{2}$/.test(created ?? "")) throw new Error("uso: register --account A --created AAAA-MM-DD");
      const ledger = loadLedger();
      ledger.accounts[account] = { ...(ledger.accounts[account] ?? { publications: [] }), created };
      saveLedger(ledger);
      console.log(`registrada: ${account} (criada em ${created})`);
      return 0;
    }
    case "check": {
      const r = canPublish(loadLedger(), arg(args, "account"));
      console.log(`${r.ok ? "PODE" : "NÃO PODE"} publicar: ${r.reason}`);
      return r.ok ? 0 : 1;
    }
    case "record": {
      const account = arg(args, "account");
      const ledger = loadLedger();
      const r = canPublish(ledger, account);
      if (!r.ok) {
        console.error(`registro recusado: ${r.reason}`);
        return 1;
      }
      ledger.accounts[account].publications.push(new Date().toISOString());
      saveLedger(ledger);
      console.log(`publicação registrada para ${account}`);
      return 0;
    }
    case "tap":
    case "swipe": {
      const want = cmd === "tap" ? 2 : 4;
      if (positional.length !== want) throw new Error(`uso: ${cmd} --serial S ${cmd === "tap" ? "X Y" : "X1 Y1 X2 Y2"}`);
      await sleep(randomPauseMs());
      adbInput(arg(args, "serial"), cmd, ...positional.map((v) => String(jitter(v))));
      return 0;
    }
    case "screenshot": {
      const serial = arg(args, "serial");
      const out = arg(args, "out") ?? join(tmpdir(), "zenkit-social", `shot-${Date.now()}.png`);
      mkdirSync(dirname(out), { recursive: true });
      const r = adbSpawn(serial, ["exec-out", "screencap", "-p"], {
        maxBuffer: 32 * 1024 * 1024,
      });
      if (r.error || r.status !== 0) {
        console.error(`screencap falhou: ${r.error?.message ?? `adb saiu com status ${r.status}`}`);
        return 1;
      }
      writeFileSync(out, r.stdout);
      console.log(resolve(out));
      return 0;
    }
    case "combo": {
      const serial = arg(args, "serial");
      if (positional.length < 2 || !positional.every((c) => /^\d+$/.test(c))) {
        throw new Error("uso: combo --serial S K1 K2 [K3 ...] (pelo menos dois códigos numéricos)");
      }
      await sleep(randomPauseMs());
      adbInput(serial, "keycombination", ...positional);
      return 0;
    }
    case "hook": {
      let raw = "";
      for await (const chunk of process.stdin) raw += chunk;
      let input = {};
      try {
        input = JSON.parse(raw || "{}");
      } catch (e) {
        const reason = `social-pacer hook: payload inválido no stdin (${e.message}); bloqueando por padrão (fail-closed)`;
        console.error(reason);
        process.stdout.write(JSON.stringify({ decision: "deny", reason }));
        return 2;
      }
      const decision = hookDecision(input);
      if (decision) process.stdout.write(JSON.stringify(decision));
      else if (input?.toolCall) process.stdout.write(JSON.stringify({ decision: "allow" }));
      else if (!input.tool_input) process.stdout.write(JSON.stringify({ permission: "allow" }));
      return 0;
    }
    default:
      console.error("uso: social-pacer register|check|record|tap|swipe|screenshot|combo|hook (veja o cabeçalho do arquivo)");
      return 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((e) => {
      console.error(e.message);
      process.exit(1);
    });
}
