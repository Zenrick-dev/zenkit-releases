#!/usr/bin/env node
/**
 * Bundles — visão sobre a lista plana de skills (não é pasta).
 *
 * Formato: kit/bundles/<name>.yaml, subconjunto YAML (chave: valor + listas).
 * Zero dependências. Um bundle que cita skill/agente/include inexistente
 * é erro — manifesto podre em silêncio é o defeito que isto existe para evitar.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const BUNDLES_DIR = path.join(ROOT, "kit", "bundles");
export const SKILLS_DIR = path.join(ROOT, "kit", "skills");
export const AGENTS_DIR = path.join(ROOT, "kit", "agents");

/** Parser mínimo: `key: value` e `key:\n  - item`. Comentários `#`. Sem âncoras. */
export function parseSimpleYaml(text, label) {
  const out = {};
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let currentList = null;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.replace(/\s+#.*$/, "");
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const listItem = /^[ \t]+-\s+(\S.*?)\s*$/.exec(line);
    if (listItem) {
      if (!currentList) {
        throw new Error(`${label}:${i + 1}: item de lista sem chave`);
      }
      out[currentList].push(listItem[1]);
      continue;
    }
    const kv = /^([A-Za-z0-9_-]+):\s*(.*?)\s*$/.exec(line);
    if (!kv) {
      throw new Error(`${label}:${i + 1}: linha inválida: ${raw}`);
    }
    currentList = null;
    const key = kv[1];
    const val = kv[2];
    if (val === "") {
      out[key] = [];
      currentList = key;
    } else {
      out[key] = val;
    }
  }
  return out;
}

export async function listSkillNames() {
  const entries = await fs.readdir(SKILLS_DIR, { withFileTypes: true });
  return new Set(entries.filter((e) => e.isDirectory()).map((e) => e.name));
}

export async function listAgentNames() {
  const entries = await fs.readdir(AGENTS_DIR, { withFileTypes: true });
  return new Set(
    entries
      .filter((e) => e.isFile() && e.name.endsWith(".md"))
      .map((e) => e.name.replace(/\.md$/, "")),
  );
}

export async function loadBundleFiles() {
  let entries;
  try {
    entries = await fs.readdir(BUNDLES_DIR, { withFileTypes: true });
  } catch {
    throw new Error(`⛔ ${BUNDLES_DIR} não existe — fail-closed.`);
  }
  const byName = await readBundleDir(BUNDLES_DIR, entries);
  if (byName.size === 0) {
    throw new Error("⛔ nenhum bundle em kit/bundles — fail-closed.");
  }
  return byName;
}

/** Recipes kept in a layer's bundles/ (a paid pack's storefronts); empty when there are none. */
export async function loadLayerBundles(layerDir) {
  const dir = path.join(layerDir, "bundles");
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  return readBundleDir(dir, entries);
}

async function readBundleDir(dir, entries) {
  const files = entries.filter((e) => e.isFile() && e.name.endsWith(".yaml"));
  const byName = new Map();
  for (const f of files) {
    const stem = f.name.replace(/\.yaml$/, "");
    const raw = await fs.readFile(path.join(dir, f.name), "utf8");
    const data = parseSimpleYaml(raw, f.name);
    const name = (data.name || "").trim();
    if (!name) throw new Error(`${f.name}: sem 'name'`);
    if (name !== stem) {
      throw new Error(`${f.name}: name '${name}' diverge do arquivo (esperado '${stem}')`);
    }
    byName.set(name, {
      name,
      title: (data.title || name).trim(),
      description: (data.description || "").trim(),
      audience: (data.audience || "").trim(),
      kind: (data.kind || "building-block").trim(),
      includes: Array.isArray(data.includes) ? data.includes : [],
      skills: Array.isArray(data.skills) ? data.skills : [],
      agents: Array.isArray(data.agents) ? data.agents : [],
    });
  }
  return byName;
}

function resolveOne(name, byName, stack, skills, agents) {
  if (stack.has(name)) {
    throw new Error(`ciclo de includes: ${[...stack, name].join(" -> ")}`);
  }
  const b = byName.get(name);
  if (!b) throw new Error(`bundle inexistente: ${name}`);
  stack.add(name);
  for (const inc of b.includes) resolveOne(inc, byName, stack, skills, agents);
  for (const s of b.skills) skills.add(s);
  for (const a of b.agents) agents.add(a);
  stack.delete(name);
}

export function resolveBundle(name, byName) {
  if (!byName.has(name)) {
    const known = [...byName.keys()].sort().join(", ");
    throw new Error(`bundle desconhecido: ${name}. Existem: ${known}`);
  }
  const skills = new Set();
  const agents = new Set();
  resolveOne(name, byName, new Set(), skills, agents);
  const meta = byName.get(name);
  return { name, title: meta.title, description: meta.description, audience: meta.audience, kind: meta.kind, skills, agents };
}

export async function validateBundles() {
  const problemas = [];
  const byName = await loadBundleFiles();
  const skillNames = await listSkillNames();
  const agentNames = await listAgentNames();

  for (const b of byName.values()) {
    for (const inc of b.includes) {
      if (!byName.has(inc)) {
        problemas.push(`${b.name}: includes '${inc}' — bundle inexistente`);
      }
    }
    for (const s of b.skills) {
      if (!skillNames.has(s)) {
        problemas.push(`${b.name}: skills '${s}' — skill inexistente em kit/skills`);
      }
    }
    for (const a of b.agents) {
      if (!agentNames.has(a)) {
        problemas.push(`${b.name}: agents '${a}' — agente inexistente em kit/agents`);
      }
    }
    try {
      const resolved = resolveBundle(b.name, byName);
      if (resolved.skills.size === 0) {
        problemas.push(`${b.name}: resolve para zero skills — bundle vazio não é produto`);
      }
    } catch (e) {
      problemas.push(`${b.name}: ${e.message}`);
    }
  }
  return { problemas, count: byName.size };
}
