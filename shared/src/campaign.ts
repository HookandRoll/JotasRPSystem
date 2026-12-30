import { z } from 'zod';
import { CampaignSystemSchema, RollRequestSchema, RollResultSchema } from './rules.js';

export const WorldHistoryEventSchema = z.object({
  id: z.string().min(1),
  dateLabel: z.string().min(1), // e.g. "2012", "3 anos antes", "19 ABY"
  title: z.string().min(1),
  description: z.string().min(1),
  involvedNames: z.array(z.string()).default([]),
  relationshipImpact: z.string().default(''),
});
export type WorldHistoryEvent = z.infer<typeof WorldHistoryEventSchema>;

export const CampaignMetaSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  system: CampaignSystemSchema,
  ruleSystemId: z.string().default('hero_world_yze'),
  universe: z.string().default('Original'),
  genre: z.string().default('Fantasia'),
  tone: z.string().default('Equilibrado, investigativo e cinematográfico'),
  premise: z.string().default(''),
  startEraLabel: z.string().default(''),
  startDateISO: z.string().default('2026-03-14'),
  startTimeOfDay: z.string().default('09:00'),
  worldHistory: z.array(WorldHistoryEventSchema).default([]),
  houseRules: z.array(z.string()).default([
    'Nunca retirar a iniciativa ou falar pelo personagem do jogador.',
    'Respeitar rigorosamente o timeframe do episódio atual.',
    'Sem puxar socos (No Pulling Punches): riscos, ferimentos e derrotas são reais; nenhum NPC/Boss tem plot armor.',
    'Zero spoilers: o Narrator nunca sabe nem antecipa planos futuros do GMD.',
  ]),
  noPullingPunches: z.boolean().default(true),
  activeSeasonId: z.string().nullable().default(null),
  activeArcId: z.string().nullable().default(null),
  activeEpisodeId: z.string().nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type CampaignMeta = z.infer<typeof CampaignMetaSchema>;

export const PlotSeedSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  description: z.string().default(''),
  priority: z.enum(['must_happen', 'may_happen']).default('must_happen'),
  status: z.enum(['pending', 'in_progress', 'resolved', 'discarded']).default('pending'),
  addedBy: z.enum(['player', 'gmd']).default('player'),
});
export type PlotSeed = z.infer<typeof PlotSeedSchema>;

export const SeasonSchema = z.object({
  id: z.string().min(1),
  number: z.number().int().min(1),
  title: z.string().min(1),
  premise: z.string().default(''),
  endGoal: z.string().default(''),
  endCondition: z.string().default(''),
  plotSeeds: z.array(PlotSeedSchema).default([]),
  directorNotes: z.string().default(''),
  status: z.enum(['planned', 'active', 'completed']).default('active'),
  arcOrder: z.array(z.string()).default([]),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Season = z.infer<typeof SeasonSchema>;

export const ArcMilestoneSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  completed: z.boolean().default(false),
});
export type ArcMilestone = z.infer<typeof ArcMilestoneSchema>;

export const ArcSchema = z.object({
  id: z.string().min(1),
  seasonId: z.string().min(1),
  number: z.number().int().min(1),
  title: z.string().min(1),
  objective: z.string().default(''),
  stakes: z.string().default(''),
  connectedArcIds: z.array(z.string()).default([]),
  linkedSeedIds: z.array(z.string()).default([]),
  milestones: z.array(ArcMilestoneSchema).default([]),
  episodeOrder: z.array(z.string()).default([]),
  directorNotes: z.string().default(''),
  status: z.enum(['planned', 'active', 'completed', 'rewritten']).default('planned'),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Arc = z.infer<typeof ArcSchema>;

export const EpisodeTimeframeSchema = z.object({
  startTime: z.string().default('Dia 1 — 09:00'),
  endLimit: z.string().default('Dia 1 — 18:00'),
  durationLabel: z.string().default('Um dia inteiro'),
  hardBoundaryNote: z.string().default('O episódio deve se manter estritamente dentro desta janela de tempo.'),
});
export type EpisodeTimeframe = z.infer<typeof EpisodeTimeframeSchema>;

export const SceneModeSchema = z.enum(['normal', 'training', 'combat', 'simulation']);
export type SceneMode = z.infer<typeof SceneModeSchema>;

export const SCENE_MODE_META: Record<
  SceneMode,
  { label: string; shortLabel: string; description: string; narratorDirective: string }
> = {
  normal: {
    label: 'Normal (Conversa / Exploração)',
    shortLabel: 'Normal',
    description: 'Diálogo entre NPCs, cotidiano, investigação e drama sem combate ativo.',
    narratorDirective:
      'MODO NORMAL (Conversa / Exploração): Cena cotidiana, diálogo, investigação ou drama entre personagens. Não force combates aleatórios nem alertas falsos sem gatilho real.',
  },
  training: {
    label: 'Treino (Combate Controlado)',
    shortLabel: 'Treino',
    description: 'Treinamento físico ou de poderes — pode haver sparring/combate, mas com foco em técnica, controle e segurança (não-letal).',
    narratorDirective:
      'MODO TREINO (Treinamento Controlado / Não-Letal): Os personagens estão em treinamento real (sparring, prática de poderes ou exercício tático). Golpes e desgaste são reais, mas o objetivo é avaliação, técnica e segurança — colegas/instrutores NÃO tentam matar o protagonista e podem interromper o exercício se houver risco grave.',
  },
  combat: {
    label: 'Combate Real (Luta Letal)',
    shortLabel: 'Combate',
    description: 'Luta real de vida ou morte — riscos graves, ferimentos reais e sem puxar socos.',
    narratorDirective:
      'MODO COMBATE REAL (Luta Letal): Confronto real com ameaça genuína! Sem puxar socos: danos, ferimentos, munição, fadiga e morte são 100% reais e definitivos. Nenhum inimigo ou NPC tem plot armor.',
  },
  simulation: {
    label: 'Simulação (Sala de Perigo)',
    shortLabel: 'Simulação',
    description: 'Simulação holográfica e sensorial (ex.: Sala de Perigo) — NADA no cenário é real; inimigos e civis são projeções.',
    narratorDirective:
      'MODO SIMULAÇÃO HOLOGRÁFICA (Sala de Perigo — NADA É REAL): O protagonista está DENTRO de uma simulação holográfica/sensorial controlada. TODOS os inimigos, civis, prédios, armas e cenários da simulação são PROJEÇÕES HOLOGRÁFICAS E CAMPOS DE FORÇA — NINGUÉM ali existe de verdade e NINGUÉM pode morrer de verdade! Mantenha lembretes sutis da natureza simulada (console/observadores, travas de segurança, desmaterialização ao ser abatido ou encerrado) e JAMAIS esqueça que se trata de uma simulação.',
  },
};

export const CombatTargetTrackerSchema = z.object({
  id: z.string().min(1),
  characterId: z.string().optional(),
  name: z.string().min(1),
  threatLevel: z.number().int().min(1).max(10).default(3),
  constitution: z.number().int().min(1).max(10).optional(),
  currentSuccesses: z.number().int().min(0).default(0),
  requiredSuccesses: z.number().int().min(1).max(999).default(2),
  status: z.enum(['active', 'staggered', 'defeated', 'retreated']).default('active'),
  engaged: z.boolean().optional(),
  conditions: z.array(z.string()).optional(),
  notes: z.string().default(''),
});
export type CombatTargetTracker = z.infer<typeof CombatTargetTrackerSchema>;

export const EpisodeSchema = z.object({
  id: z.string().min(1),
  seasonId: z.string().min(1),
  arcId: z.string().min(1),
  number: z.number().int().min(1),
  title: z.string().min(1),
  centralTheme: z.string().default('Exploração e Tensão'),
  briefing: z.string().default(''),
  directorSecretNotes: z.string().default(''), // GMD-ONLY! Physically stripped from Narrator context to prevent spoilers/plot-armor
  openingScene: z.string().default(''),
  openingGenerated: z.boolean().default(false),
  focusBeats: z.array(z.string()).default([]),
  timeframe: EpisodeTimeframeSchema,
  featuredCharacterIds: z.array(z.string()).default([]),
  featuredLocationId: z.string().default(''),
  sceneMode: SceneModeSchema.default('normal'),
  combatTrackers: z.array(CombatTargetTrackerSchema).optional(),
  playerCombatHp: z.number().int().min(0).optional(),
  combatAdvantageDice: z.number().int().min(0).max(6).optional(),
  emergencyNotes: z.string().default(''),
  status: z.enum(['planned', 'active', 'completed']).default('planned'),
  stagedRoll: RollResultSchema.optional(),
  pendingRollRequest: RollRequestSchema.nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Episode = z.infer<typeof EpisodeSchema>;

export const TranscriptEntrySchema = z.object({
  id: z.string().min(1),
  role: z.enum(['player', 'narrator', 'roll_request', 'roll_result', 'system']),
  content: z.string(),
  speakerId: z.string().optional(),
  speakerName: z.string().optional(),
  speakerPortraitUrl: z.string().optional(),
  elapsedMinutes: z.number().int().min(0).optional(),
  inWorldClock: z.string().optional(),
  clockProvisional: z.boolean().optional(),
  clockReason: z.string().optional(),
  locationName: z.string().optional(),
  rollRequest: RollRequestSchema.optional(),
  rollResult: RollResultSchema.optional(),
  timestamp: z.string(),
});
export type TranscriptEntry = z.infer<typeof TranscriptEntrySchema>;
