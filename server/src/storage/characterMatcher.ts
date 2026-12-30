import type { CharacterFile } from '@rps/shared';

function normalizeNameKey(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/["'“”‘’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function slugifyLookupId(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
}

const TITLE_PREFIX_RE =
  /^(?:inspetora?|detetive|agente|dra?|doutora?|prof(?:essora?)?|capitao|capita|comandante|coronel|sargento|tenente|delegad[oa]|sra?|senhora?|mrs?|ms|miss|lord|lady|mestre)\s+/;

function extractNameAliases(rawName: string): string[] {
  const aliases = new Set<string>();
  const full = normalizeNameKey(rawName);
  if (full) aliases.add(full);

  // Outer name without parentheticals: e.g. "Emma Frost (Rainha Branca)" -> "emma frost"
  const outer = normalizeNameKey(rawName.replace(/\([^)]*\)/g, ' '));
  if (outer) {
    aliases.add(outer);
    const withoutTitle = outer.replace(TITLE_PREFIX_RE, '').trim();
    if (withoutTitle && withoutTitle !== outer && withoutTitle.length >= 5) {
      aliases.add(withoutTitle);
    }
  }

  // If outer has quoted nickname like `Henry "Hank" McCoy`, also add `"Hank McCoy"` & `"Henry McCoy"`
  const quoteMatch = rawName.replace(/\([^)]*\)/g, '').match(/^([^"]*?)\s*["“]([^"”]+)["”]\s*(.*)$/);
  if (quoteMatch) {
    const [, first, nick, last] = quoteMatch;
    const nickLast = normalizeNameKey(`${nick} ${last}`);
    const firstLast = normalizeNameKey(`${first} ${last}`);
    if (nickLast) aliases.add(nickLast);
    if (firstLast) aliases.add(firstLast);
  }

  // Parenthetical aliases split by "/" — e.g. "(Sprite / Lince Negra)"
  const parenMatches = rawName.match(/\(([^)]+)\)/g) ?? [];
  for (const pm of parenMatches) {
    const inner = pm.slice(1, -1);
    for (const part of inner.split('/')) {
      const k = normalizeNameKey(part);
      if (k.length >= 4) aliases.add(k);
    }
  }
  return Array.from(aliases);
}

/**
 * Matches a GMD/SCM-referenced NPC (by id or name) to an existing character in the campaign
 * so we never create duplicate stub files (e.g. `robert_bobby_drake_homem_de_gelo` alongside
 * `robert_bobby_drake_homem_de_gelo_iceman`, or `npc_emma_frost` alongside `emma_frost_rainha_branca`).
 */
export function matchExistingCharacter<T extends Pick<CharacterFile, 'id' | 'name'>>(
  characters: T[],
  candidateId?: string,
  candidateName?: string
): T | undefined {
  const slugCand = candidateId ? slugifyLookupId(candidateId) : '';
  if (slugCand) {
    const exactId = characters.find((c) => c.id === slugCand);
    if (exactId) return exactId;
  }

  const candAliases = new Set<string>();
  if (candidateName) {
    for (const a of extractNameAliases(candidateName)) candAliases.add(a);
  }
  if (candidateId) {
    const strippedId = candidateId.replace(/^npc[_-]/i, '');
    const k = normalizeNameKey(strippedId);
    if (k.length >= 4) candAliases.add(k);
  }

  // 1. Exact full-name, outer-name, nickname, or parenthetical alias match
  if (candAliases.size > 0) {
    for (const ch of characters) {
      const chAliases = extractNameAliases(ch.name);
      if (chAliases.some((a) => candAliases.has(a))) {
        return ch;
      }
    }
  }

  // 2. Prefix/superset ID match on underscore boundaries (e.g. truncated or shortened slug from SCM)
  const strippedSlug = slugCand.replace(/^npc_/, '');
  if (strippedSlug.length >= 10) {
    const byPrefix = characters.find(
      (c) =>
        c.id.startsWith(`${strippedSlug}_`) ||
        strippedSlug.startsWith(`${c.id}_`)
    );
    if (byPrefix) return byPrefix;
  }

  return undefined;
}
