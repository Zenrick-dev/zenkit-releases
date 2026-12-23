#!/usr/bin/env node
/**
 * validate-bundles.mjs — um bundle que cita skill inexistente tem de reprovar.
 * Sem isso o manifesto apodrece em silêncio (docs/bundles.md).
 */
import { validateBundles } from "./bundle.mjs";

const { problemas, count } = await validateBundles();
if (problemas.length > 0) {
  console.error(`⛔ ${problemas.length} problema(s) em ${count} bundles:\n`);
  for (const p of problemas) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`✅ ${count} bundles válidos (nome, includes, skills e agentes existem).`);
