import { z } from 'zod';

export const DiceEngineKindSchema = z.enum(['d20_lite', 'yze_pool']);
export type DiceEngineKind = z.infer<typeof DiceEngineKindSchema>;

export const ProgressionModeSchema = z.enum(['yze_questions', 'dnd_xp']);
export type ProgressionMode = z.infer<typeof ProgressionModeSchema>;

export const YZE_XP_COSTS = {
  skill: 5,
  power: 5,
  attributeMax: 10,
} as const;

/**
 * Progressive YZE XP costs:
 * - Attributes (1..10) & Powers (d6): 5 XP up to level 4 (Sobre-Humano Básico), then +5 XP for every level above 4
 *   (4->5 = 10 XP, 5->6 = 15 XP, 6->7 = 20 XP, 7->8 = 25 XP, 8->9 = 30 XP, 9->10 = 35 XP).
 * - Skills (0..5): 5 XP up to level 3, 10 XP for 3->4, 15 XP for 4->5.
 */
export function getYzeAttributeUpgradeCost(currentMax: number): number {
  const nextLevel = Math.max(2, Math.round(currentMax) + 1);
  return nextLevel <= 4 ? 5 : 5 + (nextLevel - 4) * 5;
}

export function getYzePowerUpgradeCost(currentDice: number): number {
  const nextDice = Math.max(1, Math.round(currentDice) + 1);
  return nextDice <= 4 ? 5 : 5 + (nextDice - 4) * 5;
}

export function getYzeSkillUpgradeCost(currentSkill: number): number {
  const nextSkill = Math.max(1, Math.round(currentSkill) + 1);
  return nextSkill <= 3 ? 5 : 5 + (nextSkill - 3) * 5;
}

export const DND_LEVEL_XP_THRESHOLDS = [
  0, 300, 900, 2700, 6500, 14000, 23000, 34000, 48000, 64000,
  85000, 100000, 120000, 140000, 165000, 195000, 225000, 265000, 305000, 355000,
] as const;

export function getNextDnDLevelThreshold(currentLevel: number): number | null {
  if (currentLevel < 1) return DND_LEVEL_XP_THRESHOLDS[1];
  if (currentLevel >= DND_LEVEL_XP_THRESHOLDS.length) return null;
  return DND_LEVEL_XP_THRESHOLDS[currentLevel];
}

export const CustomAttributeDefSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  defaultValue: z.number().int().min(0).max(30),
  maxValue: z.number().int().min(1).max(30),
  description: z.string().default(''),
});
export type CustomAttributeDef = z.infer<typeof CustomAttributeDefSchema>;

export const CustomResourceDefSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  defaultValue: z.number().int().default(0),
  maxValue: z.number().int().min(1).default(10),
  description: z.string().default(''),
});
export type CustomResourceDef = z.infer<typeof CustomResourceDefSchema>;

export const CustomRuleModuleSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  description: z.string().min(1),
});
export type CustomRuleModule = z.infer<typeof CustomRuleModuleSchema>;

export const RuleSystemDefinitionSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  baseEngine: DiceEngineKindSchema,
  progressionMode: ProgressionModeSchema.optional(),
  isBuiltIn: z.boolean().default(false),
  parentSystemId: z.string().optional(),
  description: z.string().default(''),
  powerDiceLabel: z.string().default('Poder / Equipamento'),
  pushRollRuleNote: z
    .string()
    .default('Push Roll rerrola dados não-travados; 1s em Base geram trauma no atributo e 1s em Poder geram Stress.'),
  attributes: z.array(CustomAttributeDefSchema).min(1),
  skills: z.array(z.string().min(1)).default([]),
  extraResources: z.array(CustomResourceDefSchema).default([]),
  ruleModules: z.array(CustomRuleModuleSchema).default([]),
  promptGuidance: z.string().default(''),
  updatedAt: z.string(),
});
export type RuleSystemDefinition = z.infer<typeof RuleSystemDefinitionSchema>;

export function resolveProgressionMode(
  system: Pick<RuleSystemDefinition, 'baseEngine' | 'progressionMode'>
): ProgressionMode {
  return system.progressionMode ?? (system.baseEngine === 'd20_lite' ? 'dnd_xp' : 'yze_questions');
}

export function validateRuleSystem(system: RuleSystemDefinition) {
  const yze = system.baseEngine === 'yze_pool';
  for (const a of system.attributes) {
    if (a.defaultValue < 1 || a.defaultValue > a.maxValue || a.maxValue > (yze ? 15 : 30)) {
      throw new Error(`Valores incompatíveis com o motor para ${a.key}.`);
    }
  }
  for (const resource of system.extraResources) {
    if (resource.defaultValue > resource.maxValue) throw new Error(`Valor inicial inválido em ${resource.name}.`);
  }
  return system;
}

export const BUILTIN_RULE_SYSTEMS: RuleSystemDefinition[] = [
  {
    id: 'hero_world_yze',
    name: 'Hero World (Year Zero Engine)',
    baseEngine: 'yze_pool',
    progressionMode: 'yze_questions',
    isBuiltIn: true,
    description:
      'Sistema baseado na Year Zero Engine: pool de d6 (Base + Perícia + Poder/Equipamento), sucessos em 6, stunts e Push Roll sob decisão do jogador.',
    powerDiceLabel: 'Poder / Equipamento',
    pushRollRuleNote:
      'Push Roll rerrola dados não-travados; 1s em Base reduzem o Atributo atual e 1s em Poder aumentam Stress.',
    attributes: [
      { key: 'Força', label: 'Força', defaultValue: 3, maxValue: 5, description: 'Potência física, impacto e resistência.' },
      { key: 'Agilidade', label: 'Agilidade', defaultValue: 4, maxValue: 5, description: 'Reflexos, furtividade e acrobacia.' },
      { key: 'Mente', label: 'Mente', defaultValue: 3, maxValue: 5, description: 'Investigação, tecnologia e percepção.' },
      { key: 'Presença', label: 'Presença', defaultValue: 3, maxValue: 5, description: 'Carisma, intimidação e força de vontade.' },
    ],
    skills: ['Combate', 'Atletismo', 'Furtividade', 'Investigação', 'Percepção', 'Persuasão', 'Tecnologia', 'Vontade'],
    extraResources: [
      { id: 'heroPoints', name: 'Pontos Heroicos', defaultValue: 3, maxValue: 10, description: 'Recurso de rolagem: gaste no Dice Roller para garantir +1 sucesso automático por ponto ou realizar feitos narrativos dramáticos.' },
      { id: 'stress', name: 'Stress / Desgaste', defaultValue: 0, maxValue: 10, description: 'Acumula ao forçar poderes ou enfrentar terror/pressão.' },
    ],
    ruleModules: [
      {
        id: 'yze_stunts',
        title: 'Sucessos Extras (Stunts)',
        description: 'Cada 6 adicional além do primeiro permite efeitos extras: dano extra, desarme, posicionamento tático ou informação adicional.',
      },
    ],
    promptGuidance: 'Use testes de pool d6 (Base + Perícia + Poder). Respeite sempre a escolha exclusiva do jogador de fazer Push Roll.',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'lite_dnd',
    name: 'RPG Clássico (LiteDnD)',
    baseEngine: 'd20_lite',
    progressionMode: 'dnd_xp',
    isBuiltIn: true,
    description:
      'Sistema d20 clássico simplificado com 6 atributos, modificadores automáticos, Vantagem/Desvantagem, CD e críticos naturais 20/1.',
    powerDiceLabel: 'Bônus / Magia',
    pushRollRuleNote: 'Não utiliza Push Roll; usa Vantagem/Desvantagem e Críticos naturais 20/1.',
    attributes: [
      { key: 'FOR', label: 'Força (FOR)', defaultValue: 14, maxValue: 20, description: 'Força bruta e combate corpo a corpo.' },
      { key: 'DES', label: 'Destreza (DES)', defaultValue: 13, maxValue: 20, description: 'Reflexos, precisão e furtividade.' },
      { key: 'CON', label: 'Constituição (CON)', defaultValue: 13, maxValue: 20, description: 'Vitalidade e vigor.' },
      { key: 'INT', label: 'Inteligência (INT)', defaultValue: 10, maxValue: 20, description: 'Conhecimento, arcanismo e lógica.' },
      { key: 'SAB', label: 'Sabedoria (SAB)', defaultValue: 12, maxValue: 20, description: 'Percepção, intuição e sobrevivência.' },
      { key: 'CAR', label: 'Carisma (CAR)', defaultValue: 11, maxValue: 20, description: 'Presença, persuasão e liderança.' },
    ],
    skills: ['Atletismo', 'Furtividade', 'Percepção', 'Persuasão', 'Investigação', 'Sobrevivência', 'Arcanismo'],
    extraResources: [
      { id: 'inspiration', name: 'Inspiração', defaultValue: 1, maxValue: 3, description: 'Pode conceder Vantagem em um teste decisivo.' },
    ],
    ruleModules: [
      {
        id: 'dnd_crits',
        title: 'Críticos Naturais',
        description: '20 natural é sucesso crítico com impacto máximo; 1 natural é falha crítica com complicação severa.',
      },
    ],
    promptGuidance: 'Use testes de 1d20 + modificador contra CD (Fácil 10, Médio 13, Difícil 16, Extremo 19).',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
];
