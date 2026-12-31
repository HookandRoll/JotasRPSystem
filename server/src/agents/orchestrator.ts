import {
  buildMockOriginalCast,
  buildMockNetworkProposal,
  buildMockWorldRegeneration,
  buildMockSeasonPlan,
  buildMockNarratorReply,
  buildMockScmOutput,
  buildMockKeeperOutput,
  buildMockGmdNextEpisode,
} from './mockAgents.js';
import crypto from 'node:crypto';
import { z } from 'zod';
import {
  AiCastGenerationOutputSchema,
  CHARACTER_MEDIUM_MEMORY_WINDOW,
  CHARACTER_RECENT_MEMORY_LIMIT,
  computeRelationProfile,
  computeTrackerCapacity,
  formatDiceSpec,
  getLiteDnDAttackDamage,
  GmdNetworkProposalOutputSchema,
  GmdNextEpisodeOutputSchema,
  GmdSeasonPlanOutputSchema,
  KeeperTurnClockOutputSchema,
  KeeperUpdateOutputSchema,
  LEGACY_THREAT_TO_LEVEL,
  resolveProgressionMode,
  resolveThreatLevel,
  RollRequestSchema,
  SCENE_MODE_META,
  ScmUpdateOutputSchema,
  TurnTimeCategorySchema,
  WorldRegenerationOutputSchema,
  type AiCastGenerationOutput,
  type Arc,
  type CampaignSystem,
  type CharacterFile,
  type CharacterTier,
  type CombatTargetTracker,
  type Episode,
  type EpisodeVersion,
  type GmdNetworkProposalOutput,
  type GmdNextEpisodeOutput,
  type GmdSeasonPlanOutput,
  type KeeperTurnClockOutput,
  type KeeperUpdateOutput,
  type LiteDnDRollResult,
  type PipelineStepResult,
  type PlayerSheet,
  type PlotSeed,
  type ProgressionMode,
  type RollRequest,
  type RollResult,
  type ScmUpdateOutput,
  type Season,
  type Timeline,
  type TranscriptEntry,
  type TurnTimeCategory,
  type WorldRegenerationOutput,
  type WorldTurnReport,
  type WorldTurnTrigger,
  type WorldHistoryEvent,
  type XpAwardEntry,
} from '@rps/shared';
import { FileMemoryStore, slugifyId, type CampaignSnapshot } from '../storage/fileStore.js';
import { completeStructuredJson, streamText, type ChatMessage } from '../llm/llmClient.js';
import {
  buildEpisodeOpeningCommand,
  buildGmdNextEpisodeSystemPrompt,
  buildGmdSeasonSystemPrompt,
  buildKeeperRollingSummarySystemPrompt,
  buildKeeperSystemPrompt,
  buildKeeperTurnClockSystemPrompt,
  buildNarratorSystemPrompt,
  buildScmSystemPrompt,
} from './prompts.js';
import { activateEpisode, matchExistingCharacter } from './seasonLifecycle.js';
import { assertEpisodeVersion } from './gameCommands.js';
import { sceneSnapshot, recentSummaries, loadNarrativeChronicle } from '../storage/scene.js';
import { CampaignBusy, inside } from '../storage/campaignTransaction.js';
import { buildNarratorContextPack, filterPrivate } from './contextBuilder.js';
import { buildNarrativeRepetitionHint } from './narrativeRepetition.js';
import { formatRollResultText } from '../rules/diceEngine.js';
import {
  countYzeSelectedStunts,
  formatCombatResolutionForNarrator,
  isDeterministicCombatRoll,
  resolveYzeCombatTurn,
} from '../rules/combatEngine.js';
import {
  formatLiteDnDCombatForNarrator,
  isLiteDnDCombatRoll,
  resolveLiteDnDCombatTurn,
} from '../rules/liteDnDCombatEngine.js';
import { evaluateEpisodeXpDeterministic, evaluateEpisodeXpWithAgent } from '../rules/xpEngine.js';
import {
  advanceTimelineClock,
  describeDaylightForClock,
  extractExplicitActionDuration,
  formatBrDate,
  formatDeltaLabel,
  getScheduledEventDaysUntil,
  remainingMinutes,
  resolveProvisionalTurnMinutes,
  resolveScheduledEventTiming,
  syncTimelineForwardToEpisodeStart,
  syncTimelineFromString,
  timelineTotalMinutes,
} from '../rules/timeEngine.js';

interface CombatTargetReversalDiff {
  targetId: string;
  targetName: string;
  before: CombatTargetTracker | null;
  after: CombatTargetTracker | null;
}

interface TurnReversalSnapshot {
  entryId: string;
  combatTargetDiffs?: CombatTargetReversalDiff[];
  combatTrackersBefore?: CombatTargetTracker[];
  combatTrackersAfter?: CombatTargetTracker[];
  playerCombatHpBefore?: number | null;
  playerCombatHpAfter?: number | null;
  playerSheetHpBefore?: number;
  playerSheetHpAfter?: number;
  combatAdvantageDiceBefore?: number | null;
  combatAdvantageDiceAfter?: number | null;
  playerAttributeKey?: string;
  playerAttributeCurrentBefore?: number;
  playerAttributeCurrentAfter?: number;
  playerStressBefore?: number;
  playerStressAfter?: number;
  activeLocationIdBefore?: string;
  activeLocationIdAfter?: string;
  activeSubLocationIdBefore?: string;
  activeSubLocationIdAfter?: string;
  featuredLocationIdBefore?: string;
  featuredLocationIdAfter?: string;
}

function computeCombatTargetDiffs(
  beforeList: CombatTargetTracker[],
  afterList: CombatTargetTracker[]
): CombatTargetReversalDiff[] {
  const beforeById = new Map(beforeList.map((t) => [t.id, t]));
  const afterById = new Map(afterList.map((t) => [t.id, t]));
  const allIds = new Set([...beforeById.keys(), ...afterById.keys()]);
  const diffs: CombatTargetReversalDiff[] = [];
  for (const targetId of allIds) {
    const b = beforeById.get(targetId) ?? null;
    const a = afterById.get(targetId) ?? null;
    if (JSON.stringify(b) !== JSON.stringify(a)) {
      diffs.push({
        targetId,
        targetName: a?.name ?? b?.name ?? targetId,
        before: b ? structuredClone(b) : null,
        after: a ? structuredClone(a) : null,
      });
    }
  }
  return diffs;
}

const FIXED_INTERVAL_CLOCK_REASON = 'Resolução de teste';

export const NARRATOR_TRANSCRIPT_WINDOW = 60; // ~30 player+narrator turns
export const NARRATOR_TRANSCRIPT_STRIDE = 12; // block-strided cutoff: keeps GPU KV-cache 100% warm across 11 of 12 turns!
export const ROLLING_SUMMARY_MIN_OVERFLOW = 10; // min newly-exited substantive entries before generating/updating rolling summary
export const ROLLING_SUMMARY_MAX_CHARS = 3000; // strict character ceiling for provisional rolling summary

/**
 * Computes a block-strided start index for the Narrator's live transcript window.
 * Instead of sliding 1 entry per turn (which invalidates the ~30k-token GPU KV-cache on every single turn once
 * the episode passes 60 entries), the window grows from 60 to 71 entries and drops 12 entries at once at 72, 84, 96...
 * Never splits a `roll_request` / `roll_result` pair at the boundary.
 */
export function computeStableTranscriptWindowStart(
  totalEntries: number,
  transcript?: Pick<TranscriptEntry, 'role'>[]
): number {
  if (totalEntries < NARRATOR_TRANSCRIPT_WINDOW + NARRATOR_TRANSCRIPT_STRIDE) return 0;
  let start =
    Math.floor((totalEntries - NARRATOR_TRANSCRIPT_WINDOW) / NARRATOR_TRANSCRIPT_STRIDE) *
    NARRATOR_TRANSCRIPT_STRIDE;
  if (transcript && start > 0 && transcript[start]?.role === 'roll_result') {
    start -= 1;
  }
  return start;
}

export interface EpisodeRollingSummary {
  coveredEntryIds: string[];
  lastCoveredEntryId: string;
  summary: string;
  updatedAt: string;
}

function clampRollingSummaryChars(raw: string, maxChars = ROLLING_SUMMARY_MAX_CHARS): string {
  const clean = raw.trim();
  if (clean.length <= maxChars) return clean;
  const slice = clean.slice(0, maxChars - 3);
  const lastBreak = Math.max(slice.lastIndexOf('\n'), slice.lastIndexOf('. '));
  return `${(lastBreak > Math.floor(maxChars * 0.65) ? slice.slice(0, lastBreak + 1) : slice).trim()}...`;
}

function buildEmergencyNotesBlock(episode: Episode): string {
  const notes = episode.emergencyNotes?.trim();
  if (!notes) return '';
  return [
    `NOTAS DE EMERGÊNCIA DO EPISÓDIO (3º NÍVEL — TEMPORÁRIO DESTE EPISÓDIO · PRIORIDADE MÁXIMA):`,
    notes,
    `- OBEDEÇA rigorosamente todos os fatos e limites de conhecimento acima (se a nota restringe quem sabe de algo, NENHUM outro NPC pode saber, comentar ou agir como se soubesse disso!).`,
  ].join('\n');
}

function buildDirectRelationRecencyBlock(
  snapshot: CampaignSnapshot,
  presentCharacters: CharacterFile[]
): string {
  const presentIds = new Set(presentCharacters.map((c) => c.id));
  if (presentIds.size === 0) return '';
  const charNameById = new Map(presentCharacters.map((c) => [c.id, c.name]));
  const direct = snapshot.relations.relations
    .filter((r) => r.toId === 'player' && presentIds.has(r.fromId))
    .map((r) => ({ rel: r, profile: computeRelationProfile(r) }))
    .filter(
      ({ rel, profile }) =>
        profile.archetype !== 'Conhecido Neutro' ||
        Math.abs(rel.affinity ?? 0) >= 3 ||
        Math.abs(rel.respect ?? 0) >= 4 ||
        (rel.attachment ?? 0) >= 3 ||
        rel.tension >= 4
    )
    .sort((a, b) => {
      const score = (x: typeof a) =>
        Math.abs(x.rel.affinity ?? 0) +
        Math.abs(x.rel.respect ?? 0) +
        Math.abs(x.rel.trust ?? 0) +
        (x.rel.attachment ?? 0) +
        x.rel.tension;
      return score(b) - score(a);
    })
    .slice(0, 6);

  if (direct.length === 0) return '';
  const fmt = (n: number) => (n >= 0 ? `+${n}` : `${n}`);
  return [
    `Relações diretas com ${snapshot.player.name} nesta cena (OBEDEÇA A TAG — ela supera a frieza/acidez padrão da ficha!):`,
    ...direct.map(({ rel, profile }) => {
      const name = charNameById.get(rel.fromId) ?? rel.fromId;
      const tags = profile.uniqueTags.length > 0 ? ` · ${profile.uniqueTags.join(', ')}` : '';
      const affStr = profile.affinityCappedByFear
        ? `Afin ${fmt(profile.expressedAffinity)} (base ${fmt(profile.baseAffinity)}, contida pelo temor)`
        : `Afin ${fmt(profile.expressedAffinity)}`;
      return `- ${name}: [${profile.archetype}${tags} | ${rel.label}] (${affStr}, Conf ${fmt(rel.trust)}, Resp ${fmt(rel.respect ?? 0)}, Apeg ${rel.attachment ?? 0}/${profile.attachmentCap}, Tens ${rel.tension}/10) → ${profile.behavioralDirective}`;
    }),
  ].join('\n');
}

export interface ParsedSceneState {
  timeCategory?: TurnTimeCategory;
  elapsedMinutes?: number;
  timeReason?: string;
  locationName?: string;
  speakerId?: string;
  speakerName?: string;
}

export interface ParsedCombatTargetDirective {
  id?: string;
  name: string;
  threatLevel?: number;
  constitution?: number;
  addSuccesses?: number;
  source?: 'player' | 'ally';
  areaAttack?: boolean;
  status?: CombatTargetTracker['status'];
  notes?: string;
}

export interface ParsedCombatUpdate {
  clear?: boolean;
  areaAttack?: boolean;
  targets: ParsedCombatTargetDirective[];
}

interface PreservedManualCombatNote {
  targetId: string;
  targetName: string;
  notes: string;
}

function overlayPreservedCombatNotes(
  trackers: CombatTargetTracker[],
  preserved?: Map<string, PreservedManualCombatNote>
): CombatTargetTracker[] {
  if (!preserved || preserved.size === 0) return trackers;
  const norm = (s: string) =>
    s
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  const byNormName = new Map<string, PreservedManualCombatNote>();
  for (const item of preserved.values()) {
    const n = norm(item.targetName);
    if (n) byNormName.set(n, item);
  }
  return trackers.map((t) => {
    const match = preserved.get(t.id) ?? byNormName.get(norm(t.name));
    return match ? { ...t, notes: match.notes } : t;
  });
}

function tryParseLooseJsonValue(raw: string): unknown | null {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const candidates: string[] = [cleaned];
  const firstObj = cleaned.indexOf('{');
  const lastObj = cleaned.lastIndexOf('}');
  const firstArr = cleaned.indexOf('[');
  const lastArr = cleaned.lastIndexOf(']');
  if (firstObj !== -1 && lastObj > firstObj && (firstArr === -1 || firstObj < firstArr)) {
    candidates.push(cleaned.slice(firstObj, lastObj + 1));
  } else if (firstArr !== -1 && lastArr > firstArr) {
    candidates.push(cleaned.slice(firstArr, lastArr + 1));
  }
  for (const cand of candidates) {
    try {
      return JSON.parse(cand);
    } catch {
      try {
        const repaired = cand
          .replace(/[“”]/g, '"')
          .replace(/[‘’]/g, "'")
          // Fix missing closing quote on JSON key before colon, e.g. `"constitution:6` -> `"constitution":6`
          .replace(/"([a-zA-Z_][a-zA-Z0-9_-]*)\s*:/g, '"$1":')
          // Fix completely unquoted JSON keys, e.g. `{name:"X", con:6}` -> `{"name":"X", "con":6}`
          .replace(/([{,]\s*)([a-zA-Z_][a-zA-Z0-9_-]*)\s*:/g, '$1"$2":')
          .replace(/,\s*([}\]])/g, '$1');
        return JSON.parse(repaired);
      } catch {
        // continue
      }
    }
  }
  return null;
}

function tryParseLooseJson(raw: string): Record<string, unknown> | null {
  const parsed = tryParseLooseJsonValue(raw);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>;
  }
  return null;
}

function coerceThreatLevel(raw: unknown): number | undefined {
  const n = coerceOptionalInt(raw);
  if (n !== undefined && n >= 1 && n <= 10) return n;
  if (typeof raw === 'string') {
    const s = raw.trim().toLowerCase();
    if (s in LEGACY_THREAT_TO_LEVEL) {
      return LEGACY_THREAT_TO_LEVEL[s as keyof typeof LEGACY_THREAT_TO_LEVEL];
    }
  }
  return undefined;
}

function coerceCombatStatus(raw: unknown): CombatTargetTracker['status'] | undefined {
  if (typeof raw !== 'string') return undefined;
  const s = raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
  if (s === 'defeated' || s === 'ko' || s === 'dead' || s.includes('derrot') || s.includes('neutraliz') || s.includes('abatid')) return 'defeated';
  if (s === 'retreated' || s === 'fled' || s === 'escaped' || s.includes('fug') || s.includes('recu')) return 'retreated';
  if (s === 'staggered' || s.includes('abalad') || s.includes('ferid')) return 'staggered';
  if (s === 'active' || s.includes('ativ') || s.includes('pe')) return 'active';
  return undefined;
}

function parseCombatUpdatePayload(raw: string): ParsedCombatUpdate | null {
  const parsed = tryParseLooseJsonValue(raw);
  if (!parsed || typeof parsed !== 'object') return null;

  let clear = false;
  let topLevelAreaAttack = false;
  let rawTargets: unknown[] = [];

  if (Array.isArray(parsed)) {
    rawTargets = parsed;
  } else {
    const obj = parsed as Record<string, unknown>;
    clear = Boolean(obj.clear ?? obj.end ?? obj.ended ?? obj.combatEnded);
    topLevelAreaAttack = Boolean(obj.areaAttack ?? obj.aoe ?? obj.multiTarget);
    const listCandidate = obj.targets ?? obj.enemies ?? obj.opponents ?? obj.upsert ?? obj.combatTrackers;
    if (Array.isArray(listCandidate)) {
      rawTargets = listCandidate;
    } else if (typeof obj.name === 'string' && obj.name.trim()) {
      rawTargets = [obj];
    }
  }

  const targets: ParsedCombatTargetDirective[] = [];
  for (const item of rawTargets) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const name = String(rec.name ?? rec.target ?? rec.enemy ?? rec.id ?? '').trim().slice(0, 120);
    if (!name) continue;
    const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : undefined;
    const threatLevel = coerceThreatLevel(
      rec.threatLevel ?? rec.threatLevel_level ?? rec.tier ?? rec.threat ?? rec.threatTier ?? rec.level
    );
    const rawCon = coerceOptionalInt(rec.constitution ?? rec.con ?? rec.const);
    const constitution = rawCon !== undefined ? Math.max(1, Math.min(10, rawCon)) : undefined;
    const rawAdd = coerceOptionalInt(rec.addSuccesses ?? rec.addDamage ?? rec.delta ?? rec.damage ?? rec.hits ?? rec.successesAdded);
    const addSuccesses = rawAdd !== undefined && rawAdd > 0 ? Math.min(999, rawAdd) : undefined;
    const rawSource = String(rec.source ?? rec.attacker ?? rec.origin ?? '').trim().toLowerCase();
    const source: 'player' | 'ally' | undefined =
      rawSource === 'ally' || rawSource === 'aliado' || rawSource === 'npc' || rec.allyHit === true || rec.byAlly === true
        ? 'ally'
        : rawSource === 'player' || rawSource === 'jogador'
          ? 'player'
          : undefined;
    const areaAttack = Boolean(rec.areaAttack ?? rec.aoe ?? rec.multiTarget ?? topLevelAreaAttack) || undefined;
    const status = coerceCombatStatus(rec.status);
    const notesRaw = String(rec.notes ?? rec.note ?? rec.tacticalNote ?? rec.statusNote ?? '').trim();
    const notes = notesRaw ? notesRaw.slice(0, 240) : undefined;

    targets.push({ id, name, threatLevel, constitution, addSuccesses, source, areaAttack, status, notes });
  }

  if (!clear && targets.length === 0) return null;
  return { ...(clear ? { clear: true } : {}), ...(topLevelAreaAttack ? { areaAttack: true } : {}), targets };
}

const LITE_DND_ALLY_DAMAGE_CAP = 20;

export function applyCombatUpdateToTrackers(
  snapshot: Pick<CampaignSnapshot, 'characters' | 'worldState'>,
  existingTrackers: CombatTargetTracker[],
  update: ParsedCombatUpdate,
  rollValidation?: { confirmedPlayerSuccesses?: number; nonRollCap?: number },
  system: CampaignSystem = 'hero_world_yze'
): CombatTargetTracker[] {
  if (update.clear && update.targets.length === 0) {
    return [];
  }

  const norm = (s: string) =>
    s
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();

  const next: CombatTargetTracker[] = update.clear ? [] : existingTrackers.map((t) => ({ ...t }));
  const bestiary = snapshot.worldState.bestiary ?? [];

  // Step 1: Resolve canonical targets and consolidate duplicate rows in the same <COMBAT_UPDATE>
  // so listing the same enemy twice NEVER doubles damage!
  interface ConsolidatedCombatTarget {
    key: string;
    existingIdx: number;
    canonicalName: string;
    canonicalCharId?: string;
    threatLevel: number;
    constitution: number;
    requiredSuccesses: number;
    playerAddSuccesses: number;
    allyAddSuccesses: number;
    areaAttack: boolean;
    status?: CombatTargetTracker['status'];
    notes?: string;
  }

  const consolidatedOrder: ConsolidatedCombatTarget[] = [];
  const consolidatedByKey = new Map<string, ConsolidatedCombatTarget>();

  for (const dir of update.targets) {
    const dirNorm = norm(dir.name);
    const dirIdSlug = dir.id ? slugifyId(dir.id, 'tgt') : slugifyId(dir.name, 'tgt');

    // 1. Match canonical NPC or Bestiary entry so server enforces real Threat Tier & CON
    const matchedNpc = matchExistingCharacter(snapshot.characters, dir.id, dir.name);
    const matchedMook = matchedNpc
      ? undefined
      : bestiary.find((b) => {
          const bNorm = norm(b.name);
          const bBase = norm(b.name.split('(')[0]);
          return (
            b.id === dirIdSlug ||
            bNorm === dirNorm ||
            (bBase.length >= 4 && (dirNorm.includes(bBase) || bBase.includes(dirNorm)))
          );
        });

    const canonicalName = matchedNpc?.name ?? matchedMook?.name ?? dir.name;
    const canonicalCharId = matchedNpc?.id;
    const npcCon = matchedNpc?.stats
      ? Object.entries(matchedNpc.stats).find(([k]) => k.toLowerCase().includes('const') || k.toLowerCase().includes('vigor'))?.[1]
      : undefined;

    const threatLevel =
      (matchedNpc ? resolveThreatLevel(matchedNpc) : undefined) ??
      (matchedMook ? resolveThreatLevel(matchedMook) : undefined) ??
      dir.threatLevel ??
      3;
    const constitution =
      npcCon ??
      matchedMook?.constitution ??
      dir.constitution ??
      threatLevel;
    const requiredSuccesses = computeTrackerCapacity(system, threatLevel, constitution);

    // 2. Match existing tracker if already on board
    const existingIdx = next.findIndex((t) => {
      if (canonicalCharId && t.characterId === canonicalCharId) return true;
      if (dir.id && t.id === dir.id) return true;
      const tNorm = norm(t.name);
      return tNorm === dirNorm || tNorm === norm(canonicalName) || (dirNorm.length >= 5 && tNorm.includes(dirNorm));
    });

    const canonicalKey =
      existingIdx >= 0
        ? `tracker:${next[existingIdx].id}`
        : canonicalCharId
          ? `char:${canonicalCharId}`
          : matchedMook
            ? `mook:${matchedMook.id}`
            : `name:${norm(canonicalName) || dirIdSlug}`;

    const rawAdd = dir.addSuccesses ?? 0;
    const isExplicitAlly = dir.source === 'ally';
    const existingConsolidated = consolidatedByKey.get(canonicalKey);
    if (existingConsolidated) {
      if (isExplicitAlly) {
        existingConsolidated.allyAddSuccesses = Math.max(existingConsolidated.allyAddSuccesses, rawAdd);
      } else {
        existingConsolidated.playerAddSuccesses = Math.max(existingConsolidated.playerAddSuccesses, rawAdd);
      }
      if (dir.areaAttack) existingConsolidated.areaAttack = true;
      if (dir.status) existingConsolidated.status = dir.status;
      if (dir.notes) existingConsolidated.notes = dir.notes;
    } else {
      const entry: ConsolidatedCombatTarget = {
        key: canonicalKey,
        existingIdx,
        canonicalName,
        canonicalCharId,
        threatLevel,
        constitution,
        requiredSuccesses,
        playerAddSuccesses: isExplicitAlly ? 0 : rawAdd,
        allyAddSuccesses: isExplicitAlly ? rawAdd : 0,
        areaAttack: Boolean(dir.areaAttack || update.areaAttack),
        status: dir.status,
        notes: dir.notes,
      };
      consolidatedByKey.set(canonicalKey, entry);
      consolidatedOrder.push(entry);
    }
  }

  // Step 2: Validate TOTAL player-attributed successes against confirmed offensive roll budget!
  // Explicit ally hits (source: "ally") are capped independently at 1..3; explicit AoE allows rollBudget per target.
  const hasPlayerRollValidation = rollValidation?.confirmedPlayerSuccesses !== undefined;
  const rollBudget = hasPlayerRollValidation ? Math.max(0, rollValidation!.confirmedPlayerSuccesses!) : Infinity;
  let remainingPlayerBudget = rollBudget;

  for (const c of consolidatedOrder) {
    let appliedPlayer = 0;
    if (c.playerAddSuccesses > 0) {
      if (hasPlayerRollValidation) {
        if (c.areaAttack) {
          appliedPlayer = Math.min(c.playerAddSuccesses, rollBudget);
        } else {
          appliedPlayer = Math.min(c.playerAddSuccesses, remainingPlayerBudget);
          remainingPlayerBudget -= appliedPlayer;
        }
      } else if (rollValidation?.nonRollCap !== undefined) {
        appliedPlayer = Math.min(c.playerAddSuccesses, rollValidation.nonRollCap);
      } else {
        appliedPlayer = c.playerAddSuccesses;
      }
    }
    const appliedAlly = c.allyAddSuccesses > 0 ? Math.min(system === 'lite_dnd' ? LITE_DND_ALLY_DAMAGE_CAP : 3, c.allyAddSuccesses) : 0;
    const added = appliedPlayer + appliedAlly;

    if (c.existingIdx >= 0) {
      const prev = next[c.existingIdx];
      const currentSuccesses = prev.currentSuccesses + added;
      const computedStatus: CombatTargetTracker['status'] =
        c.status === 'retreated'
          ? 'retreated'
          : c.status === 'defeated' || currentSuccesses >= prev.requiredSuccesses
            ? 'defeated'
            : c.status === 'staggered' || currentSuccesses >= Math.ceil(prev.requiredSuccesses / 2)
              ? 'staggered'
              : 'active';
      next[c.existingIdx] = {
        ...prev,
        currentSuccesses,
        status: computedStatus,
        notes: c.notes ?? prev.notes,
      };
    } else if (next.length < 12) {
      const currentSuccesses = added;
      const computedStatus: CombatTargetTracker['status'] =
        c.status === 'retreated'
          ? 'retreated'
          : c.status === 'defeated' || currentSuccesses >= c.requiredSuccesses
            ? 'defeated'
            : c.status === 'staggered' || currentSuccesses >= Math.ceil(c.requiredSuccesses / 2)
              ? 'staggered'
              : 'active';
      next.push({
        id: `cmb_${slugifyId(c.canonicalName, 'alvo').slice(0, 24)}_${crypto.randomUUID().slice(0, 4)}`,
        ...(c.canonicalCharId ? { characterId: c.canonicalCharId } : {}),
        name: c.canonicalName,
        threatLevel: c.threatLevel,
        constitution: c.constitution,
        currentSuccesses,
        requiredSuccesses: c.requiredSuccesses,
        status: computedStatus,
        notes: c.notes ?? '',
      });
    }
  }

  return next;
}

function liteDnDNarratedDamageCap(roll: LiteDnDRollResult, player: PlayerSheet): number {
  if (roll.combatResolution?.action === 'attack' || roll.success === false || player.system !== 'lite_dnd') return 0;
  const { count, sides, bonus } = getLiteDnDAttackDamage(player, roll.attribute);
  return Math.max(1, count * sides + bonus);
}

export interface MajorWorldTurnTriggers {
  characterEvents: string[];
  clockEvents: string[];
  reasons: string[];
  shouldTrigger: boolean;
}

export function detectMajorWorldTurnTriggers(
  before: Pick<CampaignSnapshot, 'characters' | 'worldState'>,
  after: Pick<CampaignSnapshot, 'characters' | 'worldState'>,
  priorReasons: string[] = []
): MajorWorldTurnTriggers {
  const beforeStatusById = new Map(before.characters.map((c) => [c.id, c.status]));
  const characterEvents: string[] = [];

  for (const ch of after.characters) {
    const prev = beforeStatusById.get(ch.id);
    if (ch.status === 'dead' && prev !== 'dead') {
      characterEvents.push(`${ch.name} (dado como morto)`);
    } else if (ch.status === 'missing' && prev !== 'missing' && prev !== 'dead') {
      characterEvents.push(`${ch.name} (dado como desaparecido)`);
    }
  }

  const normClock = (name: string) =>
    name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const isClockTriggered = (c: { status: string; current: number; max: number }) =>
    c.status === 'triggered' || c.current >= c.max;
  const beforeClocks = before.worldState.clocks ?? [];
  const clockEvents: string[] = [];

  for (const cl of after.worldState.clocks ?? []) {
    if (!isClockTriggered(cl)) continue;
    const prev = beforeClocks.find(
      (b) => b.id === cl.id || normClock(b.name) === normClock(cl.name)
    );
    if (!prev || !isClockTriggered(prev)) {
      clockEvents.push(`Clock "${cl.name}" disparou (${cl.current}/${cl.max})`);
    }
  }

  const reasons: string[] = [];
  const seen = new Set<string>();
  for (const item of [...priorReasons, ...characterEvents, ...clockEvents]) {
    const clean = item.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      reasons.push(clean);
    }
  }

  return {
    characterEvents,
    clockEvents,
    reasons,
    shouldTrigger: reasons.length > 0,
  };
}

function coerceOptionalInt(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val)) return Math.round(val);
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed || /^(n\/?a|nenhum|none|null)$/i.test(trimmed)) return undefined;
    const n = Number(trimmed);
    if (Number.isFinite(n)) return Math.round(n);
  }
  return undefined;
}

export interface EpisodeRelationDeltaTotals {
  affinity: number;
  trust: number;
  tension: number;
  fear: number;
  respect: number;
  attachment: number;
}

export const MAX_POSITIVE_RELATION_GAIN_PER_EPISODE = 3;
export const MAX_TENSION_FEAR_RELIEF_PER_EPISODE = -3;

/**
 * Enforces an episode-wide cap on POSITIVE relationship progress across all incremental SCM batches & checkpoints,
 * while allowing negative drops (betrayals, fights, trauma) and tension/fear spikes to exceed the cap freely:
 * - Positive axes (affinity, trust, respect, attachment): cumulative episode gain capped at +3; negative drops uncapped.
 * - Tension & fear: cumulative episode relief (reduction) capped at -3; spikes (rises) uncapped.
 */
export function clampScmRelationUpsertsForEpisode(
  upserts: ScmUpdateOutput['relationUpserts'],
  episodeTotals: Record<string, EpisodeRelationDeltaTotals>
): ScmUpdateOutput['relationUpserts'] {
  const capUpper = (current: number, rawDelta: number, maxTotal: number) => {
    const next = rawDelta > 0 ? Math.min(maxTotal, current + rawDelta) : current + rawDelta;
    return { applied: next - current, next };
  };
  const capLower = (current: number, rawDelta: number, minTotal: number) => {
    const next = rawDelta < 0 ? Math.max(minTotal, current + rawDelta) : current + rawDelta;
    return { applied: next - current, next };
  };

  return upserts.map((r) => {
    const key = `${r.fromId.trim().toLowerCase()}->${r.toId.trim().toLowerCase()}`;
    const cur: EpisodeRelationDeltaTotals = episodeTotals[key] ?? {
      affinity: 0,
      trust: 0,
      tension: 0,
      fear: 0,
      respect: 0,
      attachment: 0,
    };

    const aff = capUpper(cur.affinity, r.affinityDelta ?? 0, MAX_POSITIVE_RELATION_GAIN_PER_EPISODE);
    const tru = capUpper(cur.trust, r.trustDelta ?? 0, MAX_POSITIVE_RELATION_GAIN_PER_EPISODE);
    const res = capUpper(cur.respect, r.respectDelta ?? 0, MAX_POSITIVE_RELATION_GAIN_PER_EPISODE);
    const att = capUpper(cur.attachment, r.attachmentDelta ?? 0, MAX_POSITIVE_RELATION_GAIN_PER_EPISODE);
    const ten = capLower(cur.tension, r.tensionDelta ?? 0, MAX_TENSION_FEAR_RELIEF_PER_EPISODE);
    const fea = capLower(cur.fear, r.fearDelta ?? 0, MAX_TENSION_FEAR_RELIEF_PER_EPISODE);

    episodeTotals[key] = {
      affinity: aff.next,
      trust: tru.next,
      tension: ten.next,
      fear: fea.next,
      respect: res.next,
      attachment: att.next,
    };

    return {
      ...r,
      affinityDelta: aff.applied,
      trustDelta: tru.applied,
      tensionDelta: ten.applied,
      fearDelta: fea.applied,
      respectDelta: res.applied,
      attachmentDelta: att.applied,
    };
  });
}

export function evaluateArcAdvancementGate(
  arc: Pick<Arc, 'milestones' | 'linkedSeedIds'>,
  seasonSeeds: Season['plotSeeds'],
  gmdRequestedAdvance: boolean,
  isLastArc = false
): {
  shouldAdvanceArc: boolean;
  heldBackByGuaranteed: boolean;
  heldBackByThreshold: boolean;
  pendingGuaranteedSeeds: Season['plotSeeds'];
  completedArcMilestones: number;
  totalArcMilestones: number;
  minMilestonesToAdvance: number;
} {
  const arcGuaranteedSeeds = seasonSeeds.filter(
    (seed) =>
      seed.priority === 'must_happen' &&
      (isLastArc || arc.linkedSeedIds.includes(seed.id))
  );
  const pendingGuaranteedSeeds = arcGuaranteedSeeds.filter(
    (seed) => seed.status !== 'resolved' && seed.status !== 'discarded'
  );
  const meetsGuaranteedBlocker = pendingGuaranteedSeeds.length === 0;

  const totalArcMilestones = arc.milestones.length;
  const completedArcMilestones = arc.milestones.filter((m) => m.completed).length;
  const minMilestonesToAdvance = totalArcMilestones > 0 ? Math.ceil(totalArcMilestones / 2) : 0;
  const meetsMilestoneThreshold = completedArcMilestones >= minMilestonesToAdvance;

  const shouldAdvanceArc = gmdRequestedAdvance && meetsGuaranteedBlocker && meetsMilestoneThreshold;
  return {
    shouldAdvanceArc,
    heldBackByGuaranteed: gmdRequestedAdvance && !meetsGuaranteedBlocker,
    heldBackByThreshold: gmdRequestedAdvance && meetsGuaranteedBlocker && !meetsMilestoneThreshold,
    pendingGuaranteedSeeds,
    completedArcMilestones,
    totalArcMilestones,
    minMilestonesToAdvance,
  };
}

export function parseNarratorDirectives(
  rawText: string,
  system: 'lite_dnd' | 'hero_world_yze'
): {
  prose: string;
  rollRequest: RollRequest | null;
  sceneState: ParsedSceneState | null;
  combatUpdate: ParsedCombatUpdate | null;
} {
  let working = rawText;
  let rollRequest: RollRequest | null = null;
  let sceneState: ParsedSceneState | null = null;
  let combatUpdate: ParsedCombatUpdate | null = null;

  const combatRegex = /<COMBAT_(?:UPDATE|STATE)>\s*([\s\S]*?)(?:\s*<\/COMBAT_(?:UPDATE|STATE)>|$)/i;
  const combatMatch = working.match(combatRegex);
  if (combatMatch) {
    working = working.replace(combatRegex, '');
    combatUpdate = parseCombatUpdatePayload(combatMatch[1]);
  }

  const sceneRegex = /<SCENE_STATE>\s*([\s\S]*?)(?:\s*<\/SCENE_STATE>|$)/i;
  const sceneMatch = working.match(sceneRegex);
  if (sceneMatch) {
    working = working.replace(sceneRegex, '');
    const parsed = tryParseLooseJson(sceneMatch[1]);
    if (parsed) {
      const catCheck =
        typeof parsed.timeCategory === 'string'
          ? TurnTimeCategorySchema.safeParse(parsed.timeCategory.trim().toLowerCase())
          : null;
      const parsedElapsed = coerceOptionalInt(parsed.elapsedMinutes);
      sceneState = {
        timeCategory: catCheck?.success ? catCheck.data : undefined,
        elapsedMinutes: parsedElapsed !== undefined ? Math.max(0, parsedElapsed) : undefined,
        timeReason: typeof parsed.timeReason === 'string' ? parsed.timeReason : undefined,
        locationName: typeof parsed.locationName === 'string' ? parsed.locationName : undefined,
        speakerId: typeof parsed.speakerId === 'string' ? parsed.speakerId : undefined,
        speakerName: typeof parsed.speakerName === 'string' ? parsed.speakerName : undefined,
      };
      // Fallback: if local LLM placed combatTargets/clearCombat inside <SCENE_STATE>, accept it seamlessly!
      if (!combatUpdate && (parsed.combatTargets || parsed.clearCombat)) {
        combatUpdate = parseCombatUpdatePayload(
          JSON.stringify({
            clear: Boolean(parsed.clearCombat),
            targets: Array.isArray(parsed.combatTargets) ? parsed.combatTargets : [],
          })
        );
      }
    }
  }

  const rollRegex = /<ROLL_REQUEST>\s*([\s\S]*?)(?:\s*<\/ROLL_REQUEST>|$)/i;
  const rollMatch = working.match(rollRegex);
  if (rollMatch) {
    working = working.replace(rollRegex, '');
    const parsed = tryParseLooseJson(rollMatch[1]);
    if (parsed) {
      try {
        const sanitized: Record<string, unknown> = {
          ...parsed,
          id: `req_${crypto.randomUUID()}`,
          system,
        };
        if (typeof sanitized.reason === 'string') sanitized.reason = sanitized.reason.trim();
        if (typeof sanitized.stakes === 'string') sanitized.stakes = sanitized.stakes.trim();
        if (typeof sanitized.attribute === 'string') sanitized.attribute = sanitized.attribute.trim();
        if (sanitized.skill === null) delete sanitized.skill;
        if (sanitized.suggestedPowerName === null) delete sanitized.suggestedPowerName;
        if (system === 'hero_world_yze') {
          sanitized.suggestedGearDice = Math.max(0, Math.min(6, coerceOptionalInt(parsed.suggestedGearDice) ?? 0));
          sanitized.modifier = Math.max(-5, Math.min(5, coerceOptionalInt(parsed.modifier) ?? 0));
        } else {
          sanitized.dc = Math.max(5, Math.min(30, coerceOptionalInt(parsed.dc) ?? 12));
          if (typeof parsed.advantage === 'string') {
            const adv = parsed.advantage.trim().toLowerCase();
            sanitized.advantage = adv === 'advantage' || adv === 'disadvantage' ? adv : 'normal';
          }
        }
        rollRequest = RollRequestSchema.parse(sanitized);
      } catch {
        rollRequest = null;
      }
    }
  }

  // Normalize slightly mangled speaker/narrator tags from local LLMs (e.g. [[NARRado]], [[NPC:scott_summers_ciclope)])
  working = working
    .replace(/\[\[\s*NARR[A-Z0-9a-zÀ-ÿ_-]{1,12}\s*(?:\]\]|\]\)|\)\]|\]|\))/gi, '[[NARRATOR]]')
    .replace(/\[\[\s*NPC\s*:\s*([a-zA-Z0-9_\u00C0-\u00FF-]+)\s*(?:\]\)|\}\]|\]\}|\)\)|\)|\])(?!\])/gi, '[[NPC:$1]]')
    .replace(/<INTERNAL_STATE>[\s\S]*?(?:<\/INTERNAL_STATE>|$)/gi, '')
    .replace(/<COMBAT_(?:UPDATE|STATE)>[\s\S]*?(?:<\/COMBAT_(?:UPDATE|STATE)>|$)/gi, '')
    .replace(/<(?:SCENE_DATE|SCENE_TIME|SCENE_CLOCK|TIME_STATE|WORLD_CLOCK)>[\s\S]*?(?:<\/(?:SCENE_DATE|SCENE_TIME|SCENE_CLOCK|TIME_STATE|WORLD_CLOCK)>|$)/gi, '')
    .replace(/<\/?(?:SCENE_STATE|SCENE_DATE|SCENE_TIME|SCENE_CLOCK|TIME_STATE|WORLD_CLOCK|ROLL_REQUEST|INTERNAL_STATE|COMBAT_UPDATE|COMBAT_STATE)\b[^>]*>/gi, '')
    .replace(/^\s*\[(?:REL[ÓO]GIO F[ÍI]SICO ATUAL|SALA ATUAL EM FOCO|NOTA DE ESTILO)[^\]]*\]\s*$/gim, '')
    .replace(/\[(?:REL[ÓO]GIO F[ÍI]SICO ATUAL|SALA ATUAL EM FOCO|NOTA DE ESTILO)[^\]]*\]/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!working) {
    throw new Error('Resposta vazia do narrador. O turno não foi confirmado.');
  }
  return { prose: working, rollRequest, sceneState, combatUpdate };
}

function detectSpeakingCharacter(
  snapshot: CampaignSnapshot,
  prose: string,
  sceneState: ParsedSceneState | null,
  presentCharacters?: CharacterFile[]
): { speakerId: string; speakerName: string; speakerPortraitUrl: string } {
  // 1. Prefer the LAST [[NPC:id]] block spoken in multi-NPC prose so Header tracks the latest speaker!
  const npcTagMatches = Array.from(
    prose.matchAll(
      /\[\[\s*NPC\s*:\s*(?:([^\n\r]{1,90}?)\s*(?:\]\s*\]|[\}\)]\s*\]|\}\s*\}|\)\s*\)|[\]\}\)](?![a-zA-Z0-9_-]))|([a-zA-Z0-9_\u00C0-\u00FF|:%^{}'-]{2,90})(?=\s*(?:\r?\n|$|["\u201C\u201D\u2014])))/gi
    )
  );
  if (npcTagMatches.length > 0) {
    const lastMatch = npcTagMatches[npcTagMatches.length - 1];
    const rawLast = (lastMatch[1] ?? lastMatch[2] ?? '').trim().toLowerCase();
    const normLast = rawLast
      .replace(/\|.*$/, '')
      .replace(/%20/gi, '_')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
    const byTag =
      snapshot.characters.find((c) => c.id.toLowerCase() === rawLast || c.id.toLowerCase() === normLast) ??
      snapshot.characters.find((c) => c.id.toLowerCase().startsWith(normLast) || normLast.startsWith(c.id.toLowerCase()));
    if (byTag) {
      return { speakerId: byTag.id, speakerName: byTag.name, speakerPortraitUrl: byTag.portraitUrl };
    }
  }

  if (sceneState?.speakerId && sceneState.speakerId !== 'narrator') {
    const byId = snapshot.characters.find(
      (c) =>
        c.id.toLowerCase() === sceneState.speakerId!.toLowerCase() ||
        c.name.toLowerCase() === (sceneState.speakerName ?? '').toLowerCase()
    );
    if (byId) {
      return { speakerId: byId.id, speakerName: byId.name, speakerPortraitUrl: byId.portraitUrl };
    }
  }
  if (sceneState?.speakerName && sceneState.speakerName.toLowerCase() !== 'narrator') {
    const byName = snapshot.characters.find((c) =>
      c.name.toLowerCase().includes(sceneState.speakerName!.toLowerCase()) ||
      sceneState.speakerName!.toLowerCase().includes(c.name.toLowerCase())
    );
    if (byName) {
      return { speakerId: byName.id, speakerName: byName.name, speakerPortraitUrl: byName.portraitUrl };
    }
  }

  // Fallback: detect character mentioned in prose ONLY among physically present characters
  // (never let an off-screen mention hijack the active speaker header!)
  const fallbackPool = presentCharacters ?? snapshot.characters;
  const lowerProse = prose.toLowerCase();
  for (const c of fallbackPool) {
    const firstName = c.name.split(/\s+/)[0]?.toLowerCase() ?? '';
    if (lowerProse.includes(c.name.toLowerCase()) || (firstName.length >= 4 && lowerProse.includes(firstName))) {
      return { speakerId: c.id, speakerName: c.name, speakerPortraitUrl: c.portraitUrl };
    }
  }

  return { speakerId: 'narrator', speakerName: 'Narrator', speakerPortraitUrl: '' };
}

export const KEEPER_CLOCK_BATCH_TURNS = 5;

/**
 * Stable SHA-256 digest of transcript entries for SCM checkpoints.
 * Intentionally ignores volatile clock reconciliation metadata (`clockProvisional`, `inWorldClock`,
 * `clockReason`, `elapsedMinutes`, `locationName`) so background Timekeeper updates NEVER invalidate
 * an already-committed mid-episode SCM checkpoint.
 */
export function checkpointTranscriptDigest(entries: TranscriptEntry[]): string {
  const canonical = entries.map((e) => ({
    id: e.id,
    role: e.role,
    content: e.content,
    speakerId: e.speakerId ?? null,
    rollRequestId: e.rollRequest?.id ?? null,
    rollResultId: e.rollResult?.id ?? null,
  }));
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

export class AgentOrchestrator {
  private readonly inFlightClockSync = new Set<string>();
  private readonly inFlightRollingSummary = new Set<string>();

  constructor(private readonly store: FileMemoryStore) {}

  // =============================================
  // 0. GMD: Generate Original Cast (Secondary, Tertiary, Villains, Allies)
  // =============================================
  async generateOriginalCast(input: {
    universe: string;
    genre: string;
    premise: string;
    existingNames?: string[];
    loreSnippets?: string[];
    counts: Partial<Record<CharacterTier, number>>;
    directive?: string;
  }): Promise<AiCastGenerationOutput> {
    const settings = await this.store.getSettings();
    const requestedLines = Object.entries(input.counts)
      .filter(([, count]) => (count ?? 0) > 0)
      .map(([tier, count]) => `- ${count} personagem(ns) da categoria "${tier}"`);

    const totalCount = Object.values(input.counts).reduce((a, b) => a + (b ?? 0), 0);
    if (totalCount <= 0) {
      return { characters: [] };
    }

    const sysPrompt = [
      `Você é o GMD (Game Master & Director) criando PERSONAGENS ORIGINAIS marcantes para uma campanha de RPG.`,
      `Crie personagens complexos, coerentes com o universo (${input.universe}) e sem clichês vazios.`,
      `Em "actingSubtext", descreva apenas tiques/reações observáveis que o Narrator pode atuar sem dar spoiler do segredo bruto (o segredo real vai em "secrets", exclusivo do GMD/Keeper).`,
      `Responda APENAS JSON válido em pt-BR no schema:`,
      `{ "characters": [{ "name": string, "role": string, "tier": "secondary"|"tertiary"|"villain"|"ally"|"neutral", "appearance": string, "personality": string, "speechStyle": string, "exampleDialogue": string, "powersOrTraits": string, "weaknesses": string, "actingSubtext": string, "goals": string[], "secrets": string[], "tags": string[] }] }`,
    ].join('\n');

    const userPrompt = [
      `Universo: ${input.universe} | Gênero: ${input.genre}`,
      `Premissa da Campanha: ${input.premise || 'Não especificada'}`,
      input.existingNames?.length ? `Personagens já existentes (NÃO repita nomes): ${input.existingNames.join(', ')}` : '',
      input.loreSnippets?.length ? `Contexto/Lore de referência:\n${input.loreSnippets.slice(0, 4).join('\n---\n').slice(0, 3500)}` : '',
      `Crie exatamente:`,
      ...requestedLines,
      input.directive?.trim() ? `Diretiva especial do jogador: ${input.directive.trim()}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    return completeStructuredJson<AiCastGenerationOutput>(
      settings.agents.gmd,
      [
        { role: 'system', content: sysPrompt },
        { role: 'user', content: userPrompt },
      ],
      AiCastGenerationOutputSchema,
      () => buildMockOriginalCast(input.universe, input.counts, input.directive)
    );
  }

  // =============================================
  // 0B. GMD: Propose Factions, Solo Actors & Character Connection Network for Player Confirmation
  // =============================================
  async proposeFactionsAndNetwork(input: {
    universe: string;
    genre: string;
    premise: string;
    playerName: string;
    startEraLabel?: string;
    startDateISO?: string;
    worldHistory?: WorldHistoryEvent[];
    cast: Array<{ name: string; role: string; tier: CharacterTier; personality?: string }>;
    loreSnippets?: string[];
    existingFactionNames?: string[];
  }): Promise<GmdNetworkProposalOutput> {
    const settings = await this.store.getSettings();

    const sysPrompt = [
      `Você é o GMD (Game Master & Director) estruturando a REDE DE FACÇÕES, ATORES SOLO E CONEXÕES DE PERSONAGENS de uma campanha viva.`,
      `Regras IMPORTANTES:`,
      `- Uma "facção" pode ser uma organização grande (kind: "faction", ex: X-Men, Vingadores, Império), um ator independente solo (kind: "solo_actor", ex: Dr. Doom ou um caçador solitário) OU um núcleo pessoal/doméstico (kind: "personal_circle", ex: Peter Parker + Tia May + Mary Jane em NY).`,
      `- Inclua facções/núcleos que NÃO giram em torno do protagonista — gente vivendo a própria vida ou disputando poder em outro canto do universo!`,
      `- USE OS ACONTECIMENTOS DE WORLD HISTORY (pré-campanha) para calcular os 6 eixos iniciais de cada conexão:`,
      `  • affinity (-10..+10): ódio, antipatia, simpatia e afeto`,
      `  • trust (-10..+10): honestidade, segurança e lealdade`,
      `  • tension (0..10): atritos e problemas não resolvidos`,
      `  • fear (0..10): medo, intimidação e percepção de ameaça`,
      `  • respect (-10..+10): desprezo, reconhecimento e admiração (Respeito alto + Tensão alta = Rivalidade Amigável; Respeito baixo + Tensão alta = Rivalidade Hostil)`,
      `  • attachment (0..10 amigos/aliados; 11..20 SOMENTE para romance com isRomantic=true)`,
      `  • historyBasis: cite qual evento histórico motivou esses valores!`,
      `- O jogador vai REVISAR e CONFIRMAR esta proposta antes de continuar.`,
      `Responda APENAS JSON válido em pt-BR no schema:`,
      `{`,
      `  "summary": string,`,
      `  "factions": [{ "id": string, "name": string, "kind": "faction"|"solo_actor"|"personal_circle", "leader": string, "territory": string, "ideology": string, "memberNames": string[], "power": number, "influence": number, "stanceTowardPlayer": "allied"|"friendly"|"neutral"|"wary"|"fearful"|"hostile", "currentGoal": string, "currentActivity": string }],`,
      `  "characterConnections": [{ "fromName": string, "toName": string, "label": string, "affinity": number, "trust": number, "tension": number, "fear": number, "respect": number, "attachment": number, "isRomantic": boolean, "summary": string, "historyBasis": string }]`,
      `}`,
    ].join('\n');

    const historyBlock =
      input.worldHistory && input.worldHistory.length > 0
        ? `HISTÓRIA PRÉ-CAMPANHA (Acontecimentos ANTES do início em ${input.startEraLabel || input.startDateISO || 'Dia 1'}):\n${input.worldHistory
            .map(
              (h) =>
                `- [${h.dateLabel}] ${h.title}: ${h.description} | Envolvidos: ${h.involvedNames.join(', ') || 'Geral'} | Impacto nas relações: ${h.relationshipImpact || 'A calcular'}`
            )
            .join('\n')}`
        : 'Nenhum evento pré-campanha especificado.';

    const userPrompt = [
      `Universo: ${input.universe} | Gênero: ${input.genre}`,
      `Quando começa: ${input.startEraLabel ? `${input.startEraLabel} (${input.startDateISO || ''})` : input.startDateISO || 'Dia 1'}`,
      `Premissa: ${input.premise || 'Não informada'}`,
      `Protagonista: ${input.playerName}`,
      historyBlock,
      `Elenco cadastrado:`,
      input.cast.length > 0
        ? input.cast.map((c) => `- [${c.tier}] ${c.name} (${c.role}): ${c.personality ?? ''}`).join('\n')
        : '- Nenhum NPC cadastrado ainda; sugira facções e núcleos icônicos coerentes com o universo.',
      input.existingFactionNames?.length
        ? `Facções já existentes (integre ou evite duplicar): ${input.existingFactionNames.join(', ')}`
        : '',
      input.loreSnippets?.length
        ? `Lore de referência:\n${input.loreSnippets.slice(0, 4).join('\n---\n').slice(0, 3000)}`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    return completeStructuredJson<GmdNetworkProposalOutput>(
      settings.agents.gmd,
      [
        { role: 'system', content: sysPrompt },
        { role: 'user', content: userPrompt },
      ],
      GmdNetworkProposalOutputSchema,
      () => buildMockNetworkProposal(input.universe, input.playerName, input.cast, input.worldHistory ?? [])
    );
  }

  // =============================================
  // 0C. KEEPER: World State Regenerator (Between Arcs / Between Seasons / Major Event / Manual)
  // =============================================
  async runWorldStateRegenerator(
    campaignId: string,
    opts: {
      trigger: WorldTurnTrigger;
      recentOutcomeSummary?: string;
      timePassedHint?: string;
      maxTimePassedDays?: number;
      preserveContinuityBrief?: boolean;
      playerNote?: string;
    }
  ): Promise<{ report: WorldTurnReport; snapshot: CampaignSnapshot }> {
    if (!inside(this.store.campaignDir(campaignId))) {
      return this.store.transact(campaignId, () => this.runWorldStateRegenerator(campaignId, opts));
    }
    const [settings, snapshot] = await Promise.all([
      this.store.getSettings(),
      this.store.getCampaignSnapshot(campaignId),
    ]);

    const summaries = await recentSummaries(this.store, campaignId, snapshot);
    const contextSummary =
      opts.recentOutcomeSummary?.trim() ||
      summaries
        .slice(-3)
        .map((s) => `${s.title}: ${s.summary}`)
        .join('\n\n') ||
      snapshot.worldState.summary;

    const zeroDayRule =
      opts.maxTimePassedDays === 0
        ? `REGRA DE TEMPO ESTRITA: este giro ocorre em PARALELO no mesmo dia/noite (timePassedDays DEVE ser 0 — NÃO avance o calendário nem narre saltos de dias/semanas).`
        : '';

    const sysPrompt = [
      `Você é o WORLD STATE REGENERATOR (operado pelo Keeper) de um universo vivo de RPG.`,
      `Sua missão é fazer o mundo GIRAR entre Arcos, Seasons ou após EVENTOS CRÍTICOS (morte/desaparecimento de personagem relevante ou disparo de relógio de ameaça), combinando:`,
      `1. "direct_reaction": facções ou vilões diretamente impactados pelo feito do jogador (ex: queda/sumiço de um líder abre vácuo de poder, sucessão em "newLeader", retaliação ou recuo por medo — stance "fearful" — e redefinição imediata de objetivos/atividades).`,
      `2. "indirect_ripple": grupos que observam de longe e ajustam planos ou aproveitam o vácuo de poder.`,
      `3. "unaffected_own_life": OBRIGATÓRIO incluir eventos onde o mundo gira DE FORMA INDEPENDENTE ou personagens/núcleos menores veem a notícia e NÃO SE IMPORTAM (continuam vivendo sua própria vida, dramas cotidianos, aluguel atrasado, brigas internas, guerras em outros países/planetas!).`,
      `O universo NÃO gira só ao redor do jogador!`,
      zeroDayRule,
      `ATENÇÃO ÀS FACÇÕES: sempre que um líder de facção morrer, desaparecer ou cair (status dead/missing) ou um clock disparar, atualize a facção em "factionUpdates" (incluindo "newLeader" se houver sucessão/vácuo de liderança, novo "newGoal", "newActivity", "reactionToPlayer" e "addRecentEvent").`,
      `Responda APENAS JSON válido em pt-BR no schema:`,
      `{`,
      `  "headline": string,`,
      `  "timePassedLabel": string,`,
      `  "timePassedDays": number,`,
      `  "events": [{ "factionId": string, "actorName": string, "impactLevel": "direct_reaction"|"indirect_ripple"|"unaffected_own_life", "scope": "personal"|"local"|"regional"|"global", "title": string, "description": string, "howTheyViewPlayer": string }],`,
      `  "factionUpdates": [{ "factionId": string, "powerDelta": number, "influenceDelta": number, "newStanceTowardPlayer": "allied"|"friendly"|"neutral"|"wary"|"fearful"|"hostile", "newLeader": string, "newGoal": string, "newActivity": string, "reactionToPlayer": string, "addRecentEvent": string }],`,
      `  "characterMemoryUpdates": [{ "characterId": string, "addMemory": string, "newGoal": string }],`,
      `  "addPublicFacts": string[],`,
      `  "updatedWorldSummary": string,`,
      `  "updatedContinuityBrief": string`,
      `}`,
    ]
      .filter(Boolean)
      .join('\n');

    const clocksText =
      snapshot.worldState.clocks.length > 0
        ? snapshot.worldState.clocks
            .map(
              (c) =>
                `- ${c.name}: ${c.current}/${c.max} [${c.status === 'triggered' || c.current >= c.max ? 'DISPARADO!' : c.status}] — ${c.description}`
            )
            .join('\n')
        : '- Nenhum relógio registrado.';

    const fallenChars = snapshot.characters.filter((c) => c.status === 'dead' || c.status === 'missing');
    const fallenCharsBlock =
      fallenChars.length > 0
        ? `⚠️ PERSONAGENS MORTOS OU DESAPARECIDOS (CONSIDERE VÁCUO DE PODER / REPERCUSSÃO):\n${fallenChars
            .map(
              (c) =>
                `- id="${c.id}" | ${c.name} (${c.role}) | status=${c.status}${c.subStatus ? `/${c.subStatus}` : ''}${c.subStatusNote ? ` — ${c.subStatusNote}` : ''}`
            )
            .join('\n')}`
        : '';

    const userPrompt = [
      `Campanha: ${snapshot.meta.name} | Universo: ${snapshot.meta.universe}`,
      `Gatilho: ${opts.trigger} | Tempo sugerido: ${opts.timePassedHint || (opts.trigger === 'between_seasons' ? '1 a 3 meses' : opts.trigger === 'major_event' ? 'Continuação imediata (0 dias)' : '1 a 2 semanas')}`,
      `Protagonista: ${snapshot.player.name}`,
      `Timeline atual: ${snapshot.timeline.currentInWorldDate}`,
      snapshot.worldState.continuityBrief ? `Continuity Brief atual:\n${snapshot.worldState.continuityBrief}` : '',
      `Relógios de Ameaça (Clocks):\n${clocksText}`,
      fallenCharsBlock,
      `O que acabou de acontecer na campanha:\n${contextSummary}`,
      `Facções & Núcleos / Atores Solo existentes:\n${
        snapshot.worldState.factions.length > 0
          ? snapshot.worldState.factions
              .map(
                (f) =>
                  `- id="${f.id}" | ${f.name} [${f.kind}] | Líder: ${f.leader || '—'} | Território: ${f.territory || '—'} | Poder ${f.power}/10 | Postura: ${f.stanceTowardPlayer} | Objetivo: ${f.currentGoal} | Atividade: ${f.currentActivity || '—'} | Membros: ${f.memberIds.join(', ')}`
              )
              .join('\n')
          : '- Nenhuma facção cadastrada ainda (crie eventos coerentes com o universo e o elenco).'
      }`,
      `NPCs catalogados:\n${snapshot.characters.map((c) => `- id="${c.id}" | ${c.name} [${c.tier} | status=${c.status}${c.subStatus && c.subStatus !== 'available' ? `/${c.subStatus}` : ''}] (${c.role})`).join('\n') || '- Nenhum'}`,
      opts.playerNote?.trim() ? `Observação / foco do gatilho: ${opts.playerNote.trim()}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    const regenOutput = await completeStructuredJson<WorldRegenerationOutput>(
      settings.agents.keeper,
      [
        { role: 'system', content: sysPrompt },
        { role: 'user', content: userPrompt },
      ],
      WorldRegenerationOutputSchema,
      () => buildMockWorldRegeneration(snapshot, opts.trigger, contextSummary, opts.timePassedHint)
    );

    if (typeof opts.maxTimePassedDays === 'number' && regenOutput.timePassedDays > opts.maxTimePassedDays) {
      regenOutput.timePassedDays = Math.max(0, Math.floor(opts.maxTimePassedDays));
      if (regenOutput.timePassedDays === 0) {
        regenOutput.timePassedLabel = 'Continuação imediata (eventos paralelos no mesmo período)';
      }
    }

    const preserveContinuityBrief =
      opts.preserveContinuityBrief ?? (opts.maxTimePassedDays === 0 || opts.trigger === 'major_event');

    const { report } = await this.store.applyWorldRegeneration(
      campaignId,
      opts.trigger,
      (opts.playerNote?.trim() || contextSummary).slice(0, 300),
      regenOutput,
      { preserveContinuityBrief }
    );

    return {
      report,
      snapshot: await this.store.getCampaignSnapshot(campaignId),
    };
  }

  // =============================================
  // 1. GMD: Plan a new Season from Player Plot Seeds & AI Creative Directive
  // =============================================
  async planNewSeason(
    campaignId: string,
    input: {
      title?: string;
      premise: string;
      aiDirective?: string;
      plotSeeds: Array<{ title: string; description?: string; priority: 'must_happen' | 'may_happen' }>;
      activate?: boolean;
    }
  ): Promise<{ snapshot: CampaignSnapshot; seasonId: string; arcId: string; episodeId: string }> {
    if (!inside(this.store.campaignDir(campaignId))) {
      return this.store.transact(campaignId, () => this.planNewSeason(campaignId, input));
    }
    const [settings, snapshot] = await Promise.all([
      this.store.getSettings(),
      this.store.getCampaignSnapshot(campaignId),
    ]);

    const nextSeasonNumber = Math.max(0, ...snapshot.seasons.map(s => s.season.number)) + 1;
    const shouldActivate = input.activate ?? (nextSeasonNumber === 1 || !snapshot.meta.activeSeasonId);
    const seasonId = `season_${String(nextSeasonNumber).padStart(2, '0')}`;
    const seeds: PlotSeed[] = input.plotSeeds.map((s, idx) => ({
      id: `seed_${idx + 1}_${crypto.randomUUID().slice(0, 4)}`,
      title: s.title.trim(),
      description: (s.description ?? '').trim(),
      priority: s.priority,
      status: 'pending',
      addedBy: 'player',
    }));

    const existingCastBlock =
      snapshot.characters.length > 0
        ? snapshot.characters
            .map((c) => `- id="${c.id}" | [${c.tier.toUpperCase()}] ${c.name} (${c.role}): ${c.personality || c.appearance.slice(0, 120)}`)
            .join('\n')
        : 'Nenhum elenco pré-cadastrado.';

    const loreBlock =
      snapshot.lore.length > 0
        ? snapshot.lore
            .slice(0, 5)
            .map((l) => `### ${l.title}\n${l.content.slice(0, 900)}`)
            .join('\n\n')
        : 'Nenhum documento de lore adicional.';

    const userPrompt = [
      `Crie o planejamento da Season ${nextSeasonNumber} para a campanha "${snapshot.meta.name}" (Universo: ${snapshot.meta.universe}).`,
      `Sistema de Regras: ${snapshot.ruleSystem.name}`,
      `Premissa da Campanha: ${snapshot.meta.premise || 'Não informada.'}`,
      `Premissa/Foco desta Season: ${input.premise}`,
      input.aiDirective?.trim()
        ? `O que o jogador pede para você (IA/GMD) criar e encaixar nos arcos desta Season: ${input.aiDirective.trim()}`
        : '',
      `Protagonista: ${snapshot.player.name} (${snapshot.player.archetype})`,
      `Elenco já definido na campanha (integre vilões/secundários/terciários organicamente nos arcos!):\n${existingCastBlock}`,
      `Lore / Contexto importado do Universo:\n${loreBlock}`,
      `Timeline atual: ${snapshot.timeline.currentInWorldDate}`,
      `Plot Seeds definidos pelo jogador:`,
      seeds.length > 0
        ? seeds.map((s) => `- [${s.priority === 'must_happen' ? 'OBRIGATÓRIO' : 'OPCIONAL'}] ${s.title}: ${s.description}`).join('\n')
        : '- Nenhum seed específico; crie ganchos fortes ligados à premissa.',
    ]
      .filter(Boolean)
      .join('\n\n');

    const gmdOutput = await completeStructuredJson<GmdSeasonPlanOutput>(
      settings.agents.gmd,
      [
        { role: 'system', content: buildGmdSeasonSystemPrompt(snapshot.meta, settings.agents.gmd.systemPromptExtra) },
        { role: 'user', content: userPrompt },
      ],
      GmdSeasonPlanOutputSchema,
      () => buildMockSeasonPlan(snapshot, nextSeasonNumber, input.title, input.premise, seeds)
    );

    const now = new Date().toISOString();

    const startLocId = slugifyId(gmdOutput.startingLocation.id || gmdOutput.startingLocation.name, 'loc');
    let matchedExistingCount = 0;
    const resolvedInitialNpcIds = gmdOutput.initialNpcs.map((npc) => {
      const matched = matchExistingCharacter(snapshot.characters, npc.id, npc.name);
      if (matched) {
        matchedExistingCount += 1;
        return matched.id;
      }
      return slugifyId(npc.id || npc.name, 'npc');
    });
    const atStartLocIds = snapshot.characters
      .filter((c) => c.currentLocationId === startLocId)
      .map((c) => c.id);
    const smallFallbackIds =
      resolvedInitialNpcIds.length === 0 || (snapshot.characters.length <= 4 && matchedExistingCount === 0)
        ? snapshot.characters.filter((c) => !c.currentLocationId).slice(0, 4).map((c) => c.id)
        : [];
    const npcIds = [...new Set([...atStartLocIds, ...smallFallbackIds, ...resolvedInitialNpcIds])];
    await this.store.writeRecord(campaignId, 'plans', seasonId, gmdOutput);

    // Create Arcs
    const arcIds: string[] = [];
    for (let i = 0; i < gmdOutput.arcs.length; i++) {
      const rawArc = gmdOutput.arcs[i];
      const arcNum = i + 1;
      const arcId = `arc_${String(arcNum).padStart(2, '0')}`;
      arcIds.push(arcId);

      const linkedSeedIds = seeds
        .filter((s) => rawArc.linkedSeedTitles.some((t) => t.toLowerCase().includes(s.title.toLowerCase()) || s.title.toLowerCase().includes(t.toLowerCase())))
        .map((s) => s.id);

      const arc: Arc = {
        id: arcId,
        seasonId,
        number: arcNum,
        title: rawArc.title,
        objective: rawArc.objective,
        stakes: rawArc.stakes,
        connectedArcIds: rawArc.connectedToArcNumbers.map((n) => `arc_${String(n).padStart(2, '0')}`),
        linkedSeedIds,
        milestones: rawArc.milestones.map((m, mIdx) => ({
          id: `ms_${arcNum}_${mIdx + 1}`,
          title: m,
          completed: false,
        })),
        episodeOrder: i === 0 ? ['ep_01'] : [],
        directorNotes: '',
        status: 'planned',
        createdAt: now,
        updatedAt: now,
      };
      await this.store.saveArc(campaignId, arc);
    }

    // Create Season
    const season: Season = {
      id: seasonId,
      number: nextSeasonNumber,
      title: input.title?.trim() || gmdOutput.seasonTitle,
      premise: input.premise,
      endGoal: gmdOutput.endGoal,
      endCondition: gmdOutput.endCondition,
      plotSeeds: seeds,
      directorNotes: [gmdOutput.directorNotes, input.aiDirective ? `Diretiva do Jogador p/ IA: ${input.aiDirective}` : '']
        .filter(Boolean)
        .join('\n'),
      status: 'planned',
      arcOrder: arcIds,
      createdAt: now,
      updatedAt: now,
    };
    await this.store.saveSeason(campaignId, season);

    // Create Episode 1 inside Arc 1 (opening scene will be triggered via Narrator's Opening Command to avoid GMD spoilers!)
    const firstArcId = arcIds[0];
    const episodeId = 'ep_01';
    const episode: Episode = {
      id: episodeId,
      seasonId,
      arcId: firstArcId,
      number: 1,
      title: gmdOutput.firstEpisode.title,
      centralTheme: gmdOutput.firstEpisode.centralTheme,
      briefing: gmdOutput.firstEpisode.briefing,
      directorSecretNotes: gmdOutput.firstEpisode.directorSecretNotes,
      openingScene: gmdOutput.firstEpisode.openingScene,
      openingGenerated: false,
      focusBeats: gmdOutput.firstEpisode.focusBeats,
      timeframe: gmdOutput.firstEpisode.timeframe,
      featuredCharacterIds: npcIds,
      featuredLocationId: startLocId,
      sceneMode: 'normal',
      emergencyNotes: '',
      status: 'planned',
      pendingRollRequest: null,
      createdAt: now,
      updatedAt: now,
    };
    await this.store.saveEpisode(campaignId, episode);

    // Seed Episode 1 transcript with spoiler-free system banner (Narrator writes actual opening via Opening Command)
    await this.store.appendTranscript(campaignId, seasonId, firstArcId, episodeId, {
      id: `msg_${crypto.randomUUID().slice(0, 8)}`,
      role: 'system',
      content: filterPrivate(`🎬 Temporada ${nextSeasonNumber} | Arco 1 | Ep 1: ${episode.title} | Tema: ${episode.centralTheme}`, season, episode),
      timestamp: now,
    });

    if (shouldActivate) await activateEpisode(this.store, campaignId, seasonId, firstArcId, episodeId);

    return {
      snapshot: await this.store.getCampaignSnapshot(campaignId),
      seasonId,
      arcId: firstArcId,
      episodeId,
    };
  }

  private async loadValidRollingSummary(
    campaignId: string,
    seasonId: string,
    arcId: string,
    episodeId: string,
    windowTranscript: TranscriptEntry[],
    windowStart: number
  ): Promise<string> {
    // Fast path: nothing has exited the live window yet (0 disk reads!)
    if (windowStart <= 0) return '';
    const key = [seasonId, arcId, episodeId].join('--');
    const saved = await this.store.readRecord<EpisodeRollingSummary>(campaignId, 'rolling_summaries', key);
    if (!saved?.summary?.trim() || !saved.lastCoveredEntryId) return '';
    // If the covered tail re-entered the live window (e.g. after many Undos), treat as stale
    if (windowTranscript.some((e) => e.id === saved.lastCoveredEntryId)) return '';
    return clampRollingSummaryChars(saved.summary, ROLLING_SUMMARY_MAX_CHARS);
  }

  /**
   * Generates or incrementally extends a provisional sliding summary (via Keeper) ONLY for substantive
   * entries that have actually exited the live 60-entry Narrator window:
   * - Enforces a minimum threshold (ROLLING_SUMMARY_MIN_OVERFLOW = 10 newly exited entries).
   * - Strictly caps output length at ROLLING_SUMMARY_MAX_CHARS (3000 chars).
   * - Zero world side effects (never mutates characters, locations, relations, timeline, or checkpoints)
   *   and NEVER restricts Undo/Redo!
   */
  async refreshRollingEpisodeSummary(
    campaignId: string,
    seasonId: string,
    arcId: string,
    episodeId: string
  ): Promise<EpisodeRollingSummary | null> {
    const key = [seasonId, arcId, episodeId].join('--');
    const [settings, fullTranscript, savedCp, existing] = await Promise.all([
      this.store.getSettings(),
      this.store.getTranscript(campaignId, seasonId, arcId, episodeId),
      this.store.readRecord<{ offset: number }>(campaignId, 'checkpoints', key),
      this.store.readRecord<EpisodeRollingSummary>(campaignId, 'rolling_summaries', key),
    ]);

    const windowStart = computeStableTranscriptWindowStart(fullTranscript.length, fullTranscript);
    if (windowStart <= 0) return null;

    const systemPrefix = fullTranscript[0]?.role === 'system' ? 1 : 0;
    const baseStart = Math.max(systemPrefix, savedCp?.offset ?? 0);
    if (windowStart <= baseStart) return null;

    let sliceStart = baseStart;
    let priorSummary = '';
    let priorIds: string[] = [];
    if (existing?.lastCoveredEntryId && existing.summary?.trim()) {
      const prevEndIdx = fullTranscript.findIndex((e) => e.id === existing.lastCoveredEntryId);
      if (prevEndIdx >= baseStart && prevEndIdx < windowStart) {
        sliceStart = prevEndIdx + 1;
        priorSummary = clampRollingSummaryChars(existing.summary, ROLLING_SUMMARY_MAX_CHARS);
        priorIds = existing.coveredEntryIds ?? [];
      }
    }

    const newlyExited = fullTranscript
      .slice(sliceStart, windowStart)
      .filter((t) => t.role === 'player' || t.role === 'narrator' || t.role === 'roll_result');

    if (newlyExited.length < ROLLING_SUMMARY_MIN_OVERFLOW) {
      return null;
    }

    const excerpt = newlyExited
      .map((t) => {
        const label = t.role === 'player' ? 'JOGADOR' : t.role === 'roll_result' ? 'ROLAGEM' : 'NARRATOR';
        const clockTag = t.inWorldClock ? ` (${t.inWorldClock})` : '';
        return `[${label}${clockTag}] ${t.content.slice(0, 650)}`;
      })
      .join('\n\n')
      .slice(0, 14000);

    const userPrompt = [
      priorSummary
        ? `RESUMO PROVISÓRIO ANTERIOR DO INÍCIO DESTE EPISÓDIO (integre e atualize mantendo tudo dentro de ${ROLLING_SUMMARY_MAX_CHARS} caracteres):\n${priorSummary}`
        : `Ainda não há resumo provisório anterior deste episódio.`,
      `TRECHO NOVO QUE ACABOU DE SAIR DA JANELA RECENTE (${newlyExited.length} entradas):`,
      excerpt,
    ].join('\n\n');

    const RollingSchema = z.object({ summary: z.string().min(1) });
    const buildFallback = () => {
      const bullets = newlyExited
        .slice(0, 12)
        .map((t) => {
          const who = t.role === 'player' ? 'Jogador' : t.role === 'roll_result' ? 'Teste' : (t.speakerName || 'Narrator');
          return `- ${who}: ${t.content.replace(/\s+/g, ' ').trim().slice(0, 160)}`;
        })
        .join('\n');
      const combined = priorSummary ? `${priorSummary}\n${bullets}` : bullets;
      return { summary: clampRollingSummaryChars(combined, ROLLING_SUMMARY_MAX_CHARS) };
    };

    let summaryText = '';
    try {
      const res = await completeStructuredJson(
        settings.agents.keeper,
        [
          { role: 'system', content: buildKeeperRollingSummarySystemPrompt(ROLLING_SUMMARY_MAX_CHARS) },
          { role: 'user', content: userPrompt },
        ],
        RollingSchema,
        buildFallback
      );
      summaryText = clampRollingSummaryChars(res.summary, ROLLING_SUMMARY_MAX_CHARS);
    } catch {
      summaryText = buildFallback().summary;
    }

    const coveredEntryIds = Array.from(new Set([...priorIds, ...newlyExited.map((e) => e.id)]));
    const lastCoveredEntryId = newlyExited[newlyExited.length - 1].id;
    const record: EpisodeRollingSummary = {
      coveredEntryIds,
      lastCoveredEntryId,
      summary: summaryText,
      updatedAt: new Date().toISOString(),
    };

    return this.store.transact(campaignId, async () => {
      const meta = await this.store.getCampaignMeta(campaignId);
      if (meta.activeSeasonId !== seasonId || meta.activeArcId !== arcId || meta.activeEpisodeId !== episodeId) {
        return null;
      }
      const ep = await this.store.getEpisode(campaignId, seasonId, arcId, episodeId);
      if (ep.status !== 'active') return null;
      const liveTr = await this.store.getTranscript(campaignId, seasonId, arcId, episodeId);
      const lastIdx = liveTr.findIndex((e) => e.id === lastCoveredEntryId);
      const liveWindowStart = computeStableTranscriptWindowStart(liveTr.length, liveTr);
      if (lastIdx < 0 || lastIdx >= liveWindowStart) return null;
      await this.store.writeRecord(campaignId, 'rolling_summaries', key, record);
      return record;
    });
  }

  // =============================================
  // 2. Context Pack Preview (Inspectable by User)
  // =============================================
  async getActiveContextPack(campaignId: string) {
    const snapshot = await sceneSnapshot(this.store, campaignId);
    const { activeSeasonId, activeArcId, activeEpisodeId } = snapshot.meta;
    if (!activeSeasonId || !activeArcId || !activeEpisodeId) {
      throw new Error('Nenhum episódio ativo nesta campanha.');
    }
    const [fullTranscript, chronicle, activeEpisodeSummary] = await Promise.all([
      this.store.getTranscript(campaignId, activeSeasonId, activeArcId, activeEpisodeId),
      loadNarrativeChronicle(this.store, campaignId, snapshot),
      this.store.getEpisodeSummary(campaignId, activeSeasonId, activeArcId, activeEpisodeId),
    ]);
    const windowStart = computeStableTranscriptWindowStart(fullTranscript.length, fullTranscript);
    const transcript = fullTranscript.slice(windowStart);
    const rollingSummary = await this.loadValidRollingSummary(
      campaignId,
      activeSeasonId,
      activeArcId,
      activeEpisodeId,
      transcript,
      windowStart
    );
    return buildNarratorContextPack(
      snapshot,
      activeSeasonId,
      activeArcId,
      activeEpisodeId,
      transcript,
      chronicle.recentEpisodesInArc,
      activeEpisodeSummary,
      chronicle,
      rollingSummary
    );
  }

  // =============================================
  // 2B. Dedicated Episode Opening Command (Narrator writes opening under Fog-of-War!)
  // =============================================
  async startEpisodeWithNarrator(
    campaignId: string,
    opts: {
      centralThemeOverride?: string;
      customDirective?: string;
      redoInstruction?: string;
      preservedCombatNotes?: Map<string, PreservedManualCombatNote>;
    },
    onToken: (chunk: string) => void
  ): Promise<{ entry: TranscriptEntry; episode: Episode }> {
    if (!inside(this.store.campaignDir(campaignId))) {
      return this.store.transact(campaignId, () => this.startEpisodeWithNarrator(campaignId, opts, onToken));
    }
    const [settings, snapshot] = await Promise.all([
      this.store.getSettings(),
      sceneSnapshot(this.store, campaignId),
    ]);

    const { activeSeasonId, activeArcId, activeEpisodeId } = snapshot.meta;
    if (!activeSeasonId || !activeArcId || !activeEpisodeId) {
      throw new Error('Nenhum episódio ativo para iniciar.');
    }

    const episode = await this.store.getEpisode(campaignId, activeSeasonId, activeArcId, activeEpisodeId);
    if (episode.openingGenerated) throw new Error('Este episódio já foi aberto.');
    if (opts.centralThemeOverride?.trim()) {
      episode.centralTheme = opts.centralThemeOverride.trim();
      await this.store.saveEpisode(campaignId, episode);
    }

    const refreshedSnapshot = snapshot;
    const syncedOpenTimeline = syncTimelineForwardToEpisodeStart(
      refreshedSnapshot.timeline,
      episode.timeframe.startTime,
      refreshedSnapshot.timeline.currentLocationName
    );
    if (syncedOpenTimeline.currentInWorldDate !== refreshedSnapshot.timeline.currentInWorldDate) {
      const bumpedOpenTimeline = {
        ...syncedOpenTimeline,
        clockRevision: (syncedOpenTimeline.clockRevision ?? 0) + 1,
      };
      await this.store.saveTimeline(campaignId, bumpedOpenTimeline);
      refreshedSnapshot.timeline = bumpedOpenTimeline;
    }
    refreshedSnapshot.seasons[0].arcs[0].episodes[0] = episode;
    const [transcript, chronicle, activeEpisodeSummary] = await Promise.all([
      this.store.getTranscript(campaignId, activeSeasonId, activeArcId, activeEpisodeId, NARRATOR_TRANSCRIPT_WINDOW),
      loadNarrativeChronicle(this.store, campaignId, refreshedSnapshot),
      this.store.getEpisodeSummary(campaignId, activeSeasonId, activeArcId, activeEpisodeId),
    ]);
    const contextPack = buildNarratorContextPack(
      refreshedSnapshot,
      activeSeasonId,
      activeArcId,
      activeEpisodeId,
      transcript,
      chronicle.recentEpisodesInArc,
      activeEpisodeSummary,
      chronicle
    );

    const openingCommand = buildEpisodeOpeningCommand(
      refreshedSnapshot.player,
      contextPack.episode,
      opts.customDirective ?? ''
    );
    const openAvail = remainingMinutes(refreshedSnapshot.timeline, contextPack.episode.timeframe.endLimit);
    const openLoc = refreshedSnapshot.locations[0];
    const openDaylight = describeDaylightForClock(
      refreshedSnapshot.timeline.currentDateISO,
      refreshedSnapshot.timeline.currentHour,
      refreshedSnapshot.timeline.currentMinute,
      openLoc?.region || refreshedSnapshot.timeline.currentLocationName
    );
    const openRedoBlock = opts.redoInstruction?.trim()
      ? `\nCORREÇÃO OBRIGATÓRIA DO JOGADOR PARA REFAZER ESTA ABERTURA:\n- Instrução: ${opts.redoInstruction.trim()}\n- Obedeça 100% esta correção nesta nova versão, sem repetir o erro apontado e SEM mencionar esta instrução na narrativa.`
      : '';
    const openSceneMode = contextPack.episode.sceneMode ?? 'normal';
    const openSceneModeDirective = SCENE_MODE_META[openSceneMode].narratorDirective;
    const openEmergencyBlock = buildEmergencyNotesBlock(contextPack.episode);
    const openRelationsBlock = buildDirectRelationRecencyBlock(refreshedSnapshot, contextPack.presentCharacters);
    const openClockStamp = [
      `<INTERNAL_STATE>`,
      `Relógio oficial: ${refreshedSnapshot.timeline.currentInWorldDate} | Luz natural real: ${openDaylight} | Local: ${refreshedSnapshot.timeline.currentLocationName} | Recorte do episódio: até ${contextPack.episode.timeframe.endLimit} (restam ${formatDeltaLabel(openAvail)} na janela do episódio — isso é só o recorte do episódio, NÃO significa que está anoitecendo).`,
      `Status de Cena Ativo: ${openSceneModeDirective}`,
      openEmergencyBlock,
      openRelationsBlock,
      `Estilo de diálogo: natural, direto e objetivo (ZERO enigmas, charadas ou melodrama gratuito; obedeça as TAGs de relação direta acima).`,
      `Obedeça rigorosamente este horário, a iluminação natural e o Status de Cena acima.${openRedoBlock}`,
      `REGRA INTERNA: NUNCA imprima, copie ou ecoe <INTERNAL_STATE> na resposta visível.`,
      `</INTERNAL_STATE>`,
    ]
      .filter(Boolean)
      .join('\n');

    const messages: ChatMessage[] = [
      {
        role: 'system',
        content: buildNarratorSystemPrompt(
          refreshedSnapshot.meta,
          refreshedSnapshot.player,
          contextPack.episode,
          settings.agents.narrator.systemPromptExtra,
          refreshedSnapshot.ruleSystem
        ),
      },
      {
        role: 'system',
        content: contextPack.staticContextText,
      },
      {
        role: 'system',
        content: [contextPack.dynamicContextText, openClockStamp].filter(Boolean).join('\n\n'),
      },
      {
        role: 'user',
        content: filterPrivate(openingCommand, contextPack.season, contextPack.episode),
      },
    ];

    for (const message of messages) {
      if (message.role === 'system') message.content = filterPrivate(message.content, contextPack.season, contextPack.episode);
    }
    const rawText = await streamText(
      settings.agents.narrator,
      messages,
      { onToken },
      () =>
        filterPrivate(contextPack.episode.openingScene.trim(), contextPack.season, contextPack.episode) ||
        `O clima de **${contextPack.episode.centralTheme}** domina o cenário em **${contextPack.episode.title}** (${contextPack.episode.timeframe.startTime}). As tensões ao redor são imediatas e reais — sem margem para erros. **${refreshedSnapshot.player.name}**, o que você faz?`
    );

    const { prose, sceneState, combatUpdate } = parseNarratorDirectives(rawText, refreshedSnapshot.meta.system);
    const speaker = detectSpeakingCharacter(refreshedSnapshot, prose, sceneState, contextPack.presentCharacters);
    const now = new Date().toISOString();

    const entry = await this.store.appendTranscript(campaignId, activeSeasonId, activeArcId, activeEpisodeId, {
      id: `msg_${crypto.randomUUID().slice(0, 8)}`,
      role: 'narrator',
      content: prose,
      speakerId: speaker.speakerId,
      speakerName: speaker.speakerName,
      speakerPortraitUrl: speaker.speakerPortraitUrl,
      elapsedMinutes: 0,
      inWorldClock: refreshedSnapshot.timeline.currentInWorldDate,
      locationName: sceneState?.locationName || refreshedSnapshot.timeline.currentLocationName,
      timestamp: now,
    });

    const updatedEpisode = await this.store.getEpisode(campaignId, activeSeasonId, activeArcId, activeEpisodeId);
    const trackersBeforeOpen = structuredClone(updatedEpisode.combatTrackers ?? []);
    updatedEpisode.openingScene = prose;
    updatedEpisode.openingGenerated = true;
    if (combatUpdate) {
      const appliedTrackers = applyCombatUpdateToTrackers(
        refreshedSnapshot,
        updatedEpisode.combatTrackers ?? [],
        combatUpdate,
        { nonRollCap: 10 },
        snapshot.meta.system
      );
      await this.store.writeRecord(campaignId, 'turn_effects', entry.id, {
        entryId: entry.id,
        combatTargetDiffs: computeCombatTargetDiffs(trackersBeforeOpen, appliedTrackers),
      } satisfies TurnReversalSnapshot);
      updatedEpisode.combatTrackers = overlayPreservedCombatNotes(appliedTrackers, opts.preservedCombatNotes);
    }
    await this.store.saveEpisode(campaignId, updatedEpisode);

    return { entry, episode: updatedEpisode };
  }

  // =============================================
  // 3. Narrator Real-Time Turn (Streaming)
  // =============================================
  async playNarratorTurn(
    campaignId: string,
    playerInput: string,
    onToken: (chunk: string) => void
  ): Promise<{ entry: TranscriptEntry; rollRequest: RollRequest | null }> {
    if (!inside(this.store.campaignDir(campaignId))) {
      return this.store.transact(campaignId, () => this.playNarratorTurn(campaignId, playerInput, onToken));
    }
    const [settings, snapshot] = await Promise.all([
      this.store.getSettings(),
      sceneSnapshot(this.store, campaignId, playerInput),
    ]);

    const { activeSeasonId, activeArcId, activeEpisodeId } = snapshot.meta;
    if (!activeSeasonId || !activeArcId || !activeEpisodeId) {
      throw new Error('Crie uma Season e um Episódio ativo antes de jogar.');
    }

    const episode = await this.store.getEpisode(campaignId, activeSeasonId, activeArcId, activeEpisodeId);

    // A change of approach may replace a suggestion, never a roll that already has a result.
    if (episode.stagedRoll) throw new Error('Confirme ou descarte a rolagem antes de agir.');
    if (episode.pendingRollRequest) {
      episode.pendingRollRequest = null;
      await this.store.saveEpisode(campaignId, episode);
    }

    await this.store.appendTranscript(campaignId, activeSeasonId, activeArcId, activeEpisodeId, {
      id: `msg_${crypto.randomUUID().slice(0, 8)}`,
      role: 'player',
      content: playerInput.trim(),
      timestamp: new Date().toISOString(),
    });

    return this.streamNarratorReply(campaignId, settings, snapshot, activeSeasonId, activeArcId, activeEpisodeId, playerInput, null, onToken);
  }

  // =============================================
  // 4. Submit Dice Roll Result & Resolve with Narrator
  // =============================================
  async recordRollAndResolve(
    campaignId: string,
    rollResult: RollResult,
    resolveWithNarrator: boolean,
    onToken?: (chunk: string) => void
  ): Promise<{ rollEntry: TranscriptEntry; narratorEntry?: TranscriptEntry; rollRequest?: RollRequest | null }> {
    if (!inside(this.store.campaignDir(campaignId))) {
      return this.store.transact(campaignId, () => this.recordRollAndResolve(campaignId, rollResult, resolveWithNarrator, onToken));
    }
    const [settings, snapshot] = await Promise.all([
      this.store.getSettings(),
      sceneSnapshot(this.store, campaignId),
    ]);

    const { activeSeasonId, activeArcId, activeEpisodeId } = snapshot.meta;
    if (!activeSeasonId || !activeArcId || !activeEpisodeId) {
      throw new Error('Nenhum episódio ativo.');
    }

    const episode = await this.store.getEpisode(campaignId, activeSeasonId, activeArcId, activeEpisodeId);
    if (rollResult.system !== snapshot.meta.system) throw new Error('Sistema de rolagem incompatível.');
    if (await this.store.readRecord(campaignId, 'rolls', rollResult.id)) throw new Error('Rolagem já registrada.');
    if (rollResult.requestId && episode.pendingRollRequest?.id !== rollResult.requestId) {
      throw new Error('Este pedido de rolagem não está mais ativo.');
    }
    if (episode.stagedRoll && episode.stagedRoll.id !== rollResult.id) throw new Error('Rolagem desatualizada.');
    if (episode.stagedRoll) rollResult = episode.stagedRoll;
    if (rollResult.requestId) episode.pendingRollRequest = null;
    episode.stagedRoll = undefined;

    // Deterministic server-side combat resolution (executes ONCE at commit, NEVER during staging or prose regeneration!)
    let combatCommitReversal: TurnReversalSnapshot | null = null;
    let stateMutatedByCombat = false;
    if (rollResult.system === 'hero_world_yze') {
      const livePlayer = await this.store.getPlayer(campaignId);
      if (livePlayer.system === 'hero_world_yze') {
        if (isDeterministicCombatRoll(rollResult)) {
          const trackersBefore = structuredClone(episode.combatTrackers ?? []);
          const hpBefore = episode.playerCombatHp ?? null;
          const advBefore = episode.combatAdvantageDice ?? null;
          const out = resolveYzeCombatTurn({
            player: livePlayer,
            episode,
            roll: rollResult,
          });
          episode.combatTrackers = out.nextTrackers;
          episode.playerCombatHp = out.nextPlayerCombatHp;
          episode.combatAdvantageDice = out.nextCombatAdvantageDice;
          if (out.playerChanged) {
            await this.store.savePlayer(campaignId, out.nextPlayer);
          }
          rollResult = {
            ...rollResult,
            combatResolution: out.resolution,
          };
          const diffs = computeCombatTargetDiffs(trackersBefore, out.nextTrackers);
          combatCommitReversal = {
            entryId: '',
            ...(diffs.length > 0 ? { combatTargetDiffs: diffs } : {}),
            playerCombatHpBefore: hpBefore,
            playerCombatHpAfter: out.nextPlayerCombatHp,
            combatAdvantageDiceBefore: advBefore,
            combatAdvantageDiceAfter: out.nextCombatAdvantageDice,
            ...(out.resolution.heavyBlowTriggered && out.resolution.constitutionKey && out.resolution.constitutionBefore !== undefined && out.resolution.constitutionAfter !== undefined
              ? {
                  playerAttributeKey: out.resolution.constitutionKey,
                  playerAttributeCurrentBefore: out.resolution.constitutionBefore,
                  playerAttributeCurrentAfter: out.resolution.constitutionAfter,
                  playerStressBefore: livePlayer.stress,
                  playerStressAfter: out.nextPlayer.stress,
                }
              : {}),
          };
          stateMutatedByCombat = true;
        } else {
          // Non-combat YZE roll: still consume used advantage dice or bank newly earned Advantage stunts
          const stuntCounts = countYzeSelectedStunts(rollResult.selectedStunts);
          const usedAdv = Math.min(episode.combatAdvantageDice ?? 0, Math.max(0, rollResult.advantageDiceUsed ?? 0));
          if (usedAdv > 0 || stuntCounts.advantage > 0) {
            const advBefore = episode.combatAdvantageDice ?? null;
            const nextAdv = Math.min(6, Math.max(0, (episode.combatAdvantageDice ?? 0) - usedAdv) + stuntCounts.advantage);
            episode.combatAdvantageDice = nextAdv;
            combatCommitReversal = {
              entryId: '',
              combatAdvantageDiceBefore: advBefore,
              combatAdvantageDiceAfter: nextAdv,
            };
            stateMutatedByCombat = true;
          }
        }
      }
    }

    if (rollResult.system === 'lite_dnd' && isLiteDnDCombatRoll(rollResult)) {
      const livePlayer = await this.store.getPlayer(campaignId);
      if (livePlayer.system !== 'lite_dnd') throw new Error('Ficha incompatível.');
      const trackersBefore = episode.combatTrackers ?? [];
      const out = resolveLiteDnDCombatTurn({ player: livePlayer, trackers: trackersBefore, roll: rollResult });
      const diffs = computeCombatTargetDiffs(trackersBefore, out.nextTrackers);
      episode.combatTrackers = out.nextTrackers;
      await this.store.savePlayer(campaignId, out.nextPlayer);
      rollResult = { ...rollResult, combatResolution: out.resolution };
      combatCommitReversal = {
        entryId: '',
        ...(diffs.length > 0 ? { combatTargetDiffs: diffs } : {}),
        playerSheetHpBefore: livePlayer.hp.current,
        playerSheetHpAfter: out.nextPlayer.hp.current,
      };
      stateMutatedByCombat = true;
    }

    await this.store.writeRecord(campaignId, 'rolls', rollResult.id, {
      seasonId: activeSeasonId, arcId: activeArcId, episodeId: activeEpisodeId,
    });
    await this.store.saveEpisode(campaignId, episode);

    const formatted = formatRollResultText(rollResult);
    const rollEntry = await this.store.appendTranscript(campaignId, activeSeasonId, activeArcId, activeEpisodeId, {
      id: `msg_${crypto.randomUUID().slice(0, 8)}`,
      role: 'roll_result',
      content: formatted,
      rollResult,
      timestamp: new Date().toISOString(),
    });

    if (combatCommitReversal) {
      combatCommitReversal.entryId = rollEntry.id;
      await this.store.writeRecord(campaignId, 'turn_effects', rollEntry.id, combatCommitReversal);
    }

    if (!resolveWithNarrator) {
      return { rollEntry };
    }

    // Refresh snapshot when combat commit mutated trackers, HP, Constitution, or Stress so Narrator sees exact updated state!
    const narratorSnapshot = stateMutatedByCombat
      ? await sceneSnapshot(this.store, campaignId, formatted)
      : snapshot;

    const reply = await this.streamNarratorReply(
      campaignId,
      settings,
      narratorSnapshot,
      activeSeasonId,
      activeArcId,
      activeEpisodeId,
      formatted,
      rollResult,
      onToken ?? (() => {})
    );

    return {
      rollEntry,
      narratorEntry: reply.entry,
      rollRequest: reply.rollRequest,
    };
  }

  private async streamNarratorReply(
    campaignId: string,
    settings: Awaited<ReturnType<FileMemoryStore['getSettings']>>,
    snapshot: CampaignSnapshot,
    seasonId: string,
    arcId: string,
    episodeId: string,
    latestInput: string,
    latestRoll: RollResult | null,
    onToken: (chunk: string) => void,
    redoInstruction?: string,
    preservedCombatNotes?: Map<string, PreservedManualCombatNote>
  ): Promise<{ entry: TranscriptEntry; rollRequest: RollRequest | null }> {
    const [fullTranscript, chronicle, activeEpisodeSummary] = await Promise.all([
      this.store.getTranscript(campaignId, seasonId, arcId, episodeId),
      loadNarrativeChronicle(this.store, campaignId, snapshot),
      this.store.getEpisodeSummary(campaignId, seasonId, arcId, episodeId),
    ]);
    const windowStart = computeStableTranscriptWindowStart(fullTranscript.length, fullTranscript);
    const transcript = fullTranscript.slice(windowStart);
    const rollingSummary = await this.loadValidRollingSummary(
      campaignId,
      seasonId,
      arcId,
      episodeId,
      transcript,
      windowStart
    );
    const contextPack = buildNarratorContextPack(
      snapshot,
      seasonId,
      arcId,
      episodeId,
      transcript,
      chronicle.recentEpisodesInArc,
      activeEpisodeSummary,
      chronicle,
      rollingSummary
    );

    const messages: ChatMessage[] = [
      {
        role: 'system',
        content: buildNarratorSystemPrompt(
          snapshot.meta,
          snapshot.player,
          contextPack.episode,
          settings.agents.narrator.systemPromptExtra,
          snapshot.ruleSystem
        ),
      },
      {
        role: 'system',
        content: contextPack.staticContextText,
      },
    ];

    // Feed block-strided transcript window (~60..71 entries) so GPU KV-cache stays 100% warm across 11/12 consecutive turns!
    const recent = transcript;
    for (const item of recent) {
      if (item.role === 'player' || item.role === 'roll_result') {
        messages.push({ role: 'user', content: item.content });
      } else if (item.role === 'narrator') {
        messages.push({ role: 'assistant', content: item.content });
      }
    }

    // Stamp the official Physical Clock + Active Room spotlight + shallow Author's Note at the END of the prompt
    // (keeping System 1 + System 2 static so llama-server reuses the GPU KV Cache every turn!)
    const liveClock = await this.store.getTimeline(campaignId);
    const liveAvail = remainingMinutes(liveClock, contextPack.episode.timeframe.endLimit);
    const activeLocForStamp = snapshot.locations[0];
    const activeSubForStamp =
      activeLocForStamp?.subLocations?.find((s) => s.id === snapshot.worldState.activeSubLocationId) ?? null;
    const daylightDesc = describeDaylightForClock(
      liveClock.currentDateISO,
      liveClock.currentHour,
      liveClock.currentMinute,
      activeLocForStamp?.region || liveClock.currentLocationName
    );
    const manualClockOverrideLine = /ajuste manual|voltar/i.test(liveClock.lastTimeReason || '')
      ? `\nCORREÇÃO MANUAL DO RELÓGIO ATIVA: O jogador ajustou o relógio para ${liveClock.currentInWorldDate} (${daylightDesc}). IGNORE qualquer menção anterior a outro horário, entardecer ou noite nas mensagens passadas e narre estritamente neste horário e iluminação!`
      : '';
    const redoGuidanceBlock = redoInstruction?.trim()
      ? `\nCORREÇÃO OBRIGATÓRIA DO JOGADOR PARA REFAZER ESTA RESPOSTA:\n- O que corrigir / motivo do redo: ${redoInstruction.trim()}\n- Obedeça 100% esta correção nesta nova resposta. NÃO repita o erro apontado e NUNCA mencione, comente ou quebre a quarta parede sobre esta instrução.`
      : '';
    const roomDetailLine = activeSubForStamp
      ? `\nSala em foco: ${activeSubForStamp.name}${activeSubForStamp.floorOrWing ? ` (${activeSubForStamp.floorOrWing})` : ''}${activeSubForStamp.description ? ` — ${activeSubForStamp.description}` : ''}${activeSubForStamp.currentState ? ` | Agora: ${activeSubForStamp.currentState}` : ''}${activeSubForStamp.notableObjects.length ? ` | Objetos: ${activeSubForStamp.notableObjects.join(', ')}` : ''}`
      : '';
    const activeSceneMode = contextPack.episode.sceneMode ?? 'normal';
    const sceneModeDirective = SCENE_MODE_META[activeSceneMode].narratorDirective;
    // Extract immutable physical traits ONLY of physically present NPCs (never off-screen mentions!)
    // and place them right inside <INTERNAL_STATE> (peak recency attention) with POSITIVE movement verbs!
    const immutablePhysicalReminders: string[] = [];
    for (const ch of contextPack.presentCharacters) {
      const combined = `${ch.appearance ?? ''} ${ch.weaknesses ?? ''}`;
      if (/parapl[eé]gic|cadeira de rodas/i.test(combined)) {
        immutablePhysicalReminders.push(
          `${ch.name}: paraplégico em cadeira de rodas motorizada — para se mover, virar ou encerrar uma cena, ele GIRA, RECUA ou AVANÇA a cadeira (JAMAIS se levanta, fica de pé ou caminha).`
        );
      } else if (/\bceg[oa]\b|cegueira/i.test(combined)) {
        immutablePhysicalReminders.push(
          `${ch.name}: pessoa cega — orienta-se por som, tato e outros sentidos (JAMAIS lê textos visuais comuns nem troca olhares visuais).`
        );
      }
      if (/visor.*quartzo|óculos.*quartzo|rajadas? ópticas?.*incontrol/i.test(combined)) {
        immutablePhysicalReminders.push(
          `${ch.name}: usa sempre óculos ou visor de quartzo-rubi protegendo os olhos.`
        );
      }
    }
    const physicalTraitsBlock =
      immutablePhysicalReminders.length > 0
        ? `Traços físicos imutáveis em cena (OBRIGATÓRIO):\n- ${immutablePhysicalReminders.slice(0, 4).join('\n- ')}`
        : '';
    const currentTrackers = contextPack.episode.combatTrackers ?? [];
    // If the player committed a roll with "Apenas Registrar no Log (Sem Narrar)" and then wrote their own narration
    // immediately after it, link that preceding roll automatically (with 0 extra disk reads!) so the Narrator gets
    // the exact server combat resolution and cannot double-count player attack damage in <COMBAT_UPDATE>.
    const precedingLogOnlyRoll: RollResult | null = (() => {
      if (latestRoll) return null;
      const last = transcript.at(-1);
      const prev = transcript.at(-2);
      if (last?.role === 'player' && prev?.role === 'roll_result' && prev.rollResult) {
        return prev.rollResult;
      }
      return null;
    })();
    const effectiveRoll = latestRoll ?? precedingLogOnlyRoll;
    const isLiteDnD = snapshot.meta.system === 'lite_dnd';
    const serverCombatResolution = effectiveRoll?.combatResolution;
    const serverCombatText =
      effectiveRoll?.system === 'lite_dnd'
        ? effectiveRoll.combatResolution &&
          formatLiteDnDCombatForNarrator(effectiveRoll.combatResolution, activeSceneMode, snapshot.player.name)
        : effectiveRoll?.combatResolution &&
          formatCombatResolutionForNarrator(effectiveRoll.combatResolution, activeSceneMode, snapshot.player.name);
    const addField = isLiteDnD ? 'addDamage' : 'addSuccesses';
    const combatReminderBlock =
      activeSceneMode !== 'normal' || currentTrackers.length > 0 || Boolean(serverCombatResolution)
        ? [
            currentTrackers.length > 0
              ? `Placar de Combate Atual: ${currentTrackers
                  .map((t) => `${t.name} (${isLiteDnD ? `${Math.max(0, t.requiredSuccesses - t.currentSuccesses)}/${t.requiredSuccesses} PV` : `${t.currentSuccesses}/${t.requiredSuccesses} sucessos`} · ${t.status === 'defeated' ? 'DERROTADO' : t.status === 'staggered' ? 'ABALADO' : 'DE PÉ'})`)
                  .join(' | ')}`
              : `Placar de Combate Atual: vazio (nenhum alvo cadastrado ainda).`,
            serverCombatText
              ? serverCombatText
              : effectiveRoll?.system === 'lite_dnd' && effectiveRoll.success !== false && snapshot.player.system === 'lite_dnd'
                ? `Se a ação rolada feriu um alvo do Placar, inclua "addDamage" para ele no <COMBAT_UPDATE> (referência: ${formatDiceSpec(getLiteDnDAttackDamage(snapshot.player, effectiveRoll.attribute))}).`
              : effectiveRoll && effectiveRoll.system === 'hero_world_yze' && effectiveRoll.successes > 0
                ? `Rolagem confirmada neste turno: ${effectiveRoll.successes} sucesso(s). Se acertou algum alvo do Placar, inclua "addSuccesses": ${effectiveRoll.successes} para ele no <COMBAT_UPDATE>.`
                : '',
            serverCombatResolution
              ? `OPCIONAL EM ${activeSceneMode.toUpperCase()}: só inclua <COMBAT_UPDATE> se um NOVO reforço entrar em cena ("${addField}":0), se um NPC aliado acertar ("source":"ally") ou <COMBAT_UPDATE>{"clear":true}</COMBAT_UPDATE> se o combate terminou.`
              : `OBRIGATÓRIO EM ${activeSceneMode.toUpperCase()}: ao final da resposta (junto a <SCENE_STATE>), inclua a tag <COMBAT_UPDATE>{"targets":[{"name":"Nome Exato do Inimigo","threatLevel":5,"constitution":6,"${addField}":0,"notes":"estado tático"}]}</COMBAT_UPDATE> sempre que houver inimigos ativos, dano confirmado ou reforços — ou <COMBAT_UPDATE>{"clear":true}</COMBAT_UPDATE> se o combate/simulação foi encerrado.`,
          ]
            .filter(Boolean)
            .join('\n')
        : '';
    const emergencyNotesBlock = buildEmergencyNotesBlock(contextPack.episode);
    const directRelationsRecencyBlock = buildDirectRelationRecencyBlock(snapshot, contextPack.presentCharacters);
    const repetitionHint = buildNarrativeRepetitionHint(recent, [
      snapshot.player.name,
      ...(snapshot.player.system === 'hero_world_yze' ? [snapshot.player.codename] : []),
      ...snapshot.characters.map(c => c.name),
      ...snapshot.locations.map(l => l.name),
    ]);
    const clockStamp = [
      contextPack.dynamicContextText,
      `<INTERNAL_STATE>`,
      `Relógio oficial: ${liveClock.currentInWorldDate}${liveClock.clockProvisional ? ' (provisório)' : ''} | Luz natural real: ${daylightDesc}`,
      `Local: ${liveClock.currentLocationName} | Janela do Episódio: até ${contextPack.episode.timeframe.endLimit} (restam ${formatDeltaLabel(liveAvail)} no recorte do episódio — NÃO confunda o fim da janela do episódio com pôr do sol ou fim do dia!)${roomDetailLine}${manualClockOverrideLine}${redoGuidanceBlock}`,
      `Status de Cena Ativo: ${sceneModeDirective}`,
      emergencyNotesBlock,
      directRelationsRecencyBlock,
      physicalTraitsBlock,
      combatReminderBlock,
      repetitionHint,
      `Lembrete de cena (Author's Note): Narre SEMPRE em 2ª pessoa ("você") e obedeça o Status de Cena acima. Abra direto na ação, som ou fala (PROIBIDO abrir com "O silêncio da mansão é interrompido...", "O silêncio que se segue...", "O peso de...", "A tensão é palpável" ou "Não era apenas X, era Y"). DIÁLOGOS DIRETOS E CLAROS: personagens falam de forma objetiva o que pensam e querem — PROIBIDO responder por enigmas, charadas, meias-palavras crípticas ou melodrama exagerado em conversas normais. RELAÇÕES MANDAM NO TRATO: obedeça as TAGs de relação direta acima (NPCs ácidos/sarcásticos com Afinidade/Respeito/Confiança altos demonstram lealdade, abertura e cumplicidade reais, não frieza de estranho). Conduza os beats do episódio com ritmo firme — PROIBIDO inventar ameaças paralelas repetitivas, esfriar conflitos cedo, mandar o protagonista ir dormir ou fazer NPCs saírem no meio do atrito. Em treinos e lutas, narre impacto físico e técnica crua sem puxar socos. Fiel à voz e traços físicos permanentes de cada NPC. CORTE SECO após a última fala/ação: PROIBIDO resumo filosófico ou menu "O que você faz? A, B ou C?". Use tags limpas [[NARRATOR]] e [[NPC:id_exato]] e informe "timeCategory" no <SCENE_STATE>.`,
      `REGRA INTERNA: NUNCA imprima, copie ou ecoe <INTERNAL_STATE> nem linhas de relógio/status do servidor na sua resposta visível.`,
      `</INTERNAL_STATE>`,
    ]
      .filter(Boolean)
      .join('\n');
    const lastUserIdx = messages.length - 1;
    if (lastUserIdx >= 2 && messages[lastUserIdx].role === 'user') {
      messages.splice(lastUserIdx, 0, { role: 'system', content: clockStamp });
    } else {
      messages.push({ role: 'system', content: clockStamp });
    }

    for (const message of messages) {
      if (message.role === 'system') message.content = filterPrivate(message.content, contextPack.season, contextPack.episode);
    }
    const rawText = await streamText(
      settings.agents.narrator,
      messages,
      { onToken },
      () => buildMockNarratorReply(snapshot, contextPack.episode, latestInput, latestRoll)
    );

    const { prose, rollRequest: requested, sceneState, combatUpdate } = parseNarratorDirectives(rawText, snapshot.meta.system);
    const rollRequest = latestRoll && !latestRoll.requestId && contextPack.episode.pendingRollRequest
      ? null : requested;
    const now = new Date().toISOString();

    // Provisional Physical Clock: deterministic category presets + explicit "- tempo -" override
    const provisional = resolveProvisionalTurnMinutes(
      latestInput,
      prose,
      sceneState,
      Boolean(latestRoll)
    );
    const locationName = sceneState?.locationName || snapshot.timeline.currentLocationName;

    const baseTimeline = await this.store.getTimeline(campaignId);
    const available = remainingMinutes(baseTimeline, contextPack.episode.timeframe.endLimit);
    const elapsedMinutes = Math.min(provisional.minutes, available);
    const hitLimit = provisional.minutes > available;
    const timeReason = hitLimit ? 'Limite do episódio atingido. Encerre para continuar.' : provisional.reason;
    const useAsyncKeeperClock = !latestRoll && settings.agents.keeper.provider !== 'mock' && available > 0;

    const updatedTimeline: Timeline = {
      ...advanceTimelineClock(baseTimeline, elapsedMinutes, timeReason, locationName),
      clockProvisional: useAsyncKeeperClock,
    };
    await this.store.saveTimeline(campaignId, updatedTimeline);

    // Auto-sync activeSubLocationId or activeLocationId if the Narrator's locationName matches a room or hydrated destination
    const liveWorldState = await this.store.getWorldState(campaignId);
    const liveEpisodeBefore = await this.store.getEpisode(campaignId, seasonId, arcId, episodeId);
    const reversal: TurnReversalSnapshot = { entryId: '' };
    let hasReversibleSideEffects = false;

    const activeLocObj = snapshot.locations[0];
    if (sceneState?.locationName?.trim()) {
      const normLoc = sceneState.locationName
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
      let matchedRoom = false;
      if (activeLocObj && (activeLocObj.subLocations?.length ?? 0) > 0) {
        const matchedSub = activeLocObj.subLocations.find((s) => {
          const normName = s.name
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase();
          const shortName = normName.split('(')[0].trim();
          return (
            normLoc.includes(s.id.toLowerCase()) ||
            normLoc.includes(normName) ||
            (shortName.length >= 5 && normLoc.includes(shortName)) ||
            (normLoc.length >= 5 && normName.includes(normLoc))
          );
        });
        if (matchedSub) {
          matchedRoom = true;
          if (matchedSub.id !== liveWorldState.activeSubLocationId) {
            reversal.activeSubLocationIdBefore = liveWorldState.activeSubLocationId;
            reversal.activeSubLocationIdAfter = matchedSub.id;
            hasReversibleSideEffects = true;
            await this.store.saveWorldState(campaignId, {
              ...liveWorldState,
              activeSubLocationId: matchedSub.id,
            });
          }
        }
      }
      // If not a room in the current building, check if the protagonist arrived at a hydrated off-screen destination
      if (!matchedRoom && snapshot.locations.length > 1) {
        const arrivedDest = snapshot.locations.slice(1).find((loc) => {
          const normName = loc.name
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase();
          const baseName = normName.split('(')[0].trim();
          return (
            normLoc.includes(loc.id.toLowerCase()) ||
            normLoc.includes(normName) ||
            (baseName.length >= 5 && normLoc.includes(baseName))
          );
        });
        if (arrivedDest && arrivedDest.id !== liveWorldState.activeLocationId) {
          reversal.activeLocationIdBefore = liveWorldState.activeLocationId;
          reversal.activeLocationIdAfter = arrivedDest.id;
          reversal.activeSubLocationIdBefore = liveWorldState.activeSubLocationId;
          reversal.activeSubLocationIdAfter = '';
          reversal.featuredLocationIdBefore = liveEpisodeBefore.featuredLocationId;
          reversal.featuredLocationIdAfter = arrivedDest.id;
          hasReversibleSideEffects = true;
          await this.store.saveWorldState(campaignId, {
            ...liveWorldState,
            activeLocationId: arrivedDest.id,
            activeSubLocationId: '',
          });
          const ep = await this.store.getEpisode(campaignId, seasonId, arcId, episodeId);
          ep.featuredLocationId = arrivedDest.id;
          await this.store.saveEpisode(campaignId, ep);
        }
      }
    }

    const speaker = detectSpeakingCharacter(snapshot, prose, sceneState, contextPack.presentCharacters);

    const entry = await this.store.appendTranscript(campaignId, seasonId, arcId, episodeId, {
      id: `msg_${crypto.randomUUID().slice(0, 8)}`,
      role: 'narrator',
      content: prose,
      speakerId: speaker.speakerId,
      speakerName: speaker.speakerName,
      speakerPortraitUrl: speaker.speakerPortraitUrl,
      elapsedMinutes,
      inWorldClock: updatedTimeline.currentInWorldDate,
      clockProvisional: useAsyncKeeperClock,
      clockReason: timeReason,
      locationName: updatedTimeline.currentLocationName,
      timestamp: now,
    });
    reversal.entryId = entry.id;

    if (rollRequest || combatUpdate) {
      const episode = await this.store.getEpisode(campaignId, seasonId, arcId, episodeId);
      if (rollRequest) {
        episode.pendingRollRequest = rollRequest;
      }
      if (combatUpdate) {
        const trackersBefore = structuredClone(episode.combatTrackers ?? []);
        const rollValidation =
          effectiveRoll?.system === 'hero_world_yze' && effectiveRoll.combatResolution?.action === 'attack'
            ? { confirmedPlayerSuccesses: 0 }
            : effectiveRoll?.system === 'hero_world_yze'
              ? { confirmedPlayerSuccesses: effectiveRoll.successes }
              : effectiveRoll?.system === 'lite_dnd'
                ? { confirmedPlayerSuccesses: liteDnDNarratedDamageCap(effectiveRoll, snapshot.player) }
                : { nonRollCap: 10 };
        const appliedTrackers = applyCombatUpdateToTrackers(
          snapshot,
          episode.combatTrackers ?? [],
          combatUpdate,
          rollValidation,
          snapshot.meta.system
        );
        const diffs = computeCombatTargetDiffs(trackersBefore, appliedTrackers);
        if (diffs.length > 0) {
          reversal.combatTargetDiffs = diffs;
          hasReversibleSideEffects = true;
        }
        // Preserve any manual tactical note the player added to a recreated target during Regenerate
        episode.combatTrackers = overlayPreservedCombatNotes(appliedTrackers, preservedCombatNotes);
      }
      await this.store.saveEpisode(campaignId, episode);

      if (rollRequest) {
        await this.store.appendTranscript(campaignId, seasonId, arcId, episodeId, {
          id: `msg_${crypto.randomUUID().slice(0, 8)}`,
          role: 'roll_request',
          content: `Pedido de rolagem: ${rollRequest.reason}`,
          rollRequest,
          timestamp: now,
        });
      }
    }

    if (hasReversibleSideEffects) {
      await this.store.writeRecord(campaignId, 'turn_effects', entry.id, reversal);
    }

    if (useAsyncKeeperClock && !this.inFlightClockSync.has(campaignId)) {
      const fullTranscript = await this.store.getTranscript(campaignId, seasonId, arcId, episodeId);
      // Scan backwards collecting provisional narrator turns; do NOT break on fixed roll-resolution intervals!
      // Stop only at an explicit confirmed anchor (Keeper batch, manual adjustment, or episode opening).
      const provisionalNarratorIndices: number[] = [];
      for (let i = fullTranscript.length - 1; i >= 0; i--) {
        const t = fullTranscript[i];
        if (t.role !== 'narrator') continue;
        if (t.clockProvisional) {
          provisionalNarratorIndices.unshift(i);
        } else if (t.clockReason === FIXED_INTERVAL_CLOCK_REASON) {
          continue;
        } else {
          break;
        }
      }

      if (provisionalNarratorIndices.length >= KEEPER_CLOCK_BATCH_TURNS) {
        const firstProvIdx = provisionalNarratorIndices[0];
        const lastProvIdx = provisionalNarratorIndices[provisionalNarratorIndices.length - 1];
        // Count ONLY fixed roll intervals strictly INSIDE the batch span (firstProvIdx, lastProvIdx);
        // any fixed roll BEFORE firstProvIdx is already baked into prevConfirmedEntry (batchBaseTimeline)!
        let fixedMinutesInSpan = 0;
        for (let i = firstProvIdx + 1; i < lastProvIdx; i++) {
          const t = fullTranscript[i];
          if (t.role === 'narrator' && !t.clockProvisional && t.clockReason === FIXED_INTERVAL_CLOCK_REASON) {
            fixedMinutesInSpan += t.elapsedMinutes ?? 1;
          }
        }
        // Include the player message immediately preceding the first provisional narrator reply
        let sliceStart = firstProvIdx;
        if (sliceStart > 0 && (fullTranscript[sliceStart - 1].role === 'player' || fullTranscript[sliceStart - 1].role === 'roll_result')) {
          sliceStart -= 1;
        }
        const batchSlice = fullTranscript.slice(sliceStart);
        const batchEntryIds = provisionalNarratorIndices.map((idx) => fullTranscript[idx].id);
        const provisionalTotalMinutes =
          provisionalNarratorIndices.reduce((sum, idx) => sum + (fullTranscript[idx].elapsedMinutes ?? 0), 0) +
          fixedMinutesInSpan;

        // Anchor the exact physical clock right BEFORE the first provisional turn in this batch
        const prevConfirmedEntry = fullTranscript
          .slice(0, firstProvIdx)
          .reverse()
          .find((t) => Boolean(t.inWorldClock));
        const batchBaseTimeline = prevConfirmedEntry?.inWorldClock
          ? syncTimelineFromString(
              baseTimeline,
              prevConfirmedEntry.inWorldClock,
              prevConfirmedEntry.locationName || baseTimeline.currentLocationName
            )
          : syncTimelineFromString(
              baseTimeline,
              contextPack.episode.timeframe.startTime,
              baseTimeline.currentLocationName
            );
        const batchAvailable = remainingMinutes(batchBaseTimeline, contextPack.episode.timeframe.endLimit);
        const expectedClockRevision = updatedTimeline.clockRevision ?? 0;

        // Fire-and-forget background Timekeeper reconciliation for this 5-turn (10-message) batch!
        this.inFlightClockSync.add(campaignId);
        void this.reconcileTurnClockWithKeeper({
          campaignId,
          seasonId,
          arcId,
          episodeId,
          expectedClockRevision,
          batchEntryIds,
          batchEntries: batchSlice,
          baseTimeline: batchBaseTimeline,
          endLimit: contextPack.episode.timeframe.endLimit,
          availableMinutes: batchAvailable,
          provisionalMinutes: provisionalTotalMinutes,
          provisionalReason: timeReason,
          fallbackLocation: locationName,
        })
          .catch(() => {
            // Never crash turn flow if background clock fails
          })
          .finally(() => {
            this.inFlightClockSync.delete(campaignId);
          });
      }
    }

    // Background Sliding Provisional Summary (Keeper):
    // Fires ONLY once entries have actually exited the block-strided live window (0 disk reads on short episodes!)
    if (
      windowStart > 0 &&
      settings.agents.keeper.provider !== 'mock' &&
      !this.inFlightRollingSummary.has(campaignId)
    ) {
      this.inFlightRollingSummary.add(campaignId);
      void this.refreshRollingEpisodeSummary(campaignId, seasonId, arcId, episodeId)
        .catch(() => {
          // Never interrupt play if background provisional summary fails
        })
        .finally(() => {
          this.inFlightRollingSummary.delete(campaignId);
        });
    }

    return { entry, rollRequest };
  }

  /**
   * Reconciles a batch of provisional turns (default: every 5 turns = 5 player + 5 narrator messages)
   * using the Keeper agent (agy_cli / Neon High) and upgrades the provisional clock to the real time.
   */
  async reconcileTurnClockWithKeeper(params: {
    campaignId: string;
    seasonId: string;
    arcId: string;
    episodeId: string;
    expectedClockRevision?: number;
    batchEntryIds: string[];
    batchEntries: TranscriptEntry[];
    baseTimeline: Timeline;
    endLimit: string;
    availableMinutes: number;
    provisionalMinutes: number;
    provisionalReason: string;
    fallbackLocation: string;
  }): Promise<{ elapsedMinutes: number; inWorldClock: string } | null> {
    if (params.batchEntryIds.length === 0) return null;
    const settings = await this.store.getSettings();
    let keeperResult: KeeperTurnClockOutput | null = null;
    try {
      const formattedTurns = params.batchEntries
        .filter((t) => t.role === 'player' || t.role === 'narrator' || t.role === 'roll_result')
        .map((t) => {
          const label = t.role === 'player' ? 'JOGADOR' : t.role === 'roll_result' ? 'ROLAGEM' : 'NARRATOR';
          const body = t.role === 'narrator' ? t.content.slice(0, 700) : t.content.slice(0, 500);
          return `[${label}] ${body}`;
        })
        .join('\n\n');

      const userPrompt = [
        `Relógio físico ANTES deste bloco de ${params.batchEntryIds.length} turno(s): ${params.baseTimeline.currentInWorldDate}`,
        `Local anterior: ${params.baseTimeline.currentLocationName}`,
        `Limite do episódio: ${params.endLimit} (máximo disponível: ${params.availableMinutes} min)`,
        `Estimativa provisória somada do bloco: +${params.provisionalMinutes} min`,
        `---`,
        formattedTurns,
      ].join('\n');

      keeperResult = await completeStructuredJson<KeeperTurnClockOutput>(
        settings.agents.keeper,
        [
          { role: 'system', content: buildKeeperTurnClockSystemPrompt() },
          { role: 'user', content: userPrompt },
        ],
        KeeperTurnClockOutputSchema,
        () => ({
          elapsedMinutes: params.provisionalMinutes,
          timeReason: params.provisionalReason,
          locationName: params.fallbackLocation,
        })
      );
    } catch {
      keeperResult = null;
    }

    return this.store.transact(params.campaignId, async () => {
      // Guard 1: Verify scene key is still the active episode and still active (never mutate the NEXT episode!)
      const meta = await this.store.getCampaignMeta(params.campaignId);
      if (
        meta.activeSeasonId !== params.seasonId ||
        meta.activeArcId !== params.arcId ||
        meta.activeEpisodeId !== params.episodeId
      ) {
        return null;
      }
      const episode = await this.store.getEpisode(
        params.campaignId,
        params.seasonId,
        params.arcId,
        params.episodeId
      );
      if (episode.status !== 'active') return null;

      // Guard 2: Verify clockRevision has not been invalidated by manual clock adjust, undo, redo, or episode transition
      const currentTl = await this.store.getTimeline(params.campaignId);
      if (
        params.expectedClockRevision !== undefined &&
        (currentTl.clockRevision ?? 0) !== params.expectedClockRevision
      ) {
        return null;
      }

      const transcript = await this.store.getTranscript(
        params.campaignId,
        params.seasonId,
        params.arcId,
        params.episodeId
      );

      // Guard 3: Verify ALL batch entry IDs still exist in exact order and are still provisional
      const matchedIndices: number[] = [];
      let searchFrom = 0;
      for (const expectedId of params.batchEntryIds) {
        let foundIdx = -1;
        for (let i = searchFrom; i < transcript.length; i++) {
          if (transcript[i].id === expectedId) {
            foundIdx = i;
            break;
          }
        }
        if (foundIdx < 0 || !transcript[foundIdx].clockProvisional) {
          return null;
        }
        matchedIndices.push(foundIdx);
        searchFrom = foundIdx + 1;
      }
      if (matchedIndices.length !== params.batchEntryIds.length) return null;

      const firstBatchIdx = matchedIndices[0];
      const lastBatchIdx = matchedIndices[matchedIndices.length - 1];

      // Inspect every narrator entry in [firstBatchIdx .. lastBatchIdx] to identify locked intervals
      // (fixed roll resolutions + explicit player durations "- tempo -") that Keeper MUST preserve.
      interface SpanNarratorEntry {
        idx: number;
        originalMinutes: number;
        locked: boolean;
      }
      const spanNarratorEntries: SpanNarratorEntry[] = [];
      let lockedMinutes = 0;
      for (let i = firstBatchIdx; i <= lastBatchIdx; i++) {
        const t = transcript[i];
        if (t.role !== 'narrator') continue;
        const origMin = Math.max(0, t.elapsedMinutes ?? 0);
        let isExplicitDuration = false;
        for (let j = i - 1; j >= 0; j--) {
          if (transcript[j].role === 'narrator') break;
          if (transcript[j].role === 'player') {
            isExplicitDuration = extractExplicitActionDuration(transcript[j].content) !== null;
            break;
          }
        }
        const locked = !t.clockProvisional || isExplicitDuration;
        if (locked) lockedMinutes += origMin;
        spanNarratorEntries.push({ idx: i, originalMinutes: origMin, locked });
      }

      let realTotal = keeperResult
        ? Math.min(Math.max(0, Math.round(keeperResult.elapsedMinutes)), params.availableMinutes)
        : params.provisionalMinutes;

      // Guard 4a: Never shrink below locked explicit player durations + fixed roll intervals in this span
      if (realTotal < lockedMinutes) {
        realTotal = Math.min(lockedMinutes, params.availableMinutes);
      }

      // Guard 4b: If newer narrator turns already arrived and were narrated after this batch,
      // preserve the reference clock that already served as the narrated time (never jump backwards!).
      const hasNewerNarratorTurns = transcript
        .slice(lastBatchIdx + 1)
        .some((t) => t.role === 'narrator');
      if (hasNewerNarratorTurns && transcript[lastBatchIdx].inWorldClock) {
        const batchEndShownToLaterTurns = syncTimelineFromString(
          params.baseTimeline,
          transcript[lastBatchIdx].inWorldClock!
        );
        const minTotalToPreserve = Math.max(
          0,
          timelineTotalMinutes(batchEndShownToLaterTurns) - timelineTotalMinutes(params.baseTimeline)
        );
        if (realTotal < minTotalToPreserve) {
          realTotal = Math.min(minTotalToPreserve, params.availableMinutes);
        }
      }

      const hitLimit = keeperResult ? keeperResult.elapsedMinutes > params.availableMinutes : false;
      const realReason = hitLimit
        ? 'Limite do episódio atingido. Encerre para continuar.'
        : keeperResult?.timeReason?.trim() || params.provisionalReason;
      const realLocation = keeperResult?.locationName?.trim() || params.fallbackLocation;

      // Distribute flexible budget monotonically across unlocked provisional entries using largest-remainder,
      // then recompute EVERY narrator entry's elapsedMinutes + inWorldClock across [firstBatchIdx .. lastBatchIdx]
      // so timestamps are strictly non-decreasing and Undo NEVER jumps forward!
      const assignedByIdx = new Map<number, number>();
      let lockedBudgetLeft = realTotal;
      for (const item of spanNarratorEntries) {
        if (item.locked) {
          const appliedLocked = Math.min(item.originalMinutes, Math.max(0, lockedBudgetLeft));
          assignedByIdx.set(item.idx, appliedLocked);
          lockedBudgetLeft -= appliedLocked;
        }
      }
      const unlockedEntries = spanNarratorEntries.filter((e) => !e.locked);
      if (unlockedEntries.length > 0) {
        const flexBudget = Math.max(0, lockedBudgetLeft);
        const totalWeight = unlockedEntries.reduce((s, e) => s + Math.max(1, e.originalMinutes), 0);
        const shares = unlockedEntries.map((e) => {
          const exact = (flexBudget * Math.max(1, e.originalMinutes)) / totalWeight;
          const floor = Math.floor(exact);
          return { idx: e.idx, floor, frac: exact - floor };
        });
        const remainder = flexBudget - shares.reduce((s, r) => s + r.floor, 0);
        const order = [...shares].sort((a, b) => (b.frac !== a.frac ? b.frac - a.frac : b.idx - a.idx));
        for (let k = 0; k < remainder && k < order.length; k++) {
          order[k].floor += 1;
        }
        for (const r of shares) {
          assignedByIdx.set(r.idx, r.floor);
        }
      }

      let spanTl: Timeline = params.baseTimeline;
      for (const item of spanNarratorEntries) {
        const stepMin = assignedByIdx.get(item.idx) ?? 0;
        const isLast = item.idx === lastBatchIdx;
        const entryLoc = isLast ? realLocation : (transcript[item.idx].locationName || spanTl.currentLocationName);
        const entryReason = isLast
          ? `Keeper (${matchedIndices.length} turnos: +${realTotal} min · ${realReason})`
          : (transcript[item.idx].clockReason || realReason);
        spanTl = advanceTimelineClock(spanTl, stepMin, entryReason, entryLoc);
        transcript[item.idx] = {
          ...transcript[item.idx],
          elapsedMinutes: stepMin,
          inWorldClock: spanTl.currentInWorldDate,
          clockProvisional: false,
          clockReason: entryReason,
          locationName: spanTl.currentLocationName,
        };
      }
      const confirmedBatchEnd = spanTl;

      // If newer provisional turns arrived while Keeper was reconciling, re-anchor them smoothly on top of confirmedBatchEnd!
      let runningTl: Timeline = confirmedBatchEnd;
      let hasStillProvisional = false;
      for (let i = lastBatchIdx + 1; i < transcript.length; i++) {
        const later = transcript[i];
        if (later.role !== 'narrator') continue;
        const avail = remainingMinutes(runningTl, params.endLimit);
        const stepMin = Math.min(later.elapsedMinutes ?? 1, avail);
        runningTl = {
          ...advanceTimelineClock(runningTl, stepMin, later.clockReason || 'Turno provisório', later.locationName),
          clockProvisional: Boolean(later.clockProvisional),
        };
        transcript[i] = {
          ...later,
          elapsedMinutes: stepMin,
          inWorldClock: runningTl.currentInWorldDate,
        };
        if (later.clockProvisional) hasStillProvisional = true;
      }

      await this.store.replaceTranscript(
        params.campaignId,
        params.seasonId,
        params.arcId,
        params.episodeId,
        transcript
      );

      const savedTl: Timeline = {
        ...currentTl,
        calendarLabel: runningTl.calendarLabel,
        currentDay: runningTl.currentDay,
        currentDateISO: runningTl.currentDateISO,
        currentHour: runningTl.currentHour,
        currentMinute: runningTl.currentMinute,
        currentTimeOfDay: runningTl.currentTimeOfDay,
        currentInWorldDate: runningTl.currentInWorldDate,
        currentLocationName: runningTl.currentLocationName,
        lastTimeDeltaMinutes: hasStillProvisional ? runningTl.lastTimeDeltaMinutes : realTotal,
        lastTimeReason: hasStillProvisional
          ? runningTl.lastTimeReason
          : `Keeper (${matchedIndices.length} turnos): ${realReason}`,
        clockProvisional: hasStillProvisional,
        updatedAt: new Date().toISOString(),
      };
      await this.store.saveTimeline(params.campaignId, savedTl);

      return { elapsedMinutes: realTotal, inWorldClock: confirmedBatchEnd.currentInWorldDate };
    });
  }

  // =============================================
  // 4B. Undo Last Turn & Regenerate Last Narrator Reply
  // =============================================
  private async restoreAfterTranscriptTrim(
    campaignId: string,
    seasonId: string,
    arcId: string,
    episodeId: string,
    trimmed: TranscriptEntry[],
    removedEntries: TranscriptEntry[],
    reasonLabel: string,
    isRegenerate = false
  ) {
    await this.store.replaceTranscript(campaignId, seasonId, arcId, episodeId, trimmed);
    await this.store.clearTurnReceipts(campaignId);

    const episode = await this.store.getEpisode(campaignId, seasonId, arcId, episodeId);
    let worldState = await this.store.getWorldState(campaignId);
    let worldStateDirty = false;

    let locationReverted = false;
    let locationHadManualOverride = false;
    const preservedManualNotes = new Map<string, PreservedManualCombatNote>();
    // Reverse side effects (per-target combatTrackers, activeLocationId, activeSubLocationId, featuredLocationId)
    // ONLY on fields touched by the trimmed reply, preserving unrelated manual edits (e.g. another enemy added or manual note).
    for (let i = removedEntries.length - 1; i >= 0; i--) {
      const removed = removedEntries[i];
      if (removed.role !== 'narrator' && removed.role !== 'roll_result') continue;
      const eff = await this.store.readRecord<TurnReversalSnapshot>(campaignId, 'turn_effects', removed.id);
      if (!eff) continue;
      if (eff.combatTargetDiffs && eff.combatTargetDiffs.length > 0) {
        const nextTrackers = [...(episode.combatTrackers ?? [])];
        for (const diff of eff.combatTargetDiffs) {
          const curIdx = nextTrackers.findIndex((t) => t.id === diff.targetId);
          const cur = curIdx >= 0 ? nextTrackers[curIdx] : null;
          if (diff.before === null && diff.after !== null) {
            // Target was created by this reply
            if (cur && cur.currentSuccesses === diff.after.currentSuccesses && cur.status === diff.after.status) {
              if (isRegenerate && cur.notes !== diff.after.notes) {
                preservedManualNotes.set(diff.targetId, {
                  targetId: diff.targetId,
                  targetName: cur.name,
                  notes: cur.notes,
                });
              }
              nextTrackers.splice(curIdx, 1);
            } else if (cur && isRegenerate) {
              throw new CampaignBusy(
                `O placar de combate do alvo "${diff.targetName}" foi editado manualmente após esta resposta. Ajuste ou desfaça a edição manual antes de refazer para evitar dano duplicado.`
              );
            }
          } else if (diff.before !== null && diff.after !== null) {
            // Target existed before and was modified by this reply
            if (cur && cur.currentSuccesses === diff.after.currentSuccesses && cur.status === diff.after.status) {
              const keptNotes = cur.notes !== diff.after.notes ? cur.notes : diff.before.notes;
              if (isRegenerate && cur.notes !== diff.after.notes) {
                preservedManualNotes.set(diff.targetId, {
                  targetId: diff.targetId,
                  targetName: cur.name,
                  notes: cur.notes,
                });
              }
              nextTrackers[curIdx] = {
                ...structuredClone(diff.before),
                notes: keptNotes,
              };
            } else if (isRegenerate && (!cur || cur.currentSuccesses !== diff.before.currentSuccesses)) {
              throw new CampaignBusy(
                `O placar de combate do alvo "${diff.targetName}" foi editado manualmente após esta resposta. Ajuste ou desfaça a edição manual antes de refazer para evitar dano duplicado.`
              );
            }
          } else if (diff.before !== null && diff.after === null) {
            // Target was cleared by this reply
            if (!cur) {
              nextTrackers.push(structuredClone(diff.before));
            }
          }
        }
        episode.combatTrackers = nextTrackers;
      } else if (
        eff.combatTrackersBefore !== undefined &&
        eff.combatTrackersAfter !== undefined &&
        JSON.stringify(episode.combatTrackers ?? []) === JSON.stringify(eff.combatTrackersAfter)
      ) {
        episode.combatTrackers = eff.combatTrackersBefore;
      }
      if (
        eff.featuredLocationIdBefore !== undefined &&
        eff.featuredLocationIdAfter !== undefined &&
        episode.featuredLocationId === eff.featuredLocationIdAfter
      ) {
        episode.featuredLocationId = eff.featuredLocationIdBefore;
      }
      if (eff.activeLocationIdBefore !== undefined && eff.activeLocationIdAfter !== undefined) {
        if (worldState.activeLocationId === eff.activeLocationIdAfter) {
          worldState = { ...worldState, activeLocationId: eff.activeLocationIdBefore };
          worldStateDirty = true;
          locationReverted = true;
        } else {
          locationHadManualOverride = true;
        }
      }
      if (
        eff.activeSubLocationIdBefore !== undefined &&
        eff.activeSubLocationIdAfter !== undefined &&
        worldState.activeSubLocationId === eff.activeSubLocationIdAfter
      ) {
        worldState = { ...worldState, activeSubLocationId: eff.activeSubLocationIdBefore };
        worldStateDirty = true;
      }
      if (
        eff.playerCombatHpBefore !== undefined &&
        eff.playerCombatHpAfter !== undefined &&
        (episode.playerCombatHp ?? null) === eff.playerCombatHpAfter
      ) {
        episode.playerCombatHp = eff.playerCombatHpBefore === null ? undefined : eff.playerCombatHpBefore;
      }
      if (eff.playerSheetHpBefore !== undefined && eff.playerSheetHpAfter !== undefined) {
        const livePlayer = await this.store.getPlayer(campaignId);
        if (livePlayer.system === 'lite_dnd' && livePlayer.hp.current === eff.playerSheetHpAfter) {
          livePlayer.hp.current = eff.playerSheetHpBefore;
          await this.store.savePlayer(campaignId, livePlayer);
        }
      }
      if (
        eff.combatAdvantageDiceBefore !== undefined &&
        eff.combatAdvantageDiceAfter !== undefined &&
        (episode.combatAdvantageDice ?? null) === eff.combatAdvantageDiceAfter
      ) {
        episode.combatAdvantageDice = eff.combatAdvantageDiceBefore === null ? undefined : eff.combatAdvantageDiceBefore;
      }
      if (
        eff.playerAttributeKey &&
        eff.playerAttributeCurrentBefore !== undefined &&
        eff.playerAttributeCurrentAfter !== undefined
      ) {
        const livePlayer = await this.store.getPlayer(campaignId);
        if (livePlayer.system === 'hero_world_yze') {
          let playerReverted = false;
          const attr = livePlayer.attributes[eff.playerAttributeKey];
          if (attr && attr.current === eff.playerAttributeCurrentAfter) {
            attr.current = eff.playerAttributeCurrentBefore;
            playerReverted = true;
          }
          if (
            eff.playerStressBefore !== undefined &&
            eff.playerStressAfter !== undefined &&
            livePlayer.stress === eff.playerStressAfter
          ) {
            livePlayer.stress = eff.playerStressBefore;
            playerReverted = true;
          }
          if (playerReverted) {
            await this.store.savePlayer(campaignId, livePlayer);
          }
        }
      }
      await this.store.writeRecord(campaignId, 'turn_effects', removed.id, null);
    }

    if (worldStateDirty) {
      await this.store.saveWorldState(campaignId, worldState);
    }

    const tail = trimmed.at(-1);
    episode.pendingRollRequest = tail?.role === 'roll_request' ? (tail.rollRequest ?? null) : null;
    episode.openingGenerated = trimmed.some((t) => t.role === 'narrator');
    await this.store.saveEpisode(campaignId, episode);

    const currentTimeline = await this.store.getTimeline(campaignId);
    const lastClockEntry = [...trimmed].reverse().find((t) => Boolean(t.inWorldClock));
    const liveWorldLocName = worldState.activeLocationId
      ? (await this.store.getLocation(campaignId, worldState.activeLocationId))?.name
      : undefined;
    const fallbackLocName =
      locationHadManualOverride || locationReverted
        ? (liveWorldLocName || currentTimeline.currentLocationName)
        : (lastClockEntry?.locationName || liveWorldLocName || currentTimeline.currentLocationName);
    const synced = syncTimelineFromString(
      currentTimeline,
      lastClockEntry?.inWorldClock || episode.timeframe.startTime,
      fallbackLocName
    );
    synced.lastTimeDeltaMinutes = 0;
    synced.lastTimeReason = reasonLabel;
    synced.clockProvisional = false;
    synced.clockRevision = (currentTimeline.clockRevision ?? 0) + 1;
    const savedTimeline = await this.store.saveTimeline(campaignId, synced);
    const { events: _events, ...timeline } = savedTimeline;
    return { episode, timeline, preservedManualNotes };
  }

  async undoLastTurn(
    campaignId: string,
    mode: 'turn' | 'narrator_only' = 'turn',
    expected?: EpisodeVersion
  ): Promise<{
    transcript: TranscriptEntry[];
    episode: Episode;
    timeline: Omit<Awaited<ReturnType<FileMemoryStore['getTimeline']>>, 'events'>;
    removedPlayerMessage: string;
  }> {
    if (!inside(this.store.campaignDir(campaignId))) {
      return this.store.transact(campaignId, () => this.undoLastTurn(campaignId, mode, expected));
    }
    if (expected) {
      await assertEpisodeVersion(this.store, campaignId, expected);
    }
    const meta = await this.store.getCampaignMeta(campaignId);
    const { activeSeasonId: s, activeArcId: a, activeEpisodeId: e } = meta;
    if (!s || !a || !e) throw new Error('Nenhum episódio ativo.');
    const episode = await this.store.getEpisode(campaignId, s, a, e);
    if (episode.status !== 'active') throw new Error('Não é possível desfazer turnos de um episódio concluído.');
    if (episode.stagedRoll) {
      throw new CampaignBusy('Confirme ou descarte a rolagem pendente no Dice Roller antes de desfazer o turno.');
    }

    const transcript = await this.store.getTranscript(campaignId, s, a, e);
    const cpKey = [s, a, e].join('--');
    const savedCp = await this.store.readRecord<{ offset: number }>(campaignId, 'checkpoints', cpKey);
    const systemPrefix = transcript[0]?.role === 'system' ? 1 : 0;
    const protectedCount = Math.max(systemPrefix, savedCp?.offset ?? 0);

    let cut = transcript.length;
    if (cut <= protectedCount) {
      throw new Error('Não há turno recente para apagar (mensagens anteriores já foram consolidadas em Checkpoint SCM).');
    }

    if (transcript[cut - 1].role === 'roll_request') {
      cut -= 1;
    }

    let removedPlayerMessage = '';
    if (mode === 'narrator_only') {
      if (cut <= protectedCount || transcript[cut - 1].role !== 'narrator') {
        throw new Error('Não há resposta do Narrator no último turno para apagar.');
      }
      cut -= 1;
    } else {
      if (cut > protectedCount && transcript[cut - 1].role === 'narrator') {
        cut -= 1;
      }
      if (cut > protectedCount && transcript[cut - 1].role === 'player') {
        removedPlayerMessage = transcript[cut - 1].content;
        cut -= 1;
      } else if (cut > protectedCount && transcript[cut - 1].role === 'roll_result' && cut === transcript.length) {
        cut -= 1;
      }
    }

    if (cut === transcript.length) {
      throw new Error('Não há turno recente para apagar.');
    }

    const trimmed = transcript.slice(0, cut);
    const removed = transcript.slice(cut);
    const restored = await this.restoreAfterTranscriptTrim(
      campaignId,
      s,
      a,
      e,
      trimmed,
      removed,
      'Turno apagado pelo jogador'
    );
    return {
      transcript: trimmed,
      episode: restored.episode,
      timeline: restored.timeline,
      removedPlayerMessage,
    };
  }

  async regenerateLastNarratorReply(
    campaignId: string,
    onToken: (chunk: string) => void,
    redoInstruction?: string,
    expected?: EpisodeVersion
  ): Promise<{
    entry: TranscriptEntry;
    rollRequest: RollRequest | null;
    transcript: TranscriptEntry[];
    episode: Episode;
    timeline: Omit<Awaited<ReturnType<FileMemoryStore['getTimeline']>>, 'events'>;
  }> {
    if (!inside(this.store.campaignDir(campaignId))) {
      return this.store.transact(campaignId, () =>
        this.regenerateLastNarratorReply(campaignId, onToken, redoInstruction, expected)
      );
    }
    if (expected) {
      await assertEpisodeVersion(this.store, campaignId, expected);
    }
    const meta = await this.store.getCampaignMeta(campaignId);
    const { activeSeasonId: s, activeArcId: a, activeEpisodeId: e } = meta;
    if (!s || !a || !e) throw new Error('Nenhum episódio ativo.');
    const episode = await this.store.getEpisode(campaignId, s, a, e);
    if (episode.status !== 'active') throw new Error('Não é possível refazer respostas de um episódio concluído.');
    if (episode.stagedRoll) {
      throw new CampaignBusy('Confirme ou descarte a rolagem pendente no Dice Roller antes de refazer a resposta.');
    }

    const transcript = await this.store.getTranscript(campaignId, s, a, e);
    const cpKey = [s, a, e].join('--');
    const savedCp = await this.store.readRecord<{ offset: number }>(campaignId, 'checkpoints', cpKey);
    const systemPrefix = transcript[0]?.role === 'system' ? 1 : 0;
    const protectedCount = Math.max(systemPrefix, savedCp?.offset ?? 0);

    let cut = transcript.length;
    if (cut > protectedCount && transcript[cut - 1].role === 'roll_request') {
      cut -= 1;
    }
    if (cut <= protectedCount || transcript[cut - 1].role !== 'narrator') {
      throw new Error('Não há resposta recente do Narrator para refazer (ou já foi consolidada em Checkpoint SCM).');
    }
    cut -= 1;

    const trimmed = transcript.slice(0, cut);
    const removed = transcript.slice(cut);
    const restored = await this.restoreAfterTranscriptTrim(
      campaignId,
      s,
      a,
      e,
      trimmed,
      removed,
      'Regenerando resposta do Narrator',
      true
    );

    const triggerEntry = [...trimmed]
      .reverse()
      .find((t) => t.role === 'player' || t.role === 'roll_result');

    let entry: TranscriptEntry;
    let rollRequest: RollRequest | null = null;

    if (!triggerEntry) {
      const opened = await this.startEpisodeWithNarrator(
        campaignId,
        { redoInstruction, preservedCombatNotes: restored.preservedManualNotes },
        onToken
      );
      entry = opened.entry;
    } else {
      const [settings, snapshot] = await Promise.all([
        this.store.getSettings(),
        sceneSnapshot(this.store, campaignId, triggerEntry.content),
      ]);
      const reply = await this.streamNarratorReply(
        campaignId,
        settings,
        snapshot,
        s,
        a,
        e,
        triggerEntry.content,
        triggerEntry.role === 'roll_result' ? (triggerEntry.rollResult ?? null) : null,
        onToken,
        redoInstruction,
        restored.preservedManualNotes
      );
      entry = reply.entry;
      rollRequest = reply.rollRequest;
    }

    const [updatedTranscript, updatedEpisode, fullTimeline] = await Promise.all([
      this.store.getTranscript(campaignId, s, a, e),
      this.store.getEpisode(campaignId, s, a, e),
      this.store.getTimeline(campaignId),
    ]);
    const { events: _events, ...timeline } = fullTimeline;
    return {
      entry,
      rollRequest,
      transcript: updatedTranscript,
      episode: updatedEpisode,
      timeline,
    };
  }

  // =============================================
  // 5. SCM Agent: Summarize & Update Vault Files
  // =============================================
  async runScm(campaignId: string, throughEntryId?: string): Promise<{ output: ScmUpdateOutput; stats: { updatedCharacters: number; updatedLocations: number; updatedRelations: number } }> {
    if (!inside(this.store.campaignDir(campaignId))) {
      return this.store.transact(campaignId, () => this.runScm(campaignId, throughEntryId));
    }
    const [settings, snapshot] = await Promise.all([
      this.store.getSettings(),
      this.store.getCampaignSnapshot(campaignId),
    ]);
    const { activeSeasonId, activeArcId, activeEpisodeId } = snapshot.meta;
    if (!activeSeasonId || !activeArcId || !activeEpisodeId) {
      throw new Error('Nenhum episódio ativo para o SCM resumir.');
    }

    const episode = await this.store.getEpisode(campaignId, activeSeasonId, activeArcId, activeEpisodeId);
    const transcript = await this.store.getTranscript(campaignId, activeSeasonId, activeArcId, activeEpisodeId);

    const key = [activeSeasonId, activeArcId, activeEpisodeId].join('--');
    type Cursor = {
      offset: number;
      digest: string;
      output: ScmUpdateOutput;
      relationTotals?: Record<string, EpisodeRelationDeltaTotals>;
      majorWorldTurnReasons?: string[];
    };
    const beforeCharactersForWorldTurn = snapshot.characters;
    const saved = await this.store.readRecord<Cursor>(campaignId, 'checkpoints', key);
    const digest = (offset: number) => checkpointTranscriptDigest(transcript.slice(0, offset));
    const legacyDigest = (offset: number) => crypto.createHash('sha256')
      .update(JSON.stringify(transcript.slice(0, offset))).digest('hex');
    if (
      saved &&
      (saved.offset > transcript.length ||
        (digest(saved.offset) !== saved.digest && legacyDigest(saved.offset) !== saved.digest))
    ) {
      throw new Error('A transcrição anterior ao checkpoint mudou. Confira o histórico antes de aplicar novos efeitos.');
    }
    const stats = { updatedCharacters: 0, updatedLocations: 0, updatedRelations: 0 };
    if (snapshot.legacyCheckpoint) {
      const offset = transcript.findIndex(entry => entry.id === throughEntryId) + 1;
      if (!offset) throw new Error('Antes de continuar, indique na mesa a última mensagem do resumo antigo.');
      const output = ScmUpdateOutputSchema.parse({ summaryMarkdown: snapshot.legacyCheckpoint });
      await this.store.writeRecord(campaignId, 'checkpoints', key, { offset, digest: digest(offset), output, relationTotals: {} });
      return { output, stats };
    }
    if (throughEntryId) throw new Error('O resumo antigo já foi vinculado. Recarregue a mesa.');
    if (saved && saved.offset === transcript.length) return { output: saved.output, stats };

    // If the calendar day advanced since the player's latest direct memories, roll that previous day into the Player Diary via SCM!
    const isoMatch = snapshot.timeline.currentDateISO.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const activeBrDate = isoMatch
      ? `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}`
      : snapshot.timeline.currentDateISO;
    const activeDayNum = snapshot.timeline.currentDay;
    const activeDayLabel = `Dia ${activeDayNum} · ${activeBrDate}`;
    await this.rolloverPlayerDiaryIfDayChanged(campaignId, activeDayNum, activeDayLabel, settings.agents.scm);

    let prior = saved?.output.summaryMarkdown ?? '';
    const relationTotals: Record<string, EpisodeRelationDeltaTotals> = saved?.relationTotals
      ? JSON.parse(JSON.stringify(saved.relationTotals))
      : {};
    const touchedMemoryCharIds = new Set<string>();
    let output: ScmUpdateOutput;
    let offset = saved?.offset ?? 0;
    do {
      const start = offset;
      let chars = 0;
      while (offset < transcript.length && (offset === start || chars + transcript[offset].content.length < 24000)) {
        chars += transcript[offset++].content.length;
      }
      const batch = transcript.slice(start, offset);
      const transcriptText = batch
        .map((t) => `[${t.role.toUpperCase()}] ${t.content}`)
        .join('\n');

      // Always refresh player, characters, and locations from the live transaction state before EVERY batch
      // so Batch 2+ sees entities created/updated by Batch 1 (prevents duplicate location/NPC files!).
      const [latestPlayer, liveChars, liveLocs] = await Promise.all([
        this.store.getPlayer(campaignId),
        this.store.listCharacters(campaignId),
        this.store.listLocations(campaignId),
      ]);
      const userPrompt = [
        `Episódio: ${episode.title} (${episode.timeframe.startTime} → ${episode.timeframe.endLimit})`,
        `Data atual canônica: ${activeDayLabel}`,
        `Condições atuais do protagonista (${latestPlayer.name}) — remova via removeConditions as passageiras/antigas que já passaram: ${latestPlayer.conditions.length > 0 ? latestPlayer.conditions.join(' | ') : 'Nenhuma'}`,
        `Inventário atual do protagonista: ${latestPlayer.inventory.length > 0 ? latestPlayer.inventory.join(' | ') : 'Vazio'}`,
        `Personagens existentes em disco: ${liveChars.map((c) => `${c.id} (${c.name} | status=${c.status}/${c.subStatus ?? 'available'})`).join(', ') || 'Nenhum'}`,
        `Locais existentes em disco (CONFIRA estado e objetos antes de editar — NÃO duplique e use removeNotableObjects para limpar itens removidos/resolvidos!):\n${liveLocs
          .map((l) => {
            const subs = (l.subLocations ?? [])
              .map((s) => {
                const statePart = s.currentState ? ` | agora="${s.currentState.slice(0, 140)}"` : '';
                const objPart =
                  s.notableObjects.length > 0
                    ? ` | objetos=[${s.notableObjects.map((o) => `"${o}"`).join(', ')}]`
                    : '';
                return `  • ${s.id} ("${s.name}" | status=${s.status}${statePart}${objPart})`;
              })
              .join('\n');
            return subs
              ? `- ${l.id} (${l.name} | status=${l.status} | estado="${(l.currentState || '').slice(0, 160)}"):\n${subs}`
              : `- ${l.id} (${l.name} | status=${l.status} | estado="${(l.currentState || '').slice(0, 160)}")`;
          })
          .join('\n') || 'Nenhum'}`,
        prior ? `Resumo consolidado até o último checkpoint. Preserve no resumo, sem repetir efeitos anteriores.\n${prior}` : '',
        'Aplique mudanças somente às entradas novas abaixo. Devolva o resumo acumulado.',

        transcriptText || '(Episódio sem interações ainda.)',
      ].join('\n\n');

      output = await completeStructuredJson<ScmUpdateOutput>(
        settings.agents.scm,
        [
          { role: 'system', content: buildScmSystemPrompt(settings.agents.scm.systemPromptExtra) },
          { role: 'user', content: userPrompt },
        ],
        ScmUpdateOutputSchema,
        () => buildMockScmOutput({ ...snapshot, characters: liveChars, locations: liveLocs }, episode, batch)
      );

      if (prior && settings.agents.scm.provider === 'mock') output.summaryMarkdown = prior + '\n' + output.summaryMarkdown;
      const batchAliasChars = [
        ...liveChars,
        ...output.characterUpserts.map((c) => ({
          id: matchExistingCharacter(liveChars, c.id, c.name)?.id ?? slugifyId(c.id || c.name, 'npc'),
          name: c.name,
        })),
      ];
      const canonicalRelId = (rawId: string) => {
        if (rawId === 'player') return 'player';
        const matched = matchExistingCharacter(batchAliasChars, rawId);
        return matched?.id ?? slugifyId(rawId, 'npc');
      };
      const normalizedRelUpserts = output.relationUpserts.map((r) => ({
        ...r,
        fromId: canonicalRelId(r.fromId),
        toId: canonicalRelId(r.toId),
      }));
      // Enforce episode relation caps step-by-step inside applyScmUpdates against the LIVE clamped values,
      // updating relationTotals with each step's exact effective delta (so floor/ceiling clamps never leak budget!).
      output = {
        ...output,
        relationUpserts: normalizedRelUpserts,
      };
      const changes = await this.store.applyScmUpdates(
        campaignId,
        activeSeasonId,
        activeArcId,
        activeEpisodeId,
        output,
        relationTotals
      );

      for (const touchedId of changes.touchedMemoryCharIds) {
        touchedMemoryCharIds.add(touchedId);
      }

      stats.updatedCharacters += changes.updatedCharacters;
      stats.updatedLocations += changes.updatedLocations;
      stats.updatedRelations += changes.updatedRelations;
      prior = output.summaryMarkdown;
    } while (offset < transcript.length);

    if (touchedMemoryCharIds.size > 0) {
      await this.refreshCharacterMemoryDigests(campaignId, Array.from(touchedMemoryCharIds), settings.agents.scm);
    }

    const afterCharactersForWorldTurn = await this.store.listCharacters(campaignId);
    const scmMajorTriggers = detectMajorWorldTurnTriggers(
      { characters: beforeCharactersForWorldTurn, worldState: snapshot.worldState },
      { characters: afterCharactersForWorldTurn, worldState: snapshot.worldState },
      saved?.majorWorldTurnReasons ?? []
    );

    await this.store.writeRecord(campaignId, 'checkpoints', key, {
      offset,
      digest: digest(offset),
      output,
      relationTotals,
      ...(scmMajorTriggers.reasons.length > 0 ? { majorWorldTurnReasons: scmMajorTriggers.reasons } : {}),
    });
    // Clear any superseded provisional rolling summary now that an official SCM checkpoint covers these entries
    await this.store.writeRecord(campaignId, 'rolling_summaries', key, null);
    return { output, stats };
  }

  /**
   * Player Daily Diary Rollover:
   * Whenever the campaign advances to a new day (`activeDay > player.latestDayNumber`) and
   * `player.latestDayMemories` holds entries from the previous day, asks the SCM to condense
   * that finished day into 1 clean dated diary entry (`player.diary`), then opens a fresh
   * `latestDayMemories` bucket for `activeDay`.
   */
  private async rolloverPlayerDiaryIfDayChanged(
    campaignId: string,
    activeDay: number,
    activeDayLabel: string,
    scmConfig: Awaited<ReturnType<FileMemoryStore['getSettings']>>['agents']['scm']
  ): Promise<void> {
    const player = await this.store.getPlayer(campaignId);
    const prevDay = player.latestDayNumber;
    const prevMemories = (player.latestDayMemories ?? []).map((m) => m.trim()).filter(Boolean);
    if (!prevDay || activeDay <= prevDay || prevMemories.length === 0) {
      if (!prevDay) {
        player.latestDayNumber = activeDay;
        player.latestDayDateLabel = activeDayLabel;
        await this.store.savePlayer(campaignId, player);
      }
      return;
    }

    const prevLabel = player.latestDayDateLabel?.trim() || `Dia ${prevDay}`;
    const DiaryRolloverSchema = z.object({
      summary: z.string().min(1),
    });
    const buildFallback = () => ({
      summary: prevMemories.slice(0, 6).join(' ').slice(0, 520),
    });

    const systemPrompt = [
      `Você é o SCM compactando o Diário Diário do Protagonista (${player.name}) na virada de dia.`,
      `Resuma todas as memórias diretas do ${prevLabel} abaixo em UM único parágrafo CURTO, denso e factual em pt-BR (2 a 4 frases curtas, entre 300 e 750 caracteres no total — PROIBIDO gerar um textão gigante ligado por dezenas de vírgulas!).`,
      `- Priorize apenas os grandes marcos do dia (decisões-chave, descobertas principais, viradas de relação e promessas importantes) — descarte micro-detalhes rotineiros.`,
      `- PROIBIDO usar termos de tempo relativo ("ontem", "hoje", "amanhã", "na véspera").`,
      `Responda APENAS JSON válido: { "summary": string }`,
    ].join('\n');

    const userPrompt = [
      `Protagonista: ${player.name}`,
      `Dia concluído: ${prevLabel}`,
      `Memórias diretas registradas nesse dia:`,
      ...prevMemories.map((m) => `- ${m}`),
    ].join('\n');

    let summary = '';
    try {
      const res = await completeStructuredJson(
        scmConfig,
        [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        DiaryRolloverSchema,
        buildFallback
      );
      summary = res.summary.trim();
    } catch {
      summary = buildFallback().summary;
    }

    const existingDiary = [...(player.diary ?? [])];
    const idx = existingDiary.findIndex((d) => d.day === prevDay);
    const entry = { day: prevDay, dateLabel: prevLabel, summary };
    if (idx >= 0) {
      existingDiary[idx] = entry;
    } else {
      existingDiary.push(entry);
    }
    existingDiary.sort((a, b) => a.day - b.day);

    player.diary = existingDiary;
    player.latestDayNumber = activeDay;
    player.latestDayDateLabel = activeDayLabel;
    player.latestDayMemories = [];
    await this.store.savePlayer(campaignId, player);
  }

  /**
   * 3-Tier Hierarchical NPC Memory Compaction:
   * - Recent (last 5): kept verbatim in `memories.slice(-5)`
   * - Medium-term (20 memories before the last 5): condensed into `mediumTermMemorySummary`
   * - Long-term (everything older than the last 25): condensed into `longTermMemorySummary`
   * Runs in a single batched SCM call ONLY for characters that gained new memories and exceed 5 total memories.
   */
  private async refreshCharacterMemoryDigests(
    campaignId: string,
    charIds: string[],
    scmConfig: Awaited<ReturnType<FileMemoryStore['getSettings']>>['agents']['scm']
  ): Promise<void> {
    const recentLimit = CHARACTER_RECENT_MEMORY_LIMIT;
    const mediumWindow = CHARACTER_MEDIUM_MEMORY_WINDOW;
    const longThreshold = recentLimit + mediumWindow; // 25

    const candidates: Array<{
      char: CharacterFile;
      mediumSlice: string[];
      longSlice: string[];
    }> = [];

    for (const id of charIds) {
      const ch = await this.store.getCharacter(campaignId, id);
      if (!ch || ch.memories.length <= recentLimit) continue;
      if ((ch.memoryDigestCount ?? 0) === ch.memories.length && ch.mediumTermMemorySummary?.trim()) continue;
      const n = ch.memories.length;
      const mediumStart = Math.max(0, n - longThreshold);
      const mediumEnd = n - recentLimit;
      const mediumSlice = ch.memories.slice(mediumStart, mediumEnd);
      const longSlice = n > longThreshold ? ch.memories.slice(0, mediumStart) : [];
      candidates.push({ char: ch, mediumSlice, longSlice });
    }

    if (candidates.length === 0) return;

    const DigestOutputSchema = z.object({
      digests: z
        .array(
          z.object({
            id: z.string().min(1),
            mediumTermMemorySummary: z.string().default(''),
            longTermMemorySummary: z.string().default(''),
          })
        )
        .default([]),
    });

    const extractSpanTag = (items: string[]): string => {
      if (items.length === 0) return '';
      const firstTag = items[0].match(/^\[([^\]]+)\]/)?.[1] ?? '';
      const lastTag = items[items.length - 1].match(/^\[([^\]]+)\]/)?.[1] ?? '';
      if (firstTag && lastTag && firstTag !== lastTag) return `[${firstTag} → ${lastTag}]`;
      if (firstTag) return `[${firstTag}]`;
      return '';
    };

    const buildFallbackDigest = () => ({
      digests: candidates.map(({ char, mediumSlice, longSlice }) => {
        const medSpan = extractSpanTag(mediumSlice);
        const longSpan = extractSpanTag(longSlice);
        const stripTag = (s: string) => s.replace(/^\[[^\]]+\]\s*/, '').trim();
        const medBody = mediumSlice.slice(-4).map(stripTag).join(' ');
        const longBody = longSlice.slice(0, 4).map(stripTag).join(' ');
        return {
          id: char.id,
          mediumTermMemorySummary: mediumSlice.length > 0 ? `${medSpan ? `${medSpan} ` : ''}${medBody}`.slice(0, 420) : '',
          longTermMemorySummary: longSlice.length > 0 ? `${longSpan ? `${longSpan} ` : ''}${longBody}`.slice(0, 420) : '',
        };
      }),
    });

    const systemPrompt = [
      `Você é o compactador de memória hierárquica do SCM.`,
      `Para cada personagem abaixo, produza resumos factuais, densos e concisos em pt-BR:`,
      `- "mediumTermMemorySummary": resume o bloco [MÉDIO PRAZO] (até 20 memórias imediatamente anteriores às 5 mais recentes) em 2–3 frases claras, começando com o intervalo de datas real (ex.: "[Dias 3–5 · 16–18/05/1996] ...").`,
      `- "longTermMemorySummary": se houver bloco [LONGO PRAZO] (tudo anterior às últimas 25 memórias), resuma-o em 2–3 frases claras começando com o intervalo de datas/eras real (ex.: "[Pré-Campanha → Dia 4 · 17/05/1996] ..."). Se o bloco [LONGO PRAZO] estiver vazio, retorne "".`,
      `- PROIBIDO usar palavras relativas ("ontem", "hoje", "amanhã", "na véspera"). Use sempre datas ou dias absolutos.`,
      `- Preserve fatos marcantes, vínculos, conflitos e marcos emocionais sem repetir micro-detalhes redundantes.`,
      `Responda APENAS JSON válido: { "digests": [{ "id": string, "mediumTermMemorySummary": string, "longTermMemorySummary": string }] }`,
    ].join('\n');

    const userPrompt = candidates
      .map(({ char, mediumSlice, longSlice }) =>
        [
          `=== ${char.name} (id: "${char.id}") ===`,
          `[MÉDIO PRAZO — ${mediumSlice.length} memórias]:`,
          ...mediumSlice.map((m) => `- ${m}`),
          longSlice.length > 0
            ? `[LONGO PRAZO — ${longSlice.length} memórias antigas${char.longTermMemorySummary ? ` | resumo anterior: ${char.longTermMemorySummary}` : ''}]:\n${longSlice.map((m) => `- ${m}`).join('\n')}`
            : `[LONGO PRAZO]: (vazio — retornar "")`,
        ].join('\n')
      )
      .join('\n\n');

    try {
      const result = await completeStructuredJson(
        scmConfig,
        [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        DigestOutputSchema,
        buildFallbackDigest
      );
      const byId = new Map(result.digests.map((d) => [d.id.trim().toLowerCase(), d]));
      const now = new Date().toISOString();
      for (const { char, longSlice } of candidates) {
        const d = byId.get(char.id.toLowerCase());
        if (!d) continue;
        const updated: CharacterFile = {
          ...char,
          mediumTermMemorySummary: d.mediumTermMemorySummary.trim() || char.mediumTermMemorySummary,
          longTermMemorySummary:
            longSlice.length > 0
              ? d.longTermMemorySummary.trim() || char.longTermMemorySummary
              : '',
          memoryDigestCount: char.memories.length,
          updatedAt: now,
        };
        await this.store.saveCharacter(campaignId, updated);
      }
    } catch {
      // Non-fatal: raw memories are already saved safely on disk; fallback ensures digest stays usable
      const fallback = buildFallbackDigest();
      const byId = new Map(fallback.digests.map((d) => [d.id.toLowerCase(), d]));
      const now = new Date().toISOString();
      for (const { char, longSlice } of candidates) {
        const d = byId.get(char.id.toLowerCase());
        if (!d) continue;
        await this.store.saveCharacter(campaignId, {
          ...char,
          mediumTermMemorySummary: d.mediumTermMemorySummary || char.mediumTermMemorySummary,
          longTermMemorySummary: longSlice.length > 0 ? d.longTermMemorySummary || char.longTermMemorySummary : '',
          memoryDigestCount: char.memories.length,
          updatedAt: now,
        });
      }
    }
  }

  // =============================================
  // 5A. Episode Surgical Context Generator (EpXContext — context.md <= 6800 chars for Narrator LLM)
  // =============================================
  async generateEpisodeContextSummary(
    campaignId: string,
    seasonId: string,
    arcId: string,
    episodeId: string
  ): Promise<string> {
    if (!inside(this.store.campaignDir(campaignId))) {
      return this.store.transact(campaignId, () =>
        this.generateEpisodeContextSummary(campaignId, seasonId, arcId, episodeId)
      );
    }
    const [settings, episode, fullSummary] = await Promise.all([
      this.store.getSettings(),
      this.store.getEpisode(campaignId, seasonId, arcId, episodeId),
      this.store.getEpisodeSummary(campaignId, seasonId, arcId, episodeId),
    ]);
    const trimmed = fullSummary.trim();
    if (!trimmed) {
      throw new Error('Nenhum summary.md encontrado para gerar o EpContext deste episódio.');
    }

    const EpContextSchema = z.object({ contextMarkdown: z.string().min(1) });
    const buildFallback = () => ({
      contextMarkdown: trimmed.length <= 6500 ? trimmed : `${trimmed.slice(0, 6450).trim()}…`,
    });

    const systemPrompt = [
      `Você é o SCM gerando o **Ep${episode.number}Context** — um resumo cirúrgico e enxuto de um episódio já concluído para ser injetado diretamente no contexto da LLM Narrator nos episódios seguintes.`,
      `Regras obrigatórias:`,
      `- Comprimento alvo: entre **3.000 e 5.800 caracteres** (MÁXIMO ABSOLUTO: 6.500 caracteres) — deve caber 100% inteiro no Context Pack sem sofrer cortes!`,
      `- Comece com o título e data canônica do episódio (ex.: "## DD/MM/AAAA · Dia X — Título").`,
      `- PRESERVE 100% do que importa para continuidade narrativa: decisões-chave, descobertas, nomes próprios, pistas, locais visitados, itens importantes, ferimentos/limites, promessas/compromissos, viradas de relação e ganchos em aberto.`,
      `- CORTE micro-detalhes irrelevantes (roupas triviais, segundos de câmera, gestos banais) e ELIMINE completamente frases repetitivas de preenchimento como "ficou sem confirmação", "permanece sem confirmação" ou "segue incerto" ao fim dos parágrafos.`,
      `- Tom factual, objetivo e não-gráfico (sem reproduzir descrições explícitas; registre fatos íntimos ou violentos de forma discreta e clara).`,
      `- PROIBIDO usar palavras de tempo relativo ("ontem", "hoje", "amanhã", "na véspera") e PROIBIDO inventar fatos fora do summary original.`,
      `Responda APENAS JSON válido em pt-BR: { "contextMarkdown": string }`,
    ].join('\n');

    const userPrompt = [
      `Episódio ${episode.number}: ${episode.title} (${episode.timeframe.startTime} → ${episode.timeframe.endLimit})`,
      `Summary completo em disco (condense mantendo apenas o essencial dentro de 3.000–5.800 chars):`,
      trimmed,
    ].join('\n\n');

    let contextMd = '';
    try {
      const res = await completeStructuredJson(
        settings.agents.scm,
        [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        EpContextSchema,
        buildFallback
      );
      contextMd = res.contextMarkdown.trim();
      if (contextMd.length > 6800 && settings.agents.scm.provider !== 'mock') {
        const tighten = await completeStructuredJson(
          settings.agents.scm,
          [
            {
              role: 'system',
              content:
                'Compacte o EpContext abaixo para FICAR ABAIXO DE 5.800 CARACTERES mantendo todos os nomes próprios, pistas, decisões, consequências e viradas de relação. Responda APENAS JSON: { "contextMarkdown": string }',
            },
            { role: 'user', content: contextMd },
          ],
          EpContextSchema,
          () => ({ contextMarkdown: `${contextMd.slice(0, 6500).trim()}…` })
        );
        contextMd = tighten.contextMarkdown.trim();
      }
    } catch {
      contextMd = buildFallback().contextMarkdown;
    }

    await this.store.saveEpisodeContext(campaignId, seasonId, arcId, episodeId, contextMd);
    return contextMd;
  }

  // =============================================
  // 5B. Hierarchical Chronicle Generators (Arc Summary -> Compact Arc Bullets -> Season Summary)
  // =============================================
  async generateArcSummary(
    campaignId: string,
    seasonId: string,
    arcId: string
  ): Promise<string> {
    if (!inside(this.store.campaignDir(campaignId))) {
      return this.store.transact(campaignId, () => this.generateArcSummary(campaignId, seasonId, arcId));
    }
    const [settings, season, arc, meta, player] = await Promise.all([
      this.store.getSettings(),
      this.store.getSeason(campaignId, seasonId),
      this.store.getArc(campaignId, seasonId, arcId),
      this.store.getCampaignMeta(campaignId),
      this.store.getPlayer(campaignId),
    ]);

    const episodeBlocks: string[] = [];
    for (const epId of arc.episodeOrder) {
      const ep = await this.store.getEpisode(campaignId, seasonId, arcId, epId);
      const sum = (await this.store.getEpisodeSummary(campaignId, seasonId, arcId, epId)).trim();
      if (!sum) continue;
      episodeBlocks.push(
        `=== Episódio ${ep.number}: ${ep.title} (${ep.timeframe.startTime} → ${ep.timeframe.endLimit}) ===\n${sum}`
      );
    }
    if (episodeBlocks.length === 0) return '';

    const ArcSummarySchema = z.object({ summaryMarkdown: z.string().min(1) });
    const buildFallback = () => {
      const combined = episodeBlocks
        .map((b) => b.slice(0, Math.max(600, Math.floor(9000 / Math.max(1, episodeBlocks.length)))))
        .join('\n\n');
      return {
        summaryMarkdown: `## Resumo do Arco ${arc.number} — ${arc.title}\n\n${combined}`.slice(0, 9800),
      };
    };

    const perEpBudget = Math.max(450, Math.floor(8200 / Math.max(1, episodeBlocks.length)));
    const sysPrompt = [
      `Você é o SCM (Summary & Character Master) consolidando o RESUMO COMPLETO DE UM ARCO CONCLUÍDO para a memória canônica do Narrator.`,
      `Regras obrigatórias:`,
      `- Escreva em português do Brasil (pt-BR), de forma clara, factual, cronológica e densa (sem floreios vazios nem spoilers de arcos futuros!).`,
      `- LIMITE RIGOROSO DE TAMANHO: entre 6.500 e 8.800 caracteres no total (teto máximo absoluto: 9.500 caracteres; média de ~${perEpBudget} caracteres por episódio). Seja conciso nos primeiros episódios para GARANTIR que os últimos episódios e o desfecho do arco entrem inteiros e completos.`,
      `- DATAS ABSOLUTAS OBRIGATÓRIAS: organize o resumo por blocos/tópicos datados no formato **[Dia X · DD/MM/AAAA]** (ou intervalo de datas). PROIBIDO usar "ontem", "hoje", "amanhã" ou "na véspera".`,
      `- Preservação canônica: registre todas as viradas importantes, combates/ferimentos reais, evoluções de poder, mudanças de relação/alianças/rupturas, promessas feitas, pistas descobertas e pendências que ficaram abertas ao final do arco.`,
      `- FOG-OF-WAR: narre APENAS o que os personagens/protagonista viveram, descobriram ou testemunharam — NUNCA revele identidades de vilões ocultos ou segredos que ainda não foram descobertos na trama.`,
      `Responda APENAS JSON válido: { "summaryMarkdown": string }`,
    ].join('\n');

    const userPrompt = [
      `Campanha: ${meta.name} | Protagonista: ${player.name}`,
      `Season ${season.number}: ${season.title}`,
      `Arco ${arc.number}: ${arc.title}`,
      `Objetivo do Arco: ${arc.objective}`,
      `Resumos individuais dos ${episodeBlocks.length} episódio(s) deste Arco:`,
      episodeBlocks.join('\n\n---\n\n'),
    ].join('\n\n');

    let summary = '';
    try {
      const res = await completeStructuredJson(
        settings.agents.scm,
        [
          { role: 'system', content: sysPrompt },
          { role: 'user', content: userPrompt },
        ],
        ArcSummarySchema,
        buildFallback
      );
      summary = res.summaryMarkdown.trim();
      if (summary.length > 10000 && settings.agents.scm.provider !== 'mock') {
        const tightenRes = await completeStructuredJson(
          settings.agents.scm,
          [
            {
              role: 'system',
              content: `Você é o SCM enxugando um resumo de Arco que passou de 10.000 caracteres. Reescreva preservando TODOS os dias/episódios (do início ao desfecho final!) e todas as datas absolutas [Dia X · DD/MM/AAAA], ficando estritamente entre 7.500 e 9.300 caracteres. Responda APENAS JSON válido: { "summaryMarkdown": string }`,
            },
            { role: 'user', content: summary },
          ],
          ArcSummarySchema,
          () => ({ summaryMarkdown: summary.slice(0, 9800) })
        );
        summary = tightenRes.summaryMarkdown.trim();
      }
      if (summary.length > 10000) {
        const cut = summary.slice(0, 9950);
        const lastBreak = Math.max(cut.lastIndexOf('\n'), cut.lastIndexOf('. '));
        summary = (lastBreak > 7000 ? cut.slice(0, lastBreak + 1) : cut).trim();
      }
    } catch {
      summary = buildFallback().summaryMarkdown;
    }

    await this.store.saveArcSummary(campaignId, seasonId, arcId, summary);
    return summary;
  }

  async compactArcSummaryToBullets(
    campaignId: string,
    seasonId: string,
    arcId: string
  ): Promise<string> {
    if (!inside(this.store.campaignDir(campaignId))) {
      return this.store.transact(campaignId, () => this.compactArcSummaryToBullets(campaignId, seasonId, arcId));
    }
    const [settings, season, arc, meta, player] = await Promise.all([
      this.store.getSettings(),
      this.store.getSeason(campaignId, seasonId),
      this.store.getArc(campaignId, seasonId, arcId),
      this.store.getCampaignMeta(campaignId),
      this.store.getPlayer(campaignId),
    ]);

    let fullSummary = (await this.store.getArcSummary(campaignId, seasonId, arcId)).trim();
    if (!fullSummary) {
      fullSummary = await this.generateArcSummary(campaignId, seasonId, arcId);
    }
    if (!fullSummary) return '';

    const CompactSchema = z.object({ summaryMarkdown: z.string().min(1) });
    const buildFallback = () => {
      const lines = fullSummary
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0 && !l.startsWith('#'))
        .slice(0, 14)
        .map((l) => (l.startsWith('-') || l.startsWith('•') ? l : `- ${l}`));
      return {
        summaryMarkdown: `### Arco ${arc.number} — ${arc.title} (Marcos Principais)\n${lines.join('\n')}`.slice(0, 3200),
      };
    };

    const sysPrompt = [
      `Você é o SCM compactando o resumo de um Arco MAIS ANTIGO (já superado por um arco mais recente na mesma Season) em BULLET POINTS COM DATAS.`,
      `Regras obrigatórias:`,
      `- Formato estrito: lista enxuta de bullet points objetivos em pt-BR, cada tópico começando com a data absoluta no formato \`- [Dia X · DD/MM/AAAA]\` (ou \`- [Dias X–Y · DD/MM–DD/MM/AAAA]\`).`,
      `- LIMITE DE TAMANHO: entre 1.500 e 3.000 caracteres (NUNCA ultrapasse 3.200 caracteres!).`,
      `- Mantenha apenas os marcos estruturais permanentes: grandes eventos, viradas de relação, aliados/inimigos definidos, descobertas-chave e consequências ainda vivas. Corte micro-detalhes de rotina.`,
      `- PROIBIDO usar "ontem/hoje/amanhã" e PROIBIDO vazar segredos ainda não descobertos.`,
      `Responda APENAS JSON válido: { "summaryMarkdown": string }`,
    ].join('\n');

    const userPrompt = [
      `Campanha: ${meta.name} | Protagonista: ${player.name} | Season ${season.number}`,
      `Arco ${arc.number}: ${arc.title}`,
      `Resumo completo do Arco para compactar em bullet points com datas:`,
      fullSummary,
    ].join('\n\n');

    let compact = '';
    try {
      const res = await completeStructuredJson(
        settings.agents.scm,
        [
          { role: 'system', content: sysPrompt },
          { role: 'user', content: userPrompt },
        ],
        CompactSchema,
        buildFallback
      );
      compact = res.summaryMarkdown.trim();
      if (compact.length > 3300 && settings.agents.scm.provider !== 'mock') {
        const tightenRes = await completeStructuredJson(
          settings.agents.scm,
          [
            {
              role: 'system',
              content: `Você é o SCM enxugando bullet points de Arco para caber em 2.000–3.000 caracteres, mantendo TODOS os dias/datas e o desfecho. Responda APENAS JSON válido: { "summaryMarkdown": string }`,
            },
            { role: 'user', content: compact },
          ],
          CompactSchema,
          () => ({ summaryMarkdown: compact.slice(0, 3200) })
        );
        compact = tightenRes.summaryMarkdown.trim();
      }
      if (compact.length > 3300) {
        const cut = compact.slice(0, 3280);
        const lastBreak = Math.max(cut.lastIndexOf('\n'), cut.lastIndexOf('. '));
        compact = (lastBreak > 2000 ? cut.slice(0, lastBreak + 1) : cut).trim();
      }
    } catch {
      compact = buildFallback().summaryMarkdown;
    }

    await this.store.saveArcCompactSummary(campaignId, seasonId, arcId, compact);
    return compact;
  }

  async generateSeasonSummary(
    campaignId: string,
    seasonId: string
  ): Promise<string> {
    if (!inside(this.store.campaignDir(campaignId))) {
      return this.store.transact(campaignId, () => this.generateSeasonSummary(campaignId, seasonId));
    }
    const [settings, season, meta, player] = await Promise.all([
      this.store.getSettings(),
      this.store.getSeason(campaignId, seasonId),
      this.store.getCampaignMeta(campaignId),
      this.store.getPlayer(campaignId),
    ]);

    const arcBlocks: string[] = [];
    for (const arcId of season.arcOrder) {
      const arc = await this.store.getArc(campaignId, seasonId, arcId);
      const full = (await this.store.getArcSummary(campaignId, seasonId, arcId)).trim();
      const compact = (await this.store.getArcCompactSummary(campaignId, seasonId, arcId)).trim();
      const body = full || compact;
      if (body) {
        arcBlocks.push(`=== Arco ${arc.number}: ${arc.title} ===\n${body}`);
      } else {
        const epParts: string[] = [];
        for (const epId of arc.episodeOrder) {
          const ep = await this.store.getEpisode(campaignId, seasonId, arcId, epId);
          const s = (await this.store.getEpisodeSummary(campaignId, seasonId, arcId, epId)).trim();
          if (s) epParts.push(`Ep ${ep.number} (${ep.title}): ${s.slice(0, 1500)}`);
        }
        if (epParts.length > 0) {
          arcBlocks.push(`=== Arco ${arc.number}: ${arc.title} ===\n${epParts.join('\n')}`);
        }
      }
    }
    if (arcBlocks.length === 0) return '';

    const SeasonSummarySchema = z.object({ summaryMarkdown: z.string().min(1) });
    const buildFallback = () => ({
      summaryMarkdown: `## Resumo da Season ${season.number} — ${season.title}\n\n${arcBlocks
        .map((b) => b.slice(0, Math.max(800, Math.floor(5500 / Math.max(1, arcBlocks.length)))))
        .join('\n\n')}`.slice(0, 6000),
    });

    const sysPrompt = [
      `Você é o SCM gerando o RESUMO CONSOLIDADO FINAL DE UMA TEMPORADA (SEASON) CONCLUÍDA.`,
      `Este será o ÚNICO resumo desta Temporada enviado ao Narrator nas Temporadas seguintes (substituindo todos os resumos individuais de arcos e episódios).`,
      `Regras obrigatórias:`,
      `- Escreva em português do Brasil (pt-BR), cronológico, factual e marcante, com datas absolutas ([Dias X–Y · DD/MM–DD/MM/AAAA]).`,
      `- LIMITE DE TAMANHO: entre 3.500 e 6.000 caracteres (NUNCA ultrapasse 6.200 caracteres!).`,
      `- Registre: jornada e evolução do protagonista, desfecho de cada arco principal, destinos de vilões/aliados (mortes, capturas, alianças, rupturas), grandes mudanças no status quo do mundo e ganchos deixados para a próxima Season.`,
      `- PROIBIDO usar "ontem/hoje/amanhã" e PROIBIDO vazar segredos ainda não revelados aos personagens.`,
      `Responda APENAS JSON válido: { "summaryMarkdown": string }`,
    ].join('\n');

    const userPrompt = [
      `Campanha: ${meta.name} | Protagonista: ${player.name}`,
      `Season ${season.number}: ${season.title}`,
      `End Goal da Season: ${season.endGoal}`,
      `Resumos dos Arcos desta Season:`,
      arcBlocks.join('\n\n---\n\n'),
    ].join('\n\n');

    let summary = '';
    try {
      const res = await completeStructuredJson(
        settings.agents.scm,
        [
          { role: 'system', content: sysPrompt },
          { role: 'user', content: userPrompt },
        ],
        SeasonSummarySchema,
        buildFallback
      );
      summary = res.summaryMarkdown.trim();
      if (summary.length > 6200 && settings.agents.scm.provider !== 'mock') {
        const tightenRes = await completeStructuredJson(
          settings.agents.scm,
          [
            {
              role: 'system',
              content: `Você é o SCM enxugando um resumo consolidado de Season para caber estritamente entre 4.000 e 5.800 caracteres, preservando TODOS os arcos e o desfecho da temporada com datas absolutas. Responda APENAS JSON válido: { "summaryMarkdown": string }`,
            },
            { role: 'user', content: summary },
          ],
          SeasonSummarySchema,
          () => ({ summaryMarkdown: summary.slice(0, 6100) })
        );
        summary = tightenRes.summaryMarkdown.trim();
      }
      if (summary.length > 6200) {
        const cut = summary.slice(0, 6180);
        const lastBreak = Math.max(cut.lastIndexOf('\n'), cut.lastIndexOf('. '));
        summary = (lastBreak > 4000 ? cut.slice(0, lastBreak + 1) : cut).trim();
      }
    } catch {
      summary = buildFallback().summaryMarkdown;
    }

    await this.store.saveSeasonSummary(campaignId, seasonId, summary);
    return summary;
  }

  // =============================================
  // 6. Keeper Agent: Timeline & World State Continuity
  // =============================================
  async runKeeper(campaignId: string, scmSummary: string): Promise<KeeperUpdateOutput> {
    if (!inside(this.store.campaignDir(campaignId))) {
      return this.store.transact(campaignId, () => this.runKeeper(campaignId, scmSummary));
    }
    const [settings, snapshot] = await Promise.all([
      this.store.getSettings(),
      this.store.getCampaignSnapshot(campaignId),
    ]);
    const { activeSeasonId, activeArcId, activeEpisodeId } = snapshot.meta;
    if (!activeSeasonId || !activeArcId || !activeEpisodeId) {
      throw new Error('Nenhum episódio ativo para o Keeper processar.');
    }

    const episode = await this.store.getEpisode(campaignId, activeSeasonId, activeArcId, activeEpisodeId);
    const pendingScheduled = (snapshot.timeline.scheduledEvents ?? []).filter((e) => e.status === 'pending');

    const userPrompt = [
      `Timeline Atual: Dia ${snapshot.timeline.currentDay} — ${snapshot.timeline.currentTimeOfDay} (${snapshot.timeline.currentInWorldDate}) | Data Base: ${snapshot.timeline.startDateISO} | Data Atual ISO: ${snapshot.timeline.currentDateISO}`,
      `Timeframe do Episódio Encerrado: ${episode.timeframe.startTime} até ${episode.timeframe.endLimit}`,
      pendingScheduled.length > 0
        ? `Eventos Agendados Pendentes no Calendário:\n${pendingScheduled
            .map((e) => {
              const r = resolveScheduledEventTiming(snapshot.timeline, e);
              return `- id="${e.id}" | ${e.title} | Data: ${r.targetDateISO} (Dia ${r.targetDay})${e.targetTime ? ` às ${e.targetTime}` : ''} | Prioridade: ${e.priority} | ${e.description}`;
            })
            .join('\n')}`
        : `Eventos Agendados Pendentes no Calendário: Nenhum ainda.`,
      `World State Atual: ${JSON.stringify(snapshot.worldState, null, 2)}`,
      `Resumo do Episódio (gerado pelo SCM):`,
      scmSummary,
    ].join('\n\n');

    const output = await completeStructuredJson<KeeperUpdateOutput>(
      settings.agents.keeper,
      [
        { role: 'system', content: buildKeeperSystemPrompt(settings.agents.keeper.systemPromptExtra) },
        { role: 'user', content: userPrompt },
      ],
      KeeperUpdateOutputSchema,
      () => buildMockKeeperOutput(snapshot, episode, scmSummary)
    );

    await this.store.applyKeeperUpdates(campaignId, activeSeasonId, activeArcId, activeEpisodeId, output);
    return output;
  }

  // =============================================
  // 8. XP Evaluation across Completed Episodes / Arcs (Tag-based: yze_questions vs dnd_xp)
  // =============================================
  async evaluateCampaignXp(
    campaignId: string,
    opts?: {
      scope?: 'pending_completed' | 'arc' | 'episode';
      seasonId?: string;
      arcId?: string;
      episodeId?: string;
      useAi?: boolean;
    }
  ): Promise<{
    mode: ProgressionMode;
    awardedTotal: number;
    entries: XpAwardEntry[];
    player: PlayerSheet;
    snapshot: CampaignSnapshot;
  }> {
    if (!inside(this.store.campaignDir(campaignId))) {
      return this.store.transact(campaignId, () => this.evaluateCampaignXp(campaignId, opts));
    }

    const [settings, snapshot] = await Promise.all([
      this.store.getSettings(),
      this.store.getCampaignSnapshot(campaignId),
    ]);
    const mode = resolveProgressionMode(snapshot.ruleSystem);
    const player = structuredClone(snapshot.player);
    const existingHistory = player.xpHistory ?? [];
    const awardedEpisodeKeys = new Set(
      existingHistory
        .filter((e) => e.episodeId && e.mode !== 'spend')
        .map((e) => `${e.seasonId ?? ''}::${e.arcId ?? ''}::${e.episodeId}`)
    );

    const scope = opts?.scope ?? 'pending_completed';
    if (scope === 'episode' && (!opts?.seasonId || !opts?.arcId || !opts?.episodeId)) {
      throw new Error('Para avaliar XP no escopo "episode", informe seasonId, arcId e episodeId completos.');
    }
    const targets: Array<{ seasonId: string; arcId: string; episode: Episode; completedMilestones: number }> = [];

    for (const sEntry of snapshot.seasons) {
      if (opts?.seasonId && sEntry.season.id !== opts.seasonId) continue;
      for (const aEntry of sEntry.arcs) {
        if (opts?.arcId && aEntry.arc.id !== opts.arcId) continue;
        const completedMilestones = aEntry.arc.milestones.filter((m) => m.completed).length;
        for (const ep of aEntry.episodes) {
          if (opts?.episodeId && ep.id !== opts.episodeId) continue;
          if (ep.status !== 'completed') {
            if (scope === 'episode') {
              throw new Error('Só é possível avaliar XP de um episódio depois que ele estiver concluído.');
            }
            continue;
          }
          const key = `${sEntry.season.id}::${aEntry.arc.id}::${ep.id}`;
          if (awardedEpisodeKeys.has(key)) continue;
          targets.push({ seasonId: sEntry.season.id, arcId: aEntry.arc.id, episode: ep, completedMilestones });
        }
      }
    }

    const newEntries: XpAwardEntry[] = [];
    let awardedTotal = 0;

    for (const target of targets) {
      const summary = await this.store.getEpisodeSummary(
        campaignId,
        target.seasonId,
        target.arcId,
        target.episode.id
      );
      if (!summary.trim() && scope !== 'episode') continue;

      const input = {
        seasonId: target.seasonId,
        arcId: target.arcId,
        episodeId: target.episode.id,
        episodeTitle: `Ep. ${target.episode.number} — ${target.episode.title}`,
        centralTheme: target.episode.centralTheme,
        summaryMarkdown: summary || target.episode.briefing || target.episode.title,
        completedMilestonesInArc: target.completedMilestones,
        playerName: player.name,
        playerLevel: player.system === 'lite_dnd' ? player.level : 1,
        mode,
      };

      const entry =
        opts?.useAi === false
          ? evaluateEpisodeXpDeterministic(input)
          : await evaluateEpisodeXpWithAgent(settings.agents.scm, input);

      newEntries.push(entry);
      awardedTotal += entry.amount;
    }

    if (newEntries.length > 0) {
      player.xp = (player.xp ?? 0) + awardedTotal;
      player.totalXpEarned = (player.totalXpEarned ?? 0) + awardedTotal;
      player.xpHistory = [...existingHistory, ...newEntries];
      await this.store.savePlayer(campaignId, player);
    }

    return {
      mode,
      awardedTotal,
      entries: newEntries,
      player,
      snapshot: await this.store.getCampaignSnapshot(campaignId),
    };
  }

  // =============================================
  // 7. Full End-of-Episode Pipeline: SCM -> Keeper -> GMD
  // =============================================
  async endEpisodeAndRunPipeline(
    campaignId: string,
    playerDirectionNote = ''
  ): Promise<{
    steps: PipelineStepResult[];
    snapshot: CampaignSnapshot;
    nextEpisodeId: string;
    nextArcId: string;
  }> {
    if (!inside(this.store.campaignDir(campaignId))) {
      return this.store.transact(campaignId, () => this.endEpisodeAndRunPipeline(campaignId, playerDirectionNote));
    }
    const steps: PipelineStepResult[] = [];
    const initialSnapshot = await this.store.getCampaignSnapshot(campaignId);
    const { activeSeasonId, activeArcId, activeEpisodeId } = initialSnapshot.meta;
    if (!activeSeasonId || !activeArcId || !activeEpisodeId) {
      throw new Error('Nenhum episódio ativo para encerrar.');
    }

    const current = await this.store.getEpisode(campaignId, activeSeasonId, activeArcId, activeEpisodeId);
    if (current.status !== 'active') throw new Error('O episódio já não está ativo.');
    if (current.stagedRoll) throw new Error('Confirme ou descarte a rolagem antes de encerrar.');
    // 1. SCM
    const scmRes = await this.runScm(campaignId);
    // 1B. Generate surgical EpXContext (context.md <= 6500 chars) from full summary.md for Narrator LLM
    let epContextNote = '';
    try {
      const epCtx = await this.generateEpisodeContextSummary(
        campaignId,
        activeSeasonId,
        activeArcId,
        activeEpisodeId
      );
      epContextNote = ` | Ep${current.number}Context salvo (${epCtx.length} chars)`;
    } catch {
      // Never block episode closure if context condensation fails; summary.md fallback still works
    }
    steps.push({
      agent: 'scm',
      status: 'ok',
      summary: `Resumo salvo em summary.md${epContextNote} | Atualizados: ${scmRes.stats.updatedCharacters} NPCs, ${scmRes.stats.updatedLocations} locais, ${scmRes.stats.updatedRelations} relações.`,
      details: scmRes.output,
    });

    // 2. Keeper
    const keeperRes = await this.runKeeper(campaignId, scmRes.output.summaryMarkdown);
    steps.push({
      agent: 'keeper',
      status: 'ok',
      summary: `Timeline avançada para ${keeperRes.newInWorldDate} | ${keeperRes.timelineEvents.length} evento(s) registrados | ${keeperRes.continuityAlerts.length} alerta(s).`,
      details: keeperRes,
    });

    // Mark current episode completed (and clear temporary 3rd-level emergency notes + bump clockRevision to fence off any delayed Timekeeper batch)
    const finishedEpisode = await this.store.getEpisode(campaignId, activeSeasonId, activeArcId, activeEpisodeId);
    finishedEpisode.status = 'completed';
    finishedEpisode.pendingRollRequest = null;
    finishedEpisode.emergencyNotes = '';
    await this.store.saveEpisode(campaignId, finishedEpisode);
    const tlAfterClose = await this.store.getTimeline(campaignId);
    await this.store.saveTimeline(campaignId, {
      ...tlAfterClose,
      clockProvisional: false,
      clockRevision: (tlAfterClose.clockRevision ?? 0) + 1,
    });

    // 2B. Automatic Episode XP Award (tag-based progressionMode: yze_questions vs dnd_xp)
    try {
      const xpRes = await this.evaluateCampaignXp(campaignId, {
        scope: 'episode',
        seasonId: activeSeasonId,
        arcId: activeArcId,
        episodeId: activeEpisodeId,
      });
      if (xpRes.awardedTotal > 0 && steps[0]) {
        steps[0].summary += ` | XP: +${xpRes.awardedTotal} XP (saldo ${xpRes.player.xp} XP)`;
      }
    } catch {
      // Never block episode completion if XP evaluation encounters an issue
    }

    // 2C. Automatic World State Regenerator on Major Events (dead/missing NPC or triggered threat clock)
    // Runs BEFORE the GMD plans the next episode with 0 days elapsed so factions/worldTurns immediately react!
    let majorEventWorldTurnRan = false;
    const cpKey = [activeSeasonId, activeArcId, activeEpisodeId].join('--');
    const savedCheckpoint = await this.store.readRecord<{
      offset: number;
      digest: string;
      output: ScmUpdateOutput;
      relationTotals?: Record<string, EpisodeRelationDeltaTotals>;
      majorWorldTurnReasons?: string[];
    }>(campaignId, 'checkpoints', cpKey);
    const afterKeeperSnapshot = await this.store.getCampaignSnapshot(campaignId);
    const majorTriggers = detectMajorWorldTurnTriggers(
      initialSnapshot,
      afterKeeperSnapshot,
      savedCheckpoint?.majorWorldTurnReasons ?? []
    );
    if (majorTriggers.shouldTrigger) {
      try {
        const regen = await this.runWorldStateRegenerator(campaignId, {
          trigger: 'major_event',
          recentOutcomeSummary: scmRes.output.summaryMarkdown,
          timePassedHint:
            'Continuação imediata (0 dias de salto — reações paralelas no mundo aos eventos críticos do episódio; NÃO avance o calendário)',
          maxTimePassedDays: 0,
          preserveContinuityBrief: true,
          playerNote: `Gatilhos críticos disparados neste episódio: ${majorTriggers.reasons.join(' ; ')}`,
        });
        majorEventWorldTurnRan = true;
        if (savedCheckpoint?.majorWorldTurnReasons?.length) {
          const { majorWorldTurnReasons: _cleared, ...restCp } = savedCheckpoint;
          await this.store.writeRecord(campaignId, 'checkpoints', cpKey, restCp);
        }
        steps.push({
          agent: 'keeper',
          status: 'ok',
          summary: `World State Regenerator (Evento Crítico — ${majorTriggers.reasons.join(', ')}): "${regen.report.headline}" (${regen.report.events.length} eventos no mundo).`,
          details: regen.report,
        });
      } catch (err) {
        steps.push({
          agent: 'keeper',
          status: 'error',
          summary: `World State Regenerator (Evento Crítico) falhou sem bloquear encerramento: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }

    // 3. GMD: Rewrite if needed & create Next Episode
    const [settings, updatedSnapshot] = await Promise.all([
      this.store.getSettings(),
      this.store.getCampaignSnapshot(campaignId),
    ]);

    const seasonEntry = updatedSnapshot.seasons.find((s) => s.season.id === activeSeasonId)!;
    const arcIndex = seasonEntry.arcs.findIndex((a) => a.arc.id === activeArcId);
    const currentArcEntry = seasonEntry.arcs[arcIndex];
    const totalMilestonesBefore = currentArcEntry.arc.milestones.length;
    const completedMilestonesBefore = currentArcEntry.arc.milestones.filter((m) => m.completed).length;
    const minRequiredMilestones = totalMilestonesBefore > 0 ? Math.ceil(totalMilestonesBefore / 2) : 0;

    const gmdPendingScheduled = (updatedSnapshot.timeline.scheduledEvents ?? []).filter((e) => e.status === 'pending');
    const dueOrImmediateScheduled = gmdPendingScheduled.filter((e) => {
      const days = getScheduledEventDaysUntil(updatedSnapshot.timeline, resolveScheduledEventTiming(updatedSnapshot.timeline, e));
      return days !== null && days <= 1;
    });
    const futureScheduled = gmdPendingScheduled.filter((e) => {
      const days = getScheduledEventDaysUntil(updatedSnapshot.timeline, resolveScheduledEventTiming(updatedSnapshot.timeline, e));
      return days === null || days > 1;
    });

    const formatGmdSched = (e: (typeof gmdPendingScheduled)[number]) => {
      const r = resolveScheduledEventTiming(updatedSnapshot.timeline, e);
      const days = getScheduledEventDaysUntil(updatedSnapshot.timeline, r);
      const rel =
        days === null
          ? ''
          : days < 0
            ? ` [ATRASADO ${Math.abs(days)}d — EXECUTAR AGORA]`
            : days === 0
              ? ' [É HOJE — OBRIGATÓRIO NESTE EPISÓDIO]'
              : days === 1
                ? ' [É AMANHÃ — SE O EPISÓDIO FOR AMANHÃ, OBRIGATÓRIO]'
                : ` [faltam ${days} dias]`;
      return `- [${e.priority.toUpperCase()} | ${e.visibility}] ${e.title} · ${formatBrDate(r.targetDateISO)} (Dia ${r.targetDay})${e.targetTime ? ` às ${e.targetTime}` : ''}${e.locationName ? ` · Local: ${e.locationName}` : ''}${rel} — ${e.description}`;
    };

    const scheduledCalendarBlock =
      gmdPendingScheduled.length > 0
        ? [
            dueOrImmediateScheduled.length > 0
              ? `⚠️ EVENTOS AGENDADOS IMEDIATOS / PARA O PRÓXIMO EPISÓDIO (INTEGRE OBRIGATORIAMENTE NO BRIEFING E FOCUS BEATS!):\n${dueOrImmediateScheduled.map(formatGmdSched).join('\n')}`
              : '',
            futureScheduled.length > 0
              ? `📅 EVENTOS FUTUROS NO CALENDÁRIO DA CAMPANHA (prepare terreno sem antecipar a data):\n${futureScheduled.map(formatGmdSched).join('\n')}`
              : '',
          ]
            .filter(Boolean)
            .join('\n\n')
        : '';

    const isLastArcInSeason = arcIndex === seasonEntry.arcs.length - 1;
    const arcGuaranteedBefore = seasonEntry.season.plotSeeds.filter(
      (s) => s.priority === 'must_happen' && (isLastArcInSeason || currentArcEntry.arc.linkedSeedIds.includes(s.id))
    );
    const pendingGuaranteedBefore = arcGuaranteedBefore.filter(
      (s) => s.status !== 'resolved' && s.status !== 'discarded'
    );

    const nextPlannedArc = arcIndex + 1 < seasonEntry.arcs.length ? seasonEntry.arcs[arcIndex + 1].arc : null;
    const gmdCastSummary = updatedSnapshot.characters
      .slice(0, 40)
      .map((c) => {
        const sub = c.subStatus && c.subStatus !== 'available' ? `/${c.subStatus}` : '';
        const note = c.subStatusNote?.trim() ? ` · nota="${c.subStatusNote.trim().slice(0, 80)}"` : '';
        const locPart = c.currentLocationId ? ` · local=${c.currentLocationId}` : '';
        return `${c.id} (${c.name} | status=${c.status}${sub}${locPart}${note})`;
      })
      .join(', ');

    const gmdPrompt = [
      `Season ${seasonEntry.season.number}: ${seasonEntry.season.title}`,
      `End Goal da Season: ${seasonEntry.season.endGoal}`,
      `Condição de conclusão: ${seasonEntry.season.endCondition}. No último arco, advanceToNextArc encerra a temporada somente se a condição foi satisfeita.`,
      seasonEntry.season.directorNotes?.trim()
        ? `Notas Privadas Acumuladas da Season (GMD): ${seasonEntry.season.directorNotes.trim()}`
        : '',
      `Plot Seeds da Season: ${JSON.stringify(seasonEntry.season.plotSeeds)}`,
      `Arco Atual (${currentArcEntry.arc.number}/${seasonEntry.arcs.length}): ${currentArcEntry.arc.title} — Objetivo: ${currentArcEntry.arc.objective}`,
      currentArcEntry.arc.directorNotes?.trim()
        ? `Notas Privadas Acumuladas do Arco Atual (GMD): ${currentArcEntry.arc.directorNotes.trim()}`
        : '',
      nextPlannedArc
        ? `Próximo Arco Planejado (${nextPlannedArc.number}/${seasonEntry.arcs.length}): ${nextPlannedArc.title} — Objetivo: ${nextPlannedArc.objective}`
        : `Este é o ÚLTIMO arco planejado da Season.`,
      arcGuaranteedBefore.length > 0
        ? `🔒 BLOCKER DE EVENTOS GARANTIDOS DO ARCO ATUAL (100% OBRIGATÓRIOS para avançar de arco — pendentes agora: ${pendingGuaranteedBefore.length}/${arcGuaranteedBefore.length}):\n${arcGuaranteedBefore
            .map((s) => `- [${s.status.toUpperCase()}] id="${s.id}" · ${s.title}${s.description ? ` — ${s.description}` : ''}`)
            .join('\n')}\n(Marque em "resolvedSeedIds" os IDs efetivamente cumpridos. O servidor BLOQUEARÁ advanceToNextArc se algum evento garantido acima continuar pendente!)`
        : '',
      `Checklist do Arco: ${completedMilestonesBefore}/${totalMilestonesBefore} concluídos (mínimo para avançar de arco: ${minRequiredMilestones}/${totalMilestonesBefore}, ou 50%). Ao avançar, liste em carryOverMilestoneTitles os pendentes que ainda fazem sentido continuar no próximo arco.`,
      `Milestones do Arco: ${JSON.stringify(currentArcEntry.arc.milestones)}`,
      `Episódio Recém-Concluído: ${finishedEpisode.title}`,
      `Resumo do SCM:\n${scmRes.output.summaryMarkdown}`,
      `Timeline & Continuity Brief do Keeper:\nData Atual: ${updatedSnapshot.timeline.currentInWorldDate}\nBrief: ${updatedSnapshot.worldState.continuityBrief}`,
      scheduledCalendarBlock,
      `Locais disponíveis (use tanto bases canônicas quanto locais agnósticos de campo conforme o episódio): ${updatedSnapshot.locations
        .map((l) => {
          const subNames = (l.subLocations ?? []).map((s) => s.name).slice(0, 12);
          const subPart = subNames.length > 0 ? ` | salas=${subNames.join(', ')}` : '';
          return `${l.id} (${l.name} | ${l.scope}/${l.category} | status=${l.status}${l.controlledBy ? ` | controle=${l.controlledBy}` : ''}${subPart}${!subPart && l.features.length ? ` | features=${l.features.slice(0, 3).join('; ')}` : ''}${l.secrets.length ? ` | segredos_GMD=${l.secrets.join('; ')}` : ''})`;
        })
        .join(' || ')}`,
      `NPCs disponíveis (com status, subStatus e local atual — respeite quem está ferido, em missão, treinando ou morto!): ${gmdCastSummary}`,
      playerDirectionNote ? `Direcionamento extra do jogador: ${playerDirectionNote}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    const gmdNext = await completeStructuredJson<GmdNextEpisodeOutput>(
      settings.agents.gmd,
      [
        { role: 'system', content: buildGmdNextEpisodeSystemPrompt(updatedSnapshot.meta, settings.agents.gmd.systemPromptExtra) },
        { role: 'user', content: gmdPrompt },
      ],
      GmdNextEpisodeOutputSchema,
      () => buildMockGmdNextEpisode(updatedSnapshot, seasonEntry.season, currentArcEntry.arc, finishedEpisode, scmRes.output.summaryMarkdown)
    );

    const now = new Date().toISOString();

    // Update Season notes and resolved Plot Seeds
    const seasonForGate = await this.store.getSeason(campaignId, activeSeasonId);
    let seasonChanged = false;
    if (gmdNext.updatedSeasonNotes) {
      seasonForGate.directorNotes = gmdNext.updatedSeasonNotes;
      seasonChanged = true;
    }
    if ((gmdNext.resolvedSeedIds ?? []).length > 0) {
      const resolvedNorm = gmdNext.resolvedSeedIds
        .map((x) => x.trim().toLowerCase())
        .filter(Boolean);
      for (const seed of seasonForGate.plotSeeds) {
        if (seed.status === 'resolved') continue;
        const idNorm = seed.id.trim().toLowerCase();
        const titleNorm = seed.title.trim().toLowerCase();
        if (resolvedNorm.some((r) => r === idNorm || r === titleNorm)) {
          seed.status = 'resolved';
          seasonChanged = true;
        }
      }
    }
    if (seasonChanged) {
      seasonForGate.updatedAt = now;
      await this.store.saveSeason(campaignId, seasonForGate);
    }

    // Update current Arc milestones / objective
    const currentArc = await this.store.getArc(campaignId, activeSeasonId, activeArcId);
    if (gmdNext.updatedArcObjective) {
      currentArc.objective = gmdNext.updatedArcObjective;
    }
    if (gmdNext.rewriteNeeded) {
      currentArc.directorNotes = [currentArc.directorNotes, `Reescrita: ${gmdNext.rewriteRationale}`].filter(Boolean).join('\n');
    }
    for (const ms of currentArc.milestones) {
      if (gmdNext.completedMilestoneTitles.some(t => t.trim().toLowerCase() === ms.title.trim().toLowerCase())) {
        ms.completed = true;
      }
    }

    const {
      shouldAdvanceArc,
      heldBackByGuaranteed,
      heldBackByThreshold,
      pendingGuaranteedSeeds,
      completedArcMilestones,
      totalArcMilestones,
      minMilestonesToAdvance,
    } = evaluateArcAdvancementGate(
      currentArc,
      seasonForGate.plotSeeds,
      gmdNext.advanceToNextArc,
      isLastArcInSeason
    );
    let carriedOverCount = 0;

    if (shouldAdvanceArc && arcIndex === seasonEntry.arcs.length - 1) {
      await this.store.saveArc(campaignId, { ...currentArc, status: 'completed' });
      // Generate final Arc summary, compact older arcs, and consolidate the entire Season into 1 Season summary
      await this.generateArcSummary(campaignId, activeSeasonId, activeArcId);
      for (let prevIdx = 0; prevIdx < arcIndex; prevIdx++) {
        const prevArc = seasonEntry.arcs[prevIdx].arc;
        if (prevArc.status === 'completed' && !(await this.store.getArcCompactSummary(campaignId, activeSeasonId, prevArc.id)).trim()) {
          await this.compactArcSummaryToBullets(campaignId, activeSeasonId, prevArc.id);
        }
      }
      const seasonSummaryText = await this.generateSeasonSummary(campaignId, activeSeasonId);
      const completed = await this.store.getSeason(campaignId, activeSeasonId);
      await this.store.saveSeason(campaignId, { ...completed, status: 'completed' });
      const planned = updatedSnapshot.seasons.find(s =>
        s.season.number > completed.number && s.season.status === 'planned');
      const meta = await this.store.getCampaignMeta(campaignId);
      await this.store.saveCampaignMeta({ ...meta, activeSeasonId: null, activeArcId: null, activeEpisodeId: null });
      let nextEpisodeId = '';
      let nextArcId = '';
      if (planned) {
        const nextArc = planned.arcs.find(a => a.arc.status !== 'completed' &&
          a.episodes.some(e => e.status !== 'completed'));
        const next = nextArc?.episodes.find(e => e.status !== 'completed');
        if (!nextArc || !next) throw new Error('Temporada sem episódio de abertura.');
        const regen = await this.runWorldStateRegenerator(campaignId, {
          trigger: 'between_seasons', recentOutcomeSummary: seasonSummaryText || scmRes.output.summaryMarkdown,
        });
        steps.push({ agent: 'keeper', status: 'ok', summary: regen.report.headline });
        nextEpisodeId = next.id;
        nextArcId = nextArc.arc.id;
        await activateEpisode(this.store, campaignId, planned.season.id, nextArcId, nextEpisodeId);
      }
      steps.push({ agent: 'gmd', status: 'ok', summary: planned
        ? `Temporada concluída (resumo consolidado gerado). Próxima temporada — ${planned.season.title}.`
        : 'Temporada concluída (resumo consolidado gerado). A campanha está pronta para o próximo planejamento.' });
      return { steps, nextEpisodeId, nextArcId, snapshot: await this.store.getCampaignSnapshot(campaignId) };
    }

    let targetArcId = activeArcId;
    if (shouldAdvanceArc && arcIndex + 1 < seasonEntry.arcs.length) {
      currentArc.status = 'completed';
      await this.store.saveArc(campaignId, currentArc);

      // Hierarchical Chronicle:
      // 1) Generate full dated summary (~10k chars) for the newly finished Arc
      // 2) Compact any earlier completed Arcs in this Season into shorter dated bullet points (~3k chars)
      const finishedArcSummary = await this.generateArcSummary(campaignId, activeSeasonId, activeArcId);
      for (let prevIdx = 0; prevIdx < arcIndex; prevIdx++) {
        const prevArc = seasonEntry.arcs[prevIdx].arc;
        if (prevArc.status === 'completed' && !(await this.store.getArcCompactSummary(campaignId, activeSeasonId, prevArc.id)).trim()) {
          await this.compactArcSummaryToBullets(campaignId, activeSeasonId, prevArc.id);
        }
      }
      if (finishedArcSummary && steps[0]) {
        steps[0].summary += ` | Resumo do Arco ${currentArc.number} consolidado (${finishedArcSummary.length} chars).`;
      }

      const nextArc = await this.store.getArc(campaignId, activeSeasonId, seasonEntry.arcs[arcIndex + 1].arc.id);
      nextArc.status = 'active';

      const pendingCurrent = currentArc.milestones.filter((m) => !m.completed);
      const carryOverRequests = gmdNext.carryOverMilestoneTitles
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean);
      if (pendingCurrent.length > 0 && carryOverRequests.length > 0) {
        const existingNextTitles = new Set(nextArc.milestones.map((m) => m.title.trim().toLowerCase()));
        const carriedOver: Arc['milestones'] = [];
        let carryIdx = 1;
        for (const ms of pendingCurrent) {
          const norm = ms.title.trim().toLowerCase();
          const requested = carryOverRequests.some(
            (req) => req === norm || norm.includes(req) || req.includes(norm)
          );
          if (requested && !existingNextTitles.has(norm)) {
            existingNextTitles.add(norm);
            carriedOver.push({
              id: `ms_${nextArc.number}_carry_${currentArc.number}_${carryIdx++}`,
              title: ms.title,
              completed: false,
            });
          }
        }
        if (carriedOver.length > 0) {
          carriedOverCount = carriedOver.length;
          nextArc.milestones = [...carriedOver, ...nextArc.milestones];
        }
      }

      await this.store.saveArc(campaignId, nextArc);
      targetArcId = nextArc.id;

      // Auto-run World State Regenerator on Arc transition so the living world reacts & spins off-screen,
      // WITHOUT jumping the clock past the next episode's intended start day or a pending scheduled event!
      const intendedNextClock = syncTimelineFromString(
        updatedSnapshot.timeline,
        gmdNext.nextEpisode.timeframe.startTime
      );
      const dayGapToNextEp = Math.max(0, intendedNextClock.currentDay - updatedSnapshot.timeline.currentDay);
      const pendingScheduledDays = (updatedSnapshot.timeline.scheduledEvents ?? [])
        .filter((e) => e.status === 'pending' && e.priority === 'mandatory')
        .map((e) => resolveScheduledEventTiming(updatedSnapshot.timeline, e).targetDay)
        .filter((d) => d >= updatedSnapshot.timeline.currentDay);
      const earliestMandatoryDay = pendingScheduledDays.length > 0 ? Math.min(...pendingScheduledDays) : null;
      const dayGapToMandatory =
        earliestMandatoryDay !== null
          ? Math.max(0, earliestMandatoryDay - updatedSnapshot.timeline.currentDay)
          : Infinity;
      const maxArcSkipDays =
        dayGapToNextEp <= 2 || dayGapToMandatory <= 2
          ? 0
          : Math.min(dayGapToNextEp, dayGapToMandatory);
      const arcTimePassedHint =
        maxArcSkipDays === 0
          ? 'Continuação imediata (0 dias de salto — eventos paralelos no mundo ocorrendo no mesmo dia/noite; NÃO avance dias nem pule compromissos agendados)'
          : `${maxArcSkipDays} dias entre arcos (máximo permitido: ${maxArcSkipDays} dias)`;

      if (!(majorEventWorldTurnRan && maxArcSkipDays === 0)) {
        try {
          const regen = await this.runWorldStateRegenerator(campaignId, {
            trigger: 'between_arcs',
            recentOutcomeSummary: scmRes.output.summaryMarkdown,
            timePassedHint: arcTimePassedHint,
            maxTimePassedDays: maxArcSkipDays,
          });
          steps.push({
            agent: 'keeper',
            status: 'ok',
            summary: `World State Regenerator (Entre Arcos): "${regen.report.headline}" (${regen.report.events.length} eventos no mundo).`,
            details: regen.report,
          });
        } catch (err) {
          throw new Error('Não foi possível atualizar o mundo entre arcos.', { cause: err });
        }
      }
    } else {
      await this.store.saveArc(campaignId, currentArc);
    }

    const targetArc = await this.store.getArc(campaignId, activeSeasonId, targetArcId);
    const existingEpisodes = await this.store.listEpisodes(campaignId, activeSeasonId, targetArcId);
    const nextEpNum = Math.max(0, ...existingEpisodes.map(ep => ep.number)) + 1;
    const nextEpisodeId = `ep_${String(nextEpNum).padStart(2, '0')}`;

    // If the arc advancement gate held back a GMD transition request, align the saved briefing & focus beats
    // with the CURRENT arc's pending objective/milestones so we never keep Arc N active with an Arc N+1 briefing!
    let finalNextBriefing = gmdNext.nextEpisode.briefing;
    let finalNextOpening = gmdNext.nextEpisode.openingScene;
    let finalNextFocusBeats = [...gmdNext.nextEpisode.focusBeats];
    let finalNextDirectorNotes = gmdNext.nextEpisode.directorSecretNotes;
    if (heldBackByGuaranteed || heldBackByThreshold) {
      const pendingMilestonesList = currentArc.milestones
        .filter((m) => !m.completed)
        .map((m) => m.title);
      const pendingGoalSummary = heldBackByGuaranteed
        ? `Evento(s) pendente(s) deste arco antes de avançar: ${pendingGuaranteedSeeds.map((s) => s.title).join('; ')}.`
        : `Marcos ainda em aberto no Arco ${currentArc.number} (${currentArc.title}): ${pendingMilestonesList.slice(0, 3).join('; ') || currentArc.objective}.`;
      finalNextBriefing = `Continuação direta no Arco ${currentArc.number} (${currentArc.title} — ${currentArc.objective}). ${gmdNext.nextEpisode.briefing}`;
      finalNextOpening = `Continuação imediata da cena atual no Arco ${currentArc.number} (${currentArc.title}): ${gmdNext.nextEpisode.openingScene}`;
      finalNextDirectorNotes = [gmdNext.nextEpisode.directorSecretNotes, pendingGoalSummary]
        .filter(Boolean)
        .join(' | ');
      if (pendingMilestonesList.length > 0 && !finalNextFocusBeats.some((b) => b.includes(pendingMilestonesList[0]))) {
        finalNextFocusBeats = [`Avançar no objetivo do Arco ${currentArc.number}: ${pendingMilestonesList[0]}`, ...finalNextFocusBeats].slice(0, 5);
      }
    }

    const nextEpisode: Episode = {
      id: nextEpisodeId,
      seasonId: activeSeasonId,
      arcId: targetArcId,
      number: nextEpNum,
      title: gmdNext.nextEpisode.title,
      centralTheme: gmdNext.nextEpisode.centralTheme,
      briefing: finalNextBriefing,
      directorSecretNotes: finalNextDirectorNotes,
      openingScene: finalNextOpening,
      openingGenerated: false,
      focusBeats: finalNextFocusBeats,
      timeframe: gmdNext.nextEpisode.timeframe,
      featuredCharacterIds:
        gmdNext.nextEpisode.featuredCharacterIds.length > 0
          ? [...new Set(gmdNext.nextEpisode.featuredCharacterIds.map((rawId) => {
              const matched = matchExistingCharacter(updatedSnapshot.characters, rawId, rawId);
              return matched ? matched.id : slugifyId(rawId, 'npc');
            }))]
          : updatedSnapshot.characters.slice(0, 4).map((c) => c.id),
      featuredLocationId:
        gmdNext.nextEpisode.featuredLocationId
          ? slugifyId(gmdNext.nextEpisode.featuredLocationId, 'loc')
          : updatedSnapshot.worldState.activeLocationId,
      sceneMode: 'normal',
      emergencyNotes: '',
      status: 'active',
      pendingRollRequest: null,
      createdAt: now,
      updatedAt: now,
    };

    if (targetArcId !== activeArcId) {
      const nowAt = await this.store.getTimeline(campaignId);
      const intended = syncTimelineFromString(updatedSnapshot.timeline, nextEpisode.timeframe.startTime);
      const nowMin = nowAt.currentDay * 1440 + nowAt.currentHour * 60 + nowAt.currentMinute;
      const intendedMin = intended.currentDay * 1440 + intended.currentHour * 60 + intended.currentMinute;
      if (nowMin > intendedMin) {
        const duration = remainingMinutes(intended, nextEpisode.timeframe.endLimit);
        const end = advanceTimelineClock(nowAt, duration, 'Janela do arco');
        nextEpisode.timeframe.startTime = nowAt.currentInWorldDate;
        nextEpisode.timeframe.endLimit = end.currentInWorldDate;
        nextEpisode.timeframe.hardBoundaryNote = 'Encerrar até ' + end.currentInWorldDate;
      }
    }
    await this.store.saveEpisode(campaignId, nextEpisode);
    targetArc.episodeOrder = [...targetArc.episodeOrder, nextEpisodeId];
    await this.store.saveArc(campaignId, targetArc);

    await this.store.appendTranscript(campaignId, activeSeasonId, targetArcId, nextEpisodeId, {
      id: `msg_${crypto.randomUUID().slice(0, 8)}`,
      role: 'system',
      content: filterPrivate(`🎬 Arco ${targetArc.number} | Ep ${nextEpNum}: ${nextEpisode.title} | Tema: ${nextEpisode.centralTheme}`, seasonEntry.season, nextEpisode),
      timestamp: now,
    });

    const meta = await this.store.getCampaignMeta(campaignId);
    meta.activeArcId = targetArcId;
    meta.activeEpisodeId = nextEpisodeId;
    await this.store.saveCampaignMeta(meta);

    const carryNote =
      carriedOverCount > 0 ? ` (${carriedOverCount} milestone(s) pendente(s) levado(s) para o próximo arco)` : '';
    const holdNote = heldBackByGuaranteed
      ? ` [Avanço de arco BLOQUEADO: evento(s) garantido(s) pendente(s): ${pendingGuaranteedSeeds.map((s) => s.title).join(', ')}]`
      : heldBackByThreshold
        ? ` [Avanço de arco retido: ${completedArcMilestones}/${totalArcMilestones} milestones — mínimo ${minMilestonesToAdvance}/${totalArcMilestones}]`
        : '';

    steps.push({
      agent: 'gmd',
      status: 'ok',
      summary: `${gmdNext.rewriteNeeded ? 'História adaptada/reescrita! ' : ''}Próximo episódio criado: "${nextEpisode.title}" (${nextEpisode.timeframe.startTime} → ${nextEpisode.timeframe.endLimit}).${carryNote}${holdNote}`,
      details: gmdNext,
    });

    return {
      steps,
      snapshot: await this.store.getCampaignSnapshot(campaignId),
      nextEpisodeId,
      nextArcId: targetArcId,
    };
  }
}
