import { z } from 'zod';
import { LiteDnDRollInputSchema, YzeRollInputSchema, type RollResult } from '@rps/shared';
import type { FileMemoryStore } from '../storage/fileStore.js';
import { rollLiteDnD, rollYze, pushYzeRoll } from './diceEngine.js';

const inputSchema = z.discriminatedUnion('system', [LiteDnDRollInputSchema, YzeRollInputSchema]);

export class RollSession {
  constructor(private store: FileMemoryStore) {}

  private async current(id: string) {
    const meta = await this.store.getCampaignMeta(id);
    const { activeSeasonId: s, activeArcId: a, activeEpisodeId: e } = meta;
    if (!s || !a || !e) throw new Error('Nenhum episódio ativo.');
    const episode = await this.store.getEpisode(id, s, a, e);
    if (episode.status !== 'active') throw new Error('O episódio não está ativo.');
    return { meta, episode };
  }

  async pending(id: string, rollId: string) {
    const { episode } = await this.current(id);
    const roll = episode.stagedRoll;
    if (!roll || roll.id !== rollId) throw new Error('Rolagem ausente ou já confirmada.');
    if (roll.requestId && roll.requestId !== episode.pendingRollRequest?.id) {
      throw new Error('O pedido mudou. Recarregue a mesa.');
    }
    return { episode, roll };
  }

  roll(id: string, raw: unknown): Promise<RollResult> {
    return this.store.transact(id, async () => {
      const input = inputSchema.parse(raw);
      const { meta, episode } = await this.current(id);
      if (input.system !== meta.system) throw new Error('Sistema de rolagem incompatível.');
      if (input.requestId && episode.pendingRollRequest?.id !== input.requestId) throw new Error('O pedido mudou.');
      if (episode.stagedRoll) return episode.stagedRoll;
      if (input.attribute) {
        const player = await this.store.getPlayer(id);
        if (!Object.hasOwn(player.attributes, input.attribute)) throw new Error('Atributo inválido.');
      }
      const result = input.system === 'lite_dnd' ? rollLiteDnD(input) : rollYze(input);
      await this.store.saveEpisode(id, { ...episode, stagedRoll: result });
      return result;
    });
  }

  push(id: string, rollId: string, applyTrauma: boolean) {
    return this.store.transact(id, async () => {
      const { episode, roll } = await this.pending(id, rollId);
      if (roll.system !== 'hero_world_yze') throw new Error('Push disponível apenas em YZE.');
      if (roll.pushed) return roll;
      const pushed = pushYzeRoll(roll);
      if (applyTrauma && (pushed.baseBanes || pushed.powerBanes)) {
        const player = await this.store.getPlayer(id);
        if (player.system !== 'hero_world_yze') throw new Error('Ficha incompatível.');
        if (pushed.attribute && pushed.baseBanes) {
          const attr = player.attributes[pushed.attribute];
          if (!attr) throw new Error('Atributo removido. Confira a ficha.');
          attr.current = Math.max(0, attr.current - pushed.baseBanes);
        }
        player.stress += pushed.powerBanes;
        await this.store.savePlayer(id, player);
      }
      await this.store.saveEpisode(id, { ...episode, stagedRoll: pushed });
      await this.store.writeRecord(id, 'pushes', rollId, { result: pushed, applyTrauma });
      return pushed;
    });
  }

  discard(id: string, rollId: string) {
    return this.store.transact(id, async () => {
      const { episode } = await this.pending(id, rollId);
      await this.store.saveEpisode(id, { ...episode, stagedRoll: undefined });
    });
  }
}
