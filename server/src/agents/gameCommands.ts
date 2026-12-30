import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { EpisodeVersion, TurnUpdate } from '@rps/shared';
import type { FileMemoryStore } from '../storage/fileStore.js';
import { CampaignBusy } from '../storage/campaignTransaction.js';
import type { AgentOrchestrator } from './orchestrator.js';

export const EpisodeVersionSchema = z.object({
  seasonId: z.string().min(1), arcId: z.string().min(1), episodeId: z.string().min(1), lastEntryId: z.string(),
});
const version = EpisodeVersionSchema;
function key(kind: string, expected: EpisodeVersion, payload: unknown) {
  return createHash('sha256').update(JSON.stringify([kind, expected, payload])).digest('hex');
}

export async function assertEpisodeVersion(store: FileMemoryStore, id: string, expected: EpisodeVersion) {
  const meta = await store.getCampaignMeta(id);
  const { seasonId: s, arcId: a, episodeId: e } = expected;
  if (meta.activeSeasonId !== s || meta.activeArcId !== a || meta.activeEpisodeId !== e) {
    throw new CampaignBusy('O episódio mudou. Recarregue a mesa.');
  }
  const episode = await store.getEpisode(id, s, a, e);
  const last = (await store.getTranscript(id, s, a, e, 1)).at(-1)?.id ?? '';
  if (episode.status !== 'active' || last !== expected.lastEntryId) {
    throw new CampaignBusy('Há um turno mais recente. Recarregue a mesa.');
  }
}
const check = assertEpisodeVersion;

export async function playCommand<T extends object>(store: FileMemoryStore, id: string, kind: string,
  body: unknown, fn: () => Promise<T>) {
  const expected = z.object({ expected: version }).parse(body).expected;
  return store.transact(id, async () => {
    const digest = key(kind, expected, body);
    const previous = await store.readRecord<T & { update: TurnUpdate }>(id, 'turns', digest);
    if (previous) return previous;
    await check(store, id, expected);
    const value = await fn();
    const { seasonId: s, arcId: a, episodeId: e } = expected;
    const { events: _events, ...timeline } = await store.getTimeline(id);
    const recent = await store.getTranscript(id, s, a, e, 4);
    const entries = recent.slice(recent.findIndex(t => t.id === expected.lastEntryId) + 1);
    const update: TurnUpdate = { timeline, entries, episode: await store.getEpisode(id, s, a, e) };
    const result = { ...value, update };
    await store.writeRecord(id, 'turns', digest, result);
    return result;
  });
}

export function closeCommand(store: FileMemoryStore, agents: AgentOrchestrator, id: string, body: unknown) {
  const { expected, playerDirectionNote } = z.object({
    expected: version, playerDirectionNote: z.string().default(''),
  }).parse(body);
  return store.transact(id, async () => {
    const digest = key('close', expected, playerDirectionNote);
    type Receipt = Omit<Awaited<ReturnType<AgentOrchestrator['endEpisodeAndRunPipeline']>>, 'snapshot'>;
    const receipt = await store.readRecord<Receipt>(id, 'closures', digest);
    if (receipt) return { ...receipt, snapshot: await store.getCampaignSnapshot(id) };
    await check(store, id, expected);
    const { snapshot, ...result } = await agents.endEpisodeAndRunPipeline(id, playerDirectionNote);
    await store.writeRecord(id, 'closures', digest, result);
    return { ...result, snapshot };
  });
}

export function checkpointCommand(store: FileMemoryStore, agents: AgentOrchestrator, id: string, body: unknown) {
  const { expected, throughEntryId } = z.object({
    expected: version, throughEntryId: z.string().min(1).optional(),
  }).parse(body);
  return store.transact(id, async () => {
    await check(store, id, expected);
    const result = await agents.runScm(id, throughEntryId);
    return { ...result, snapshot: await store.getCampaignSnapshot(id) };
  });
}
