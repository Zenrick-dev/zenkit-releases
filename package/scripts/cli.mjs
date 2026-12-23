#!/usr/bin/env node
/**
 * zenkit — um comando. Sem caminho absoluto, sem saber qual script chamar.
 *
 *   npx /caminho/para/zenkit              # init Kit Lite no cwd
 *   zenkit init --into . --bundle kit-engenharia
 *   zenkit init --plugin                  # Cursor local + Claude plugin-dir
 *   zenkit doctor
 *   zenkit bundles
 *   zenkit generate --plugins
 *   zenkit install --home [--bundle NOME] [--layer DIR]...
 *   zenkit update
 *
 * scripts/install.mjs continua: mesmo init, para quem já tinha o comando antigo.
 */
import { promises as fs, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { generateKit, emitPluginPackage, emitStorefrontPlugins } from "./generate.mjs";
import { installBackupStamp } from "./install-backup.mjs";
import { runHomeInstall, runHomeUpdate } from "./home-install.mjs";
import { formatUninstallReport, runHomeUninstall } from "./home-uninstall.mjs";
import { loadBundleFiles, resolveBundle } from "./bundle.mjs";
import { layerDirsFromEnv } from "./layers.mjs";
import { writeMarketplaces } from "./marketplace.mjs";
import {
  MAX_ARCHIVE_BYTES,
  isRemoteSpec,
  listRemoteLayers,
  packLayer,
  pullLayer,
  pushLayer,
  resolveKitLayer,
} from "./layer-remote.mjs";
import { pluginId, ROOT, storefrontBundles } from "./product.mjs";
import { runNightModeCli } from "./night-mode/validate.mjs";
import { runWindowGuard } from "./window-guard/cli.mjs";

const USAGE = `zenkit — instala o kit no seu projeto

Uso:
  zenkit init [--into DIR] [--bundle kit-lite] [--plugin] [--layer DIR]...
  zenkit doctor
  zenkit bundles
  zenkit night-mode validate|dry-run|defaults [--config ARQUIVO] [--json]
  zenkit window-guard status [--json]|fix|install|uninstall
  zenkit deploy <comando>            (fila de deploy do host; sem comando mostra o uso)
  zenkit generate [--target DIR] [--bundle NOME] [--plugins] [--layer DIR]... [--drop-ruleset]
  zenkit layer push DIR
  zenkit layer pull NOME [--version N] [--into DIR]
  zenkit layer list
  zenkit layer pack DIR --out ARQUIVO [--bundle RECEITA]
  zenkit install --home [--bundle NOME] [--layer DIR]...
  zenkit update
  zenkit uninstall --home [--dry-run]
  zenkit kit update NOME [--into DIR]

install --home grava no diretório home do usuário (.cursor, .claude, .codex,
.gemini, .agents). Nunca cria ~/AGENTS.md. Arquivos substituídos viram
*.bak-zenkit-<carimbo>. update reaplica o manifesto em ~/.zenkit/home-install.json
com a versão atual do pacote (mesma resolução de ZENKIT_RULESET_SOURCE do
gerador; se a fonte sumir e o ruleset seria apagado, o comando falha sem mexer).

uninstall --home desfaz a instalação na home: restaura os originais a partir dos
backups, remove o que o ZenKit criou e mantém o que você alterou depois (listado).
--dry-run só mostra o que faria. Uma instalação feita antes deste registro precisa
de update antes (update cria o registro). Sai com código não-zero se alguma etapa falhar.

--layer soma uma camada (diretório com zenkit-layer.yaml) por cima do núcleo;
repita para empilhar, da mais geral para a mais específica. Sem --layer, vale
ZENKIT_LAYERS (caminhos separados pelo separador do sistema).
--layer nexuscore:NOME[@VERSÃO] usa a sua camada privada guardada no NexusCore
(baixada para ~/.zenkit/layers; sem rede, usa a última do cache).
--layer archive:URL#sha256=HASH usa uma camada em arquivo, baixada por https e
conferida pelo sha256 (token, se houver: ZENKIT_ARCHIVE_TOKEN ou
ZENKIT_ARCHIVE_TOKEN_FILE).
--layer kit:NOME usa um kit pago comprado (token em ZENKIT_ARCHIVE_TOKEN ou
ZENKIT_ARCHIVE_TOKEN_FILE; servidor em ZENKIT_KITS_URL).
Sempre busca a versão mais nova enquanto o acesso estiver ativo; sem acesso ou sem rede,
usa a última baixada.

layer push publica uma nova versão da camada no NexusCore (recusa segredo).
NexusCore: ZENKIT_NEXUS_URL e ZENKIT_NEXUS_KEY (ou ZENKIT_NEXUS_KEY_FILE).
layer pack gera o arquivo de uma camada (recusa segredo) e mostra o sha256.
Com --bundle, só o que a receita usa da camada (uma vitrine de um pacote pago),
conferindo o carimbo de validade das skills fiscal e de privacidade.

Sem comando: init no diretório atual (Kit Lite).
O default copia o recorte para .cursor, .claude e .agents (Codex/Gemini).
--plugin instala como plugin nativo (Cursor em ~/.cursor/plugins/local,
Claude via --plugin-dir). Não mistura os dois modos: o Cursor carregaria
a skill duas vezes.
`;

const layerArg = (value) => (isRemoteSpec(value) ? value : path.resolve(value));

/** `pack DIR --out FILE [--bundle NAME]`; null when the arguments do not fit. */
function parsePackFlags(args) {
  const [dir, ...flags] = args;
  const parsed = { dir, out: null, bundle: undefined };
  for (let i = 0; i < flags.length; i += 2) {
    if (flags[i] === "--out" && flags[i + 1]) parsed.out = flags[i + 1];
    else if (flags[i] === "--bundle" && flags[i + 1]) parsed.bundle = flags[i + 1];
    else return null;
  }
  return dir && parsed.out ? parsed : null;
}

export async function runKit(argv, { env = process.env, fetch, warn = console.warn, out = process.stdout } = {}) {
  const [sub, ...rest] = argv;
  if (sub === "update" && rest.length >= 1) {
    const [name, ...flags] = rest;
    let into;
    for (let i = 0; i < flags.length; i++) {
      if (flags[i] === "--into" && flags[i + 1]) into = path.resolve(flags[++i]);
      else throw new Error(`flag desconhecida: ${flags[i]}`);
    }
    const res = await resolveKitLayer(name, { env, fetch, warn });
    await runInit({ into, bundle: "kit-lite", layers: [res.dir] });
    out.write(`kit '${name}' v${res.version} (${res.cached ? "cache" : "atualizado"})\n`);
    return res;
  }
  const err = new Error(`uso: zenkit kit update NOME [--into DIR]\n${USAGE}`);
  err.exitCode = 1;
  throw err;
}

export async function runLayer(argv, { env = process.env, fetch, out = process.stdout } = {}) {
  const [sub, ...rest] = argv;
  if (sub === "push" && rest.length === 1) {
    const res = await pushLayer(path.resolve(rest[0]), { env, fetch });
    out.write(
      res.reaproveitado
        ? `camada '${res.nome}' já estava publicada (v${res.versao}, sem mudança)\n`
        : `camada '${res.nome}' publicada: v${res.versao}, ${res.arquivos} arquivos, ${res.bytes} bytes\n`,
    );
    return res;
  }
  if (sub === "pull" && rest.length >= 1) {
    const [name, ...flags] = rest;
    let version;
    let into;
    for (let i = 0; i < flags.length; i++) {
      if (flags[i] === "--version" && flags[i + 1]) version = Number(flags[++i]);
      else if (flags[i] === "--into" && flags[i + 1]) into = path.resolve(flags[++i]);
      else throw new Error(`flag desconhecida: ${flags[i]}`);
    }
    const res = await pullLayer(name, { version, into, env, fetch });
    out.write(`camada '${name}' v${res.version} em ${res.dir}\n`);
    return res;
  }
  const packFlags = sub === "pack" ? parsePackFlags(rest) : null;
  if (packFlags) {
    const out_ = path.resolve(packFlags.out);
    const packed = await packLayer(path.resolve(packFlags.dir), {
      maxBytes: MAX_ARCHIVE_BYTES,
      bundle: packFlags.bundle,
    });
    await fs.mkdir(path.dirname(out_), { recursive: true });
    await fs.writeFile(out_, packed.bytes);
    out.write(
      `camada '${packed.name}' empacotada em ${out_}: ${packed.files} arquivos, ${packed.bytes.length} bytes\n` +
        `sha256: ${packed.sha256}\n` +
        `publique o arquivo por https e use: --layer archive:<url-do-arquivo>#sha256=${packed.sha256}\n`,
    );
    return packed;
  }
  if (sub === "list" && rest.length === 0) {
    const layers = await listRemoteLayers({ env, fetch });
    if (layers.length === 0) out.write("nenhuma camada no NexusCore\n");
    for (const l of layers) out.write(`${l.nome.padEnd(24)} v${l.versao}  ${l.bytes} bytes  ${l.criado_em}\n`);
    return layers;
  }
  throw new Error(
    `uso: zenkit layer push DIR | pull NOME [--version N] [--into DIR] | list | pack DIR --out ARQUIVO [--bundle RECEITA]\n${USAGE}`,
  );
}

function isKitRoot(dir) {
  return path.resolve(dir) === ROOT;
}

function parseInstallFlags(argv) {
  let home = false;
  let bundle = null;
  const layers = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--home") {
      home = true;
    } else if (argv[i] === "--bundle" && argv[i + 1]) {
      bundle = argv[++i];
    } else if (argv[i] === "--layer" && argv[i + 1]) {
      layers.push(layerArg(argv[++i]));
    } else if (argv[i] === "--help" || argv[i] === "-h") {
      return { help: true };
    } else if (argv[i].startsWith("-")) {
      throw new Error(`flag desconhecida: ${argv[i]}`);
    } else {
      throw new Error(`argumento inesperado: ${argv[i]}`);
    }
  }
  return { home, bundle, layers, help: false };
}

export async function runInstall(flags) {
  if (!flags.home) {
    const err = new Error(
      "uso: zenkit install --home [--bundle NOME] [--layer DIR]...\n" +
        "Para projeto, use: zenkit init --into DIR\n" +
        USAGE,
    );
    err.exitCode = 1;
    throw err;
  }
  const layerSpecs = flags.layers.length > 0 ? flags.layers : layerDirsFromEnv();
  const { manifestPath, manifest } = await runHomeInstall({
    homeDir: os.homedir(),
    bundle: flags.bundle,
    layers: layerSpecs,
  });
  process.stdout.write(
    `ZenKit instalado na home (${manifest.packageVersion}).\n` +
      `  Manifesto: ${manifestPath}\n` +
      `  Atualizar: zenkit update\n` +
      (manifest.bundle ? `  Bundle: ${manifest.bundle}\n` : "") +
      (manifest.layers?.length ? `  Camadas: ${manifest.layers.join(", ")}\n` : ""),
  );
}

function parseUninstallFlags(argv) {
  let home = false;
  let dryRun = false;
  for (const arg of argv) {
    if (arg === "--home") home = true;
    else if (arg === "--dry-run") dryRun = true;
    else if (arg === "--help" || arg === "-h") return { help: true };
    else if (arg.startsWith("-")) throw new Error(`flag desconhecida: ${arg}`);
    else throw new Error(`argumento inesperado: ${arg}`);
  }
  return { home, dryRun, help: false };
}

export async function runUninstall(flags) {
  if (!flags.home) {
    const err = new Error("uso: zenkit uninstall --home [--dry-run]\n" + USAGE);
    err.exitCode = 1;
    throw err;
  }
  const res = await runHomeUninstall({ homeDir: os.homedir(), dryRun: flags.dryRun });
  process.stdout.write(formatUninstallReport(res));
  if (res.failed.length > 0) {
    const err = new Error(`uninstall: ${res.failed.length} falha(s); veja a lista acima.`);
    err.exitCode = 1;
    throw err;
  }
}

export async function runUpdate() {
  const { manifestPath, manifest, previousVersion } = await runHomeUpdate({
    homeDir: os.homedir(),
  });
  process.stdout.write(
    `ZenKit home atualizado: ${previousVersion} → ${manifest.packageVersion}.\n` +
      `  Manifesto: ${manifestPath}\n`,
  );
}

/** The host deploy queue lives in the bridge; it runs from a checkout with the bridge built. */
async function runDeploy(argv) {
  const entry = path.join(ROOT, "packages", "zenkit-bridge", "dist", "deploy", "cli.js");
  try {
    await fs.access(entry);
  } catch {
    throw new Error(
      "zenkit deploy precisa de um checkout do ZenKit com o bridge compilado:\n" +
        "  npm ci && npm run build -w @zenrick/zenkit-bridge",
    );
  }
  const { runDeployCli } = await import(pathToFileURL(entry).href);
  // exitCode, not exit(): a piped `logs` or `history` must drain first.
  process.exitCode = await runDeployCli(argv);
}

function parseInitFlags(argv) {
  let into = null;
  let bundle = "kit-lite";
  let plugin = false;
  const layers = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--into" && argv[i + 1]) {
      into = path.resolve(argv[++i]);
    } else if (argv[i] === "--bundle" && argv[i + 1]) {
      bundle = argv[++i];
    } else if (argv[i] === "--layer" && argv[i + 1]) {
      layers.push(layerArg(argv[++i]));
    } else if (argv[i] === "--plugin") {
      plugin = true;
    } else if (argv[i] === "--help" || argv[i] === "-h") {
      return { help: true };
    } else if (argv[i].startsWith("-")) {
      throw new Error(`flag desconhecida: ${argv[i]}`);
    } else {
      throw new Error(`argumento inesperado: ${argv[i]}`);
    }
  }
  return { into, bundle, plugin, layers, help: false };
}

async function replaceSymlink(linkPath, target) {
  await fs.mkdir(path.dirname(linkPath), { recursive: true });
  try {
    await fs.lstat(linkPath);
    await fs.rm(linkPath, { recursive: true, force: true });
  } catch {
    /* ainda não existe */
  }
  await fs.symlink(target, linkPath, "dir");
}

export async function runInit({ into, bundle, plugin, layers = [] }) {
  const target = into || process.cwd();
  if (isKitRoot(target) && !plugin) {
    const err = new Error(
      "init recusou gravar no repositório do kit.\n" +
        "Passe o projeto: zenkit init --into /caminho/do/projeto",
    );
    err.exitCode = 2;
    throw err;
  }

  const byName = await loadBundleFiles();
  const meta = resolveBundle(bundle, byName);

  if (plugin) {
    const dest = path.join(os.homedir(), ".zenkit", "plugins", bundle);
    const result = await emitPluginPackage({ dest, bundle });
    const local = path.join(
      os.homedir(),
      ".cursor",
      "plugins",
      "local",
      result.id,
    );
    await replaceSymlink(local, result.cursorDest);
    process.stdout.write(
      `ZenKit ${meta.title} instalado como plugin (${result.id}).\n` +
        `  Cursor: ${local}\n` +
        `          Recarregue a janela (Developer: Reload Window).\n` +
        `  Claude: claude --plugin-dir ${result.claudeDest}\n` +
        `  Pacote: ${dest}\n`,
    );
    return;
  }

  await generateKit({
    target,
    bundle,
    layers: layers.length ? layers : undefined,
    backupStamp: installBackupStamp(),
  });
  process.stdout.write(
    `ZenKit instalado em ${target} (bundle ${bundle}).\n` +
      "Pastas: .cursor (Cursor), .claude (Claude Code), .agents/skills (Codex e o padrão aberto).\n" +
      "Plugin nativo: zenkit init --plugin --bundle " +
      bundle +
      "\n" +
      "Conferir: zenkit doctor\n",
  );
}

async function runBundles() {
  const byName = await loadBundleFiles();
  const list = storefrontBundles(byName);
  for (const b of list) {
    const resolved = resolveBundle(b.name, byName);
    process.stdout.write(
      `${b.name.padEnd(18)} ${pluginId(b.name).padEnd(20)} ${b.title} — ${resolved.skills.size} skills\n`,
    );
  }
}

async function runGenerate(argv) {
  let target = null;
  let bundle = null;
  let plugins = false;
  let dropRuleset = false;
  const layers = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--target" && argv[i + 1]) {
      target = path.resolve(argv[++i]);
    } else if (argv[i] === "--bundle" && argv[i + 1]) {
      bundle = argv[++i];
    } else if (argv[i] === "--layer" && argv[i + 1]) {
      layers.push(layerArg(argv[++i]));
    } else if (argv[i] === "--plugins") {
      plugins = true;
    } else if (argv[i] === "--drop-ruleset") {
      dropRuleset = true;
    } else if (argv[i].startsWith("-")) {
      throw new Error(`flag desconhecida: ${argv[i]}`);
    }
  }
  if (plugins) {
    await writeMarketplaces();
    if (bundle) {
      await emitPluginPackage({
        dest: path.join(ROOT, "plugins", bundle),
        bundle,
      });
      process.stdout.write(`plugin ${bundle} em plugins/${bundle}\n`);
      return;
    }
    await emitStorefrontPlugins();
    return;
  }
  await generateKit({
    target: target || path.join(ROOT, ".preview"),
    bundle,
    layers: layers.length ? layers : undefined,
    dropRuleset,
  });
}

export async function runCli(argv) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "init" || cmd.startsWith("-")) {
    const flags = parseInitFlags(cmd === "init" ? rest : argv);
    if (flags.help) {
      process.stdout.write(USAGE);
      return;
    }
    await runInit(flags);
    return;
  }
  if (cmd === "--help" || cmd === "-h" || cmd === "help") {
    process.stdout.write(USAGE);
    return;
  }
  if (cmd === "doctor") {
    const { spawn } = await import("node:child_process");
    const child = spawn(process.execPath, [path.join(ROOT, "scripts", "doctor.mjs")], {
      stdio: "inherit",
    });
    const code = await new Promise((resolve) => child.on("close", resolve));
    if (code !== 0) {
      const err = new Error("doctor reprovou");
      err.exitCode = code;
      throw err;
    }
    return;
  }
  if (cmd === "bundles") {
    await runBundles();
    return;
  }
  if (cmd === "generate") {
    await runGenerate(rest);
    return;
  }
  if (cmd === "install") {
    const flags = parseInstallFlags(rest);
    if (flags.help) {
      process.stdout.write(USAGE);
      return;
    }
    await runInstall(flags);
    return;
  }
  if (cmd === "update") {
    await runUpdate();
    return;
  }
  if (cmd === "uninstall") {
    const flags = parseUninstallFlags(rest);
    if (flags.help) {
      process.stdout.write(USAGE);
      return;
    }
    await runUninstall(flags);
    return;
  }
  if (cmd === "layer") {
    await runLayer(rest);
    return;
  }
  if (cmd === "kit") {
    await runKit(rest);
    return;
  }
  if (cmd === "deploy") {
    await runDeploy(rest);
    return;
  }
  if (cmd === "window-guard") {
    const code = await runWindowGuard(rest);
    if (code !== 0) {
      const err = new Error("window-guard reprovou");
      err.exitCode = code;
      throw err;
    }
    return;
  }
  if (cmd === "night-mode") {
    const code = runNightModeCli(rest);
    if (code !== 0) {
      const err = new Error("night-mode reprovou");
      err.exitCode = code;
      throw err;
    }
    return;
  }
  throw new Error(`comando desconhecido: ${cmd}\n${USAGE}`);
}

/**
 * npm installs the bin as a symlink on Linux/macOS (node_modules/.bin/zenkit), so argv[1]
 * is the link, not this file: compare real paths or `npx @zenrick/zenkit` silently does nothing.
 */
export function isInvokedDirectly(argv1 = process.argv[1], self = fileURLToPath(import.meta.url)) {
  if (!argv1) return false;
  try {
    return realpathSync(path.resolve(argv1)) === realpathSync(self);
  } catch {
    return false;
  }
}

if (isInvokedDirectly()) {
  runCli(process.argv.slice(2)).catch((e) => {
    process.stderr.write(String(e?.message || e) + "\n");
    process.exit(e.exitCode || 1);
  });
}
