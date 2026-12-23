/**
 * Layers stored in NexusCore (ADR-0004, DEM-ZEN-FEA-126 over DEM-NEX-FEA-129).
 *
 * A layer directory is packed into one opaque bundle (gzip of JSON) and
 * published as a new version under the owner's NexusCore key. Generation pulls
 * it back into a local cache, so a person keeps their private skills without a
 * git repo. Secrets never travel: the pack step refuses secret-looking files
 * and contents before anything leaves the machine, and the API key is read
 * only from the environment or a key file, never from the layer.
 *
 * Spec accepted wherever a layer directory is: `nexuscore:<name>[@<version>]`.
 */
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { LAYER_MANIFEST, loadLayer } from "./layers.mjs";
import { listSkillNames, loadBundleFiles, loadLayerBundles, resolveBundle } from "./bundle.mjs";
import { STAMPED, stampProblems } from "./content-checks.mjs";

export const BUNDLE_FORMAT = "zenkit-layer/1";
/** Same cap the NexusCore route enforces (720 KB of bundle bytes). */
export const MAX_BUNDLE_BYTES = 720 * 1024;
export const REMOTE_PREFIX = "nexuscore:";
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
// bundles/ travels as data (the recipes of a paid pack); generate does not read it yet.
const SUBTREES = ["skills", "agents", "rules", "sections", "bundles"];

const SECRET_FILE_RE = /(^|\/)(\.env(\..*)?|.*\.pem|.*\.key|.*\.p12|.*\.pfx|id_(rsa|ed25519|ecdsa)(\.pub)?|\.credentials\.json|\.npmrc|\.netrc)$/i;
const SECRET_CONTENT = [
  ["chave privada PEM", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["token Anthropic/OpenAI", /\bsk-(ant-)?[A-Za-z0-9_-]{20,}/],
  ["chave NexusCore", /\bnxk_[0-9a-f]{16,}/],
  ["token GitHub", /\b(ghp|gho|ghs|ghu)_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}/],
  ["chave AWS", /\bAKIA[0-9A-Z]{16}\b/],
  ["token Slack", /\bxox[abpr]-[A-Za-z0-9-]{10,}/],
  [
    "atribuição de segredo",
    /\b[A-Za-z_]*(api[_-]?key|secret|token|password|passwd)[A-Za-z_]*\s*[:=]\s*["']?(?![<$%{]|x{4,}|\.\.\.|your|seu|sua|changeme|example|process\.env|os\.environ|env\.|getenv)[A-Za-z0-9+/_\-.]{16,}/i,
  ],
];

export const ARCHIVE_PREFIX = "archive:";
export const KIT_PREFIX = "kit:";
/** A paid or shared layer file can be bigger than what NexusCore accepts per version. */
export const MAX_ARCHIVE_BYTES = 20 * 1024 * 1024;

/** A layer spec that is not a local directory: `nexuscore:`, `archive:` or `kit:`. */
export function isRemoteSpec(spec) {
  return (
    typeof spec === "string" &&
    (spec.startsWith(REMOTE_PREFIX) || spec.startsWith(ARCHIVE_PREFIX) || spec.startsWith(KIT_PREFIX))
  );
}

/**
 * `archive:<url>#sha256=<64 hex>`. The pin is mandatory: a layer file from the
 * network is accepted only if it is exactly the one the buyer was given. HTTPS
 * only (plain http just for localhost), and never a credential inside the URL:
 * the token comes from ZENKIT_ARCHIVE_TOKEN or ZENKIT_ARCHIVE_TOKEN_FILE.
 */
export function parseArchiveSpec(spec) {
  const raw = spec.slice(ARCHIVE_PREFIX.length);
  const at = raw.lastIndexOf("#sha256=");
  const pin = at >= 0 ? raw.slice(at + "#sha256=".length).toLowerCase() : "";
  if (!/^[0-9a-f]{64}$/.test(pin)) {
    throw new Error(`camada archive sem sha256 válido: use archive:<url>#sha256=<64 hex>`);
  }
  let url;
  try {
    url = new URL(raw.slice(0, at));
  } catch {
    throw new Error("camada archive com URL inválida");
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new Error(`camada archive só por https (recebido ${url.protocol}//${url.host})`);
  }
  if (url.username || url.password) {
    throw new Error("camada archive com credencial na URL; use ZENKIT_ARCHIVE_TOKEN ou ZENKIT_ARCHIVE_TOKEN_FILE");
  }
  return { url: url.href, where: `${url.origin}${url.pathname}`, sha256: pin };
}

export function parseRemoteSpec(spec) {
  const rest = spec.slice(REMOTE_PREFIX.length);
  const [name, version, extra] = rest.split("@");
  if (extra !== undefined || !NAME_RE.test(name || "")) {
    throw new Error(`camada remota inválida: '${spec}' (use nexuscore:<nome>[@<versão>])`);
  }
  if (version !== undefined && !/^[1-9][0-9]*$/.test(version)) {
    throw new Error(`camada remota inválida: '${spec}' (versão deve ser inteiro positivo)`);
  }
  return { name, version: version ? Number(version) : undefined };
}

export function parseKitSpec(spec) {
  const name = spec.slice(KIT_PREFIX.length);
  if (!NAME_RE.test(name || "")) {
    throw new Error("kit inválido: use kit:<nome>");
  }
  return { name };
}

/** Paid-kit API base URL (requires `ZENKIT_KITS_URL`). */
export function kitsBaseUrl(env = process.env) {
  const raw = env.ZENKIT_KITS_URL?.trim();
  if (!raw) {
    throw new Error("ZENKIT_KITS_URL não configurada");
  }
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("ZENKIT_KITS_URL inválida");
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new Error(`servidor de kits só por https (recebido ${url.protocol}//${url.host})`);
  }
  if (url.username || url.password) {
    throw new Error("ZENKIT_KITS_URL com credencial; use ZENKIT_ARCHIVE_TOKEN ou ZENKIT_ARCHIVE_TOKEN_FILE");
  }
  return url;
}

/** Find secret-looking material; returns `path: motivo` strings, empty when clean. */
export function findSecrets(files) {
  const hits = [];
  for (const { path: rel, data } of files) {
    if (SECRET_FILE_RE.test(rel)) {
      hits.push(`${rel}: arquivo de credencial`);
      continue;
    }
    const text = data.toString("utf8");
    for (const [label, re] of SECRET_CONTENT) {
      if (re.test(text)) hits.push(`${rel}: ${label}`);
    }
  }
  return hits;
}

async function walk(root, rel, out) {
  const entries = await fs.readdir(path.join(root, rel), { withFileTypes: true }).catch((err) => {
    if (err.code === "ENOENT") return [];
    throw err;
  });
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const childRel = rel ? `${rel}/${e.name}` : e.name;
    if (e.isSymbolicLink()) throw new Error(`camada com link simbólico recusada: ${childRel}`);
    if (e.isDirectory()) await walk(root, childRel, out);
    else if (e.isFile()) out.push({ path: childRel, data: await fs.readFile(path.join(root, childRel)) });
  }
}

/**
 * Pack a layer directory into the bundle bytes. Refuses secrets and oversize.
 * With `bundle`, packs only what that recipe needs from the layer (a storefront
 * cut out of a paid pack): see sliceForBundle.
 */
export async function packLayer(dir, { maxBytes = MAX_BUNDLE_BYTES, bundle } = {}) {
  const layer = await loadLayer(dir);
  const { name, files } = bundle ? await sliceForBundle(layer, bundle) : await wholeLayer(layer);

  const secrets = findSecrets(files);
  if (secrets.length) {
    throw new Error(
      `camada '${name}' parece conter segredo; nada foi enviado:\n  ${secrets.join("\n  ")}\n` +
        "Segredo fica no ambiente (liste o nome em 'secrets:' no manifesto), nunca na camada.",
    );
  }
  const json = JSON.stringify({
    format: BUNDLE_FORMAT,
    name,
    files: files.map((f) => ({ path: f.path, data: f.data.toString("base64") })),
  });
  const bytes = gzipSync(Buffer.from(json, "utf8"), { level: 9 });
  if (bytes.length > maxBytes) {
    throw new Error(`camada '${name}' tem ${bytes.length} bytes compactada; o máximo é ${maxBytes}`);
  }
  return { name, bytes, sha256: sha256(bytes), files: files.length };
}

async function wholeLayer(layer) {
  const files = [{ path: LAYER_MANIFEST, data: await fs.readFile(path.join(layer.dir, LAYER_MANIFEST)) }];
  for (const sub of SUBTREES) await walk(layer.dir, sub, files);
  return { name: layer.name, files };
}

const SKILL_REF = /@\[skills\/([a-z0-9-]+)\]/g;

/** Drop the lines of a section that point at a skill the buyer will not have. */
export function dropLinesCitingAbsent(text, available) {
  return text
    .split("\n")
    .filter((line) => [...line.matchAll(SKILL_REF)].every((m) => available.has(m[1])))
    .join("\n");
}

/**
 * A storefront cut out of a layer. The recipe resolves against the core's and
 * the layer's bundles; the pack carries only the layer skills (and agents) the
 * recipe uses, since the core ones the buyer already has. Sections keep only
 * lines whose skill references the buyer will have. Stamped skills must pass
 * their content check, or nothing is packed.
 */
async function sliceForBundle(layer, bundleName) {
  const core = await loadBundleFiles();
  const own = await loadLayerBundles(layer.dir);
  const clash = [...own.keys()].filter((n) => core.has(n));
  if (clash.length) throw new Error(`receita na camada com o nome de uma do núcleo: ${clash.join(", ")}`);
  const recipe = resolveBundle(bundleName, new Map([...core, ...own]));

  const coreSkills = new Set(await listSkillNames());
  const keep = [...recipe.skills].filter((s) => layer.skills.has(s)).sort();
  const absent = [...recipe.skills].filter((s) => !layer.skills.has(s) && !coreSkills.has(s));
  if (absent.length) throw new Error(`receita '${bundleName}' cita skill que não existe no núcleo nem na camada: ${absent.join(", ")}`);
  if (keep.length === 0) throw new Error(`receita '${bundleName}' não usa nenhuma skill da camada '${layer.name}'`);

  const problems = [];
  for (const s of keep.filter((s) => STAMPED.includes(s))) {
    problems.push(...stampProblems(s, await fs.readFile(path.join(layer.skills.get(s), "SKILL.md"), "utf8")));
  }
  if (problems.length) throw new Error(`receita '${bundleName}' não empacotada:\n  ${problems.join("\n  ")}`);

  const overrides = keep.filter((s) => coreSkills.has(s));
  const manifest =
    `name: ${bundleName}\n` + (overrides.length ? `override:\n${overrides.map((s) => `  - ${s}\n`).join("")}` : "");
  const files = [{ path: LAYER_MANIFEST, data: Buffer.from(manifest, "utf8") }];
  for (const s of keep) await walk(layer.dir, `skills/${s}`, files);
  for (const a of [...recipe.agents].filter((a) => layer.agents.has(a)).sort()) {
    files.push({ path: `agents/${a}.md`, data: await fs.readFile(layer.agents.get(a)) });
  }
  const available = new Set([...keep, ...coreSkills]);
  for (const [id, text] of layer.sections) {
    const kept = dropLinesCitingAbsent(text, available);
    if (kept.trim()) files.push({ path: `sections/${id}.md`, data: Buffer.from(kept, "utf8") });
  }
  return { name: bundleName, files };
}

function safeRel(rel) {
  const norm = path.posix.normalize(rel);
  const top = norm.split("/")[0];
  const ok =
    typeof rel === "string" &&
    !path.posix.isAbsolute(rel) &&
    !rel.includes("\\") &&
    !norm.startsWith("..") &&
    (norm === LAYER_MANIFEST || (SUBTREES.includes(top) && norm !== top));
  if (!ok) throw new Error(`camada recebida com caminho inválido: ${JSON.stringify(rel)}`);
  return norm;
}

const exists = (file) =>
  fs.access(file).then(
    () => true,
    () => false,
  );

const TRANSIENT_FS_CODES = new Set(["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"]);
const RENAME_ATTEMPTS = 6;

/**
 * Swap `tmp` into `dest`. On Windows a directory that was just removed can still be
 * held by an antivirus scan, the indexer or another process reading the layer, and
 * rename fails with EPERM/EBUSY for a moment (DEM-ZEN-BUG-205). Retry with backoff.
 */
async function replaceDir(tmp, dest, { sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      await fs.rm(dest, { recursive: true, force: true });
      await fs.rename(tmp, dest);
      return;
    } catch (err) {
      if (!TRANSIENT_FS_CODES.has(err?.code) || attempt >= RENAME_ATTEMPTS) throw err;
      await sleep(50 * 2 ** (attempt - 1));
    }
  }
}

/** Write bundle bytes into `dest` (replaced atomically). Returns the layer name. */
export async function unpackLayer(bytes, dest, { sleep } = {}) {
  let doc;
  try {
    doc = JSON.parse(gunzipSync(bytes).toString("utf8"));
  } catch {
    throw new Error("camada recebida não é um pacote ZenKit válido");
  }
  if (doc?.format !== BUNDLE_FORMAT || !Array.isArray(doc.files)) {
    throw new Error(`camada recebida em formato desconhecido: ${doc?.format ?? "?"}`);
  }
  const tmp = `${dest}.tmp-${process.pid}-${Date.now()}`;
  await fs.rm(tmp, { recursive: true, force: true });
  try {
    for (const f of doc.files) {
      const rel = safeRel(f.path);
      const out = path.join(tmp, ...rel.split("/"));
      await fs.mkdir(path.dirname(out), { recursive: true });
      await fs.writeFile(out, Buffer.from(String(f.data), "base64"));
    }
    await fs.access(path.join(tmp, LAYER_MANIFEST));
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await replaceDir(tmp, dest, { sleep });
  } catch (err) {
    await fs.rm(tmp, { recursive: true, force: true });
    throw err;
  }
  return doc.name;
}

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/**
 * NexusCore endpoint and key. URL: ZENKIT_NEXUS_URL or NEXUSCORE_URL.
 * Key: ZENKIT_NEXUS_KEY, NEXUSCORE_BEARER, or the file in ZENKIT_NEXUS_KEY_FILE.
 */
export async function nexusConfig(env = process.env) {
  const url = (env.ZENKIT_NEXUS_URL || env.NEXUSCORE_URL || "").replace(/\/+$/, "");
  if (!url) throw new Error("defina ZENKIT_NEXUS_URL (ou NEXUSCORE_URL) com o endereço do NexusCore");
  let key = env.ZENKIT_NEXUS_KEY || env.NEXUSCORE_BEARER || "";
  if (!key && env.ZENKIT_NEXUS_KEY_FILE) key = (await fs.readFile(env.ZENKIT_NEXUS_KEY_FILE, "utf8")).trim();
  if (!key) {
    throw new Error("defina ZENKIT_NEXUS_KEY (ou ZENKIT_NEXUS_KEY_FILE apontando para um arquivo com a chave)");
  }
  return { url, key };
}

async function request(cfg, method, route, body, fetchImpl = globalThis.fetch) {
  const res = await fetchImpl(`${cfg.url}${route}`, {
    method,
    headers: {
      authorization: `Bearer ${cfg.key}`,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON error page */
  }
  if (!res.ok) {
    const detail = json?.detail || json?.message || text.slice(0, 200) || res.statusText;
    const err = new Error(`NexusCore ${method} ${route}: HTTP ${res.status} ${detail}`);
    err.status = res.status;
    throw err;
  }
  return json;
}

export async function pushLayer(dir, { env, fetch: fetchImpl } = {}) {
  const packed = await packLayer(dir);
  const cfg = await nexusConfig(env);
  const res = await request(
    cfg,
    "PUT",
    `/v1/layers/${encodeURIComponent(packed.name)}`,
    { content_base64: packed.bytes.toString("base64") },
    fetchImpl,
  );
  if (res?.sha256 !== packed.sha256) {
    throw new Error(`NexusCore gravou sha256 ${res?.sha256}, esperado ${packed.sha256}`);
  }
  return { ...res, arquivos: packed.files };
}

export async function listRemoteLayers({ env, fetch: fetchImpl } = {}) {
  const cfg = await nexusConfig(env);
  return (await request(cfg, "GET", "/v1/layers", null, fetchImpl))?.camadas ?? [];
}

export function layerCacheDir(env = process.env) {
  return env.ZENKIT_LAYER_CACHE || path.join(os.homedir(), ".zenkit", "layers");
}

async function cachedVersions(cacheRoot, name) {
  const entries = await fs.readdir(path.join(cacheRoot, name), { withFileTypes: true }).catch(() => []);
  return entries
    .filter((e) => e.isDirectory() && /^[1-9][0-9]*$/.test(e.name))
    .map((e) => Number(e.name))
    .sort((a, b) => b - a);
}

/**
 * Download a layer version and unpack it under the cache (or `into`). When
 * NexusCore is unreachable and the cache already has a version of that layer,
 * that version is used with a warning, so generation still works offline.
 */
export async function pullLayer(name, { version, into, env = process.env, fetch: fetchImpl, warn = console.warn } = {}) {
  const cacheRoot = layerCacheDir(env);
  let res;
  try {
    const cfg = await nexusConfig(env);
    const query = version ? `?version=${version}` : "";
    res = await request(cfg, "GET", `/v1/layers/${encodeURIComponent(name)}${query}`, null, fetchImpl);
  } catch (err) {
    const offline = !into && err.status === undefined;
    const cached = offline ? await cachedVersions(cacheRoot, name) : [];
    const hit = version ? cached.find((v) => v === version) : cached[0];
    if (!hit) throw err;
    warn(`[zenkit] NexusCore indisponível (${err.message}); usando camada '${name}' v${hit} do cache`);
    return { name, version: hit, dir: path.join(cacheRoot, name, String(hit)), cached: true };
  }
  const bytes = Buffer.from(res.content_base64 || "", "base64");
  if (sha256(bytes) !== res.sha256) {
    throw new Error(`camada '${name}' v${res.versao} chegou corrompida (sha256 não confere)`);
  }
  const dest = into ? path.resolve(into) : path.join(cacheRoot, name, String(res.versao));
  // A published version never changes, so a cache entry with the same sha256 is
  // reused instead of being replaced on every generate.
  const marker = `${dest}.sha256`;
  const cachedSha = into ? null : await fs.readFile(marker, "utf8").catch(() => null);
  const intact = cachedSha?.trim() === res.sha256 && (await exists(path.join(dest, LAYER_MANIFEST)));
  if (!intact) {
    await unpackLayer(bytes, dest);
    if (!into) await fs.writeFile(marker, `${res.sha256}\n`);
  }
  return { name, version: res.versao, sha256: res.sha256, dir: dest, cached: false };
}

async function archiveToken(env) {
  if (env.ZENKIT_ARCHIVE_TOKEN) return env.ZENKIT_ARCHIVE_TOKEN;
  if (env.ZENKIT_ARCHIVE_TOKEN_FILE) return (await fs.readFile(env.ZENKIT_ARCHIVE_TOKEN_FILE, "utf8")).trim();
  return "";
}

async function readKitsState(env) {
  const file = path.join(layerCacheDir(env), "kits.json");
  try {
    const data = JSON.parse(await fs.readFile(file, "utf8"));
    return data && typeof data === "object" && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

async function writeKitsState(env, state) {
  const root = layerCacheDir(env);
  await fs.mkdir(root, { recursive: true });
  const file = path.join(root, "kits.json");
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(tmp, JSON.stringify(state), { mode: 0o600 });
  await fs.rename(tmp, file);
}

async function archiveCacheReady(env, pin) {
  try {
    await fs.access(path.join(layerCacheDir(env), "archive", pin, LAYER_MANIFEST));
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve a paid kit by name: consult the kits API for the latest release,
 * download the bundle with the archive token, and track state in `kits.json`
 * (never the token). Falls back to the last downloaded version when offline or
 * when access ended but the archive cache still has the bundle.
 */
export async function resolveKitLayer(
  name,
  { env = process.env, fetch: fetchImpl = globalThis.fetch, warn = console.warn } = {},
) {
  const token = await archiveToken(env);
  if (!token) {
    throw new Error(
      "kit pago precisa do token: defina ZENKIT_ARCHIVE_TOKEN ou ZENKIT_ARCHIVE_TOKEN_FILE (veio no link de retirada)",
    );
  }

  const base = kitsBaseUrl(env);
  const baseOrigin = base.origin;
  const apiRoot = base.href.replace(/\/+$/, "");
  const state = await readKitsState(env);
  const prev = state[name];

  async function fromCache(warnMsg) {
    if (!prev?.sha256 || !(await archiveCacheReady(env, prev.sha256))) return null;
    warn(`[zenkit] ${warnMsg}`);
    return {
      name,
      version: prev.versao,
      sha256: prev.sha256,
      dir: path.join(layerCacheDir(env), "archive", prev.sha256),
      cached: true,
    };
  }

  const latestUrl = `${apiRoot}/v1/kits/${encodeURIComponent(name)}/latest`;
  let res;
  try {
    res = await fetchImpl(latestUrl, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    if (prev) {
      const hit = await fromCache(`servidor de kits indisponível; usando kit ${name} v${prev.versao} do cache`);
      if (hit) return hit;
    }
    throw new Error("servidor de kits indisponível e kit sem cópia local");
  }

  if (!res.ok) {
    if (res.status === 401) {
      if (prev) {
        const hit = await fromCache(
          `token do kit inválido ou revogado; usando kit ${name} v${prev.versao} já baixado, sem atualizações`,
        );
        if (hit) return hit;
      }
      throw new Error("token do kit inválido ou revogado");
    }
    if (res.status === 403) {
      if (prev) {
        const hit = await fromCache(
          `acesso ao kit suspenso; usando kit ${name} v${prev.versao} já baixado, sem atualizações`,
        );
        if (hit) return hit;
      }
      throw new Error("acesso ao kit suspenso ou token de outro kit");
    }
    if (res.status === 404) {
      throw new Error(`kit '${name}' não encontrado ou sem versão publicada`);
    }
    if (res.status === 503) {
      if (prev) {
        const hit = await fromCache(`servidor de kits indisponível; usando kit ${name} v${prev.versao} do cache`);
        if (hit) return hit;
      }
      throw new Error("venda de kits indisponível no momento");
    }
    if (res.status >= 500) {
      if (prev) {
        const hit = await fromCache(`servidor de kits indisponível; usando kit ${name} v${prev.versao} do cache`);
        if (hit) return hit;
      }
      throw new Error("servidor de kits indisponível e kit sem cópia local");
    }
    throw new Error(`kit '${name}': HTTP ${res.status}`);
  }

  let body;
  try {
    body = await res.json();
  } catch {
    throw new Error("resposta inválida do servidor de kits");
  }

  const pin = String(body.sha256 || "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(pin)) {
    throw new Error(`kit '${name}': sha256 inválido na resposta`);
  }
  const versao = body.versao;
  if (!Number.isInteger(versao) || versao < 1) {
    throw new Error(`kit '${name}': versão inválida na resposta`);
  }

  let downloadUrl;
  try {
    downloadUrl = new URL(body.url);
  } catch {
    throw new Error(`kit '${name}': URL de download inválida`);
  }
  if (downloadUrl.origin !== baseOrigin) {
    throw new Error(
      "endereço de download do kit fora do servidor configurado; recusado para não enviar o token a outro host",
    );
  }

  const archived = await fetchArchiveLayer(`${ARCHIVE_PREFIX}${body.url}#sha256=${pin}`, {
    env,
    fetch: fetchImpl,
  });

  state[name] = { versao, sha256: pin, url: body.url, resolvido_em: new Date().toISOString() };
  await writeKitsState(env, state);

  if (prev?.versao && prev.versao !== versao) {
    warn(`[zenkit] kit '${name}' atualizado da v${prev.versao} para a v${versao}`);
  }

  return { name, version: versao, sha256: pin, dir: archived.dir, cached: false };
}

/**
 * Download an `archive:` layer, check its sha256 against the pin and unpack it
 * under the cache, keyed by that hash. A hash already in the cache is used
 * without touching the network: the pin makes the content immutable.
 */
export async function fetchArchiveLayer(spec, { env = process.env, fetch: fetchImpl = globalThis.fetch } = {}) {
  const { url, where, sha256: pin } = parseArchiveSpec(spec);
  const dest = path.join(layerCacheDir(env), "archive", pin);
  try {
    await fs.access(path.join(dest, LAYER_MANIFEST));
    return { dir: dest, sha256: pin, cached: true };
  } catch {
    // Not cached yet.
  }
  const token = await archiveToken(env);
  const res = await fetchImpl(url, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  if (!res.ok) throw new Error(`download da camada falhou: HTTP ${res.status} em ${where}`);
  if (Number(res.headers.get("content-length") || 0) > MAX_ARCHIVE_BYTES) {
    throw new Error(`camada em ${where} passa de ${MAX_ARCHIVE_BYTES} bytes`);
  }
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length > MAX_ARCHIVE_BYTES) throw new Error(`camada em ${where} passa de ${MAX_ARCHIVE_BYTES} bytes`);
  const got = sha256(bytes);
  if (got !== pin) {
    throw new Error(`camada em ${where} não confere: sha256 ${got}, esperado ${pin}; nada foi instalado`);
  }
  await unpackLayer(bytes, dest);
  return { dir: dest, sha256: pin, cached: false };
}

/** Turn every `nexuscore:` or `archive:` spec into a cached directory; local paths pass through. */
export async function resolveLayerSpecs(specs, opts = {}) {
  const dirs = [];
  for (const spec of specs) {
    if (!isRemoteSpec(spec)) {
      dirs.push(spec);
    } else if (spec.startsWith(ARCHIVE_PREFIX)) {
      dirs.push((await fetchArchiveLayer(spec, opts)).dir);
    } else if (spec.startsWith(KIT_PREFIX)) {
      const { name } = parseKitSpec(spec);
      dirs.push((await resolveKitLayer(name, opts)).dir);
    } else {
      const { name, version } = parseRemoteSpec(spec);
      dirs.push((await pullLayer(name, { ...opts, version })).dir);
    }
  }
  return dirs;
}
