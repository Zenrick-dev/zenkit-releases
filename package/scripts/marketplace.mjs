/**
 * Catálogos nativos — um JSON por host, gerado dos bundles kind: storefront.
 * Fonte: kit/bundles/*.yaml. Arquivos em .claude-plugin/ e .cursor-plugin/
 * são o artefato; se divergirem do gerado, o doctor reprova.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  AUTHOR,
  MARKETPLACE_NAME,
  pluginId,
  ROOT,
  storefrontBundles,
} from "./product.mjs";
import { loadBundleFiles } from "./bundle.mjs";

export function buildClaudeMarketplace(storefronts) {
  return {
    name: MARKETPLACE_NAME,
    owner: AUTHOR,
    description:
      "Recortes do ZenKit. Gere os pacotes com: zenkit generate --plugins",
    plugins: storefronts.map((b) => ({
      name: pluginId(b.name),
      source: `./plugins/${b.name}/claude`,
      description: b.description || b.title,
    })),
  };
}

export function buildCursorMarketplace(storefronts) {
  return {
    name: MARKETPLACE_NAME,
    owner: AUTHOR,
    metadata: {
      description:
        "Recortes do ZenKit. Gere os pacotes com: zenkit generate --plugins",
      pluginRoot: "plugins",
    },
    plugins: storefronts.map((b) => ({
      name: pluginId(b.name),
      source: `${b.name}/cursor`,
      description: b.description || b.title,
    })),
  };
}

export function marketplacePaths() {
  return {
    claude: path.join(ROOT, ".claude-plugin", "marketplace.json"),
    cursor: path.join(ROOT, ".cursor-plugin", "marketplace.json"),
  };
}

export async function writeMarketplaces() {
  const storefronts = storefrontBundles(await loadBundleFiles());
  if (storefronts.length === 0) {
    throw new Error("nenhum bundle kind: storefront");
  }
  const paths = marketplacePaths();
  const claude = buildClaudeMarketplace(storefronts);
  const cursor = buildCursorMarketplace(storefronts);
  await fs.mkdir(path.dirname(paths.claude), { recursive: true });
  await fs.mkdir(path.dirname(paths.cursor), { recursive: true });
  await fs.writeFile(paths.claude, JSON.stringify(claude, null, 2) + "\n");
  await fs.writeFile(paths.cursor, JSON.stringify(cursor, null, 2) + "\n");
  return { claude, cursor, paths, storefronts };
}

export async function expectedMarketplaces() {
  const storefronts = storefrontBundles(await loadBundleFiles());
  return {
    claude: buildClaudeMarketplace(storefronts),
    cursor: buildCursorMarketplace(storefronts),
    storefronts,
  };
}
