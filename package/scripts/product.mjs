/**
 * Identidade do produto no disco — um lugar só para nome de plugin, autor e versão.
 * Manifestos Claude/Cursor e o CLI leem daqui. Não duplicar string de marca.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const AUTHOR = { name: "Zenrick" };
export const MARKETPLACE_NAME = "zenkit";
export const AGENT_PLUGIN_SCHEMA =
  "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";

/** kit-lite → zenkit-lite. Bundle que não começa com kit- vira zenkit-<nome>. */
export function pluginId(bundleName) {
  const stem = bundleName.startsWith("kit-")
    ? bundleName.slice("kit-".length)
    : bundleName;
  return `zenkit-${stem}`;
}

export async function kitVersion() {
  const raw = await fs.readFile(path.join(ROOT, "package.json"), "utf8");
  return JSON.parse(raw).version;
}

export function storefrontBundles(byName) {
  return [...byName.values()]
    .filter((b) => b.kind === "storefront")
    .sort((a, b) => a.name.localeCompare(b.name));
}
