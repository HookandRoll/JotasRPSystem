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
  computeRequiredSuccesses,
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
  type CharacterFile,
  type CharacterTier,
  type CombatTargetTracker,
  type Episode,
  type GmdNetworkProposalOutput,
  type GmdNextEpisodeOutput,
  type GmdSeasonPlanOutput,
  type KeeperTurnClockOutput,
  type KeeperUpdateOutput,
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
  type WorldHistoryEvent,
  type XpAwardEntry,
} from '@rps/shared';
import { FileMemoryStore, slugifyId, type CampaignSnapshot } from '../storage/fileStore.js';
import { completeStructuredJson, streamText, type ChatMessage } from '../llm/llmClient.js';
import {
  buildEpisodeOpeningCommand,
  buildGmdNextEpisodeSystemPrompt,
  buildGmdSeasonSystemPrompt,
  buildKeeperSystemPrompt,
  buildKeeperTurnClockSystemPrompt,
  buildNarratorSystemPrompt,
  buildScmSystemPrompt,
} from './prompts.js';
import { activateEpisode, matchExistingCharacter } from './seasonLifecycle.js';
import { sceneSnapshot, recentSummaries, loadNarrativeChronicle } from '../storage/scene.js';
import { inside } from '../storage/campaignTransaction.js';
import { buildNarratorContextPack, filterPrivate } from './contextBuilder.js';
import { formatRollResultText } from '../rules/diceEngine.js';
import { evaluateEpisodeXpDeterministic, evaluateEpisodeXpWithAgent } from '../rules/xpEngine.js';
import {
  advanceTimelineClock,
  describeDaylightForClock,
  formatBrDate,
  formatDeltaLabel,
  getScheduledEventDaysUntil,
  remainingMinutes,
  resolveProvisionalTurnMinutes,
  resolveScheduledEventTiming,
  syncTimelineForwardToEpisodeStart,
  syncTimelineFromString,
} from '../rules/timeEngine.js';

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
  status?: CombatTargetTracker['status'];
  notes?: string;
}

export interface ParsedCombatUpdate {
  clear?: boolean;
  targets: ParsedCombatTargetDirective[];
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
  let rawTargets: unknown[] = [];

  if (Array.isArray(parsed)) {
    rawTargets = parsed;
  } else {
    const obj = parsed as Record<string, unknown>;
    clear = Boolean(obj.clear ?? obj.end ?? obj.ended ?? obj.combatEnded);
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
    const rawAdd = coerceOptionalInt(rec.addSuccesses ?? rec.delta ?? rec.damage ?? rec.hits ?? rec.successesAdded);
    const addSuccesses = rawAdd !== undefined && rawAdd > 0 ? Math.min(10, rawAdd) : undefined;
    const status = coerceCombatStatus(rec.status);
    const notesRaw = String(rec.notes ?? rec.note ?? rec.tacticalNote ?? rec.statusNote ?? '').trim();
    const notes = notesRaw ? notesRaw.slice(0, 240) : undefined;

    targets.push({ id, name, threatLevel, constitution, addSuccesses, status, notes });
  }

  if (!clear && targets.length === 0) return null;
  return { ...(clear ? { clear: true } : {}), targets };
}

export function applyCombatUpdateToTrackers(
  snapshot: Pick<CampaignSnapshot, 'characters' | 'worldState'>,
  existingTrackers: CombatTargetTracker[],
  update: ParsedCombatUpdate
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
    const requiredSuccesses = computeRequiredSuccesses(threatLevel, constitution);

    // 2. Match existing tracker if already on board
    const existingIdx = next.findIndex((t) => {
      if (canonicalCharId && t.characterId === canonicalCharId) return true;
      if (dir.id && t.id === dir.id) return true;
      const tNorm = norm(t.name);
      return tNorm === dirNorm || tNorm === norm(canonicalName) || (dirNorm.length >= 5 && tNorm.includes(dirNorm));
    });

    if (existingIdx >= 0) {
      const prev = next[existingIdx];
      const added = dir.addSuccesses ?? 0;
      const currentSuccesses = prev.currentSuccesses + added;
      const computedStatus: CombatTargetTracker['status'] =
        dir.status === 'retreated'
          ? 'retreated'
          : dir.status === 'defeated' || currentSuccesses >= prev.requiredSuccesses
            ? 'defeated'
            : dir.status === 'staggered' || currentSuccesses >= Math.ceil(prev.requiredSuccesses / 2)
              ? 'staggered'
              : 'active';
      next[existingIdx] = {
        ...prev,
        currentSuccesses,
        status: computedStatus,
        notes: dir.notes ?? prev.notes,
      };
    } else if (next.length < 12) {
      const currentSuccesses = dir.addSuccesses ?? 0;
      const computedStatus: CombatTargetTracker['status'] =
        dir.status === 'retreated'
          ? 'retreated'
          : dir.status === 'defeated' || currentSuccesses >= requiredSuccesses
            ? 'defeated'
            : dir.status === 'staggered' || currentSuccesses >= Math.ceil(requiredSuccesses / 2)
              ? 'staggered'
              : 'active';
      next.push({
        id: `cmb_${slugifyId(canonicalName, 'alvo').slice(0, 24)}_${crypto.randomUUID().slice(0, 4)}`,
        ...(canonicalCharId ? { characterId: canonicalCharId } : {}),
        name: canonicalName,
        threatLevel,
        constitution,
        currentSuccesses,
        requiredSuccesses,
        status: computedStatus,
        notes: dir.notes ?? '',
      });
    }
  }

  return next;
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
  gmdRequestedAdvance: boolean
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
    (seed) => seed.priority === 'must_happen' && arc.linkedSeedIds.includes(seed.id)
  );
  const pendingGuaranteedSeeds = arcGuaranteedSeeds.filter((seed) => seed.status !== 'resolved');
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
  sceneState: ParsedSceneState | null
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

  // Fallback: detect character mentioned in prose (preferring characters present in scene)
  const lowerProse = prose.toLowerCase();
  for (const c of snapshot.characters) {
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
  // 0C. KEEPER: World State Regenerator (Between Arcs / Between Seasons / Manual)
  // =============================================
  async runWorldStateRegenerator(
    campaignId: string,
    opts: {
      trigger: 'between_arcs' | 'between_seasons' | 'manual';
      recentOutcomeSummary?: string;
      timePassedHint?: string;
      maxTimePassedDays?: number;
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

    const sysPrompt = [
      `Você é o WORLD STATE REGENERATOR (operado pelo Keeper) de um universo vivo de RPG.`,
      `Sua missão é fazer o mundo GIRAR entre Arcos ou Seasons, combinando:`,
      `1. "direct_reaction": facções ou vilões diretamente impactados pelo feito do jogador (ex: derrotar um grande vilão faz uma facção rival ficar com MEDO — stance "fearful" — e evitar confronto direto).`,
      `2. "indirect_ripple": grupos que observam de longe e ajustam planos ou aproveitam o vácuo de poder.`,
      `3. "unaffected_own_life": OBRIGATÓRIO incluir eventos onde o mundo gira DE FORMA INDEPENDENTE ou personagens/núcleos menores veem a notícia e NÃO SE IMPORTAM (continuam vivendo sua própria vida, dramas cotidianos, aluguel atrasado, brigas internas, guerras em outros países/planetas!).`,
      `O universo NÃO gira só ao redor do jogador!`,
      `Responda APENAS JSON válido em pt-BR no schema:`,
      `{`,
      `  "headline": string,`,
      `  "timePassedLabel": string,`,
      `  "timePassedDays": number,`,
      `  "events": [{ "factionId": string, "actorName": string, "impactLevel": "direct_reaction"|"indirect_ripple"|"unaffected_own_life", "scope": "personal"|"local"|"regional"|"global", "title": string, "description": string, "howTheyViewPlayer": string }],`,
      `  "factionUpdates": [{ "factionId": string, "powerDelta": number, "influenceDelta": number, "newStanceTowardPlayer": "allied"|"friendly"|"neutral"|"wary"|"fearful"|"hostile", "newGoal": string, "newActivity": string, "reactionToPlayer": string, "addRecentEvent": string }],`,
      `  "characterMemoryUpdates": [{ "characterId": string, "addMemory": string, "newGoal": string }],`,
      `  "addPublicFacts": string[],`,
      `  "updatedWorldSummary": string,`,
      `  "updatedContinuityBrief": string`,
      `}`,
    ].join('\n');

    const userPrompt = [
      `Campanha: ${snapshot.meta.name} | Universo: ${snapshot.meta.universe}`,
      `Gatilho: ${opts.trigger} | Tempo sugerido: ${opts.timePassedHint || (opts.trigger === 'between_seasons' ? '1 a 3 meses' : '1 a 2 semanas')}`,
      `Protagonista: ${snapshot.player.name}`,
      `Timeline atual: ${snapshot.timeline.currentInWorldDate}`,
      `O que acabou de acontecer no Arco/Season:\n${contextSummary}`,
      `Facções & Núcleos / Atores Solo existentes:\n${
        snapshot.worldState.factions.length > 0
          ? snapshot.worldState.factions
              .map(
                (f) =>
                  `- id="${f.id}" | ${f.name} [${f.kind}] | Líder: ${f.leader || '—'} | Território: ${f.territory || '—'} | Poder ${f.power}/10 | Postura: ${f.stanceTowardPlayer} | Objetivo: ${f.currentGoal} | Membros: ${f.memberIds.join(', ')}`
              )
              .join('\n')
          : '- Nenhuma facção cadastrada ainda (crie eventos coerentes com o universo e o elenco).'
      }`,
      `NPCs catalogados:\n${snapshot.characters.map((c) => `- id="${c.id}" | ${c.name} [${c.tier}] (${c.role})`).join('\n') || '- Nenhum'}`,
      opts.playerNote?.trim() ? `Observação / foco pedido pelo jogador: ${opts.playerNote.trim()}` : '',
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

    const { report } = await this.store.applyWorldRegeneration(
      campaignId,
      opts.trigger,
      contextSummary.slice(0, 300),
      regenOutput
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

  // =============================================
  // 2. Context Pack Preview (Inspectable by User)
  // =============================================
  async getActiveContextPack(campaignId: string) {
    const snapshot = await sceneSnapshot(this.store, campaignId);
    const { activeSeasonId, activeArcId, activeEpisodeId } = snapshot.meta;
    if (!activeSeasonId || !activeArcId || !activeEpisodeId) {
      throw new Error('Nenhum episódio ativo nesta campanha.');
    }
    const [transcript, chronicle, activeEpisodeSummary] = await Promise.all([
      this.store.getTranscript(campaignId, activeSeasonId, activeArcId, activeEpisodeId, 24),
      loadNarrativeChronicle(this.store, campaignId, snapshot),
      this.store.getEpisodeSummary(campaignId, activeSeasonId, activeArcId, activeEpisodeId),
    ]);
    return buildNarratorContextPack(
      snapshot,
      activeSeasonId,
      activeArcId,
      activeEpisodeId,
      transcript,
      chronicle.recentEpisodesInArc,
      activeEpisodeSummary,
      chronicle
    );
  }

  // =============================================
  // 2B. Dedicated Episode Opening Command (Narrator writes opening under Fog-of-War!)
  // =============================================
  async startEpisodeWithNarrator(
    campaignId: string,
    opts: { centralThemeOverride?: string; customDirective?: string; redoInstruction?: string },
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
      await this.store.saveTimeline(campaignId, syncedOpenTimeline);
      refreshedSnapshot.timeline = syncedOpenTimeline;
    }
    refreshedSnapshot.seasons[0].arcs[0].episodes[0] = episode;
    const [transcript, chronicle, activeEpisodeSummary] = await Promise.all([
      this.store.getTranscript(campaignId, activeSeasonId, activeArcId, activeEpisodeId, 24),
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
    const openClockStamp = [
      `<INTERNAL_STATE>`,
      `Relógio oficial: ${refreshedSnapshot.timeline.currentInWorldDate} | Luz natural real: ${openDaylight} | Local: ${refreshedSnapshot.timeline.currentLocationName} | Recorte do episódio: até ${contextPack.episode.timeframe.endLimit} (restam ${formatDeltaLabel(openAvail)} na janela do episódio — isso é só o recorte do episódio, NÃO significa que está anoitecendo).`,
      `Status de Cena Ativo: ${openSceneModeDirective}`,
      `Obedeça rigorosamente este horário, a iluminação natural e o Status de Cena acima.${openRedoBlock}`,
      `REGRA INTERNA: NUNCA imprima, copie ou ecoe <INTERNAL_STATE> na resposta visível.`,
      `</INTERNAL_STATE>`,
    ].join('\n');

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
        content: contextPack.contextText,
      },
      {
        role: 'system',
        content: openClockStamp,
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
    const speaker = detectSpeakingCharacter(refreshedSnapshot, prose, sceneState);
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
    updatedEpisode.openingScene = prose;
    updatedEpisode.openingGenerated = true;
    if (combatUpdate) {
      updatedEpisode.combatTrackers = applyCombatUpdateToTrackers(
        refreshedSnapshot,
        updatedEpisode.combatTrackers ?? [],
        combatUpdate
      );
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

    if (!resolveWithNarrator) {
      return { rollEntry };
    }

    const reply = await this.streamNarratorReply(
      campaignId,
      settings,
      snapshot,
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
    redoInstruction?: string
  ): Promise<{ entry: TranscriptEntry; rollRequest: RollRequest | null }> {
    const [transcript, chronicle, activeEpisodeSummary] = await Promise.all([
      this.store.getTranscript(campaignId, seasonId, arcId, episodeId, 24),
      loadNarrativeChronicle(this.store, campaignId, snapshot),
      this.store.getEpisodeSummary(campaignId, seasonId, arcId, episodeId),
    ]);
    const contextPack = buildNarratorContextPack(
      snapshot,
      seasonId,
      arcId,
      episodeId,
      transcript,
      chronicle.recentEpisodesInArc,
      activeEpisodeSummary,
      chronicle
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
        content: contextPack.contextText,
      },
    ];

    // Feed last 24 transcript entries cleanly
    const recent = transcript.slice(-24);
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
      ? `\nSala em foco: ${activeSubForStamp.name}${activeSubForStamp.floorOrWing ? ` (${activeSubForStamp.floorOrWing})` : ''} — ${activeSubForStamp.description}${activeSubForStamp.notableObjects.length ? ` | Objetos: ${activeSubForStamp.notableObjects.join(', ')}` : ''}`
      : '';
    const activeSceneMode = contextPack.episode.sceneMode ?? 'normal';
    const sceneModeDirective = SCENE_MODE_META[activeSceneMode].narratorDirective;
    // Extract immutable physical traits of present NPCs (e.g. wheelchair/paraplegic, blind, ruby visor)
    // and place them right inside <INTERNAL_STATE> (peak recency attention) with POSITIVE movement verbs!
    const immutablePhysicalReminders: string[] = [];
    for (const ch of snapshot.characters) {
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
    const combatReminderBlock =
      activeSceneMode !== 'normal' || currentTrackers.length > 0
        ? [
            currentTrackers.length > 0
              ? `Placar de Combate Atual: ${currentTrackers
                  .map((t) => `${t.name} (${t.currentSuccesses}/${t.requiredSuccesses} sucessos · ${t.status === 'defeated' ? 'DERROTADO' : t.status === 'staggered' ? 'ABALADO' : 'DE PÉ'})`)
                  .join(' | ')}`
              : `Placar de Combate Atual: vazio (nenhum alvo cadastrado ainda).`,
            latestRoll && latestRoll.system === 'hero_world_yze' && latestRoll.successes > 0
              ? `Rolagem confirmada neste turno: ${latestRoll.successes} sucesso(s). Se acertou algum alvo do Placar, inclua "addSuccesses": ${latestRoll.successes} para ele no <COMBAT_UPDATE>.`
              : '',
            `OBRIGATÓRIO EM ${activeSceneMode.toUpperCase()}: ao final da resposta (junto a <SCENE_STATE>), inclua a tag <COMBAT_UPDATE>{"targets":[{"name":"Nome Exato do Inimigo","threatLevel":5,"constitution":6,"addSuccesses":0,"notes":"estado tático"}]}</COMBAT_UPDATE> sempre que houver inimigos ativos, dano confirmado ou reforços — ou <COMBAT_UPDATE>{"clear":true}</COMBAT_UPDATE> se o combate/simulação foi encerrado.`,
          ]
            .filter(Boolean)
            .join('\n')
        : '';
    const clockStamp = [
      `<INTERNAL_STATE>`,
      `Relógio oficial: ${liveClock.currentInWorldDate}${liveClock.clockProvisional ? ' (provisório)' : ''} | Luz natural real: ${daylightDesc}`,
      `Local: ${liveClock.currentLocationName} | Janela do Episódio: até ${contextPack.episode.timeframe.endLimit} (restam ${formatDeltaLabel(liveAvail)} no recorte do episódio — NÃO confunda o fim da janela do episódio com pôr do sol ou fim do dia!)${roomDetailLine}${manualClockOverrideLine}${redoGuidanceBlock}`,
      `Status de Cena Ativo: ${sceneModeDirective}`,
      physicalTraitsBlock,
      combatReminderBlock,
      `Lembrete de cena (Author's Note): Narre SEMPRE em 2ª pessoa ("você") e obedeça o Status de Cena acima. Abra direto na ação, som ou fala (PROIBIDO abrir com "O silêncio da mansão é interrompido...", "O silêncio que se segue...", "O peso de...", "A tensão é palpável" ou "Não era apenas X, era Y"). Conduza os beats do episódio com ritmo firme — PROIBIDO inventar ameaças paralelas repetitivas, esfriar conflitos cedo, mandar o protagonista ir dormir ou fazer NPCs saírem no meio do atrito. Em treinos e lutas, narre impacto físico e técnica crua sem puxar socos. Fiel à voz, traços físicos permanentes e 6 eixos de cada NPC. CORTE SECO após a última fala/ação: PROIBIDO resumo filosófico ou menu "O que você faz? A, B ou C?". Use tags limpas [[NARRATOR]] e [[NPC:id_exato]] e informe "timeCategory" no <SCENE_STATE>.`,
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
          if (matchedSub.id !== snapshot.worldState.activeSubLocationId) {
            await this.store.saveWorldState(campaignId, {
              ...snapshot.worldState,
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
        if (arrivedDest && arrivedDest.id !== snapshot.worldState.activeLocationId) {
          await this.store.saveWorldState(campaignId, {
            ...snapshot.worldState,
            activeLocationId: arrivedDest.id,
            activeSubLocationId: '',
          });
          const ep = await this.store.getEpisode(campaignId, seasonId, arcId, episodeId);
          ep.featuredLocationId = arrivedDest.id;
          await this.store.saveEpisode(campaignId, ep);
        }
      }
    }

    const speaker = detectSpeakingCharacter(snapshot, prose, sceneState);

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

    if (rollRequest || combatUpdate) {
      const episode = await this.store.getEpisode(campaignId, seasonId, arcId, episodeId);
      if (rollRequest) {
        episode.pendingRollRequest = rollRequest;
      }
      if (combatUpdate) {
        episode.combatTrackers = applyCombatUpdateToTrackers(
          snapshot,
          episode.combatTrackers ?? [],
          combatUpdate
        );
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

    if (useAsyncKeeperClock && !this.inFlightClockSync.has(campaignId)) {
      const fullTranscript = await this.store.getTranscript(campaignId, seasonId, arcId, episodeId);
      const provisionalNarratorIndices: number[] = [];
      for (let i = fullTranscript.length - 1; i >= 0; i--) {
        const t = fullTranscript[i];
        if (t.role === 'narrator') {
          if (t.clockProvisional) {
            provisionalNarratorIndices.unshift(i);
          } else {
            break;
          }
        }
      }

      if (provisionalNarratorIndices.length >= KEEPER_CLOCK_BATCH_TURNS) {
        const firstProvIdx = provisionalNarratorIndices[0];
        // Include the player message immediately preceding the first provisional narrator reply
        let sliceStart = firstProvIdx;
        if (sliceStart > 0 && (fullTranscript[sliceStart - 1].role === 'player' || fullTranscript[sliceStart - 1].role === 'roll_result')) {
          sliceStart -= 1;
        }
        const batchSlice = fullTranscript.slice(sliceStart);
        const batchEntryIds = provisionalNarratorIndices.map((idx) => fullTranscript[idx].id);
        const provisionalTotalMinutes = provisionalNarratorIndices.reduce(
          (sum, idx) => sum + (fullTranscript[idx].elapsedMinutes ?? 0),
          0
        );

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

        // Fire-and-forget background Timekeeper reconciliation for this 5-turn (10-message) batch!
        this.inFlightClockSync.add(campaignId);
        void this.reconcileTurnClockWithKeeper({
          campaignId,
          seasonId,
          arcId,
          episodeId,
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
      const transcript = await this.store.getTranscript(
        params.campaignId,
        params.seasonId,
        params.arcId,
        params.episodeId
      );
      const batchIdSet = new Set(params.batchEntryIds);
      const matchedIndices: number[] = [];
      for (let i = 0; i < transcript.length; i++) {
        if (batchIdSet.has(transcript[i].id)) matchedIndices.push(i);
      }
      if (matchedIndices.length === 0) return null; // Batch was undone/deleted while Keeper was running

      const lastBatchIdx = matchedIndices[matchedIndices.length - 1];
      const realTotal = keeperResult
        ? Math.min(Math.max(0, Math.round(keeperResult.elapsedMinutes)), params.availableMinutes)
        : params.provisionalMinutes;
      const hitLimit = keeperResult ? keeperResult.elapsedMinutes > params.availableMinutes : false;
      const realReason = hitLimit
        ? 'Limite do episódio atingido. Encerre para continuar.'
        : keeperResult?.timeReason?.trim() || params.provisionalReason;
      const realLocation = keeperResult?.locationName?.trim() || params.fallbackLocation;

      const confirmedBatchEnd = advanceTimelineClock(
        params.baseTimeline,
        realTotal,
        realReason,
        realLocation
      );

      // Clear provisional flag across all turns in the reconciled batch and stamp confirmed end clock
      for (const idx of matchedIndices) {
        transcript[idx] = {
          ...transcript[idx],
          clockProvisional: false,
        };
      }
      transcript[lastBatchIdx] = {
        ...transcript[lastBatchIdx],
        inWorldClock: confirmedBatchEnd.currentInWorldDate,
        clockProvisional: false,
        clockReason: `Keeper (${matchedIndices.length} turnos: +${realTotal} min · ${realReason})`,
        locationName: confirmedBatchEnd.currentLocationName,
      };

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

      const currentTl = await this.store.getTimeline(params.campaignId);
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
    reasonLabel: string
  ) {
    await this.store.replaceTranscript(campaignId, seasonId, arcId, episodeId, trimmed);
    await this.store.clearTurnReceipts(campaignId);

    const episode = await this.store.getEpisode(campaignId, seasonId, arcId, episodeId);
    const tail = trimmed.at(-1);
    episode.pendingRollRequest = tail?.role === 'roll_request' ? (tail.rollRequest ?? null) : null;
    episode.openingGenerated = trimmed.some((t) => t.role === 'narrator');
    await this.store.saveEpisode(campaignId, episode);

    const currentTimeline = await this.store.getTimeline(campaignId);
    const lastClockEntry = [...trimmed].reverse().find((t) => Boolean(t.inWorldClock));
    const synced = syncTimelineFromString(
      currentTimeline,
      lastClockEntry?.inWorldClock || episode.timeframe.startTime,
      lastClockEntry?.locationName || currentTimeline.currentLocationName
    );
    synced.lastTimeDeltaMinutes = 0;
    synced.lastTimeReason = reasonLabel;
    synced.clockProvisional = false;
    const savedTimeline = await this.store.saveTimeline(campaignId, synced);
    const { events: _events, ...timeline } = savedTimeline;
    return { episode, timeline };
  }

  async undoLastTurn(
    campaignId: string,
    mode: 'turn' | 'narrator_only' = 'turn'
  ): Promise<{
    transcript: TranscriptEntry[];
    episode: Episode;
    timeline: Omit<Awaited<ReturnType<FileMemoryStore['getTimeline']>>, 'events'>;
    removedPlayerMessage: string;
  }> {
    if (!inside(this.store.campaignDir(campaignId))) {
      return this.store.transact(campaignId, () => this.undoLastTurn(campaignId, mode));
    }
    const meta = await this.store.getCampaignMeta(campaignId);
    const { activeSeasonId: s, activeArcId: a, activeEpisodeId: e } = meta;
    if (!s || !a || !e) throw new Error('Nenhum episódio ativo.');
    const episode = await this.store.getEpisode(campaignId, s, a, e);
    if (episode.status !== 'active') throw new Error('Não é possível desfazer turnos de um episódio concluído.');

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
    const restored = await this.restoreAfterTranscriptTrim(campaignId, s, a, e, trimmed, 'Turno apagado pelo jogador');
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
    redoInstruction?: string
  ): Promise<{
    entry: TranscriptEntry;
    rollRequest: RollRequest | null;
    transcript: TranscriptEntry[];
    episode: Episode;
    timeline: Omit<Awaited<ReturnType<FileMemoryStore['getTimeline']>>, 'events'>;
  }> {
    if (!inside(this.store.campaignDir(campaignId))) {
      return this.store.transact(campaignId, () =>
        this.regenerateLastNarratorReply(campaignId, onToken, redoInstruction)
      );
    }
    const meta = await this.store.getCampaignMeta(campaignId);
    const { activeSeasonId: s, activeArcId: a, activeEpisodeId: e } = meta;
    if (!s || !a || !e) throw new Error('Nenhum episódio ativo.');
    const episode = await this.store.getEpisode(campaignId, s, a, e);
    if (episode.status !== 'active') throw new Error('Não é possível refazer respostas de um episódio concluído.');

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
    await this.restoreAfterTranscriptTrim(campaignId, s, a, e, trimmed, 'Regenerando resposta do Narrator');

    const triggerEntry = [...trimmed]
      .reverse()
      .find((t) => t.role === 'player' || t.role === 'roll_result');

    let entry: TranscriptEntry;
    let rollRequest: RollRequest | null = null;

    if (!triggerEntry) {
      const opened = await this.startEpisodeWithNarrator(
        campaignId,
        { redoInstruction },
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
        redoInstruction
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
    };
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

      const latestPlayer = await this.store.getPlayer(campaignId);
      const userPrompt = [
        `Episódio: ${episode.title} (${episode.timeframe.startTime} → ${episode.timeframe.endLimit})`,
        `Data atual canônica: ${activeDayLabel}`,
        `Condições atuais do protagonista (${latestPlayer.name}) — remova via removeConditions as passageiras/antigas que já passaram: ${latestPlayer.conditions.length > 0 ? latestPlayer.conditions.join(' | ') : 'Nenhuma'}`,
        `Inventário atual do protagonista: ${latestPlayer.inventory.length > 0 ? latestPlayer.inventory.join(' | ') : 'Vazio'}`,
        `Personagens existentes em disco: ${snapshot.characters.map((c) => `${c.id} (${c.name} | status=${c.status}/${c.subStatus ?? 'available'})`).join(', ') || 'Nenhum'}`,
        `Locais existentes em disco (com sub-locais/salas): ${snapshot.locations
          .map((l) => {
            const subs = (l.subLocations ?? []).map((s) => `${s.id}="${s.name}"`).join(', ');
            return subs ? `${l.id} (${l.name} | salas: [${subs}])` : `${l.id} (${l.name})`;
          })
          .join(' || ') || 'Nenhum'}`,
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
        () => buildMockScmOutput(snapshot, episode, batch)
      );

      if (prior && settings.agents.scm.provider === 'mock') output.summaryMarkdown = prior + '\n' + output.summaryMarkdown;
      const rosterChars = await this.store.listCharacters(campaignId);
      const canonicalRelId = (rawId: string) => {
        if (rawId === 'player') return 'player';
        const matched = matchExistingCharacter(rosterChars, rawId);
        return matched?.id ?? slugifyId(rawId, 'npc');
      };
      const normalizedRelUpserts = output.relationUpserts.map((r) => ({
        ...r,
        fromId: canonicalRelId(r.fromId),
        toId: canonicalRelId(r.toId),
      }));
      output = {
        ...output,
        relationUpserts: clampScmRelationUpsertsForEpisode(normalizedRelUpserts, relationTotals),
      };
      const changes = await this.store.applyScmUpdates(
        campaignId,
        activeSeasonId,
        activeArcId,
        activeEpisodeId,
        output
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

    await this.store.writeRecord(campaignId, 'checkpoints', key, { offset, digest: digest(offset), output, relationTotals });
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
      `Resuma todas as memórias diretas do ${prevLabel} abaixo em UM único parágrafo denso e factual em pt-BR (2 a 4 frases).`,
      `- Preserve fatos marcantes, decisões, vínculos, descobertas e promessas feitas naquele dia.`,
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
    const targets: Array<{ seasonId: string; arcId: string; episode: Episode; completedMilestones: number }> = [];

    for (const sEntry of snapshot.seasons) {
      if (opts?.seasonId && sEntry.season.id !== opts.seasonId) continue;
      for (const aEntry of sEntry.arcs) {
        if (opts?.arcId && aEntry.arc.id !== opts.arcId) continue;
        const completedMilestones = aEntry.arc.milestones.filter((m) => m.completed).length;
        for (const ep of aEntry.episodes) {
          if (opts?.episodeId && ep.id !== opts.episodeId) continue;
          if (scope !== 'episode' && ep.status !== 'completed') continue;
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
    steps.push({
      agent: 'scm',
      status: 'ok',
      summary: `Resumo salvo em summary.md | Atualizados: ${scmRes.stats.updatedCharacters} NPCs, ${scmRes.stats.updatedLocations} locais, ${scmRes.stats.updatedRelations} relações.`,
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

    // Mark current episode completed
    const finishedEpisode = await this.store.getEpisode(campaignId, activeSeasonId, activeArcId, activeEpisodeId);
    finishedEpisode.status = 'completed';
    finishedEpisode.pendingRollRequest = null;
    await this.store.saveEpisode(campaignId, finishedEpisode);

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

    const arcGuaranteedBefore = seasonEntry.season.plotSeeds.filter(
      (s) => s.priority === 'must_happen' && currentArcEntry.arc.linkedSeedIds.includes(s.id)
    );
    const pendingGuaranteedBefore = arcGuaranteedBefore.filter((s) => s.status !== 'resolved');

    const gmdPrompt = [
      `Season ${seasonEntry.season.number}: ${seasonEntry.season.title}`,
      `End Goal da Season: ${seasonEntry.season.endGoal}`,
      `Condição de conclusão: ${seasonEntry.season.endCondition}. No último arco, advanceToNextArc encerra a temporada somente se a condição foi satisfeita.`,
      `Plot Seeds da Season: ${JSON.stringify(seasonEntry.season.plotSeeds)}`,
      `Arco Atual (${currentArcEntry.arc.number}/${seasonEntry.arcs.length}): ${currentArcEntry.arc.title} — Objetivo: ${currentArcEntry.arc.objective}`,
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
      `NPCs disponíveis: ${updatedSnapshot.characters.map((c) => `${c.id} (${c.name})`).join(', ')}`,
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
    } = evaluateArcAdvancementGate(currentArc, seasonForGate.plotSeeds, gmdNext.advanceToNextArc);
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
    } else {
      await this.store.saveArc(campaignId, currentArc);
    }

    const targetArc = await this.store.getArc(campaignId, activeSeasonId, targetArcId);
    const existingEpisodes = await this.store.listEpisodes(campaignId, activeSeasonId, targetArcId);
    const nextEpNum = Math.max(0, ...existingEpisodes.map(ep => ep.number)) + 1;
    const nextEpisodeId = `ep_${String(nextEpNum).padStart(2, '0')}`;

    const nextEpisode: Episode = {
      id: nextEpisodeId,
      seasonId: activeSeasonId,
      arcId: targetArcId,
      number: nextEpNum,
      title: gmdNext.nextEpisode.title,
      centralTheme: gmdNext.nextEpisode.centralTheme,
      briefing: gmdNext.nextEpisode.briefing,
      directorSecretNotes: gmdNext.nextEpisode.directorSecretNotes,
      openingScene: gmdNext.nextEpisode.openingScene,
      openingGenerated: false,
      focusBeats: gmdNext.nextEpisode.focusBeats,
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
