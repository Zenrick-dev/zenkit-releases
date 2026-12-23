/**
 * Always-on core of the NexusCore global ruleset (DEM-ZEN-PER-22).
 *
 * The full ruleset (~32 KB, ~9k tokens) used to ride in ~/.claude/CLAUDE.md and
 * ~/.codex/AGENTS.md, i.e. in every turn of every session. Only the sections an
 * agent needs on every turn stay inline; every other section is listed by title
 * with a pointer to the canonical copy in NexusCore, so no rule disappears.
 *
 * Selection is by heading-title prefix. A kept heading carries its body until the
 * next heading of the same or higher level. If any expected heading is missing
 * (the source was renamed or restructured), the caller gets `null` and must fall
 * back to the full text: losing a rule silently is worse than a bigger file.
 *
 * Sections may ship an `<!-- inline-summary -->` block in rules/ruleset.source.md;
 * the generator must not paraphrase rules — only extract that block (DEM-NEX-FEA-257).
 */

export const RULESET_CORE_HEADINGS = Object.freeze([
  "Precedência",
  "Proporcionalidade",
  "8. Segurança",
  "9. Privacidade",
  "13. Code Review",
  // Without it inline, agents read a billing-blocked Actions check as BLOCKED and
  // stall asking for a top-up that will never happen (DEM-ZEN-BUG-201).
  "14. Portão de qualidade",
  // Map summary lives in source inline-summary; agents resolve full map via NexusCore (DEM-NEX-FEA-257).
  "15. Deploy & Integrações",
  "Regras",
  "Contrato de sessão MCP",
  "Proveniência por provider",
]);

const HEADING = /^(#{2,4}) (.+?)\s*$/gm;
const INLINE_SUMMARY_RE =
  /<!--\s*inline-summary\s*-->([\s\S]*?)<!--\s*\/inline-summary\s*-->/;
const RULE_SLUG_RE = /<!--\s*rule:\s*(\S+)/g;

/** @param {string} markdown */
export function countSummaryBullets(markdown) {
  const m = markdown.match(INLINE_SUMMARY_RE);
  if (!m) return 0;
  return m[1].split("\n").filter((line) => /^-\s+/.test(line.trim())).length;
}

/** @param {string} sectionText @param {string} [sourcePrefix] text before this section */
function ruleSlugForSection(sectionText, sourcePrefix = "") {
  const inSection = /<!--\s*rule:\s*(\S+)/.exec(sectionText)?.[1];
  if (inSection) return inSection;
  const matches = [...sourcePrefix.matchAll(RULE_SLUG_RE)];
  return matches.length ? matches[matches.length - 1][1] : null;
}

/** @param {string | null} slug */
function fullTextPointer(slug) {
  const target = slug ? `agents/rule/${slug}` : "agents/ruleset";
  return `> Texto completo: NexusCore \`${target}\` ou \`search_memory\`.`;
}

/**
 * @param {string} sectionText heading line + body
 * @param {string} [sourcePrefix] full source text before `sectionText` (for nested #### headings)
 * @returns {string}
 */
export function applyInlineSummaryFromSource(sectionText, sourcePrefix = "") {
  const match = sectionText.match(INLINE_SUMMARY_RE);
  if (!match) {
    return sectionText.replace(/\n<!-- rule:[\s\S]*$/m, "").trimEnd();
  }
  const titleLine = sectionText.split("\n").find((l) => /^#{2,4}\s/.test(l))?.trim();
  const summary = match[1].trimEnd();
  const slug = ruleSlugForSection(sectionText, sourcePrefix);
  const parts = [titleLine, "", summary, "", fullTextPointer(slug)].filter((p) => p !== undefined);
  return parts.join("\n").trimEnd();
}

function parseHeadings(text) {
  const heads = [];
  for (const m of text.matchAll(HEADING)) {
    heads.push({ level: m[1].length, title: m[2], start: m.index });
  }
  for (let i = 0; i < heads.length; i++) {
    const next = heads.slice(i + 1).find((h) => h.level <= heads[i].level);
    heads[i].end = next ? next.start : text.length;
  }
  return heads;
}

function shortRuleLabel(title) {
  const stripped = title.replace(/\s*\(parcial:[^)]*\)/i, "").trim();
  const m = /^(\d+[a-z]?)\.\s*(.+)$/.exec(stripped);
  if (!m) return stripped;
  let name = m[2].replace(/\s*\([^)]*\)\s*$/, "").split(/\s+—/)[0].trim();
  if (name.length > 28) name = `${name.slice(0, 27)}…`;
  return `${m[1]} ${name}`;
}

function compactOmittedPointer(omitted) {
  const labels = omitted.map(shortRuleLabel);
  const list = labels.length ? labels.join("; ") : "demais regras do ruleset";
  return (
    "### Demais seções (fora do contexto de todo turno)\n\n" +
    `${list}. Consulte antes de agir no tema. Texto completo: NexusCore \`agents/ruleset\` ou \`agents/rule/<n>\`, via \`search_memory\`.`
  );
}

/**
 * @param {string} source full ruleset markdown
 * @param {readonly string[]} keep heading-title prefixes to keep inline
 * @returns {string | null} core markdown, or null when a kept heading is missing
 */
export function extractRulesetCore(source, keep = RULESET_CORE_HEADINGS) {
  const heads = parseHeadings(source);
  const keptMeta = [];
  for (const prefix of keep) {
    const head = heads.find((h) => h.title.startsWith(prefix));
    if (!head) return null;
    keptMeta.push({ head, prefix });
  }
  keptMeta.sort((a, b) => a.head.start - b.head.start);
  const kept = keptMeta.map((m) => m.head);

  const inKept = (h) => kept.some((k) => h.start >= k.start && h.start < k.end);
  const hasKeptChild = (h) => kept.some((k) => k.start > h.start && k.start < h.end);
  const omitted = heads
    .filter((h) => h.level === 3 && !inKept(h))
    .map((h) => (hasKeptChild(h) ? `${h.title} (parcial: o essencial está acima)` : h.title));

  const body = keptMeta
    .map(({ head }) =>
      applyInlineSummaryFromSource(
        source.slice(head.start, head.end).trimEnd(),
        source.slice(0, head.start),
      ),
    )
    .join("\n\n");
  return `${body}\n\n${compactOmittedPointer(omitted)}\n`;
}

/** Level-2 headings of a ruleset body, in document order. */
export function levelTwoHeadings(markdown) {
  return [...markdown.matchAll(/^## (.+?)\s*$/gm)].map((m) => m[1].trim());
}

/**
 * Sections present in the source but missing from a generated carrier
 * (CLAUDE.md / AGENTS.md). A carrier regenerated from an older master silently
 * drops whole rules: §2a was missing from AGENTS.md for two weeks (2026-12).
 *
 * @param {string} source rendered master rule
 * @param {string} carrier generated CLAUDE.md / AGENTS.md
 * @returns {string[]} missing heading titles
 */
export function missingHeadings(source, carrier) {
  const have = new Set(levelTwoHeadings(carrier));
  return levelTwoHeadings(source).filter((h) => !have.has(h));
}
