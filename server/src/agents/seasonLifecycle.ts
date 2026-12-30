import { GmdSeasonPlanOutputSchema, type GmdSeasonPlanOutput } from '@rps/shared';
import { FileMemoryStore, slugifyId } from '../storage/fileStore.js';
import { matchExistingCharacter } from '../storage/characterMatcher.js';
import { remainingMinutes, syncTimelineFromString, advanceTimelineClock } from '../rules/timeEngine.js';

export { matchExistingCharacter };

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
    const tl = await store.getTimeline(id);
    await store.saveTimeline(id, { ...tl, clockRevision: (tl.clockRevision ?? 0) + 1 });
    return store.getCampaignSnapshot(id);
  });
}
