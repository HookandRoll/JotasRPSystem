import {
  clampAttachment,
  type BestiaryEntry,
  type CharacterFile,
  type CharacterStatus,
  type CharacterSubStatus,
  type CharacterTier,
  type FactionKind,
  type FactionRelation,
  type FactionStance,
  type FactionState,
  type ImportedConnectionDraft,
  type LocationAccessLevel,
  type LocationCategory,
  type LocationFile,
  type LocationScope,
  type LocationStatus,
  type LoreDocument,
  type SubLocation,
  type ThreatTier,
} from '@rps/shared';
import { slugifyId } from './fileStore.js';

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code)));
}

export async function fetchUrlAsContext(urlStr: string): Promise<{ title: string; content: string; url: string }> {
  let parsed: URL;
  try {
    parsed = new URL(urlStr.trim());
  } catch {
    throw new Error(`URL inválida: "${urlStr}"`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Apenas links HTTP/HTTPS são suportados.');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);

  try {
    const res = await fetch(parsed.toString(), {
      signal: controller.signal,
      headers: {
        'User-Agent': 'RolePlayingSystem-LoreImporter/1.0 (+local)',
        Accept: 'text/html, text/plain, application/json;q=0.9',
      },
    });
    if (!res.ok) {
      throw new Error(`Falha ao baixar URL (HTTP ${res.status})`);
    }
    const contentType = res.headers.get('content-type') || '';
    const raw = await res.text();

    if (contentType.includes('application/json') || contentType.includes('text/plain')) {
      return {
        title: parsed.hostname + parsed.pathname.slice(0, 40),
        content: raw.trim().slice(0, 18_000),
        url: parsed.toString(),
      };
    }

    const titleMatch = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = titleMatch
      ? decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, ' ').trim()
      : parsed.hostname;

    const cleaned = decodeHtmlEntities(
      raw
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
        .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
        .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
        .replace(/<footer[\s\S]*?<\/footer>/gi, ' ')
        .replace(/<(p|div|br|li|h[1-6]|tr)[^>]*>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
    )
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .filter((line) => line.length > 2)
      .join('\n')
      .slice(0, 18_000);

    if (!cleaned) {
      throw new Error('Nenhum texto legível encontrado na página.');
    }

    return { title, content: cleaned, url: parsed.toString() };
  } finally {
    clearTimeout(timer);
  }
}

function normalizeTier(raw: unknown): CharacterTier {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'villain' || s.includes('vil') || s.includes('boss') || s.includes('antag')) return 'villain';
  if (s === 'ally' || s.includes('aliad') || s.includes('mentor')) return 'ally';
  if (s === 'tertiary' || s.includes('terc')) return 'tertiary';
  if (s === 'neutral' || s.includes('neutr')) return 'neutral';
  return 'secondary';
}

function normalizeThreatTier(raw: unknown): ThreatTier | undefined {
  if (raw === undefined || raw === null || String(raw).trim() === '') return undefined;
  const s = String(raw)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
  if (s === 'omega' || s.includes('omega') || s === '5' || s === 'tier 5') return 'omega';
  if (s === 'boss' || s.includes('chefe') || s === '4' || s === 'tier 4') return 'boss';
  if (s === 'elite' || s.includes('elite') || s === '3' || s === 'tier 3') return 'elite';
  if (s === 'trained' || s.includes('operativ') || s.includes('treinad') || s === '2' || s === 'tier 2') return 'trained';
  if (s === 'minion' || s.includes('capanga') || s.includes('mook') || s.includes('tropa') || s === '1' || s === 'tier 1') return 'minion';
  if (s === 'civilian' || s.includes('civil') || s === '0' || s === 'tier 0') return 'civilian';
  return undefined;
}

function normalizeCharacterStatus(raw: unknown): CharacterStatus | undefined {
  if (raw === undefined || raw === null || String(raw).trim() === '') return undefined;
  const s = String(raw)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
  if (s === 'injured' || s.includes('ferid')) return 'injured';
  if (s === 'missing' || s.includes('sumid') || s.includes('desaparec')) return 'missing';
  if (s === 'dead' || s.includes('mort')) return 'dead';
  if (s === 'retired' || s.includes('aposent')) return 'retired';
  if (s === 'active' || s.includes('ativ')) return 'active';
  return undefined;
}

function normalizeCharacterSubStatus(raw: unknown): CharacterSubStatus | undefined {
  if (raw === undefined || raw === null || String(raw).trim() === '') return undefined;
  const s = String(raw)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
  if (s === 'training' || s.includes('trein')) return 'training';
  if (s === 'on_mission' || s.includes('missao') || s.includes('mission')) return 'on_mission';
  if (s === 'recovering' || s.includes('recuper')) return 'recovering';
  if (s === 'captured' || s.includes('captur') || s.includes('preso')) return 'captured';
  if (s === 'in_hiding' || s.includes('escond') || s.includes('fuga') || s.includes('hiding')) return 'in_hiding';
  if (s === 'busy' || s.includes('ocupad') || s.includes('pesquis')) return 'busy';
  if (s === 'unconscious' || s.includes('inconsc') || s.includes('desmai')) return 'unconscious';
  if (s === 'patrolling' || s.includes('patrulh')) return 'patrolling';
  if (s === 'available' || s.includes('disponiv')) return 'available';
  return undefined;
}

function toStringList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((x) => String(x).trim()).filter(Boolean);
  }
  if (typeof raw === 'string' && raw.trim()) {
    return raw
      .split(/[;\n]+/)
      .map((x) => x.replace(/^[-•*]\s*/, '').trim())
      .filter(Boolean);
  }
  return [];
}

function parseJsonCharacterObject(obj: Record<string, unknown>): (Partial<CharacterFile> & { name: string }) | null {
  const dataObj =
    obj.spec === 'chara_card_v2' && typeof obj.data === 'object' && obj.data !== null
      ? (obj.data as Record<string, unknown>)
      : obj;

  const name = typeof dataObj.name === 'string' ? dataObj.name.trim() : '';
  if (!name) return null;

  const hasCharacterFields =
    Boolean(dataObj.appearance) ||
    Boolean(dataObj.description) ||
    Boolean(dataObj.personality) ||
    Boolean(dataObj.speechStyle) ||
    Boolean(dataObj.powersOrTraits) ||
    Boolean(dataObj.role) ||
    Boolean(dataObj.scenario) ||
    Boolean(dataObj.mes_example);

  if (!hasCharacterFields) return null;

  const appearance = String(dataObj.appearance ?? dataObj.description ?? '').trim();
  const personality = String(dataObj.personality ?? '').trim();
  const speechStyle = String(dataObj.speechStyle ?? dataObj.voice ?? '').trim();
  const exampleDialogue = String(dataObj.exampleDialogue ?? dataObj.mes_example ?? '').trim();
  const powersOrTraits = String(dataObj.powersOrTraits ?? dataObj.powers ?? '').trim();
  const weaknesses = String(dataObj.weaknesses ?? '').trim();
  const backstory = String(dataObj.backstory ?? dataObj.scenario ?? '').trim();
  const actingSubtext = String(dataObj.actingSubtext ?? dataObj.subtext ?? '').trim();
  const goals = toStringList(dataObj.goals);
  const secrets = toStringList(dataObj.secrets);
  const tags = Array.isArray(dataObj.tags)
    ? dataObj.tags.map((t) => String(t).trim()).filter(Boolean)
    : typeof dataObj.tags === 'string'
      ? dataObj.tags.split(',').map((t) => t.trim()).filter(Boolean)
      : ['importado'];

  const threatTier = normalizeThreatTier(dataObj.threatTier ?? dataObj.threat ?? dataObj.threatLevel);
  const rawThreatLvl = Number(dataObj.threatLevel);
  const threatLevel =
    Number.isFinite(rawThreatLvl) && rawThreatLvl >= 1 && rawThreatLvl <= 10
      ? Math.round(rawThreatLvl)
      : undefined;
  let stats: Record<string, number> | undefined;
  if (typeof dataObj.stats === 'object' && dataObj.stats !== null && !Array.isArray(dataObj.stats)) {
    const parsedStats: Record<string, number> = {};
    for (const [k, v] of Object.entries(dataObj.stats as Record<string, unknown>)) {
      const n = Number(v);
      if (k.trim() && Number.isFinite(n)) {
        parsedStats[k.trim()] = Math.max(1, Math.min(10, Math.round(n)));
      }
    }
    if (Object.keys(parsedStats).length > 0) stats = parsedStats;
  }
  const status = normalizeCharacterStatus(dataObj.status);
  const subStatus = normalizeCharacterSubStatus(dataObj.subStatus ?? dataObj.substatus);
  const subStatusNote = String(dataObj.subStatusNote ?? '').trim().slice(0, 300);
  const rawLoc = String(dataObj.currentLocationId ?? dataObj.locationId ?? '').trim();
  const currentLocationId = rawLoc ? slugifyId(rawLoc, 'loc') : '';

  return {
    id: slugifyId(name, 'npc'),
    name,
    role: String(dataObj.role ?? 'Importado (Template)').trim(),
    tier: normalizeTier(dataObj.tier),
    ...(threatTier ? { threatTier } : {}),
    ...(threatLevel ? { threatLevel } : {}),
    ...(stats ? { stats } : {}),
    ...(status ? { status } : {}),
    ...(subStatus ? { subStatus } : {}),
    ...(subStatusNote ? { subStatusNote } : {}),
    ...(currentLocationId ? { currentLocationId } : {}),
    origin: 'imported',
    appearance: appearance.slice(0, 1500),
    personality: personality.slice(0, 1000),
    speechStyle: speechStyle.slice(0, 600),
    exampleDialogue: exampleDialogue.slice(0, 1200),
    powersOrTraits: powersOrTraits.slice(0, 800),
    weaknesses: weaknesses.slice(0, 600),
    backstory: backstory.slice(0, 1200),
    actingSubtext: actingSubtext.slice(0, 600),
    goals: goals.length > 0 ? goals : backstory ? [backstory.slice(0, 220)] : [],
    secrets,
    tags,
  };
}

function parseMarkdownCharacterTemplate(rawText: string): Array<Partial<CharacterFile> & { name: string }> {
  const blocks = rawText
    .split(/\r?\n---+\r?\n/)
    .map((b) => b.trim())
    .filter(Boolean);

  const parsed: Array<Partial<CharacterFile> & { name: string }> = [];

  for (const block of blocks) {
    const lines = block.split(/\r?\n/);
    let name = '';
    const fields: Record<string, string> = {};
    let currentKey = '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;

      const nameHeader = line.match(/^#{1,3}\s*(?:nome\s*:\s*)?(.+)$/i);
      if (nameHeader && !name) {
        const candidate = nameHeader[1].trim();
        if (candidate && !candidate.includes('---')) {
          name = candidate;
          currentKey = '';
          continue;
        }
      }

      const kv = line.match(/^(?:\*\*)?([a-zA-ZÀ-ÿ\s/_]+?)(?:\*\*)?\s*:\s*(.*)$/);
      if (kv) {
        const keyNorm = kv[1]
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase()
          .trim();
        const val = kv[2].trim();
        if (keyNorm === 'nome' || keyNorm === 'name') {
          name = val;
          currentKey = '';
        } else {
          fields[keyNorm] = val;
          currentKey = keyNorm;
        }
      } else if (currentKey) {
        fields[currentKey] = `${fields[currentKey]} ${line}`.trim();
      }
    }

    const hasTemplateKeys =
      Boolean(fields['aparencia'] || fields['appearance'] || fields['personalidade'] || fields['personality'] || fields['jeito de falar'] || fields['poderes'] || fields['papel']);

    if (name && hasTemplateKeys) {
      const threatTier = normalizeThreatTier(
        fields['nivel de ameaca'] || fields['ameaca'] || fields['threattier'] || fields['threat']
      );
      const status = normalizeCharacterStatus(fields['status']);
      const subStatus = normalizeCharacterSubStatus(fields['substatus'] || fields['sub-status'] || fields['situacao']);
      const subStatusNote = (fields['nota de substatus'] || fields['substatusnote'] || fields['detalhe de status'] || '').slice(0, 300);
      const rawLoc = (fields['local inicial'] || fields['local atual'] || fields['currentlocationid'] || '').trim();
      const currentLocationId = rawLoc ? slugifyId(rawLoc, 'loc') : '';

      parsed.push({
        id: slugifyId(name, 'npc'),
        name,
        role: fields['papel'] || fields['role'] || 'Importado (Template)',
        tier: normalizeTier(fields['categoria'] || fields['tier']),
        ...(threatTier ? { threatTier } : {}),
        ...(status ? { status } : {}),
        ...(subStatus ? { subStatus } : {}),
        ...(subStatusNote ? { subStatusNote } : {}),
        ...(currentLocationId ? { currentLocationId } : {}),
        origin: 'imported',
        appearance: fields['aparencia'] || fields['appearance'] || fields['fisico'] || '',
        personality: fields['personalidade'] || fields['personality'] || '',
        speechStyle: fields['jeito de falar'] || fields['fala'] || fields['speechstyle'] || fields['voz'] || '',
        exampleDialogue: fields['exemplos de fala'] || fields['falas'] || fields['exampledialogue'] || '',
        powersOrTraits: fields['poderes'] || fields['poderes e habilidades'] || fields['powers'] || '',
        weaknesses: fields['fraquezas'] || fields['weaknesses'] || '',
        backstory: fields['historia'] || fields['backstory'] || '',
        actingSubtext:
          fields['subtexto de atuacao'] ||
          fields['subtexto'] ||
          fields['actingsubtext'] ||
          fields['dicas de atuacao'] ||
          '',
        goals: toStringList(fields['objetivos'] || fields['goals']),
        secrets: toStringList(fields['segredos'] || fields['secrets']),
        tags: (fields['tags'] || '')
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
      });
    }
  }

  return parsed;
}

function clampInt(raw: unknown, min: number, max: number, fallback: number): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function normalizeFactionKind(raw: unknown): FactionKind {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'solo_actor' || s.includes('solo')) return 'solo_actor';
  if (s === 'personal_circle' || s.includes('pessoal') || s.includes('circle')) return 'personal_circle';
  return 'faction';
}

function normalizeFactionStance(raw: unknown): FactionStance {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'allied' || s.includes('aliad')) return 'allied';
  if (s === 'friendly' || s.includes('amig')) return 'friendly';
  if (s === 'wary' || s.includes('cautel') || s.includes('desconf')) return 'wary';
  if (s === 'fearful' || s.includes('medo')) return 'fearful';
  if (s === 'hostile' || s.includes('hostil')) return 'hostile';
  return 'neutral';
}

function normalizeFactionRelationStatus(raw: unknown): FactionRelation['status'] {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'allied' || s.includes('aliad')) return 'allied';
  if (s === 'truce' || s.includes('treg')) return 'truce';
  if (s === 'rival') return 'rival';
  if (s === 'at_war' || s.includes('guerra') || s.includes('war')) return 'at_war';
  if (s === 'fearful' || s.includes('medo')) return 'fearful';
  return 'neutral';
}

function resolveCanonicalCharacterName(rawName: string, characterNames: string[]): string {
  const trimmed = rawName.trim();
  if (!trimmed) return '';
  if (trimmed.toLowerCase() === 'player' || trimmed.toLowerCase() === 'jogador') return 'player';
  const low = trimmed.toLowerCase();
  const exact = characterNames.find((n) => n.toLowerCase() === low);
  if (exact) return exact;
  const partialMatches = characterNames.filter(
    (n) => n.toLowerCase().includes(low) || low.includes(n.toLowerCase())
  );
  if (partialMatches.length === 1) return partialMatches[0];
  return trimmed;
}

function parseJsonFactionObject(obj: Record<string, unknown>, characterNames: string[]): FactionState | null {
  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  if (!name) return null;

  const rawMembers = Array.isArray(obj.memberIds)
    ? obj.memberIds
    : Array.isArray(obj.memberNames)
      ? obj.memberNames
      : Array.isArray(obj.members)
        ? obj.members
        : [];
  const memberIds = rawMembers
    .map((m) => resolveCanonicalCharacterName(String(m ?? ''), characterNames))
    .filter(Boolean);

  const rawMinions = Array.isArray(obj.minionIds)
    ? obj.minionIds
    : Array.isArray(obj.minions)
      ? obj.minions
      : Array.isArray(obj.bestiaryIds)
        ? obj.bestiaryIds
        : [];
  const minionIds = rawMinions
    .map((m) => slugifyId(String(m ?? ''), 'mook'))
    .filter(Boolean);

  const rawFactionRels = Array.isArray(obj.factionRelations) ? obj.factionRelations : [];
  const factionRelations: FactionRelation[] = rawFactionRels
    .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
    .map((item) => {
      const target = String(item.targetFactionId ?? item.target ?? '').trim();
      if (!target) return null;
      return {
        targetFactionId: slugifyId(target, 'fac'),
        status: normalizeFactionRelationStatus(item.status),
        note: String(item.note ?? '').trim().slice(0, 400),
      };
    })
    .filter((r): r is FactionRelation => r !== null);

  return {
    id: slugifyId(typeof obj.id === 'string' && obj.id.trim() ? obj.id : name, 'fac'),
    name: name.slice(0, 140),
    kind: normalizeFactionKind(obj.kind),
    leader: resolveCanonicalCharacterName(String(obj.leader ?? ''), characterNames).slice(0, 140),
    territory: String(obj.territory ?? '').trim().slice(0, 240),
    ideology: String(obj.ideology ?? '').trim().slice(0, 500),
    memberIds,
    minionIds,
    power: clampInt(obj.power, 1, 10, 5),
    influence: clampInt(obj.influence, 0, 10, 5),
    stanceTowardPlayer: normalizeFactionStance(obj.stanceTowardPlayer),
    currentGoal: String(obj.currentGoal ?? '').trim().slice(0, 400),
    currentActivity: String(obj.currentActivity ?? '').trim().slice(0, 400),
    reactionToPlayer: String(obj.reactionToPlayer ?? '').trim().slice(0, 400),
    factionRelations,
    recentEvents: toStringList(obj.recentEvents).slice(0, 10),
  };
}

function parseJsonRelationObject(
  obj: Record<string, unknown>,
  characterNames: string[]
): ImportedConnectionDraft | null {
  const rawFrom = String(obj.fromName ?? obj.from ?? obj.fromId ?? '').trim();
  const rawTo = String(obj.toName ?? obj.to ?? obj.toId ?? '').trim();
  const fromName = resolveCanonicalCharacterName(rawFrom, characterNames);
  const toName = resolveCanonicalCharacterName(rawTo, characterNames);
  if (!fromName || !toName || fromName.toLowerCase() === toName.toLowerCase()) return null;

  const rawAttachment = clampInt(obj.attachment, 0, 20, 0);
  const isRomantic = Boolean(obj.isRomantic) || rawAttachment > 10;
  const attachment = clampAttachment(rawAttachment, isRomantic);

  const historyBasis = Array.isArray(obj.history)
    ? obj.history.map((h) => String(h).trim()).filter(Boolean).join(' · ')
    : String(obj.historyBasis ?? obj.history ?? '').trim();

  return {
    fromName,
    toName,
    label: String(obj.label ?? 'Conhecido').trim().slice(0, 100) || 'Conhecido',
    affinity: clampInt(obj.affinity, -10, 10, 0),
    trust: clampInt(obj.trust, -10, 10, 0),
    tension: clampInt(obj.tension, 0, 10, 0),
    fear: clampInt(obj.fear, 0, 10, 0),
    respect: clampInt(obj.respect, -10, 10, 0),
    attachment,
    isRomantic,
    summary: String(obj.summary ?? '').trim().slice(0, 500),
    historyBasis: historyBasis.slice(0, 500),
  };
}

function parseJsonBestiaryObject(obj: Record<string, unknown>): BestiaryEntry | null {
  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  if (!name) return null;
  const rawFaction = String(obj.factionId ?? obj.faction ?? '').trim();
  const yzeHintRaw = obj.yzeModifierHint ?? obj.yzeModifier;
  const yzeModifierHint =
    yzeHintRaw !== undefined && yzeHintRaw !== null && String(yzeHintRaw).trim() !== ''
      ? clampInt(yzeHintRaw, -5, 3, 0)
      : undefined;

  const rawThreatLvl = Number(obj.threatLevel);
  const threatLevel =
    Number.isFinite(rawThreatLvl) && rawThreatLvl >= 1 && rawThreatLvl <= 10
      ? Math.round(rawThreatLvl)
      : undefined;
  const rawCon = Number(obj.constitution);
  const constitution =
    Number.isFinite(rawCon) && rawCon >= 1 && rawCon <= 10
      ? Math.round(rawCon)
      : undefined;

  return {
    id: slugifyId(typeof obj.id === 'string' && obj.id.trim() ? obj.id : name, 'mook'),
    name: name.slice(0, 140),
    factionId: rawFaction ? slugifyId(rawFaction, 'fac') : '',
    threatTier: normalizeThreatTier(obj.threatTier ?? obj.threat ?? obj.tier) ?? 'minion',
    ...(threatLevel ? { threatLevel } : {}),
    ...(constitution ? { constitution } : {}),
    role: String(obj.role ?? 'Capanga / Tropa').trim().slice(0, 120) || 'Capanga / Tropa',
    description: String(obj.description ?? obj.appearance ?? '').trim().slice(0, 600),
    equipmentOrPowers: String(obj.equipmentOrPowers ?? obj.powersOrTraits ?? obj.equipment ?? '').trim().slice(0, 600),
    tactics: String(obj.tactics ?? '').trim().slice(0, 500),
    weaknesses: String(obj.weaknesses ?? '').trim().slice(0, 500),
    ...(yzeModifierHint !== undefined ? { yzeModifierHint } : {}),
    tags: Array.isArray(obj.tags)
      ? obj.tags.map((t) => String(t).trim()).filter(Boolean)
      : typeof obj.tags === 'string'
        ? obj.tags.split(',').map((t) => t.trim()).filter(Boolean)
        : ['capanga'],
  };
}

function normalizeLocationScope(raw: unknown): LocationScope {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'agnostic' || s.includes('agnost')) return 'agnostic';
  return 'canonical';
}

function normalizeLocationCategory(raw: unknown): LocationCategory {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'hq_base' || s.includes('base') || s.includes('hq')) return 'hq_base';
  if (s === 'secret_facility' || s.includes('secret') || s.includes('lab')) return 'secret_facility';
  if (s === 'city_landmark' || s.includes('city') || s.includes('landmark') || s.includes('urban')) return 'city_landmark';
  if (s === 'wilderness' || s.includes('wild') || s.includes('ilha') || s.includes('ermo')) return 'wilderness';
  if (s === 'transit' || s.includes('nave') || s.includes('transit') || s.includes('veic')) return 'transit';
  return 'other';
}

function normalizeLocationAccessLevel(raw: unknown): LocationAccessLevel {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'secret' || s.includes('secret')) return 'secret';
  if (s === 'restricted' || s.includes('restrit')) return 'restricted';
  return 'public';
}

function normalizeLocationStatus(raw: unknown): LocationStatus {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'damaged' || s.includes('danif')) return 'damaged';
  if (s === 'compromised' || s.includes('compromet')) return 'compromised';
  if (s === 'under_lockdown' || s.includes('lockdown')) return 'under_lockdown';
  if (s === 'abandoned' || s.includes('abandon')) return 'abandoned';
  if (s === 'destroyed' || s.includes('destru')) return 'destroyed';
  return 'intact';
}

function parseJsonSubLocationObject(obj: Record<string, unknown>): SubLocation | null {
  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  if (!name) return null;
  return {
    id: slugifyId(typeof obj.id === 'string' && obj.id.trim() ? obj.id : name, 'sub'),
    name: name.slice(0, 120),
    floorOrWing: String(obj.floorOrWing ?? '').trim().slice(0, 120),
    accessLevel: normalizeLocationAccessLevel(obj.accessLevel),
    status: normalizeLocationStatus(obj.status),
    description: String(obj.description ?? '').trim().slice(0, 800),
    atmosphere: String(obj.atmosphere ?? '').trim().slice(0, 400),
    currentState: String(obj.currentState ?? '').trim().slice(0, 300),
    notableObjects: toStringList(obj.notableObjects).slice(0, 15),
    typicalOccupants: toStringList(obj.typicalOccupants).slice(0, 15),
  };
}

function parseJsonLocationObject(obj: Record<string, unknown>): Omit<LocationFile, 'updatedAt'> | null {
  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  if (!name) return null;
  const connected = Array.isArray(obj.connectedLocationIds)
    ? obj.connectedLocationIds.map((c) => slugifyId(String(c ?? ''), 'loc')).filter(Boolean)
    : [];
  const subLocations = Array.isArray(obj.subLocations)
    ? obj.subLocations
        .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
        .map(parseJsonSubLocationObject)
        .filter((s): s is SubLocation => s !== null)
    : [];
  return {
    id: slugifyId(typeof obj.id === 'string' && obj.id.trim() ? obj.id : name, 'loc'),
    name: name.slice(0, 140),
    scope: normalizeLocationScope(obj.scope),
    category: normalizeLocationCategory(obj.category),
    region: String(obj.region ?? '').trim().slice(0, 200),
    controlledBy: String(obj.controlledBy ?? '').trim().slice(0, 180),
    accessLevel: normalizeLocationAccessLevel(obj.accessLevel),
    status: normalizeLocationStatus(obj.status),
    description: String(obj.description ?? '').trim().slice(0, 1200),
    atmosphere: String(obj.atmosphere ?? '').trim().slice(0, 600),
    currentState: String(obj.currentState ?? 'Normal').trim().slice(0, 300) || 'Normal',
    features: toStringList(obj.features).slice(0, 12),
    subLocations,
    hiddenCues: String(obj.hiddenCues ?? '').trim().slice(0, 600),
    secrets: toStringList(obj.secrets).slice(0, 10),
    connectedLocationIds: connected,
    notableFacts: toStringList(obj.notableFacts).slice(0, 10),
    tags: Array.isArray(obj.tags)
      ? obj.tags.map((t) => String(t).trim()).filter(Boolean)
      : typeof obj.tags === 'string'
        ? obj.tags.split(',').map((t) => t.trim()).filter(Boolean)
        : ['local'],
  };
}

export type ParsedUploadResult =
  | { kind: 'character'; character: Partial<CharacterFile> & { name: string } }
  | {
      kind: 'characters_batch';
      characters: Array<Partial<CharacterFile> & { name: string }>;
      factions?: FactionState[];
      relations?: ImportedConnectionDraft[];
      bestiary?: BestiaryEntry[];
      locations?: Array<Omit<LocationFile, 'updatedAt'>>;
    }
  | { kind: 'bestiary_batch'; bestiary: BestiaryEntry[] }
  | { kind: 'locations_batch'; locations: Array<Omit<LocationFile, 'updatedAt'>> }
  | { kind: 'lore'; lore: Omit<LoreDocument, 'id' | 'createdAt' | 'updatedAt'> };

/**
 * Smart parser supporting:
 * 1) RPS Character Batch JSON (`{ "characters": [...], "factions"?: [...], "relations"?: [...], "bestiary"?: [...] }` or `[...]`)
 * 2) Standalone RPS Bestiary JSON (`{ "bestiary": [...] }`)
 * 3) Single RPS Character JSON or SillyTavern Character Card v1/v2 (including `mes_example`)
 * 4) RPS Structured Markdown Template (single or multi-character separated by `---`)
 * 5) Generic Lore documents (`.md`, `.txt`, `.json`)
 */
export function parseUploadedFile(filename: string, rawText: string): ParsedUploadResult {
  const baseTitle = filename.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Documento Importado';
  const trimmed = rawText.trim();

  // Strip accidental markdown ```json fences if pasted from another AI
  const maybeJson = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();

  if (maybeJson.startsWith('{') || maybeJson.startsWith('[')) {
    try {
      const json = JSON.parse(maybeJson) as unknown;

      // Batch array `[ { name, ... }, ... ]`
      if (Array.isArray(json)) {
        const chars = json
          .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
          .map(parseJsonCharacterObject)
          .filter((c): c is Partial<CharacterFile> & { name: string } => c !== null);
        if (chars.length > 0) {
          return chars.length === 1
            ? { kind: 'character', character: chars[0] }
            : { kind: 'characters_batch', characters: chars };
        }
      }

      if (typeof json === 'object' && json !== null) {
        const obj = json as Record<string, unknown>;
        const rawBestiary = Array.isArray(obj.bestiary)
          ? obj.bestiary
          : Array.isArray(obj.mooks)
            ? obj.mooks
            : Array.isArray(obj.minions)
              ? obj.minions
              : [];
        const rawLocations = Array.isArray(obj.locations) ? obj.locations : [];
        const hasBatchKeys =
          Array.isArray(obj.characters) ||
          Array.isArray(obj.factions) ||
          Array.isArray(obj.relations) ||
          Array.isArray(obj.characterConnections) ||
          rawBestiary.length > 0 ||
          rawLocations.length > 0;

        // Batch wrapper `{ "characters": [ ... ], "factions"?: [ ... ], "relations"?: [ ... ], "bestiary"?: [ ... ], "locations"?: [ ... ] }`
        if (hasBatchKeys) {
          const chars = Array.isArray(obj.characters)
            ? obj.characters
                .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
                .map(parseJsonCharacterObject)
                .filter((c): c is Partial<CharacterFile> & { name: string } => c !== null)
            : [];
          const charNames = chars.map((c) => c.name);

          const factions = Array.isArray(obj.factions)
            ? obj.factions
                .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
                .map((item) => parseJsonFactionObject(item, charNames))
                .filter((f): f is FactionState => f !== null)
            : [];

          const rawRels = Array.isArray(obj.relations)
            ? obj.relations
            : Array.isArray(obj.characterConnections)
              ? obj.characterConnections
              : [];
          const relations = rawRels
            .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
            .map((item) => parseJsonRelationObject(item, charNames))
            .filter((r): r is ImportedConnectionDraft => r !== null);

          const bestiary = rawBestiary
            .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
            .map(parseJsonBestiaryObject)
            .filter((b): b is BestiaryEntry => b !== null);

          const locations = rawLocations
            .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
            .map(parseJsonLocationObject)
            .filter((l): l is Omit<LocationFile, 'updatedAt'> => l !== null);

          // Auto-link bestiary entries with factionId into matching faction.minionIds
          if (bestiary.length > 0 && factions.length > 0) {
            const facById = new Map(factions.map((f) => [f.id, f]));
            for (const entry of bestiary) {
              if (entry.factionId) {
                const fac = facById.get(entry.factionId);
                if (fac && !fac.minionIds.includes(entry.id)) {
                  fac.minionIds.push(entry.id);
                }
              }
            }
          }

          if (chars.length === 0 && factions.length === 0 && relations.length === 0 && bestiary.length === 0 && locations.length > 0) {
            return { kind: 'locations_batch', locations };
          }

          if (chars.length === 0 && factions.length === 0 && relations.length === 0 && bestiary.length > 0 && locations.length === 0) {
            return { kind: 'bestiary_batch', bestiary };
          }

          if (chars.length > 0 || factions.length > 0 || relations.length > 0 || bestiary.length > 0 || locations.length > 0) {
            if (chars.length === 1 && factions.length === 0 && relations.length === 0 && bestiary.length === 0 && locations.length === 0) {
              return { kind: 'character', character: chars[0] };
            }
            return {
              kind: 'characters_batch',
              characters: chars,
              ...(factions.length > 0 ? { factions } : {}),
              ...(relations.length > 0 ? { relations } : {}),
              ...(bestiary.length > 0 ? { bestiary } : {}),
              ...(locations.length > 0 ? { locations } : {}),
            };
          }
        }

        // Single character JSON or SillyTavern Card
        const single = parseJsonCharacterObject(obj);
        if (single) {
          return { kind: 'character', character: single };
        }
      }
    } catch {
      // Not valid JSON; try Markdown template below
    }
  }

  // Try structured Markdown Character Template (single or multi-character)
  const mdChars = parseMarkdownCharacterTemplate(trimmed);
  if (mdChars.length === 1) {
    return { kind: 'character', character: mdChars[0] };
  }
  if (mdChars.length > 1) {
    return { kind: 'characters_batch', characters: mdChars };
  }

  return {
    kind: 'lore',
    lore: {
      title: baseTitle,
      category: 'world',
      sourceType: 'file',
      sourceRef: filename,
      content: trimmed.slice(0, 24_000),
      includeInNarrator: true,
    },
  };
}
