import { GmdSeasonPlanOutputSchema, type CharacterFile, type GmdSeasonPlanOutput } from '@rps/shared';
import { FileMemoryStore, slugifyId } from '../storage/fileStore.js';
import { remainingMinutes, syncTimelineFromString, advanceTimelineClock } from '../rules/timeEngine.js';

function normalizeNameKey(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/["'“”‘’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function extractNameAliases(rawName: string): string[] {
  const aliases = new Set<string>();
  const full = normalizeNameKey(rawName);
  if (full) aliases.add(full);

  // Outer name without parentheticals: e.g. "Emma Frost (Rainha Branca)" -> "emma frost"
  const outer = normalizeNameKey(rawName.replace(/\([^)]*\)/g, ' '));
  if (outer) aliases.add(outer);

  // If outer has quoted nickname like `Henry "Hank" McCoy`, also add `"Hank McCoy"` & `"Henry McCoy"`
  const quoteMatch = rawName.replace(/\([^)]*\)/g, '').match(/^([^"]*?)\s*["“]([^"”]+)["”]\s*(.*)$/);
  if (quoteMatch) {
    const [, first, nick, last] = quoteMatch;
    const nickLast = normalizeNameKey(`${nick} ${last}`);
    const firstLast = normalizeNameKey(`${first} ${last}`);
    if (nickLast) aliases.add(nickLast);
    if (firstLast) aliases.add(firstLast);
  }

  // Parenthetical aliases split by "/" — e.g. "(Sprite / Lince Negra)"
  const parenMatches = rawName.match(/\(([^)]+)\)/g) ?? [];
  for (const pm of parenMatches) {
    const inner = pm.slice(1, -1);
    for (const part of inner.split('/')) {
      const k = normalizeNameKey(part);
      if (k.length >= 4) aliases.add(k);
    }
  }
  return Array.from(aliases);
}

/**
 * Matches a GMD-referenced NPC (by id or name) to an existing character in the campaign
 * so we never create duplicate stub files (`npc_emma_frost` alongside `emma_frost_rainha_branca`).
 */
export function matchExistingCharacter(
  characters: CharacterFile[],
  candidateId?: string,
  candidateName?: string
): CharacterFile | undefined {
  const slugCand = candidateId ? slugifyId(candidateId, 'npc') : '';
  if (slugCand) {
    const exactId = characters.find((c) => c.id === slugCand);
    if (exactId) return exactId;
  }

  const candAliases = new Set<string>();
  if (candidateName) {
    for (const a of extractNameAliases(candidateName)) candAliases.add(a);
  }
  if (candidateId) {
    const strippedId = candidateId.replace(/^npc[_-]/i, '');
    const k = normalizeNameKey(strippedId);
    if (k.length >= 4) candAliases.add(k);
  }
  if (candAliases.size === 0) return undefined;

  // 1. Exact full-name or outer-name match first
  for (const ch of characters) {
    const chAliases = extractNameAliases(ch.name);
    if (chAliases.some((a) => candAliases.has(a))) {
      return ch;
    }
  }
  return undefined;
}

async function applyOpening(store: FileMemoryStore, campaignId: string, nextSeasonNumber: number, gmdOutput: GmdSeasonPlanOutput) {
  const now = new Date().toISOString();
  const startLocId = slugifyId(gmdOutput.startingLocation.id || gmdOutput.startingLocation.name, 'loc');
  if (!(await store.getLocation(campaignId, startLocId))) await store.saveLocation(campaignId, {
    id: startLocId,
    name: gmdOutput.startingLocation.name,
    scope: gmdOutput.startingLocation.scope ?? 'canonical',
    category: gmdOutput.startingLocation.category ?? 'other',
    region: gmdOutput.startingLocation.region,
    controlledBy: gmdOutput.startingLocation.controlledBy ?? '',
    accessLevel: gmdOutput.startingLocation.accessLevel ?? 'public',
    status: gmdOutput.startingLocation.status ?? 'intact',
    description: gmdOutput.startingLocation.description,
    atmosphere: gmdOutput.startingLocation.atmosphere ?? '',
    currentState: gmdOutput.startingLocation.currentState,
    features: gmdOutput.startingLocation.features ?? [],
    subLocations: [],
    hiddenCues: gmdOutput.startingLocation.hiddenCues ?? '',
    secrets: gmdOutput.startingLocation.secrets ?? [],
    connectedLocationIds: [],
    notableFacts: gmdOutput.startingLocation.notableFacts,
    tags: ['starting_location'],
    updatedAt: now,
  });

  const existingChars = await store.listCharacters(campaignId);
  for (const npc of gmdOutput.initialNpcs) {
    const matched = matchExistingCharacter(existingChars, npc.id, npc.name);
    if (matched) {
      // Reuse existing rich character sheet instead of creating a duplicate stub!
      const seasonMemory = `Presente no início da Season ${nextSeasonNumber}.`;
      const updatedMemories = matched.memories.includes(seasonMemory)
        ? matched.memories
        : [...matched.memories, seasonMemory];
      await store.saveCharacter(campaignId, {
        ...matched,
        currentLocationId: matched.currentLocationId || startLocId,
        memories: updatedMemories,
        updatedAt: now,
      });
      continue;
    }
    const npcId = slugifyId(npc.id || npc.name, 'npc');
    await store.saveCharacter(campaignId, {
      id: npcId,
      name: npc.name,
      role: npc.role,
      tier: 'secondary',
      origin: 'ai_original',
      sourceUrl: '',
      portraitUrl: '',
      powersOrTraits: npc.powersOrTraits || '',
      weaknesses: npc.weaknesses || '',
      status: 'active',
      subStatus: 'available',
      subStatusNote: '',
      currentLocationId: startLocId,
      appearance: npc.appearance,
      personality: npc.personality,
      speechStyle: npc.speechStyle || '',
      exampleDialogue: npc.exampleDialogue || '',
      backstory: npc.backstory || '',
      actingSubtext: npc.actingSubtext || '',
      goals: npc.goals,
      secrets: npc.secrets,
      memories: [`Presente no início da Season ${nextSeasonNumber}.`],
      tags: [`season_${nextSeasonNumber}`],
      updatedAt: now,
    });
  }

  {
    const [worldState, timeline] = await Promise.all([
      store.getWorldState(campaignId),
      store.getTimeline(campaignId),
    ]);
    const syncedTimeline = nextSeasonNumber > 1
      ? { ...timeline, currentLocationName: gmdOutput.startingLocation.name }
      : syncTimelineFromString(
      timeline,
      gmdOutput.firstEpisode.timeframe.startTime,
      gmdOutput.startingLocation.name
    );
    await store.saveTimeline(campaignId, syncedTimeline);
    worldState.activeLocationId = startLocId;
    worldState.summary = gmdOutput.firstEpisode.briefing;
    for (const clock of gmdOutput.initialClocks) {
      const clockId = slugifyId(clock.id || clock.name, 'clock');
      if (!worldState.clocks.some((c) => c.id === clockId)) {
        worldState.clocks.push({
          id: clockId,
          name: clock.name,
          current: 0,
          max: clock.max,
          description: clock.description,
          consequence: clock.consequence,
          status: 'active',
        });
      }
    }
    worldState.continuityBrief = `Início da Season ${nextSeasonNumber} (${gmdOutput.seasonTitle}) em ${gmdOutput.startingLocation.name}. Timeframe do Ep 1: ${gmdOutput.firstEpisode.timeframe.startTime} → ${gmdOutput.firstEpisode.timeframe.endLimit}.`;
    await store.saveWorldState(campaignId, worldState);
  }
}

export async function activateEpisode(
  store: FileMemoryStore, id: string, seasonId: string, arcId: string, episodeId: string,
) {
  return store.transact(id, async () => {
    const snapshot = await store.getCampaignSnapshot(id);
    const { meta } = snapshot;
    const episode = await store.getEpisode(id, seasonId, arcId, episodeId);
    const season = await store.getSeason(id, seasonId);
    const arc = await store.getArc(id, seasonId, arcId);
    if (episode.status === 'completed' || season.status === 'completed' || arc.status === 'completed') {
      throw new Error('Episódio concluído. Consulte o resumo e a transcrição no histórico.');
    }
    if (!season.arcOrder.includes(arcId) || !arc.episodeOrder.includes(episodeId)) throw new Error('Episódio fora do plano.');
    const current = meta.activeSeasonId === seasonId && meta.activeArcId === arcId && meta.activeEpisodeId === episodeId;
    if (current && episode.status === 'active') return snapshot;
    for (const row of snapshot.seasons) {
      if (row.season.id !== seasonId && row.season.status === 'active') {
        await store.saveSeason(id, { ...row.season, status: 'planned' });
      }
      for (const branch of row.arcs) {
        const targetArc = row.season.id === seasonId && branch.arc.id === arcId;
        if (!targetArc && branch.arc.status === 'active') await store.saveArc(id, { ...branch.arc, status: 'planned' });
        for (const prev of branch.episodes) {
          if (prev.status !== 'active' || (targetArc && prev.id === episodeId)) continue;
          if (prev.stagedRoll) throw new Error('Resolva a rolagem antes de trocar de episódio.');
          await store.saveEpisode(id, { ...prev, status: 'planned' });
        }
      }
    }
    const draft = await store.readRecord(id, 'plans', seasonId);
    if (draft) {
      const plan = GmdSeasonPlanOutputSchema.parse(draft);
      if (season.number > 1) {
        const original = syncTimelineFromString(snapshot.timeline, episode.timeframe.startTime);
        const duration = remainingMinutes(original, episode.timeframe.endLimit);
        const end = advanceTimelineClock(snapshot.timeline, duration, 'Janela da temporada');
        episode.timeframe.startTime = snapshot.timeline.currentInWorldDate;
        episode.timeframe.endLimit = end.currentInWorldDate;
        episode.timeframe.hardBoundaryNote = 'Encerrar até ' + end.currentInWorldDate;
        plan.firstEpisode.timeframe = episode.timeframe;
      }
      await applyOpening(store, id, season.number, plan);
      await store.writeRecord(id, 'plans', seasonId, null);
    }
    await store.saveSeason(id, { ...season, status: 'active' });
    await store.saveArc(id, { ...arc, status: 'active' });
    await store.saveEpisode(id, { ...episode, status: 'active' });
    await store.saveCampaignMeta({ ...meta, activeSeasonId: seasonId, activeArcId: arcId, activeEpisodeId: episodeId });
    return store.getCampaignSnapshot(id);
  });
}
