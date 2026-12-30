import type { Episode, LocationFile, SubLocation, TranscriptEntry } from '@rps/shared';
import { findMentionedOffScreenCharacters } from './contextBuilder.js';

export interface PresenceCandidate {
  id: string;
  name: string;
  status?: string;
  currentLocationId?: string;
}

export interface ResolvedScenePresence<T extends PresenceCandidate> {
  /** Alive NPCs physically present in the immediate scene/room right now. */
  presentCharacters: T[];
  /** Alive NPCs living/stationed in the same multi-room building, but in OTHER rooms (not hearing this scene). */
  sameBuildingOtherRoomCharacters: T[];
  /** Alive NPCs listed in episode.featuredCharacterIds whose currentLocationId is explicitly another location. */
  featuredElsewhereCharacters: T[];
  /** Alive off-screen NPCs explicitly mentioned in recent turns. */
  mentionedOffScreenCharacters: T[];
  /** Deceased NPCs explicitly mentioned in recent turns (memory/reference only — never alive in scene). */
  mentionedDeceasedCharacters: T[];
}

function normText(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function matchesOccupantLabel(candidate: PresenceCandidate, occupantLabel: string): boolean {
  const occNorm = normText(occupantLabel);
  if (!occNorm) return false;
  const idNorm = normText(candidate.id);
  const nameNorm = normText(candidate.name);
  const baseName = normText(candidate.name.replace(/\([^)]*\)/g, ' '));
  if (occNorm === idNorm || occNorm === nameNorm || (baseName.length >= 4 && occNorm === baseName)) {
    return true;
  }
  const tokens = baseName.split(' ').filter((t) => t.length >= 4);
  if (tokens.length >= 2) {
    return tokens.slice(0, 2).every((tok) => new RegExp(`\\b${tok}\\b`).test(occNorm));
  }
  return baseName.length >= 5 && (occNorm.includes(baseName) || baseName.includes(occNorm));
}

function extractNpcTagIds(text: string): string[] {
  const ids: string[] = [];
  for (const match of text.matchAll(/\[\[\s*NPC\s*:\s*([a-zA-Z0-9_\u00C0-\u00FF-]+)\s*\]\]/gi)) {
    const raw = (match[1] ?? '').trim().toLowerCase();
    if (raw) ids.push(raw);
  }
  return ids;
}

function locationMatchesSubLocation(locationName: string | undefined, sub: SubLocation): boolean {
  if (!locationName?.trim()) return true;
  const normLoc = normText(locationName);
  const normSubName = normText(sub.name);
  const shortSub = normText(sub.name.split('(')[0]);
  const normSubId = normText(sub.id);
  return (
    normLoc.includes(normSubId) ||
    normLoc.includes(normSubName) ||
    (shortSub.length >= 5 && normLoc.includes(shortSub)) ||
    (normLoc.length >= 5 && normSubName.includes(normLoc))
  );
}

/**
 * Single source of truth for who is physically present in the active scene/room,
 * who is merely in another room of the same building, who is featured elsewhere,
 * and who is off-screen or deceased and merely mentioned in dialogue.
 *
 * Guarantees:
 * - Dead NPCs (status === 'dead') NEVER enter presentCharacters, even if listed in featuredCharacterIds.
 * - Empty rooms stay empty (never backfilled with arbitrary roster NPCs).
 * - Multi-room buildings (subLocations.length > 1 with activeSubLocationId) avoid marking every resident
 *   of the building as physically present in the current room.
 * - Mentioned off-screen NPCs stay strictly segregated from physically present NPCs.
 */
export function resolveScenePresence<T extends PresenceCandidate>(params: {
  allCharacters: T[];
  episode: Pick<Episode, 'featuredCharacterIds' | 'openingScene' | 'briefing'>;
  activeLocation?: Pick<LocationFile, 'id' | 'subLocations'> | null;
  activeSubLocationId?: string;
  recentTranscript: TranscriptEntry[];
  extraMentionText?: string;
}): ResolvedScenePresence<T> {
  const { allCharacters, episode, activeLocation, activeSubLocationId, recentTranscript, extraMentionText } = params;

  const aliveChars = allCharacters.filter((c) => c.status !== 'dead');
  const deadChars = allCharacters.filter((c) => c.status === 'dead');

  const recentTexts = [
    ...recentTranscript.slice(-4).map((t) => t.content),
    ...(extraMentionText?.trim() ? [extraMentionText.trim()] : []),
  ].slice(-4);

  const featuredSet = new Set(episode.featuredCharacterIds);
  const activeLocId = activeLocation?.id ?? '';
  const subs = activeLocation?.subLocations ?? [];
  const activeSub =
    subs.length > 1 && activeSubLocationId
      ? subs.find((s) => s.id === activeSubLocationId) ?? null
      : null;

  const presentCharacters: T[] = [];
  const sameBuildingOtherRoomCharacters: T[] = [];
  const featuredElsewhereCharacters: T[] = [];
  const presentIdSet = new Set<string>();

  if (activeSub) {
    // Multi-room building with a specific active room: distinguish who is IN THIS ROOM vs OTHER ROOMS
    const buildingResidents = aliveChars.filter(
      (c) => (activeLocId && c.currentLocationId === activeLocId) || (featuredSet.has(c.id) && (!c.currentLocationId || c.currentLocationId === activeLocId))
    );

    // 1. Speakers who actually acted/spoke while the player was in this room (scan backwards until room changed)
    const roomSpeakerIds = new Set<string>();
    let scannedRoomNarratorTurns = 0;
    for (let i = recentTranscript.length - 1; i >= 0 && scannedRoomNarratorTurns < 6; i--) {
      const entry = recentTranscript[i];
      if (entry.role !== 'narrator') continue;
      if (!locationMatchesSubLocation(entry.locationName, activeSub)) break;
      scannedRoomNarratorTurns++;
      if (entry.speakerId && entry.speakerId !== 'narrator') {
        roomSpeakerIds.add(entry.speakerId.toLowerCase());
      }
      for (const tagId of extractNpcTagIds(entry.content)) {
        roomSpeakerIds.add(tagId);
      }
    }

    // 2. If no narrator turns have occurred in this room yet, consider typical occupants of the room
    //    (and at episode opening, featured NPCs explicitly named in openingScene/briefing).
    //    NOTE: Simply mentioning a resident in dialogue (e.g. "Is Helena still in the workshop?")
    //    MUST NOT promote her into presentCharacters — she stays out of the room and surfaces as
    //    a mentioned off-screen reference card until she physically enters/speaks in this room!
    const openingMentions =
      scannedRoomNarratorTurns === 0 && recentTranscript.length <= 1
        ? new Set(
            findMentionedOffScreenCharacters(
              buildingResidents.filter((c) => featuredSet.has(c.id)),
              new Set(),
              [episode.openingScene, episode.briefing].filter(Boolean),
              []
            ).map((c) => c.id)
          )
        : new Set<string>();

    const otherRoomPool: T[] = [];
    for (const c of buildingResidents) {
      const isRoomSpeaker =
        roomSpeakerIds.has(c.id.toLowerCase()) ||
        Array.from(roomSpeakerIds).some(
          (sid) => sid.length >= 6 && (c.id.toLowerCase().startsWith(sid) || sid.startsWith(c.id.toLowerCase()))
        );
      const isTypicalHere =
        scannedRoomNarratorTurns === 0 &&
        (activeSub.typicalOccupants ?? []).some((occ) => matchesOccupantLabel(c, occ));
      const isOpeningFeatured = openingMentions.has(c.id);

      if (isRoomSpeaker || isTypicalHere || isOpeningFeatured) {
        presentCharacters.push(c);
        presentIdSet.add(c.id);
      } else {
        otherRoomPool.push(c);
      }
    }

    // Other-room residents explicitly mentioned in recent turns go to mentionedOffScreenCharacters
    // (giving the Narrator their full reference card WITHOUT marking them present in this room or System 3!).
    const mentionedOtherRoomIds = new Set(
      findMentionedOffScreenCharacters(otherRoomPool, new Set(), recentTexts, presentCharacters).map((c) => c.id)
    );
    for (const c of otherRoomPool) {
      if (!mentionedOtherRoomIds.has(c.id)) {
        sameBuildingOtherRoomCharacters.push(c);
      }
    }

    // Alive featured NPCs stationed at a DIFFERENT location (remote/radio support)
    for (const c of aliveChars) {
      if (presentIdSet.has(c.id) || otherRoomPool.some((x) => x.id === c.id)) continue;
      if (featuredSet.has(c.id)) {
        featuredElsewhereCharacters.push(c);
      }
    }
  } else {
    // Standard single-scene location (or no specific sub-room active)
    for (const c of aliveChars) {
      const atActiveLoc = Boolean(activeLocId && c.currentLocationId === activeLocId);
      const isFeatured = featuredSet.has(c.id);
      const explicitlyElsewhere = Boolean(activeLocId && c.currentLocationId && c.currentLocationId !== activeLocId);

      if (atActiveLoc || (isFeatured && !explicitlyElsewhere)) {
        presentCharacters.push(c);
        presentIdSet.add(c.id);
      } else if (isFeatured && explicitlyElsewhere) {
        featuredElsewhereCharacters.push(c);
      }
    }
  }

  // Off-screen alive NPCs mentioned in recent turns (excluding those already in present / sameBuilding / featuredElsewhere)
  const excludedFromOffScreen = new Set<string>([
    'player',
    ...presentIdSet,
    ...sameBuildingOtherRoomCharacters.map((c) => c.id),
    ...featuredElsewhereCharacters.map((c) => c.id),
  ]);
  const mentionedOffScreenCharacters = findMentionedOffScreenCharacters(
    aliveChars,
    excludedFromOffScreen,
    recentTexts,
    presentCharacters
  );

  // Deceased NPCs explicitly mentioned in recent turns (memory/reference only)
  const mentionedDeceasedCharacters = findMentionedOffScreenCharacters(
    deadChars,
    new Set(['player']),
    recentTexts,
    presentCharacters
  );

  return {
    presentCharacters,
    sameBuildingOtherRoomCharacters,
    featuredElsewhereCharacters,
    mentionedOffScreenCharacters,
    mentionedDeceasedCharacters,
  };
}
