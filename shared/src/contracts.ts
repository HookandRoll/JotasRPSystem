import type { Arc, CampaignMeta, Episode, Season, TranscriptEntry } from './campaign.js';
import type { PlayerSheet } from './rules.js';
import type { RuleSystemDefinition } from './ruleSystems.js';
import type { WorldState, Timeline, CharacterFile, LocationFile, LoreDocument, RelationsFile } from './world.js';

export interface CampaignSnapshot {
  legacyCheckpoint?: string;
  meta: CampaignMeta;
  ruleSystem: RuleSystemDefinition;
  player: PlayerSheet;
  worldState: WorldState;
  timeline: Timeline;
  characters: CharacterFile[];
  locations: LocationFile[];
  lore: LoreDocument[];
  relations: RelationsFile;
  seasons: Array<{
    season: Season;
    arcs: Array<{
      arc: Arc;
      episodes: Episode[];
    }>;
  }>;
}

export interface ContextPackResponse {
  contextText: string;
  stats: {
    charactersIncluded: number;
    locationsIncluded: number;
    relationsIncluded: number;
    transcriptEntries: number;
    estimatedChars: number;
    fogOfWarEnforced?: boolean;
  };
}

export interface TurnUpdate {
  episode: Episode;
  entries: TranscriptEntry[];
  timeline: Omit<Timeline, 'events'>;
}

export interface EpisodeVersion {
  seasonId: string;
  arcId: string;
  episodeId: string;
  lastEntryId: string;
}
