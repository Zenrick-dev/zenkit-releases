/**
 * Content rules that travel with a skill wherever it ships: the public core
 * (checked by doctor) or a paid pack (checked by `zenkit layer pack --bundle`).
 */

/** Skills whose output is legal or tax material: they must carry a validity stamp. */
export const STAMPED = ["negocio-fiscal", "negocio-privacidade"];
export const STAMP_RE = /legisla[cç][aã]o[^.]{0,80}agosto de 2026/i;

/** Problems in a stamped skill's SKILL.md; empty when it is fine. */
export function stampProblems(name, body) {
  const problems = [];
  if (!STAMP_RE.test(body)) problems.push(`${name} sem carimbo "agosto de 2026"`);
  if (!(/rascunho/i.test(body) && /(contador|advogado)/i.test(body))) {
    problems.push(`${name} não manda validar rascunho com contador/advogado`);
  }
  return problems;
}
