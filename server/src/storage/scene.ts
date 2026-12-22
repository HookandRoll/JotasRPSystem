import type { CampaignSnapshot, FileMemoryStore } from './fileStore.js';
import {
  findMentionedOffScreenCharacters,
  findMentionedOffScreenLocations,
} from '../agents/contextBuilder.js';

export async function sceneSnapshot(store: FileMemoryStore, id: string, input = ''): Promise<CampaignSnapshot> {
  const meta = await store.getCampaignMeta(id);
  const { activeSeasonId: s, activeArcId: a, activeEpisodeId: e } = meta;
  if (!s || !a || !e) throw new Error('Nenhum episódio ativo.');
  const [season, arc, episode, player, ruleSystem, worldState, timeline, lore, roster, locRoster, recent] = await Promise.all([
    store.getSeason(id, s), store.getArc(id, s, a), store.getEpisode(id, s, a, e),
    store.getPlayer(id), store.getRuleSystem(meta.ruleSystemId || meta.system),
    store.getWorldState(id), store.getTimeline(id), store.listLoreDocuments(id),
    store.roster(id), store.locationRoster(id), store.getTranscript(id, s, a, e, 4),
  ]);
  const loc = episode.featuredLocationId || worldState.activeLocationId;
  const mentions = recent.map(t => t.content);
  if (input) mentions.push(input);
  const recentMentions = mentions.slice(-4);
  const mentionedLocStubs = findMentionedOffScreenLocations(locRoster, loc, recentMentions);
  const [location, mentionedLocCards] = await Promise.all([
    loc ? store.getLocation(id, loc) : Promise.resolve(null),
    Promise.all(mentionedLocStubs.map(l => store.getLocation(id, l.id))),
  ]);
  const present = roster.filter(c => episode.featuredCharacterIds.includes(c.id) ||
    (location && c.currentLocationId === location.id));
  const included = present.length ? present : roster.slice(0, 6);
  const ids = new Set(['player', ...included.map(c => c.id)]);
  const offscreen = findMentionedOffScreenCharacters(roster, ids, recentMentions);
  const selected = [...included, ...offscreen];
  const [cards, edges] = await Promise.all([
    Promise.all(selected.map(c => store.getCharacter(id, c.id))),
    store.getRelationsForEntities(id, ['player', ...selected.map(c => c.id)]),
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
        const summary = await store.getEpisodeSummary(id, season.id, arc.id, ep.id);
        if (summary.trim()) result.unshift({ title: `S${season.number} A${arc.number} Ep${ep.number}`, summary });
      }
    }
  }
  return result;
}
