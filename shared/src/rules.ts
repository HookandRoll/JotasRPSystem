import { z } from 'zod';
import { BUILTIN_RULE_SYSTEMS, type RuleSystemDefinition } from './ruleSystems.js';

export const CampaignSystemSchema = z.enum(['lite_dnd', 'hero_world_yze']);
export type CampaignSystem = z.infer<typeof CampaignSystemSchema>;

// ========================
// LiteDnD (RPG Clássico) — extensible attributes & customResources!
// ========================
export const LiteDnDAttributeKeySchema = z.string().min(1);
export type LiteDnDAttributeKey = z.infer<typeof LiteDnDAttributeKeySchema>;

export const PlayerDiaryEntrySchema = z.object({
  day: z.number().int().min(1),
  dateLabel: z.string().min(1),
  summary: z.string().min(1),
});
export type PlayerDiaryEntry = z.infer<typeof PlayerDiaryEntrySchema>;

export const XpAwardEntrySchema = z.object({
  id: z.string().min(1),
  seasonId: z.string().optional(),
  arcId: z.string().optional(),
  episodeId: z.string().optional(),
  title: z.string().min(1),
  amount: z.number().int(),
  mode: z.enum(['yze_questions', 'dnd_xp', 'manual', 'spend']),
  breakdown: z.array(z.string()).default([]),
  createdAt: z.string(),
});
export type XpAwardEntry = z.infer<typeof XpAwardEntrySchema>;

export const LiteDnDPlayerSheetSchema = z.object({
  system: z.literal('lite_dnd'),
  ruleSystemId: z.string().default('lite_dnd'),
  name: z.string().min(1),
  title: z.string().default('Aventureiro'),
  archetype: z.string().default('Guerreiro'),
  portraitUrl: z.string().default(''),
  level: z.number().int().min(1).default(1),
  xp: z.number().int().min(0).default(0),
  totalXpEarned: z.number().int().min(0).default(0),
  xpHistory: z.array(XpAwardEntrySchema).default([]),
  hp: z.object({
    current: z.number().int(),
    max: z.number().int().min(1),
  }),
  ac: z.number().int().min(1).default(12),
  attributes: z.record(z.string(), z.number().int().min(1).max(30)).default({
    FOR: 14,
    DES: 13,
    CON: 13,
    INT: 10,
    SAB: 12,
    CAR: 11,
  }),
  proficiencyBonus: z.number().int().default(2),
  weaponDamage: z.string().regex(/^[1-9]\d?d[1-9]\d{0,2}([+-]\d{1,3})?$/).default('1d8'),
  skills: z.record(z.string(), z.number().int()).default({
    Atletismo: 2,
    Furtividade: 1,
    Percepção: 2,
    Persuasão: 1,
    Investigação: 1,
    Sobrevivência: 1,
    Arcanismo: 0,
  }),
  customResources: z
    .record(z.string(), z.object({ current: z.number().int(), max: z.number().int().min(1) }))
    .default({}),
  abilities: z.array(z.string()).default([]),
  inventory: z.array(z.string()).default([]),
  conditions: z.array(z.string()).default([]),
  biography: z.string().default(''),
  notes: z.string().default(''),
  diary: z.array(PlayerDiaryEntrySchema).optional(),
  latestDayNumber: z.number().int().min(1).optional(),
  latestDayDateLabel: z.string().optional(),
  latestDayMemories: z.array(z.string()).optional(),
});
export type LiteDnDPlayerSheet = z.infer<typeof LiteDnDPlayerSheetSchema>;

// ========================
// Hero World (Year Zero Engine) — extensible attributes & customResources!
// ========================
export const YzeAttributeKeySchema = z.string().min(1);
export type YzeAttributeKey = z.infer<typeof YzeAttributeKeySchema>;

export const YzePowerSchema = z.object({
  id: z.string(),
  name: z.string(),
  dice: z.number().int().min(0).max(10).default(2),
  description: z.string().default(''),
});
export type YzePower = z.infer<typeof YzePowerSchema>;

export const YzePlayerSheetSchema = z.object({
  system: z.literal('hero_world_yze'),
  ruleSystemId: z.string().default('hero_world_yze'),
  name: z.string().min(1),
  codename: z.string().default('Vigilante'),
  archetype: z.string().default('Herói Urbano'),
  portraitUrl: z.string().default(''),
  attributes: z
    .record(
      z.string(),
      z.object({ current: z.number().int().min(0).max(15), max: z.number().int().min(1).max(15) })
    )
    .default({
      Força: { current: 3, max: 3 },
      Agilidade: { current: 4, max: 4 },
      Mente: { current: 3, max: 3 },
      Presença: { current: 3, max: 3 },
    }),
  skills: z.record(z.string(), z.number().int().min(0).max(10)).default({
    Combate: 2,
    Atletismo: 2,
    Furtividade: 1,
    Investigação: 2,
    Percepção: 2,
    Persuasão: 1,
    Tecnologia: 1,
    Vontade: 2,
  }),
  powers: z.array(YzePowerSchema).default([]),
  heroPoints: z.number().int().min(0).default(3),
  stress: z.number().int().min(0).default(0),
  xp: z.number().int().min(0).default(0),
  totalXpEarned: z.number().int().min(0).default(0),
  xpHistory: z.array(XpAwardEntrySchema).default([]),
  customResources: z
    .record(z.string(), z.object({ current: z.number().int(), max: z.number().int().min(1) }))
    .default({}),
  inventory: z.array(z.string()).default([]),
  conditions: z.array(z.string()).default([]),
  biography: z.string().default(''),
  notes: z.string().default(''),
  diary: z.array(PlayerDiaryEntrySchema).optional(),
  latestDayNumber: z.number().int().min(1).optional(),
  latestDayDateLabel: z.string().optional(),
  latestDayMemories: z.array(z.string()).optional(),
});
export type YzePlayerSheet = z.infer<typeof YzePlayerSheetSchema>;

export const PlayerSheetSchema = z.discriminatedUnion('system', [
  LiteDnDPlayerSheetSchema,
  YzePlayerSheetSchema,
]);
export type PlayerSheet = z.infer<typeof PlayerSheetSchema>;

// ========================
// Roll Requests & Results
// ========================
export const RollRequestSchema = z.object({
  id: z.string(),
  system: CampaignSystemSchema,
  reason: z.string(),
  stakes: z.string().default(''),
  attribute: z.string().optional(),
  skill: z.string().optional(),
  // LiteDnD specific
  dc: z.number().int().min(1).max(40).optional(),
  advantage: z.enum(['normal', 'advantage', 'disadvantage']).optional(),
  // YZE specific
  suggestedGearDice: z.number().int().min(0).max(10).optional(),
  suggestedPowerName: z.string().optional(),
  modifier: z.number().int().min(-10).max(10).optional(),
});
export type RollRequest = z.infer<typeof RollRequestSchema>;

export const CombatActionKindSchema = z.enum(['none', 'attack', 'heal', 'defend']);
export type CombatActionKind = z.infer<typeof CombatActionKindSchema>;

export const LiteDnDTargetHitSchema = z.object({
  targetId: z.string(),
  targetName: z.string(),
  ac: z.number().int().min(1),
  hit: z.boolean(),
  damage: z.number().int().min(0),
  hpBefore: z.number().int().min(0),
  hpAfter: z.number().int().min(0),
  hpMax: z.number().int().min(1),
  newStatus: z.enum(['active', 'staggered', 'defeated', 'retreated']),
  defeatedNow: z.boolean(),
});
export type LiteDnDTargetHit = z.infer<typeof LiteDnDTargetHitSchema>;

export const LiteDnDEnemyAttackSchema = z.object({
  targetId: z.string(),
  targetName: z.string(),
  threatLevel: z.number().int().min(1).max(10),
  d20: z.number().int().min(1).max(20),
  attackBonus: z.number().int(),
  total: z.number().int(),
  hit: z.boolean(),
  critical: z.boolean(),
  damageFormula: z.string(),
  damageDice: z.array(z.number().int().min(1)),
  damage: z.number().int().min(0),
});
export type LiteDnDEnemyAttack = z.infer<typeof LiteDnDEnemyAttackSchema>;

export const LiteDnDCombatResolutionSchema = z.object({
  action: CombatActionKindSchema,
  areaAttack: z.boolean(),
  critical: z.boolean(),
  effectFormula: z.string().optional(),
  effectDice: z.array(z.number().int().min(1)),
  targetHits: z.array(LiteDnDTargetHitSchema),
  healedHp: z.number().int().min(0),
  playerAc: z.number().int().min(1),
  effectiveAc: z.number().int().min(1),
  enemyAttacks: z.array(LiteDnDEnemyAttackSchema),
  damageTaken: z.number().int().min(0),
  playerHpBefore: z.number().int().min(0),
  playerHpAfter: z.number().int().min(0),
  playerMaxHp: z.number().int().min(1),
  playerDown: z.boolean(),
});
export type LiteDnDCombatResolution = z.infer<typeof LiteDnDCombatResolutionSchema>;

export const LiteDnDRollInputSchema = z.object({
  system: z.literal('lite_dnd'),
  reason: z.string().min(1),
  attribute: LiteDnDAttributeKeySchema.optional(),
  skill: z.string().optional(),
  modifier: z.number().int().default(0),
  advantage: z.enum(['normal', 'advantage', 'disadvantage']).default('normal'),
  dc: z.number().int().min(1).max(40).optional(),
  formula: z.string().optional(), // optional free-form e.g. "2d6+3"
  requestId: z.string().optional(),
  combatAction: CombatActionKindSchema.optional(),
  targetId: z.string().min(1).optional(),
  targetName: z.string().max(120).optional(),
  areaAttack: z.boolean().optional(),
  triggerEnemyCounterAttack: z.boolean().optional(),
});
export type LiteDnDRollInput = z.infer<typeof LiteDnDRollInputSchema>;

export const LiteDnDRollResultSchema = z.object({
  id: z.string(),
  system: z.literal('lite_dnd'),
  reason: z.string(),
  attribute: LiteDnDAttributeKeySchema.optional(),
  skill: z.string().optional(),
  formula: z.string(),
  advantage: z.enum(['normal', 'advantage', 'disadvantage']),
  rolls: z.array(z.number().int()),
  chosenRoll: z.number().int(),
  modifier: z.number().int(),
  total: z.number().int(),
  dc: z.number().int().optional(),
  success: z.boolean().optional(),
  isCriticalSuccess: z.boolean(),
  isCriticalFailure: z.boolean(),
  requestId: z.string().optional(),
  combatAction: CombatActionKindSchema.optional(),
  targetId: z.string().min(1).optional(),
  targetName: z.string().max(120).optional(),
  areaAttack: z.boolean().optional(),
  triggerEnemyCounterAttack: z.boolean().optional(),
  combatResolution: LiteDnDCombatResolutionSchema.optional(),
  timestamp: z.string(),
});
export type LiteDnDRollResult = z.infer<typeof LiteDnDRollResultSchema>;

export const YZE_STUNT_OPTIONS = [
  'Dano / Impacto Extra',
  'Derrubar ou Desarmar',
  'Agarrar / Imobilizar',
  'Reposicionar / Cobertura',
  'Vantagem (+1d6 próx. ação)',
  'Informação / Detalhe Extra',
  'Recuperar Fôlego (-1 Stress)',
] as const;

export const EnemyCounterRollSchema = z.object({
  targetId: z.string(),
  targetName: z.string(),
  threatLevel: z.number().int().min(1).max(10),
  baseDice: z.number().int().min(0).max(20),
  penaltyDice: z.number().int().min(0).default(0),
  dice: z.array(z.number().int().min(1).max(6)),
  hits: z.number().int().min(0),
  skippedReason: z.string().optional(),
});
export type EnemyCounterRoll = z.infer<typeof EnemyCounterRollSchema>;

export const CombatTargetHitSummarySchema = z.object({
  targetId: z.string(),
  targetName: z.string(),
  successesApplied: z.number().int().min(0),
  previousSuccesses: z.number().int().min(0),
  newSuccesses: z.number().int().min(0),
  requiredSuccesses: z.number().int().min(1),
  newStatus: z.enum(['active', 'staggered', 'defeated', 'retreated']),
  defeatedNow: z.boolean().default(false),
  appliedConditions: z.array(z.string()).default([]),
});
export type CombatTargetHitSummary = z.infer<typeof CombatTargetHitSummarySchema>;

export const CombatTurnResolutionSchema = z.object({
  action: CombatActionKindSchema,
  areaAttack: z.boolean().default(false),
  targetHits: z.array(CombatTargetHitSummarySchema).default([]),
  healedHp: z.number().int().min(0).default(0),
  defenseBlockedHits: z.number().int().min(0).default(0),
  coverBlockedHits: z.number().int().min(0).default(0),
  advantageGrantedDice: z.number().int().min(0).default(0),
  advantageConsumedDice: z.number().int().min(0).default(0),
  infoStuntCount: z.number().int().min(0).default(0),
  enemyRolls: z.array(EnemyCounterRollSchema).default([]),
  totalEnemyHitsRaw: z.number().int().min(0).default(0),
  netEnemyHitsTaken: z.number().int().min(0).default(0),
  playerHpBefore: z.number().int().min(0),
  playerHpAfter: z.number().int().min(0),
  playerMaxHp: z.number().int().min(1),
  heavyBlowTriggered: z.boolean().default(false),
  constitutionKey: z.string().optional(),
  constitutionBefore: z.number().int().min(0).optional(),
  constitutionAfter: z.number().int().min(0).optional(),
  stressAdded: z.number().int().min(0).default(0),
  playerBroken: z.boolean().default(false),
});
export type CombatTurnResolution = z.infer<typeof CombatTurnResolutionSchema>;

export interface YzeCombatHpSpec {
  maxHp: number;
  constitutionKey: string;
  constitutionMax: number;
  secondAttrKey: string;
  secondAttrMax: number;
  vigorSkill: number;
}

export function computeYzeCombatMaxHp(player: Pick<YzePlayerSheet, 'attributes' | 'skills'>): YzeCombatHpSpec {
  const norm = (s: string) =>
    s
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();

  const entries = Object.entries(player.attributes);
  if (entries.length === 0) {
    return {
      maxHp: 6,
      constitutionKey: 'Constituição',
      constitutionMax: 3,
      secondAttrKey: 'Força',
      secondAttrMax: 3,
      vigorSkill: 0,
    };
  }

  const conEntry =
    entries.find(([k]) => /constitui|resist|vigor/.test(norm(k))) ??
    entries.find(([k]) => /forca|corpo/.test(norm(k))) ??
    entries[0];

  const remaining = entries.filter(([k]) => k !== conEntry[0]);
  const physicalRemaining = remaining.filter(([k]) => /forca|agilidade|destreza|corpo/.test(norm(k)));
  const candidates = physicalRemaining.length > 0 ? physicalRemaining : remaining;
  const secondEntry =
    candidates.length > 0
      ? candidates.reduce((best, cur) => (cur[1].max > best[1].max ? cur : best), candidates[0])
      : conEntry;

  const vigorEntry = Object.entries(player.skills ?? {}).find(([k]) => /^(vigor|resistencia)$/.test(norm(k)));
  const vigorSkill = Math.max(0, vigorEntry?.[1] ?? 0);
  const constitutionMax = Math.max(1, conEntry[1].max);
  const secondAttrMax = Math.max(0, secondEntry === conEntry ? 0 : secondEntry[1].max);
  const maxHp = Math.max(6, 2 * constitutionMax + secondAttrMax + 2 * vigorSkill);

  return {
    maxHp,
    constitutionKey: conEntry[0],
    constitutionMax,
    secondAttrKey: secondEntry[0],
    secondAttrMax,
    vigorSkill,
  };
}

export const YzeDieSchema = z.object({
  id: z.string(),
  kind: z.enum(['base', 'skill', 'power', 'stress']),
  value: z.number().int().min(1).max(6),
  locked: z.boolean().default(false),
});
export type YzeDie = z.infer<typeof YzeDieSchema>;

export const YzeRollInputSchema = z.object({
  system: z.literal('hero_world_yze'),
  reason: z.string().min(1),
  attribute: YzeAttributeKeySchema.optional(),
  skill: z.string().optional(),
  powerName: z.string().optional(),
  baseDice: z.number().int().min(0).max(15),
  skillDice: z.number().int().min(0).max(15).default(0),
  powerDice: z.number().int().min(0).max(15).default(0),
  stressDice: z.number().int().min(0).max(10).optional(),
  helpDice: z.number().int().min(0).max(3).optional(),
  modifier: z.number().int().min(-10).max(10).default(0),
  heroPointsSpent: z.number().int().min(0).max(5).optional(),
  requestId: z.string().optional(),
  combatAction: CombatActionKindSchema.optional(),
  targetId: z.string().min(1).optional(),
  targetName: z.string().max(120).optional(),
  areaAttack: z.boolean().optional(),
  triggerEnemyCounterAttack: z.boolean().optional(),
  advantageDiceUsed: z.number().int().min(0).max(6).optional(),
});
export type YzeRollInput = z.infer<typeof YzeRollInputSchema>;

export const YzeRollResultSchema = z.object({
  id: z.string(),
  system: z.literal('hero_world_yze'),
  reason: z.string(),
  attribute: YzeAttributeKeySchema.optional(),
  skill: z.string().optional(),
  powerName: z.string().optional(),
  dice: z.array(YzeDieSchema),
  successes: z.number().int().min(0),
  heroicSuccesses: z.number().int().min(0).optional(),
  baseBanes: z.number().int().min(0),
  powerBanes: z.number().int().min(0),
  stressBanes: z.number().int().min(0).optional(),
  banesNegated: z.boolean().optional(),
  selectedStunts: z.array(z.string()).optional(),
  pushed: z.boolean(),
  canPush: z.boolean(),
  requestId: z.string().optional(),
  combatAction: CombatActionKindSchema.optional(),
  targetId: z.string().min(1).optional(),
  targetName: z.string().max(120).optional(),
  areaAttack: z.boolean().optional(),
  triggerEnemyCounterAttack: z.boolean().optional(),
  advantageDiceUsed: z.number().int().min(0).max(6).optional(),
  combatResolution: CombatTurnResolutionSchema.optional(),
  timestamp: z.string(),
});
export type YzeRollResult = z.infer<typeof YzeRollResultSchema>;

export const RollResultSchema = z.discriminatedUnion('system', [
  LiteDnDRollResultSchema,
  YzeRollResultSchema,
]);
export type RollResult = z.infer<typeof RollResultSchema>;

export function liteDnDModifier(score: number): number {
  return Math.floor((score - 10) / 2);
}

export function createPlayerSheetFromRuleSystem(
  ruleSystem: RuleSystemDefinition,
  name: string,
  existing?: PlayerSheet
): PlayerSheet {
  const customResources: Record<string, { current: number; max: number }> = {};
  for (const res of ruleSystem.extraResources) {
    if (res.id === 'heroPoints' || res.id === 'stress') continue;
    const prev = existing?.customResources?.[res.name] ?? existing?.customResources?.[res.id];
    customResources[res.name] = prev
      ? { current: Math.min(prev.current, res.maxValue), max: res.maxValue }
      : { current: res.defaultValue, max: res.maxValue };
  }

  if (ruleSystem.baseEngine === 'd20_lite') {
    const attributes: Record<string, number> = {};
    for (const a of ruleSystem.attributes) {
      const prevVal = existing?.system === 'lite_dnd' ? existing.attributes[a.key] : undefined;
      attributes[a.key] = prevVal ?? a.defaultValue;
    }
    const skills: Record<string, number> = {};
    for (const sk of ruleSystem.skills) {
      skills[sk] = existing?.skills[sk] ?? 1;
    }
    return LiteDnDPlayerSheetSchema.parse({
      system: 'lite_dnd',
      ruleSystemId: ruleSystem.id,
      name,
      title: existing?.system === 'lite_dnd' ? existing.title : 'Aventureiro',
      archetype: existing?.archetype || 'Espadachim',
      portraitUrl: existing?.portraitUrl ?? '',
      level: existing?.system === 'lite_dnd' ? existing.level : 1,
      xp: existing?.xp ?? 0,
      totalXpEarned: existing?.totalXpEarned ?? 0,
      xpHistory: existing?.xpHistory ?? [],
      hp: existing?.system === 'lite_dnd' ? existing.hp : { current: 16, max: 16 },
      ac: existing?.system === 'lite_dnd' ? existing.ac : 14,
      attributes,
      proficiencyBonus: existing?.system === 'lite_dnd' ? existing.proficiencyBonus : 2,
      weaponDamage: existing?.system === 'lite_dnd' ? existing.weaponDamage : '1d8',
      skills,
      customResources,
      abilities: existing?.system === 'lite_dnd' ? existing.abilities : ['Golpe Preciso (1x por cena: +2 no ataque)'],
      inventory: existing?.inventory ?? ['Equipamento Inicial'],
      conditions: existing?.conditions ?? [],
      biography: existing?.biography ?? '',
      notes: existing?.notes ?? '',
    });
  }

  const attributes: Record<string, { current: number; max: number }> = {};
  for (const a of ruleSystem.attributes) {
    const prevVal = existing?.system === 'hero_world_yze' ? existing.attributes[a.key] : undefined;
    attributes[a.key] = prevVal
      ? { current: Math.min(prevVal.current, a.maxValue), max: Math.min(a.maxValue, Math.max(prevVal.max, a.defaultValue)) }
      : { current: a.defaultValue, max: a.defaultValue };
  }
  const skills: Record<string, number> = {};
  for (const sk of ruleSystem.skills) {
    skills[sk] = Math.min(10, Math.max(0, existing?.skills[sk] ?? 1));
  }
  return YzePlayerSheetSchema.parse({
    system: 'hero_world_yze',
    ruleSystemId: ruleSystem.id,
    name,
    codename: existing?.system === 'hero_world_yze' ? existing.codename : 'Centelha',
    archetype: existing?.archetype || 'Protagonista',
    portraitUrl: existing?.portraitUrl ?? '',
    attributes,
    skills,
    powers:
      existing?.system === 'hero_world_yze'
        ? existing.powers
        : [
            {
              id: 'pwr_1',
              name: 'Habilidade Assinatura',
              dice: 2,
              description: 'Talento, poder ou equipamento marcante do protagonista.',
            },
          ],
    heroPoints: existing?.system === 'hero_world_yze' ? existing.heroPoints : 3,
    stress: existing?.system === 'hero_world_yze' ? existing.stress : 0,
    xp: existing?.xp ?? 0,
    totalXpEarned: existing?.totalXpEarned ?? 0,
    xpHistory: existing?.xpHistory ?? [],
    customResources,
    inventory: existing?.inventory ?? ['Equipamento Inicial'],
    conditions: existing?.conditions ?? [],
    biography: existing?.biography ?? '',
    notes: existing?.notes ?? '',
  });
}

export function createDefaultPlayerSheet(system: CampaignSystem, name: string): PlayerSheet {
  const builtin = BUILTIN_RULE_SYSTEMS.find((s) => s.id === system) ?? BUILTIN_RULE_SYSTEMS[0];
  return createPlayerSheetFromRuleSystem(builtin, name);
}
