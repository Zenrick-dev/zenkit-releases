/**
 * Pluggable layers (ADR-0004, DEM-ZEN-FEA-126).
 *
 * A layer is a directory with a `zenkit-layer.yaml` manifest and optional
 * `skills/<name>/`, `agents/<name>.md`, `rules/<name>.mdc` and `sections/<slot>.md`. Layers stack
 * on top of the public core in the order given, the later one being the more
 * specific. Nothing is replaced silently: a skill or agent that already exists
 * in a lower level is an error unless the layer lists it under `override`.
 *
 * Manifest (subset YAML, same parser as kit/bundles):
 *
 *   name: minha-camada
 *   override:
 *     - model-routing
 *   modules:
 *     - nexuscore
 *   secrets:
 *     - NEXUS_MCP_TOKEN
 */
import { existsSync } from "node:fs";
import { promises as fs } from "node:fs";
import path from "node:path";
import { parseSimpleYaml } from "./bundle.mjs";

export const LAYER_MANIFEST = "zenkit-layer.yaml";

const asList = (value) => (Array.isArray(value) ? value : value ? [value] : []);

async function readDirOrEmpty(dir) {
  try {
    return await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
}

async function namedDirs(dir) {
  const entries = await readDirOrEmpty(dir);
  return entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
}

async function namedFiles(dir, ext) {
  const entries = await readDirOrEmpty(dir);
  return entries
    .filter((e) => e.isFile() && e.name.endsWith(ext))
    .map((e) => e.name.slice(0, -ext.length))
    .sort();
}

/** Read one layer directory into maps of skill dirs, agent files and slot sections. */
export async function loadLayer(dir) {
  const root = path.resolve(dir);
  const manifestPath = path.join(root, LAYER_MANIFEST);
  let raw;
  try {
    raw = await fs.readFile(manifestPath, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") throw new Error(`camada sem ${LAYER_MANIFEST}: ${root}`);
    throw err;
  }
  const manifest = parseSimpleYaml(raw, manifestPath);
  if (typeof manifest.name !== "string" || !manifest.name) {
    throw new Error(`${manifestPath}: campo 'name' obrigatório`);
  }

  const skills = new Map(
    (await namedDirs(path.join(root, "skills")))
      .filter((n) => existsSync(path.join(root, "skills", n, "SKILL.md")))
      .map((n) => [n, path.join(root, "skills", n)]),
  );
  const agents = new Map(
    (await namedFiles(path.join(root, "agents"), ".md")).map((n) => [
      n,
      path.join(root, "agents", `${n}.md`),
    ]),
  );
  const sections = new Map();
  for (const id of await namedFiles(path.join(root, "sections"), ".md")) {
    // A Windows checkout gives kit-shipped sections CRLF; the master rule is rendered on LF.
    const text = await fs.readFile(path.join(root, "sections", `${id}.md`), "utf8");
    sections.set(id, text.replace(/\r\n/g, "\n"));
  }
  const rules = new Map(
    (await namedFiles(path.join(root, "rules"), ".mdc")).map((n) => [n, path.join(root, "rules", `${n}.mdc`)]),
  );
  if (rules.has("ZENKIT")) {
    throw new Error(`${root}: a camada não substitui o ZENKIT.mdc inteiro; use sections/<slot>.md`);
  }

  return {
    name: manifest.name,
    dir: root,
    skills,
    agents,
    sections,
    rules,
    override: new Set(asList(manifest.override)),
    modules: asList(manifest.modules),
    secrets: asList(manifest.secrets),
  };
}

export async function loadLayers(dirs = []) {
  const layers = [];
  for (const dir of dirs) layers.push(await loadLayer(dir));
  return layers;
}

/**
 * Product modules (ADR-0004) ship in the public package under `kit/modules/<name>/`,
 * shaped like a layer, and stay off until a layer lists them under `modules`.
 * They sit between the core and the user layers. A name the kit does not ship is
 * reported, not fatal: a layer may name a module that a later kit version adds.
 */
export async function loadModules(modulesRoot, layers = []) {
  const names = [...new Set(layers.flatMap((l) => l.modules))];
  const modules = [];
  const unknown = [];
  for (const name of names) {
    const dir = path.join(modulesRoot, name);
    try {
      await fs.access(path.join(dir, LAYER_MANIFEST));
    } catch {
      unknown.push(name);
      continue;
    }
    const mod = await loadLayer(dir);
    if (mod.name !== name) throw new Error(`${dir}: módulo declara name '${mod.name}', esperado '${name}'`);
    modules.push(mod);
  }
  return { modules, unknown };
}

/**
 * Layer specs from the ZENKIT_LAYERS env var (path-delimited), used when no
 * --layer flag is given. On POSIX the delimiter is ':' and would split a
 * `nexuscore:<name>` spec in two, so that pair is joined back.
 */
export function layerDirsFromEnv(env = process.env, delimiter = path.delimiter) {
  const raw = env.ZENKIT_LAYERS;
  if (!raw) return [];
  const parts = raw.split(delimiter).map((s) => s.trim());
  const specs = [];
  for (let i = 0; i < parts.length; i++) {
    if (delimiter === ":" && parts[i] === "nexuscore" && parts[i + 1]) {
      specs.push(`nexuscore:${parts[++i]}`);
    } else if (delimiter === ":" && parts[i] === "kit" && parts[i + 1]) {
      specs.push(`kit:${parts[++i]}`);
    } else if (delimiter === ":" && parts[i] === "archive") {
      // archive:https://host[:port]/file#sha256=... spans several ':' pieces; it ends at the pin.
      const pieces = [parts[i]];
      while (i + 1 < parts.length && !pieces[pieces.length - 1].includes("#sha256=")) pieces.push(parts[++i]);
      specs.push(pieces.join(":"));
    } else if (parts[i]) {
      specs.push(parts[i]);
    }
  }
  return specs;
}

/**
 * Merge core sources with each layer's `skills` or `agents` map.
 * @param {Map<string,string>} core name -> path in the core kit
 * @param {Array} layers result of loadLayers
 * @param {"skills"|"agents"|"rules"} kind
 * @returns {Map<string,string>} name -> path, most specific level winning
 */
export function mergeSources(core, layers, kind) {
  const label = { skills: "skill", agents: "agente", rules: "regra" }[kind];
  const merged = new Map([...core].map(([name, p]) => [name, { path: p, origin: "núcleo" }]));
  for (const layer of layers) {
    for (const [name, p] of layer[kind]) {
      const previous = merged.get(name);
      if (previous && !layer.override.has(name)) {
        throw new Error(
          `conflito: ${label} '${name}' da camada '${layer.name}' já existe em ${previous.origin}; ` +
            `liste '${name}' em override no ${LAYER_MANIFEST} para substituir`,
        );
      }
      merged.set(name, { path: p, origin: `camada '${layer.name}'` });
    }
  }
  return new Map([...merged].map(([name, v]) => [name, v.path]));
}

const SLOT =
  /<!-- zenkit:slot id="([a-z0-9-]+)" mode="(replace|append)" -->\r?\n([\s\S]*?)<!-- \/zenkit:slot -->(\r?\n)?/g;

/**
 * Fill the `<!-- zenkit:slot -->` blocks of the master rule. With no layer
 * section for a slot its default text stays; `replace` takes the most specific
 * layer's text, `append` adds every layer's text after the default. Markers
 * never reach the generated file. A layer section with no matching slot is an
 * error: it would otherwise vanish without notice.
 */
export function applySlots(body, layers = []) {
  const known = new Set();
  const out = body.replace(SLOT, (_m, id, mode, fallback) => {
    known.add(id);
    const fills = layers.filter((l) => l.sections.has(id)).map((l) => l.sections.get(id).trim() + "\n");
    if (fills.length === 0) return fallback;
    return mode === "replace" ? fills[fills.length - 1] : `${fallback}\n${fills.join("\n")}`;
  });
  for (const layer of layers) {
    for (const id of layer.sections.keys()) {
      if (!known.has(id)) {
        throw new Error(`camada '${layer.name}': seção '${id}' não corresponde a nenhum slot do ZENKIT`);
      }
    }
  }
  return out;
}
