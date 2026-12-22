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

export const BestiaryEntrySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  factionId: z.string().default(''),
  threatTier: ThreatTierSchema.default('minion'),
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
  affinity: z.number().int().min(-10).max(10).default(0), // -10 (Ódio) .. +10 (Afeto)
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
}

export function clampAttachment(value: number, isRomantic: boolean): number {
  const max = isRomantic ? 20 : 10;
  return Math.max(0, Math.min(max, Math.round(value)));
}

export function computeRelationProfile(rel: {
  affinity?: number;
  trust: number;
  tension: number;
  fear?: number;
  respect?: number;
  attachment?: number;
  isRomantic?: boolean;
}): RelationProfile {
  const affinity = rel.affinity ?? 0;
  const trust = rel.trust ?? 0;
  const tension = rel.tension ?? 0;
  const fear = rel.fear ?? 0;
  const respect = rel.respect ?? 0;
  const attachment = rel.attachment ?? 0;
  const isRomantic = Boolean(rel.isRomantic) || attachment > 10;
  const attachmentCap = isRomantic ? 20 : 10;

  const uniqueTags: string[] = [];

  // Emergent unique status combinations
  if (respect >= 5 && tension >= 5 && affinity >= 0) {
    uniqueTags.push('Rivalidade Amigável');
  } else if (respect >= 5 && tension >= 6 && affinity < 0) {
    uniqueTags.push('Rivalidade Respeitosa');
  } else if (respect <= -2 && tension >= 6) {
    uniqueTags.push('Rivalidade Hostil');
  }

  if (isRomantic && attachment >= 15) {
    uniqueTags.push('Romance Profundo');
  } else if (isRomantic && attachment >= 11) {
    uniqueTags.push('Vínculo Romântico');
  } else if (attachment >= 9 && affinity >= 5) {
    uniqueTags.push('Inseparáveis');
  }

  if (fear >= 6 && (affinity <= -3 || trust <= -3)) {
    uniqueTags.push('Teme Confronto Direto');
  } else if (respect >= 6 && fear >= 5) {
    uniqueTags.push('Admiração Intimidada');
  }

  if (affinity >= 4 && trust <= -3) {
    uniqueTags.push('Afeto sem Confiança');
  }
  if (respect <= -5 && affinity <= -2) {
    uniqueTags.push('Desprezo Aberto');
  }
  if (attachment >= 7 && tension >= 6) {
    uniqueTags.push('Laço em Crise');
  }

  // Primary computed archetype
  let archetype = 'Conhecido Neutro';
  let tone: RelationProfile['tone'] = 'slate';

  if (isRomantic && attachment >= 14 && tension >= 6) {
    archetype = 'Romance em Crise';
    tone = 'pink';
  } else if (isRomantic && attachment >= 14 && affinity >= 5) {
    archetype = 'Romance Profundo';
    tone = 'pink';
  } else if (isRomantic && attachment >= 11) {
    archetype = 'Romance';
    tone = 'pink';
  } else if (respect >= 5 && tension >= 5 && affinity >= 0) {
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
  } else if (attachment >= 8 && affinity >= 6 && trust >= 6 && tension <= 3) {
    archetype = 'Irmandade / Melhores Amigos';
    tone = 'emerald';
  } else if (attachment >= 7 && tension >= 6) {
    archetype = 'Laço Profundo em Crise';
    tone = 'amber';
  } else if (respect >= 5 && tension >= 6) {
    archetype = 'Rivalidade Respeitosa';
    tone = 'amber';
  } else if (trust >= 6 && respect >= 4 && affinity >= 3) {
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

  return {
    archetype,
    tone,
    uniqueTags: uniqueTags.filter((t) => t !== archetype),
    attachmentCap,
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

export const WorldTurnReportSchema = z.object({
  id: z.string().min(1),
  trigger: z.enum(['between_arcs', 'between_seasons', 'manual']),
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
  events: z.array(TimelineEventSchema).default([]),
  scheduledEvents: z.array(ScheduledEventSchema).default([]),
  updatedAt: z.string(),
});
export type Timeline = z.infer<typeof TimelineSchema>;
