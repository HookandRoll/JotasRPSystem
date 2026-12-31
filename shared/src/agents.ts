import { z } from 'zod';
import {
  CharacterStatusSchema,
  CharacterSubStatusSchema,
  LocationAccessLevelSchema,
  LocationStatusSchema,
} from './world.js';

// ========================
// GMD Outputs
// ========================
export const GmdSeasonPlanOutputSchema = z.object({
  seasonTitle: z.string().min(1),
  endGoal: z.string().min(1),
  endCondition: z.string().min(1),
  directorNotes: z.string().default(''),
  startingLocation: z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    scope: z.enum(['canonical', 'agnostic']).default('canonical'),
    category: z
      .enum(['hq_base', 'secret_facility', 'city_landmark', 'wilderness', 'transit', 'other'])
      .default('other'),
    region: z.string().default(''),
    controlledBy: z.string().default(''),
    accessLevel: z.enum(['public', 'restricted', 'secret']).default('public'),
    status: z
      .enum(['intact', 'damaged', 'compromised', 'under_lockdown', 'abandoned', 'destroyed'])
      .default('intact'),
    description: z.string(),
    atmosphere: z.string().default(''),
    currentState: z.string().default('Ativo'),
    features: z.array(z.string()).default([]),
    hiddenCues: z.string().default(''),
    secrets: z.array(z.string()).default([]),
    notableFacts: z.array(z.string()).default([]),
  }),
  initialNpcs: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string().min(1),
      role: z.string().default('NPC'),
      appearance: z.string().default(''),
      personality: z.string().default(''),
      speechStyle: z.string().default(''),
      exampleDialogue: z.string().default(''),
      powersOrTraits: z.string().default(''),
      weaknesses: z.string().default(''),
      backstory: z.string().default(''),
      actingSubtext: z.string().default(''),
      goals: z.array(z.string()).default([]),
      secrets: z.array(z.string()).default([]),
    })
  ).default([]),
  initialClocks: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string().min(1),
      max: z.number().int().min(2).max(12).default(6),
      description: z.string().default(''),
      consequence: z.string().default(''),
    })
  ).default([]),
  arcs: z.array(
    z.object({
      title: z.string().min(1),
      objective: z.string().min(1),
      stakes: z.string().default(''),
      connectedToArcNumbers: z.array(z.number().int().min(1)).default([]),
      linkedSeedTitles: z.array(z.string()).default([]),
      milestones: z.array(z.string()).default([]),
    })
  ).min(1),
  firstEpisode: z.object({
    title: z.string().min(1),
    centralTheme: z.string().default('Investigação e Confronto Inicial'),
    briefing: z.string().min(1),
    directorSecretNotes: z.string().default(''),
    openingScene: z.string().default(''),
    focusBeats: z.array(z.string()).default([]),
    timeframe: z.object({
      startTime: z.string(),
      endLimit: z.string(),
      durationLabel: z.string(),
      hardBoundaryNote: z.string(),
    }),
  }),
});
export type GmdSeasonPlanOutput = z.infer<typeof GmdSeasonPlanOutputSchema>;

export const GmdNextEpisodeOutputSchema = z.object({
  rewriteNeeded: z.boolean().default(false),
  rewriteRationale: z.string().default(''),
  updatedSeasonNotes: z.string().optional(),
  updatedArcObjective: z.string().optional(),
  completedMilestoneTitles: z.array(z.string()).default([]),
  carryOverMilestoneTitles: z.array(z.string()).default([]),
  resolvedSeedIds: z.array(z.string()).default([]),
  advanceToNextArc: z.boolean().default(false),
  nextEpisode: z.object({
    title: z.string().min(1),
    centralTheme: z.string().default('Consequências e Escalada'),
    briefing: z.string().min(1),
    directorSecretNotes: z.string().default(''),
    openingScene: z.string().default(''),
    focusBeats: z.array(z.string()).default([]),
    featuredLocationId: z.string().default(''),
    featuredCharacterIds: z.array(z.string()).default([]),
    timeframe: z.object({
      startTime: z.string(),
      endLimit: z.string(),
      durationLabel: z.string(),
      hardBoundaryNote: z.string(),
    }),
  }),
});
export type GmdNextEpisodeOutput = z.infer<typeof GmdNextEpisodeOutputSchema>;

// ========================
// SCM Outputs
// ========================
export const ScmUpdateOutputSchema = z.object({
  summaryMarkdown: z.string().min(1),
  keyEvents: z.array(z.string()).default([]),
  characterUpserts: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string().min(1),
      role: z.string().optional(),
      status: CharacterStatusSchema.optional(),
      subStatus: CharacterSubStatusSchema.optional(),
      subStatusNote: z.string().optional(),
      currentLocationId: z.string().optional(),
      appearance: z.string().optional(),
      personality: z.string().optional(),
      actingSubtext: z.string().optional(),
      addGoals: z.array(z.string()).default([]),
      addSecrets: z.array(z.string()).default([]),
      addMemories: z.array(z.string()).default([]),
    })
  ).default([]),
  locationUpserts: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string().min(1),
      scope: z.enum(['canonical', 'agnostic']).optional(),
      category: z
        .enum(['hq_base', 'secret_facility', 'city_landmark', 'wilderness', 'transit', 'other'])
        .optional(),
      region: z.string().optional(),
      controlledBy: z.string().optional(),
      accessLevel: z.enum(['public', 'restricted', 'secret']).optional(),
      status: z
        .enum(['intact', 'damaged', 'compromised', 'under_lockdown', 'abandoned', 'destroyed'])
        .optional(),
      description: z.string().optional(),
      atmosphere: z.string().optional(),
      currentState: z.string().optional(),
      hiddenCues: z.string().optional(),
      addFeatures: z.array(z.string()).default([]),
      addSecrets: z.array(z.string()).default([]),
      addNotableFacts: z.array(z.string()).default([]),
      subLocationUpserts: z.array(
        z.object({
          id: z.string().min(1),
          name: z.string().min(1),
          floorOrWing: z.string().optional(),
          accessLevel: LocationAccessLevelSchema.optional(),
          status: LocationStatusSchema.optional(),
          description: z.string().optional(),
          atmosphere: z.string().optional(),
          currentState: z.string().optional(),
          addNotableObjects: z.array(z.string()).default([]),
          removeNotableObjects: z.array(z.string()).default([]),
          addTypicalOccupants: z.array(z.string()).default([]),
          removeTypicalOccupants: z.array(z.string()).default([]),
        })
      ).default([]),
    })
  ).default([]),
  relationUpserts: z.array(
    z.object({
      fromId: z.string().min(1),
      toId: z.string().min(1),
      label: z.string().optional(),
      affinityDelta: z.number().int().min(-5).max(5).default(0),
      trustDelta: z.number().int().min(-5).max(5).default(0),
      tensionDelta: z.number().int().min(-5).max(5).default(0),
      fearDelta: z.number().int().min(-5).max(5).default(0),
      respectDelta: z.number().int().min(-5).max(5).default(0),
      attachmentDelta: z.number().int().min(-5).max(5).default(0),
      isRomantic: z.boolean().optional(),
      summary: z.string().optional(),
      addHistory: z.string().optional(),
    })
  ).default([]),
  playerUpdates: z.object({
    addNotes: z.array(z.string()).default([]),
    addInventory: z.array(z.string()).default([]),
    removeInventory: z.array(z.string()).default([]),
    addConditions: z.array(z.string()).default([]),
    removeConditions: z.array(z.string()).default([]),
  }).default({}),
});
export type ScmUpdateOutput = z.infer<typeof ScmUpdateOutputSchema>;

// ========================
// Keeper Outputs
// ========================
export const TurnTimeCategorySchema = z.enum([
  'dialogue',
  'quick_action',
  'short_activity',
  'work_or_search',
  'city_travel',
  'long_activity',
  'sleep',
]);
export type TurnTimeCategory = z.infer<typeof TurnTimeCategorySchema>;

export const KeeperTurnClockOutputSchema = z.object({
  elapsedMinutes: z.number().int().min(0).max(1440),
  timeReason: z.string().default('Interação em cena'),
  locationName: z.string().optional(),
});
export type KeeperTurnClockOutput = z.infer<typeof KeeperTurnClockOutputSchema>;

export const KeeperUpdateOutputSchema = z.object({
  newDay: z.number().int().min(1),
  newTimeOfDay: z.string().min(1),
  newInWorldDate: z.string().min(1),
  timelineEvents: z.array(
    z.object({
      inWorldTime: z.string(),
      day: z.number().int().min(1),
      title: z.string(),
      description: z.string(),
      involvedIds: z.array(z.string()).default([]),
    })
  ).default([]),
  worldSummary: z.string().optional(),
  activeLocationId: z.string().optional(),
  addActiveFacts: z.array(z.string()).default([]),
  removeActiveFacts: z.array(z.string()).default([]),
  clockUpdates: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string().optional(),
      delta: z.number().int().default(0),
      description: z.string().optional(),
      consequence: z.string().optional(),
      max: z.number().int().min(1).optional(),
    })
  ).default([]),
  continuityAlerts: z.array(z.string()).default([]),
  continuityBrief: z.string().min(1),
  scheduledEventsToAdd: z.array(
    z.object({
      title: z.string().min(1),
      description: z.string().default(''),
      targetDateISO: z.string().default(''),
      targetDay: z.number().int().min(1).optional(),
      targetTime: z.string().default(''),
      locationName: z.string().default(''),
      priority: z.enum(['mandatory', 'optional']).default('mandatory'),
    })
  ).default([]),
  completedScheduledEventIds: z.array(z.string()).default([]),
});
export type KeeperUpdateOutput = z.infer<typeof KeeperUpdateOutputSchema>;

export const AiCastGenerationOutputSchema = z.object({
  characters: z.array(
    z.object({
      name: z.string().min(1),
      role: z.string().default('NPC'),
      tier: z.enum(['secondary', 'tertiary', 'villain', 'ally', 'neutral']).default('secondary'),
      appearance: z.string().default(''),
      personality: z.string().default(''),
      speechStyle: z.string().default(''),
      exampleDialogue: z.string().default(''),
      powersOrTraits: z.string().default(''),
      weaknesses: z.string().default(''),
      backstory: z.string().default(''),
      actingSubtext: z.string().default(''),
      goals: z.array(z.string()).default([]),
      secrets: z.array(z.string()).default([]),
      tags: z.array(z.string()).default([]),
    })
  ),
});
export type AiCastGenerationOutput = z.infer<typeof AiCastGenerationOutputSchema>;

export const GmdNetworkProposalOutputSchema = z.object({
  summary: z.string().default(''),
  factions: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string().min(1),
      kind: z.enum(['faction', 'solo_actor', 'personal_circle']).default('faction'),
      leader: z.string().default(''),
      territory: z.string().default(''),
      ideology: z.string().default(''),
      memberNames: z.array(z.string()).default([]),
      power: z.number().int().min(1).max(10).default(5),
      influence: z.number().int().min(0).max(10).default(5),
      stanceTowardPlayer: z
        .enum(['allied', 'friendly', 'neutral', 'wary', 'fearful', 'hostile'])
        .default('neutral'),
      currentGoal: z.string().default(''),
      currentActivity: z.string().default(''),
    })
  ).default([]),
  characterConnections: z.array(
    z.object({
      fromName: z.string().min(1), // "player" or character name
      toName: z.string().min(1),
      label: z.string().min(1),
      affinity: z.number().int().min(-10).max(10).default(0),
      trust: z.number().int().min(-10).max(10).default(0),
      tension: z.number().int().min(0).max(10).default(0),
      fear: z.number().int().min(0).max(10).default(0),
      respect: z.number().int().min(-10).max(10).default(0),
      attachment: z.number().int().min(0).max(20).default(0),
      isRomantic: z.boolean().default(false),
      summary: z.string().default(''),
      historyBasis: z.string().default(''),
    })
  ).default([]),
});
export type GmdNetworkProposalOutput = z.infer<typeof GmdNetworkProposalOutputSchema>;

export const WorldRegenerationOutputSchema = z.object({
  headline: z.string().min(1),
  timePassedLabel: z.string().default('1 semana'),
  timePassedDays: z.number().int().min(0).max(365).default(7),
  events: z.array(
    z.object({
      factionId: z.string().default(''),
      actorName: z.string().min(1),
      impactLevel: z.enum(['direct_reaction', 'indirect_ripple', 'unaffected_own_life']).default('unaffected_own_life'),
      scope: z.enum(['personal', 'local', 'regional', 'global']).default('regional'),
      title: z.string().min(1),
      description: z.string().min(1),
      howTheyViewPlayer: z.string().default(''),
    })
  ).min(1),
  factionUpdates: z.array(
    z.object({
      factionId: z.string().min(1),
      powerDelta: z.number().int().min(-5).max(5).default(0),
      influenceDelta: z.number().int().min(-5).max(5).default(0),
      newStanceTowardPlayer: z
        .enum(['allied', 'friendly', 'neutral', 'wary', 'fearful', 'hostile'])
        .optional(),
      newLeader: z.string().optional(),
      newGoal: z.string().optional(),
      newActivity: z.string().optional(),
      reactionToPlayer: z.string().optional(),
      addRecentEvent: z.string().optional(),
    })
  ).default([]),
  characterMemoryUpdates: z.array(
    z.object({
      characterId: z.string().min(1),
      addMemory: z.string().min(1),
      newGoal: z.string().optional(),
    })
  ).default([]),
  addPublicFacts: z.array(z.string()).default([]),
  updatedWorldSummary: z.string().optional(),
  updatedContinuityBrief: z.string().min(1),
});
export type WorldRegenerationOutput = z.infer<typeof WorldRegenerationOutputSchema>;

export interface PipelineStepResult {
  agent: 'scm' | 'keeper' | 'gmd';
  status: 'ok' | 'error';
  summary: string;
  details?: unknown;
}
