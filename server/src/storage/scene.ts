import type { CampaignSnapshot, FileMemoryStore } from './fileStore.js';
import { findMentionedOffScreenLocations } from '../agents/contextBuilder.js';
import { resolveScenePresence } from '../agents/scenePresence.js';

export async function sceneSnapshot(store: FileMemoryStore, id: string, input = ''): Promise<CampaignSnapshot> {
  const meta = await store.getCampaignMeta(id);
  const { activeSeasonId: s, activeArcId: a, activeEpisodeId: e } = meta;
  if (!s || !a || !e) throw new Error('Nenhum episódio ativo.');
  const [season, arc, episode, player, ruleSystem, worldState, timeline, lore, roster, locRoster, recent] = await Promise.all([
    store.getSeason(id, s), store.getArc(id, s, a), store.getEpisode(id, s, a, e),
    store.getPlayer(id), store.getRuleSystem(meta.ruleSystemId || meta.system),
    store.getWorldState(id), store.getTimeline(id), store.listLoreDocuments(id),
    store.roster(id), store.locationRoster(id), store.getTranscript(id, s, a, e, 8),
  ]);
  const loc = episode.featuredLocationId || worldState.activeLocationId;
  const mentions = recent.slice(-4).map(t => t.content);
  if (input) mentions.push(input);
  const recentMentions = mentions.slice(-4);
  const mentionedLocStubs = findMentionedOffScreenLocations(locRoster, loc, recentMentions);
  const [location, mentionedLocCards] = await Promise.all([
    loc ? store.getLocation(id, loc) : Promise.resolve(null),
    Promise.all(mentionedLocStubs.map(l => store.getLocation(id, l.id))),
  ]);
  const presence = resolveScenePresence({
    allCharacters: roster,
    episode,
    activeLocation: location,
    activeSubLocationId: worldState.activeSubLocationId,
    recentTranscript: recent,
    extraMentionText: input,
  });
  // Load full character sheets only for physically present, featured-elsewhere, mentioned, and a bounded set
  // of same-building other-room residents (so contextBuilder can list them as "in other rooms" with subStatus,
  // while keeping O(k) disk reads!). Relation shards are loaded only for present/featured/mentioned actors.
  const relationTargets = [
    ...presence.presentCharacters,
    ...presence.featuredElsewhereCharacters,
    ...presence.mentionedOffScreenCharacters,
  ];
  const selected = [
    ...relationTargets,
    ...presence.mentionedDeceasedCharacters,
    ...presence.sameBuildingOtherRoomCharacters.slice(0, 16),
  ];
  const [cards, edges] = await Promise.all([
    Promise.all(selected.map(c => store.getCharacter(id, c.id))),
    store.getRelationsForEntities(id, ['player', ...relationTargets.map(c => c.id)]),
  ]);
  const loadedLocations = [
    ...(location ? [location] : []),
    ...mentionedLocCards.filter((l): l is NonNullable<typeof l> => l !== null && l.id !== location?.id),
  ];
  return {
    meta, ruleSystem, player, worldState, timeline, lore, locations: loadedLocations,
    characters: cards.filter(c => c !== null), relations: { relations: edges, updatedAt: worldState.updatedAt },
    seasons: [{ season, arcs: [{ arc, episodes: [episode] }] }],
  };
}

export interface NarrativeChronicle {
  /** Completed previous seasons — ONLY 1 consolidated summary per season (never loose arcs/episodes). */
  previousSeasons: Array<{ title: string; summary: string }>;
  /** Older completed arcs in the CURRENT season (older than the immediately previous arc) — compact dated bullet points. */
  olderArcsInSeason: Array<{ title: string; summary: string }>;
  /** Immediately previous completed arc in the CURRENT season — full dated summary (~10k chars). */
  previousArcInSeason: { title: string; summary: string } | null;
  /** Up to last 3 completed episodes of the CURRENT active arc (0 on Ep 1 of a new arc when previousArcInSeason exists). */
  recentEpisodesInArc: Array<{ title: string; summary: string }>;
}

/**
 * Loads the 3-tier hierarchical campaign chronicle for the Narrator:
 * - Previous completed Seasons -> ONLY `season_XX/summary.md`
 * - Older completed Arcs in current Season -> `arc_XX/summary_compact.md` (dated bullet points)
 * - Immediately previous completed Arc in current Season -> `arc_XX/summary.md` (~10k dated summary)
 * - Current active Arc -> up to last 3 completed episodes of this arc
 */
export async function loadNarrativeChronicle(
  store: FileMemoryStore,
  id: string,
  snapshot: CampaignSnapshot
): Promise<NarrativeChronicle> {
  const chronicle: NarrativeChronicle = {
    previousSeasons: [],
    olderArcsInSeason: [],
    previousArcInSeason: null,
    recentEpisodesInArc: [],
  };
  const { activeSeasonId: s, activeArcId: a, activeEpisodeId: e } = snapshot.meta;
  if (!s || !a || !e) return chronicle;

  const seasons = await store.listSeasons(id);
  const currentSeasonIdx = seasons.findIndex((x) => x.id === s);
  if (currentSeasonIdx < 0) return chronicle;

  // 1. Previous completed Seasons (up to last 3) — ONLY Season-level consolidated summary!
  for (let i = Math.max(0, currentSeasonIdx - 3); i < currentSeasonIdx; i++) {
    const prevSeason = seasons[i];
    if (prevSeason.status === 'planned') continue;
    const seasonSum = (await store.getSeasonSummary(id, prevSeason.id)).trim();
    if (seasonSum) {
      chronicle.previousSeasons.push({
        title: `Season ${prevSeason.number} — ${prevSeason.title}`,
        summary: seasonSum,
      });
    } else {
      // Legacy fallback: stitch compact/full arc summaries if season/summary.md hasn't been generated yet
      const arcChunks: string[] = [];
      for (const arcId of prevSeason.arcOrder) {
        const arc = await store.getArc(id, prevSeason.id, arcId);
        if (arc.status !== 'completed') continue;
        const compact = (await store.getArcCompactSummary(id, prevSeason.id, arcId)).trim();
        const full = compact || (await store.getArcSummary(id, prevSeason.id, arcId)).trim();
        if (full) arcChunks.push(`### Arco ${arc.number} — ${arc.title}\n${full.slice(0, 2000)}`);
      }
      if (arcChunks.length > 0) {
        chronicle.previousSeasons.push({
          title: `Season ${prevSeason.number} — ${prevSeason.title}`,
          summary: arcChunks.join('\n\n'),
        });
      }
    }
  }

  // 2. Current Season: completed previous Arcs vs. current active Arc
  const activeSeason = seasons[currentSeasonIdx];
  const currentArcIdx = activeSeason.arcOrder.indexOf(a);
  if (currentArcIdx < 0) return chronicle;

  const completedPrevArcs: Array<{ id: string; number: number; title: string }> = [];
  for (let n = 0; n < currentArcIdx; n++) {
    const arcId = activeSeason.arcOrder[n];
    const arc = await store.getArc(id, activeSeason.id, arcId);
    if (arc.status === 'completed') {
      completedPrevArcs.push({ id: arc.id, number: arc.number, title: arc.title });
    }
  }

  if (completedPrevArcs.length > 0) {
    const immediatePrev = completedPrevArcs[completedPrevArcs.length - 1];
    const fullPrevSummary = (await store.getArcSummary(id, activeSeason.id, immediatePrev.id)).trim();
    if (fullPrevSummary) {
      chronicle.previousArcInSeason = {
        title: `Season ${activeSeason.number} · Arco ${immediatePrev.number} — ${immediatePrev.title}`,
        summary: fullPrevSummary,
      };
    }

    for (let k = 0; k < completedPrevArcs.length - 1; k++) {
      const oldArc = completedPrevArcs[k];
      const compact = (await store.getArcCompactSummary(id, activeSeason.id, oldArc.id)).trim();
      const body = compact || (await store.getArcSummary(id, activeSeason.id, oldArc.id)).trim();
      if (body) {
        chronicle.olderArcsInSeason.push({
          title: `Season ${activeSeason.number} · Arco ${oldArc.number} — ${oldArc.title}`,
          summary: body,
        });
      }
    }
  }

  // 3. Completed episodes inside the CURRENT active arc (up to last 3)
  const activeArc = await store.getArc(id, activeSeason.id, a);
  const epIdx = activeArc.episodeOrder.indexOf(e);
  const limit = epIdx >= 0 ? epIdx : activeArc.episodeOrder.length;
  for (let j = limit - 1; j >= 0 && chronicle.recentEpisodesInArc.length < 3; j--) {
    const ep = await store.getEpisode(id, activeSeason.id, activeArc.id, activeArc.episodeOrder[j]);
    if (ep.status !== 'completed') continue;
    const epContext = (await store.getEpisodeContext(id, activeSeason.id, activeArc.id, ep.id)).trim();
    const summary = epContext || (await store.getEpisodeSummary(id, activeSeason.id, activeArc.id, ep.id)).trim();
    if (summary) {
      chronicle.recentEpisodesInArc.unshift({
        title: `S${activeSeason.number} A${activeArc.number} Ep${ep.number}`,
        summary,
      });
    }
  }

  // 4. Legacy fallback ONLY if no previous arc summary or season summary exists yet (e.g. old campaigns before arc summaries)
  if (
    chronicle.recentEpisodesInArc.length === 0 &&
    !chronicle.previousArcInSeason &&
    chronicle.previousSeasons.length === 0
  ) {
    chronicle.recentEpisodesInArc = await recentSummaries(store, id, snapshot);
  }

  return chronicle;
}

export async function recentSummaries(store: FileMemoryStore, id: string, snapshot: CampaignSnapshot) {
  const { activeSeasonId: s, activeArcId: a, activeEpisodeId: e } = snapshot.meta;
  const result: { title: string; summary: string }[] = [];
  if (!s || !a || !e) return result;
  const seasons = await store.listSeasons(id);
  const current = seasons.findIndex(x => x.id === s);
  for (let i = current; i >= 0 && result.length < 3; i--) {
    const season = seasons[i];
    if (i < current && season.status === 'planned') continue;
    const arcs = season.arcOrder;
    for (let n = i === current ? arcs.indexOf(a) : arcs.length - 1; n >= 0 && result.length < 3; n--) {
      const arc = await store.getArc(id, season.id, arcs[n]);
      const order = arc.episodeOrder;
      const limit = i === current && arc.id === a ? order.indexOf(e) : order.length;
      for (let j = limit - 1; j >= 0 && result.length < 3; j--) {
        const ep = await store.getEpisode(id, season.id, arc.id, order[j]);
        if (ep.status !== 'completed') continue;
        const epContext = (await store.getEpisodeContext(id, season.id, arc.id, ep.id)).trim();
        const summary = epContext || (await store.getEpisodeSummary(id, season.id, arc.id, ep.id)).trim();
        if (summary) result.unshift({ title: `S${season.number} A${arc.number} Ep${ep.number}`, summary });
      }
    }
  }
  return result;
}
