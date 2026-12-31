import { z } from 'zod';

export const CharacterTierSchema = z.enum([
  'secondary',
  'tertiary',
  'villain',
  'ally',
  'neutral',
]);
export type CharacterTier = z.infer<typeof CharacterTierSchema>;

export const ThreatTierSchema = z.enum([
  'civilian',
  'minion',
  'trained',
  'elite',
  'boss',
  'omega',
]);
export type ThreatTier = z.infer<typeof ThreatTierSchema>;

export const THREAT_TIER_META: Record<
  ThreatTier,
  { label: string; yzeModifier: number; dndDc: number; summary: string }
> = {
  civilian: {
    label: 'Tier 0 · Civil',
    yzeModifier: 1,
    dndDc: 8,
    summary: 'Não-combatente ou alvo comum; cai ou recua facilmente sob pressão.',
  },
  minion: {
    label: 'Tier 1 · Capanga',
    yzeModifier: 0,
    dndDc: 10,
    summary: 'Tropa básica / mook; perigoso em grupo, mas 1 sucesso forte costuma neutralizar.',
  },
  trained: {
    label: 'Tier 2 · Operativo',
    yzeModifier: -1,
    dndDc: 13,
    summary: 'Soldado treinado, novato com poderes ou especialista tático; exige foco.',
  },
  elite: {
    label: 'Tier 3 · Elite',
    yzeModifier: -2,
    dndDc: 16,
    summary: 'Veterano, mercenário letal ou mutante de alto calibre; combate duro e arriscado.',
  },
  boss: {
    label: 'Tier 4 · Chefe',
    yzeModifier: -3,
    dndDc: 18,
    summary: 'Líder de facção ou ameaça maior; exige tática, trabalho em equipe ou Push Roll.',
  },
  omega: {
    label: 'Tier 5 · Ômega',
    yzeModifier: -4,
    dndDc: 20,
    summary: 'Força cataclísmica / Nível Ômega; confronto direto sem preparo pode ser fatal.',
  },
};

export const THREAT_LEVEL_META: Record<
  number,
  { label: string; shortLabel: string; yzeModifier: number; dndDc: number; baseSuccesses: number; summary: string }
> = {
  1: { label: 'Tier 1 · Abaixo / Civil', shortLabel: 'T1 Civil', yzeModifier: 1, dndDc: 8, baseSuccesses: 1, summary: 'Não-combatente ou alvo frágil; cai ou recua em 1 sucesso.' },
  2: { label: 'Tier 2 · Humano / Capanga', shortLabel: 'T2 Capanga', yzeModifier: 0, dndDc: 10, baseSuccesses: 1, summary: 'Humano comum ou tropa básica; 1 sucesso forte neutraliza.' },
  3: { label: 'Tier 3 · Ápice Humano', shortLabel: 'T3 Ápice', yzeModifier: -1, dndDc: 13, baseSuccesses: 2, summary: 'Soldado de elite, atleta/artista marcial de ponta (ex: Capitão, Demolidor).' },
  4: { label: 'Tier 4 · Sobre-humano Baixo', shortLabel: 'T4 Sobre-h. Baixo', yzeModifier: -1, dndDc: 15, baseSuccesses: 3, summary: 'Herói/vilão sobre-humano ágil ou reforçado (ex: Homem-Aranha base).' },
  5: { label: 'Tier 5 · Sobre-humano Médio', shortLabel: 'T5 Sobre-h. Médio', yzeModifier: -2, dndDc: 16, baseSuccesses: 5, summary: 'Força 10–50t ou regenerador pesado (ex: Luke Cage, Wolverine, Mercúrio).' },
  6: { label: 'Tier 6 · Sobre-humano Alto', shortLabel: 'T6 Sobre-h. Alto', yzeModifier: -2, dndDc: 18, baseSuccesses: 7, summary: 'Tanque 50–100t ou mestre supremo (ex: Colossus, Coisa, Doutor Destino).' },
  7: { label: 'Tier 7 · Classe 100+ / Alfa', shortLabel: 'T7 Classe 100+', yzeModifier: -3, dndDc: 19, baseSuccesses: 9, summary: 'Força 100t+ ou psiônico alfa (ex: Thor base, Mulher-Hulk, Emma Frost).' },
  8: { label: 'Tier 8 · Planetário / Ômega', shortLabel: 'T8 Ômega', yzeModifier: -3, dndDc: 20, baseSuccesses: 12, summary: 'Ameaça massiva/imparável (ex: Hulk em fúria, Juggernaut, Professor X).' },
  9: { label: 'Tier 9 · Estelar / Cósmico', shortLabel: 'T9 Cósmico', yzeModifier: -4, dndDc: 22, baseSuccesses: 15, summary: 'Poder estelar/cósmico (ex: Thanos, Galactus, Surfista Prateado).' },
  10: { label: 'Tier 10 · Abstrato / Primordial', shortLabel: 'T10 Abstrato', yzeModifier: -5, dndDc: 25, baseSuccesses: 20, summary: 'Entidade conceitual além de métricas convencionais (ex: Eternidade, Beyonder).' },
};

export const LEGACY_THREAT_TO_LEVEL: Record<ThreatTier, number> = {
  civilian: 1,
  minion: 2,
  trained: 3,
  elite: 5,
  boss: 7,
  omega: 9,
};

export const ATTRIBUTE_SCALE_LABELS_1_10: Record<string, Record<number, string>> = {
  forca: {
    1: 'Abaixo do Normal',
    2: 'Humano Comum (1–2x peso)',
    3: 'Ápice Humano (~500kg)',
    4: 'Sobre-humano Baixo (até 10t)',
    5: 'Sobre-humano Médio (10–50t)',
    6: 'Sobre-humano Alto (50–100t)',
    7: 'Classe 100+ (100t+)',
    8: 'Planetário / Colossal',
    9: 'Estelar / Cósmico',
    10: 'Incalculável / Abstrato',
  },
  agilidade: {
    1: 'Abaixo do Normal',
    2: 'Humano Comum (~45 km/h)',
    3: 'Ápice Humano / Acrobata',
    4: 'Subsônico (até 1.200 km/h)',
    5: 'Supersônico (Mach 1–5)',
    6: 'Hipersônico (Mach 5+)',
    7: 'Relativístico',
    8: 'Velocidade da Luz',
    9: 'Mais Rápido que a Luz (FTL)',
    10: 'Onipresente / Instantâneo',
  },
  mente: {
    1: 'Prejudicado / Instintivo',
    2: 'Normal',
    3: 'Dotado / Treinado',
    4: 'Gênio / Telepatia Curta',
    5: 'Supergênio',
    6: 'Intelecto Supremo',
    7: 'Psiônico Alfa / Cósmico',
    8: 'Psiônico Ômega',
    9: 'Onisciente Local / Cósmico',
    10: 'Onisciente',
  },
  constituicao: {
    1: 'Frágil',
    2: 'Normal',
    3: 'Ápice Humano / Condicionado',
    4: 'Blindado / Reforçado',
    5: 'À Prova de Balas / Regenerador',
    6: 'Super-Resistente',
    7: 'Quase Invulnerável',
    8: 'Invulnerável (Planetário)',
    9: 'Imortal / Cósmico',
    10: 'Indestrutível / Conceitual',
  },
  presenca: {
    1: 'Apagado / Inseguro',
    2: 'Humano Comum',
    3: 'Carismático / Ápice Social',
    4: 'Imponente / Magnético',
    5: 'Líder Inspirador / Temido',
    6: 'Soberano / Amedrontador',
    7: 'Terror Vivo / Majestade',
    8: 'Aura Divina / Cataclísmica',
    9: 'Presença Cósmica / Avatar',
    10: 'Absoluta / Primordial',
  },
};

export function getAttributeScaleLabel(attrKey: string, value: number): string {
  const norm = attrKey
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
  const clamped = Math.max(1, Math.min(10, Math.round(value)));
  const bucket =
    norm.includes('forc') ? ATTRIBUTE_SCALE_LABELS_1_10.forca
      : norm.includes('agil') || norm.includes('speed') || norm.includes('veloc') ? ATTRIBUTE_SCALE_LABELS_1_10.agilidade
        : norm.includes('ment') || norm.includes('intel') ? ATTRIBUTE_SCALE_LABELS_1_10.mente
          : norm.includes('const') || norm.includes('durab') || norm.includes('vigor') ? ATTRIBUTE_SCALE_LABELS_1_10.constituicao
            : norm.includes('presen') || norm.includes('caris') ? ATTRIBUTE_SCALE_LABELS_1_10.presenca
              : undefined;
  return bucket?.[clamped] ?? `Nível ${clamped}`;
}

export function resolveThreatLevel(subject: { threatLevel?: number; threatTier?: ThreatTier }): number | undefined {
  if (typeof subject.threatLevel === 'number' && Number.isFinite(subject.threatLevel)) {
    return Math.max(1, Math.min(10, Math.round(subject.threatLevel)));
  }
  if (subject.threatTier) {
    return LEGACY_THREAT_TO_LEVEL[subject.threatTier];
  }
  return undefined;
}

/**
 * Computes how many YZE successes are required to defeat/neutralize an opponent
 * based on Threat Level (1..10) and Constitution (1..10, weighted 70% for physical durability).
 * Example: Capanga (T2, CON 2) = 1 | Professor X (T8, CON 2) = 3 | Juggernaut (T8, CON 8) = 12.
 */
export function computeRequiredSuccesses(threatLevel: number, _constitution?: number): number {
  const t = Math.max(1, Math.min(10, Math.round(threatLevel)));
  return t * 2;
}

export const BestiaryEntrySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  factionId: z.string().default(''),
  threatTier: ThreatTierSchema.default('minion'),
  threatLevel: z.number().int().min(1).max(10).optional(),
  constitution: z.number().int().min(1).max(10).optional(),
  role: z.string().default('Capanga / Tropa'),
  description: z.string().default(''),
  equipmentOrPowers: z.string().default(''),
  tactics: z.string().default(''),
  weaknesses: z.string().default(''),
  yzeModifierHint: z.number().int().min(-5).max(3).optional(),
  tags: z.array(z.string()).default([]),
});
export type BestiaryEntry = z.infer<typeof BestiaryEntrySchema>;

export const CharacterStatusSchema = z.enum(['active', 'injured', 'missing', 'dead', 'retired']);
export type CharacterStatus = z.infer<typeof CharacterStatusSchema>;

export const CHARACTER_STATUS_LABELS: Record<CharacterStatus, string> = {
  active: 'Ativo',
  injured: 'Ferido',
  missing: 'Sumido',
  dead: 'Morto',
  retired: 'Aposentado',
};

export const CharacterSubStatusSchema = z.enum([
  'available',
  'training',
  'on_mission',
  'recovering',
  'captured',
  'in_hiding',
  'busy',
  'unconscious',
  'patrolling',
]);
export type CharacterSubStatus = z.infer<typeof CharacterSubStatusSchema>;

export const CHARACTER_SUBSTATUS_LABELS: Record<CharacterSubStatus, string> = {
  available: 'Disponível',
  training: 'Em Treinamento',
  on_mission: 'Em Missão',
  recovering: 'Em Recuperação',
  captured: 'Capturado / Preso',
  in_hiding: 'Escondido / Em Fuga',
  busy: 'Ocupado / Pesquisando',
  unconscious: 'Inconsciente',
  patrolling: 'Em Patrulha',
};

export const CHARACTER_RECENT_MEMORY_LIMIT = 5;
export const CHARACTER_MEDIUM_MEMORY_WINDOW = 20;

export const CharacterFileSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  role: z.string().default('NPC'),
  tier: CharacterTierSchema.default('secondary'),
  threatTier: ThreatTierSchema.optional(),
  threatLevel: z.number().int().min(1).max(10).optional(),
  stats: z.record(z.string(), z.number().int().min(1).max(10)).optional(),
  origin: z.enum(['user', 'ai_original', 'imported']).default('user'),
  sourceUrl: z.string().default(''),
  portraitUrl: z.string().default(''),
  powersOrTraits: z.string().default(''),
  weaknesses: z.string().default(''),
  status: CharacterStatusSchema.default('active'),
  subStatus: CharacterSubStatusSchema.default('available'),
  subStatusNote: z.string().default(''),
  currentLocationId: z.string().default(''),
  appearance: z.string().default(''),
  personality: z.string().default(''),
  speechStyle: z.string().default(''),
  exampleDialogue: z.string().default(''),
  backstory: z.string().default(''),
  actingSubtext: z.string().default(''), // Behavioral acting cues for Narrator (NO spoilers!)
  goals: z.array(z.string()).default([]),
  secrets: z.array(z.string()).default([]), // GMD & Keeper only (never sent to Narrator)
  memories: z.array(z.string()).default([]),
  mediumTermMemorySummary: z.string().optional(), // Resumo das 20 memórias anteriores às 5 mais recentes
  longTermMemorySummary: z.string().optional(), // Resumo de tudo anterior às últimas 25 memórias
  memoryDigestCount: z.number().int().min(0).optional(), // Total de memórias já coberto pelos resumos
  tags: z.array(z.string()).default([]),
  updatedAt: z.string(),
});
export type CharacterFile = z.infer<typeof CharacterFileSchema>;

export const LoreDocumentSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  category: z.enum(['world', 'character_ref', 'faction', 'location', 'rules', 'other']).default('world'),
  sourceType: z.enum(['manual', 'file', 'url']).default('manual'),
  sourceRef: z.string().default(''), // filename or URL
  content: z.string().min(1),
  includeInNarrator: z.boolean().default(true),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type LoreDocument = z.infer<typeof LoreDocumentSchema>;

export const LocationScopeSchema = z.enum(['canonical', 'agnostic']);
export type LocationScope = z.infer<typeof LocationScopeSchema>;

export const LocationCategorySchema = z.enum([
  'hq_base',
  'secret_facility',
  'city_landmark',
  'wilderness',
  'transit',
  'other',
]);
export type LocationCategory = z.infer<typeof LocationCategorySchema>;

export const LocationAccessLevelSchema = z.enum(['public', 'restricted', 'secret']);
export type LocationAccessLevel = z.infer<typeof LocationAccessLevelSchema>;

export const LocationStatusSchema = z.enum([
  'intact',
  'damaged',
  'compromised',
  'under_lockdown',
  'abandoned',
  'destroyed',
]);
export type LocationStatus = z.infer<typeof LocationStatusSchema>;

export const SubLocationSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  floorOrWing: z.string().default(''),
  accessLevel: LocationAccessLevelSchema.default('public'),
  status: LocationStatusSchema.default('intact'),
  description: z.string().default(''),
  atmosphere: z.string().default(''),
  currentState: z.string().default(''),
  notableObjects: z.array(z.string()).default([]),
  typicalOccupants: z.array(z.string()).default([]),
});
export type SubLocation = z.infer<typeof SubLocationSchema>;

export const LocationFileSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  scope: LocationScopeSchema.default('canonical'),
  category: LocationCategorySchema.default('other'),
  region: z.string().default(''),
  controlledBy: z.string().default(''),
  accessLevel: LocationAccessLevelSchema.default('public'),
  status: LocationStatusSchema.default('intact'),
  description: z.string().default(''),
  atmosphere: z.string().default(''),
  currentState: z.string().default('Normal'),
  features: z.array(z.string()).default([]),
  subLocations: z.array(SubLocationSchema).default([]),
  hiddenCues: z.string().default(''), // Observable environmental clues for Narrator (NO spoilers!)
  secrets: z.array(z.string()).default([]), // GMD & Keeper ONLY (never sent to Narrator)
  connectedLocationIds: z.array(z.string()).default([]),
  notableFacts: z.array(z.string()).default([]),
  tags: z.array(z.string()).default([]),
  updatedAt: z.string(),
});
export type LocationFile = z.infer<typeof LocationFileSchema>;

export const RelationEntrySchema = z.object({
  id: z.string().min(1),
  fromId: z.string().min(1), // "player" or character id
  toId: z.string().min(1),
  label: z.string().default('Conhecido'),
  affinity: z.number().int().min(-10).max(10).default(0), // Expressed affinity (-10..+10), capped temporarily by fear
  baseAffinity: z.number().int().min(-10).max(10).optional(), // True underlying base affinity (preserved when fear spikes so recovery is reversible!)
  trust: z.number().int().min(-10).max(10).default(0), // -10 (Traição) .. +10 (Lealdade)
  tension: z.number().int().min(0).max(10).default(0), // 0 (Calmo) .. 10 (Atrito/Conflito)
  fear: z.number().int().min(0).max(10).default(0), // 0 (Sem Medo) .. 10 (Terror/Ameaça)
  respect: z.number().int().min(-10).max(10).default(0), // -10 (Desprezo) .. +10 (Admiração)
  attachment: z.number().int().min(0).max(20).default(0), // 0..10 (Importância) | 11..20 (Romance)
  isRomantic: z.boolean().default(false),
  summary: z.string().default(''),
  history: z.array(z.string()).default([]),
  updatedAt: z.string(),
});
export type RelationEntry = z.infer<typeof RelationEntrySchema>;

export interface RelationProfile {
  archetype: string;
  tone: 'emerald' | 'cyan' | 'slate' | 'amber' | 'orange' | 'rose' | 'pink';
  uniqueTags: string[];
  attachmentCap: number;
  affinityCap: number;
  baseAffinity: number;
  expressedAffinity: number;
  affinityCappedByFear: boolean;
  behavioralDirective: string;
}

export function clampAttachment(value: number, isRomantic: boolean): number {
  const max = isRomantic ? 20 : 10;
  return Math.max(0, Math.min(max, Math.round(value)));
}

/**
 * Fear restricts how warm/affectionate a character can express toward another
 * without destroying their stored baseAffinity:
 * - Fear 0..4: no cap (affinity up to +10)
 * - Fear 5: affinity capped at +6
 * - Fear 6..7: affinity capped at +5
 * - Fear 8..9: affinity capped at +4
 * - Fear 10: affinity capped at +3
 */
export function getMaxAffinityForFear(fear: number): number {
  const f = Math.max(0, Math.min(10, Math.round(fear ?? 0)));
  if (f >= 10) return 3;
  if (f >= 8) return 4;
  if (f >= 6) return 5;
  if (f >= 5) return 6;
  return 10;
}

export function clampAffinityByFear(affinity: number, fear: number): number {
  const maxAff = getMaxAffinityForFear(fear);
  return Math.max(-10, Math.min(maxAff, Math.round(affinity ?? 0)));
}

export function computeRelationProfile(rel: {
  affinity?: number;
  baseAffinity?: number;
  trust: number;
  tension: number;
  fear?: number;
  respect?: number;
  attachment?: number;
  isRomantic?: boolean;
}): RelationProfile {
  const fear = rel.fear ?? 0;
  const affinityCap = getMaxAffinityForFear(fear);
  const baseAffinity = Math.max(-10, Math.min(10, Math.round(rel.baseAffinity ?? rel.affinity ?? 0)));
  const expressedAffinity = Math.min(baseAffinity, affinityCap);
  const affinity = expressedAffinity;
  const affinityCappedByFear = expressedAffinity < baseAffinity;
  const trust = rel.trust ?? 0;
  const tension = rel.tension ?? 0;
  const respect = rel.respect ?? 0;
  const attachment = rel.attachment ?? 0;
  const isRomantic = Boolean(rel.isRomantic) || attachment > 10;
  const attachmentCap = isRomantic ? 20 : 10;

  const isStrongLoyalBond = trust >= 6 && respect >= 4 && (expressedAffinity >= 3 || baseAffinity >= 4);
  const uniqueTags: string[] = [];

  // Emergent unique status combinations (keep loyal bonds distinct from competitive rivalry!)
  if (isStrongLoyalBond && fear >= 6) {
    uniqueTags.push('Teme seu Poder');
    if (tension >= 6) uniqueTags.push('Cautela sob Tensão');
  } else if (respect >= 5 && tension >= 5 && affinity >= 0 && fear < 6 && trust < 6) {
    uniqueTags.push('Rivalidade Amigável');
  } else if (respect >= 5 && tension >= 6 && affinity < 0) {
    uniqueTags.push('Rivalidade Respeitosa');
  } else if (respect <= -2 && tension >= 6) {
    uniqueTags.push('Rivalidade Hostil');
  }

  if (affinityCappedByFear) {
    uniqueTags.push('Afeto Contido pelo Temor');
  }

  if (isRomantic && attachment >= 15) {
    uniqueTags.push('Romance Profundo');
  } else if (isRomantic && attachment >= 11) {
    uniqueTags.push('Vínculo Romântico');
  } else if (attachment >= 9 && baseAffinity >= 5) {
    uniqueTags.push('Inseparáveis');
  }

  if (fear >= 6 && (affinity <= -3 || trust <= -3)) {
    uniqueTags.push('Teme Confronto Direto');
  } else if (respect >= 6 && fear >= 5 && !isStrongLoyalBond) {
    uniqueTags.push('Admiração Intimidada');
  }

  if (baseAffinity >= 4 && trust <= -3) {
    uniqueTags.push('Afeto sem Confiança');
  }
  if (respect <= -5 && affinity <= -2) {
    uniqueTags.push('Desprezo Aberto');
  }
  if (attachment >= 7 && tension >= 6) {
    uniqueTags.push('Laço em Crise');
  }

  // Primary computed archetype (separates stable loyal bond from situational fear/tension)
  let archetype = 'Conhecido Neutro';
  let tone: RelationProfile['tone'] = 'slate';

  if (isRomantic && attachment >= 14 && tension >= 6) {
    archetype = 'Romance em Crise';
    tone = 'pink';
  } else if (isRomantic && attachment >= 14 && (affinity >= 5 || baseAffinity >= 6)) {
    archetype = 'Romance Profundo';
    tone = 'pink';
  } else if (isRomantic && attachment >= 11) {
    archetype = 'Romance';
    tone = 'pink';
  } else if (isStrongLoyalBond && fear >= 6) {
    archetype = 'Aliado Leal (Amedrontado)';
    tone = 'amber';
  } else if (attachment >= 8 && affinity >= 6 && trust >= 6 && tension <= 3) {
    archetype = 'Irmandade / Melhores Amigos';
    tone = 'emerald';
  } else if (isStrongLoyalBond && tension >= 6) {
    archetype = 'Aliado Leal em Tensão';
    tone = 'amber';
  } else if (respect >= 5 && tension >= 5 && affinity >= 0 && fear < 6 && trust < 6) {
    archetype = 'Rivalidade Amigável';
    tone = 'cyan';
  } else if (respect <= -2 && tension >= 6) {
    archetype = 'Rivalidade Hostil';
    tone = 'rose';
  } else if ((affinity <= -4 || trust <= -5) && fear >= 6) {
    archetype = 'Inimigo Amedrontado';
    tone = 'orange';
  } else if (affinity <= -6 || (trust <= -6 && respect <= -3)) {
    archetype = 'Inimigo Mortal';
    tone = 'rose';
  } else if (attachment >= 7 && tension >= 6) {
    archetype = 'Laço Profundo em Crise';
    tone = 'amber';
  } else if (respect >= 5 && tension >= 6) {
    archetype = 'Rivalidade Respeitosa';
    tone = 'amber';
  } else if (isStrongLoyalBond) {
    archetype = 'Aliado Leal';
    tone = 'emerald';
  } else if (fear >= 7 && respect <= 0) {
    archetype = 'Submissão por Medo';
    tone = 'orange';
  } else if (respect >= 6 && fear >= 5) {
    archetype = 'Admiração Intimidada';
    tone = 'amber';
  } else if (affinity >= 4 && trust >= 3) {
    archetype = 'Amigo / Aliado';
    tone = 'cyan';
  } else if (affinity <= -3 || trust <= -3) {
    archetype = 'Hostil / Desconfiado';
    tone = 'orange';
  } else if (tension >= 6) {
    archetype = 'Tensão Alta';
    tone = 'amber';
  }

  let behavioralDirective =
    'Postura cotidiana e neutra: converse de forma direta e natural, sem hostilidade gratuita nem intimidade forçada.';

  switch (archetype) {
    case 'Romance Profundo':
      behavioralDirective =
        'Intimidade, afeto e proteção evidentes; mesmo NPCs ácidos, orgulhosos ou reservados baixam a guarda, falam com franqueza e calor real (provocações são carinhosas, NUNCA frias ou cruéis).';
      break;
    case 'Romance':
      behavioralDirective =
        'Interesse romântico e carinho claros; mesmo personalidades sarcásticas ou duras suavizam o tom, demonstram cuidado e cumplicidade visíveis e evitam tratar o alvo com frieza de estranho.';
      break;
    case 'Romance em Crise':
      behavioralDirective =
        'Atrito real misturado com apego forte — pode discutir de forma direta e dolorosa, mas deixa claro que se importa profundamente e não trata o outro com indiferença.';
      break;
    case 'Irmandade / Melhores Amigos':
      behavioralDirective =
        'Parceria profunda, lealdade total e leveza; mesmo personalidades secas ou ácidas tratam o alvo como alguém muito próximo, com humor cúmplice, apoio direto e zero barreira fria.';
      break;
    case 'Aliado Leal (Amedrontado)':
      behavioralDirective =
        'Aliado leal e confiável, mas genuinamente assustado com o poder ou as ações recentes do protagonista — pede cautela, mantém guarda/distância física por segurança e contém demonstrações calorosas, porém CONTINUA ajudando e protegendo (NUNCA trate como rival ou inimigo).';
      break;
    case 'Aliado Leal em Tensão':
      behavioralDirective =
        'Aliado leal passando por atrito situacional sério — confronta a divergência com franqueza direta sem quebrar a confiança construída nem tratar o protagonista como rival hostil.';
      break;
    case 'Aliado Leal':
      behavioralDirective =
        baseAffinity >= 7 || attachment >= 5 || respect >= 8
          ? 'Vínculo muito forte de lealdade, apreço e respeito real — SOBRESCREVE frieza/hostilidade padrão da ficha! Mesmo NPCs ácidos, elitistas ou sarcásticos baixam a guarda, apoiam, protegem e falam com cumplicidade e franqueza (acidez vira provocação leve/afetiva, NUNCA desprezo ou crueldade).'
          : 'Parceiro confiável e respeitado — age com lealdade prática, apoio direto e menos barreiras defensivas, mesmo mantendo sua voz própria.';
      break;
    case 'Amigo / Aliado':
      behavioralDirective =
        'Simpatia e abertura genuínas — trata o alvo com boa vontade, parceria e tom mais caloroso/direto, suavizando acidez ou desconfiança padrão da ficha.';
      break;
    case 'Rivalidade Amigável':
      behavioralDirective =
        'Provocação afiada e competitividade direta, mas apoiadas em respeito sólido e boa-fé — reconhece méritos na cara e não age com ódio ou desprezo.';
      break;
    case 'Rivalidade Respeitosa':
      behavioralDirective =
        'Discorda de forma firme e direta, sem rodeios, mas respeita a competência do alvo e trata a divergência como igual para igual.';
      break;
    case 'Laço Profundo em Crise':
      behavioralDirective =
        'Conflito aberto que dói justamente porque existe vínculo real — confronta de forma direta sem fingir indiferença.';
      break;
    case 'Rivalidade Hostil':
      behavioralDirective =
        'Atrito duro e confrontativo — aqui o lado ácido, seco ou impaciente aparece sem filtro, mas ainda falando de forma direta sobre o problema.';
      break;
    case 'Inimigo Mortal':
      behavioralDirective =
        'Hostilidade aberta e sem concessões; zero cordialidade gratuita.';
      break;
    case 'Inimigo Amedrontado':
      behavioralDirective =
        'Hostilidade contida por medo real; evita confronto frontal imprudente e calcula recuos.';
      break;
    case 'Hostil / Desconfiado':
      behavioralDirective =
        'Guarda alta, pouca paciência e ceticismo direto — exige fatos concretos antes de ceder espaço.';
      break;
    case 'Admiração Intimidada':
      behavioralDirective =
        'Reconhece o peso/poder do alvo com cautela visível e respeito tenso.';
      break;
    case 'Submissão por Medo':
      behavioralDirective =
        'Evita contrariar diretamente por temor das consequências.';
      break;
    case 'Tensão Alta':
      behavioralDirective =
        affinity >= 4 || respect >= 5
          ? 'Momento tenso e direto, mas preservando o respeito/apreço já construído — discute o problema de frente sem apagar o vínculo.'
          : 'Clima carregado e direto ao ponto — expõe o incômodo sem rodeios nem enigmas.';
      break;
    default:
      if (affinity >= 5 || respect >= 6) {
        behavioralDirective =
          'Apreço e respeito já evidentes — postura claramente mais aberta, receptiva e cooperativa do que com um estranho.';
      }
      break;
  }

  return {
    archetype,
    tone,
    uniqueTags: uniqueTags.filter((t) => t !== archetype),
    attachmentCap,
    affinityCap,
    baseAffinity,
    expressedAffinity,
    affinityCappedByFear,
    behavioralDirective,
  };
}

export function computeRelationTier(rel: {
  affinity?: number;
  trust: number;
  tension: number;
  fear?: number;
  respect?: number;
  attachment?: number;
  isRomantic?: boolean;
}): { label: string; tone: RelationProfile['tone'] } {
  const p = computeRelationProfile(rel);
  return { label: p.archetype, tone: p.tone };
}

export const RelationsFileSchema = z.object({
  relations: z.array(RelationEntrySchema).default([]),
  updatedAt: z.string(),
});
export type RelationsFile = z.infer<typeof RelationsFileSchema>;

export const WorldClockSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  current: z.number().int().min(0).default(0),
  max: z.number().int().min(1).default(6),
  description: z.string().default(''),
  consequence: z.string().default(''),
  status: z.enum(['active', 'triggered', 'stopped']).default('active'),
});
export type WorldClock = z.infer<typeof WorldClockSchema>;

export const FactionKindSchema = z.enum(['faction', 'solo_actor', 'personal_circle']);
export type FactionKind = z.infer<typeof FactionKindSchema>;

export const FactionStanceSchema = z.enum([
  'allied',
  'friendly',
  'neutral',
  'wary',
  'fearful',
  'hostile',
]);
export type FactionStance = z.infer<typeof FactionStanceSchema>;

export const FactionRelationSchema = z.object({
  targetFactionId: z.string().min(1),
  status: z.enum(['allied', 'truce', 'neutral', 'rival', 'at_war', 'fearful']).default('neutral'),
  note: z.string().default(''),
});
export type FactionRelation = z.infer<typeof FactionRelationSchema>;

export const FactionStateSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: FactionKindSchema.default('faction'),
  leader: z.string().default(''),
  territory: z.string().default(''),
  ideology: z.string().default(''),
  memberIds: z.array(z.string()).default([]), // 1 or more NPC IDs (or "player")
  minionIds: z.array(z.string()).default([]), // BestiaryEntry IDs for basic mooks/troops of this faction
  power: z.number().int().min(1).max(10).default(5),
  influence: z.number().int().min(0).max(10).default(5),
  stanceTowardPlayer: FactionStanceSchema.default('neutral'),
  currentGoal: z.string().default(''),
  currentActivity: z.string().default(''),
  reactionToPlayer: z.string().default(''),
  factionRelations: z.array(FactionRelationSchema).default([]),
  recentEvents: z.array(z.string()).default([]),
});
export type FactionState = z.infer<typeof FactionStateSchema>;

export const WorldTurnImpactSchema = z.enum([
  'direct_reaction',
  'indirect_ripple',
  'unaffected_own_life',
]);
export type WorldTurnImpact = z.infer<typeof WorldTurnImpactSchema>;

export const WorldTurnEventSchema = z.object({
  id: z.string().min(1),
  factionId: z.string().default(''),
  actorName: z.string().min(1),
  impactLevel: WorldTurnImpactSchema.default('unaffected_own_life'),
  scope: z.enum(['personal', 'local', 'regional', 'global']).default('regional'),
  title: z.string().min(1),
  description: z.string().min(1),
  howTheyViewPlayer: z.string().default(''),
});
export type WorldTurnEvent = z.infer<typeof WorldTurnEventSchema>;

export const WorldTurnTriggerSchema = z.enum(['between_arcs', 'between_seasons', 'major_event', 'manual']);
export type WorldTurnTrigger = z.infer<typeof WorldTurnTriggerSchema>;

export const WorldTurnReportSchema = z.object({
  id: z.string().min(1),
  trigger: WorldTurnTriggerSchema,
  headline: z.string().min(1),
  timePassedLabel: z.string().default('Alguns dias'),
  timePassedDays: z.number().int().min(0).default(3),
  triggerContext: z.string().default(''),
  events: z.array(WorldTurnEventSchema).default([]),
  createdAt: z.string(),
});
export type WorldTurnReport = z.infer<typeof WorldTurnReportSchema>;

export const WorldStateSchema = z.object({
  summary: z.string().default('O mundo aguarda o início da primeira Season.'),
  activeLocationId: z.string().default(''),
  activeSubLocationId: z.string().default(''),
  activeFacts: z.array(z.string()).default([]),
  clocks: z.array(WorldClockSchema).default([]),
  factions: z.array(FactionStateSchema).default([]),
  bestiary: z.array(BestiaryEntrySchema).default([]),
  worldTurns: z.array(WorldTurnReportSchema).default([]),
  continuityBrief: z.string().default(''),
  continuityAlerts: z.array(z.string()).default([]),
  updatedAt: z.string(),
});
export type WorldState = z.infer<typeof WorldStateSchema>;

export const TimelineEventSchema = z.object({
  id: z.string().min(1),
  inWorldTime: z.string(),
  day: z.number().int().default(1), // <= 0 for pre-campaign historical events!
  isPreCampaign: z.boolean().default(false),
  title: z.string(),
  description: z.string(),
  episodeId: z.string().optional(),
  arcId: z.string().optional(),
  seasonId: z.string().optional(),
  involvedIds: z.array(z.string()).default([]),
  createdAt: z.string(),
});
export type TimelineEvent = z.infer<typeof TimelineEventSchema>;

export const ScheduledEventSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  description: z.string().default(''),
  targetDateISO: z.string().default(''),
  targetDay: z.number().int().min(1).optional(),
  targetTime: z.string().default(''),
  locationName: z.string().default(''),
  priority: z.enum(['mandatory', 'optional']).default('mandatory'),
  visibility: z.enum(['public', 'secret']).default('public'),
  source: z.enum(['manual', 'chat_pin', 'keeper_auto']).default('manual'),
  sourceMessageId: z.string().default(''),
  status: z.enum(['pending', 'completed', 'cancelled']).default('pending'),
  createdAt: z.string(),
});
export type ScheduledEvent = z.infer<typeof ScheduledEventSchema>;

export const TimelineSchema = z.object({
  calendarLabel: z.string().default('Dia 1'),
  eraLabel: z.string().default(''),
  startDateISO: z.string().default('2026-03-14'), // YYYY-MM-DD base calendar date
  currentDateISO: z.string().default('2026-03-14'),
  currentDay: z.number().int().min(1).default(1),
  currentHour: z.number().int().min(0).max(23).default(9),
  currentMinute: z.number().int().min(0).max(59).default(0),
  currentTimeOfDay: z.string().default('09:00'),
  currentInWorldDate: z.string().default('14/03/2026 (Dia 1) · 09:00'),
  currentLocationName: z.string().default('Local Inicial'),
  lastTimeDeltaMinutes: z.number().int().min(0).default(0),
  lastTimeReason: z.string().default(''),
  clockProvisional: z.boolean().default(false),
  clockRevision: z.number().int().min(0).default(0),
  events: z.array(TimelineEventSchema).default([]),
  scheduledEvents: z.array(ScheduledEventSchema).default([]),
  updatedAt: z.string(),
});
export type Timeline = z.infer<typeof TimelineSchema>;
