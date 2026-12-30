import { z } from 'zod';
import {
  getLiteDnDEnemyStats,
  LITE_DND_HEAL_DC,
  LiteDnDRollInputSchema,
  YzeRollInputSchema,
  type CombatTargetTracker,
  type LiteDnDRollInput,
  type RollResult,
} from '@rps/shared';
import type { FileMemoryStore } from '../storage/fileStore.js';
import { rollLiteDnD, rollYze, pushYzeRoll } from './diceEngine.js';

const inputSchema = z.discriminatedUnion('system', [LiteDnDRollInputSchema, YzeRollInputSchema]);

function prepareLiteDnDCombatInput(input: LiteDnDRollInput, trackers: CombatTargetTracker[]): LiteDnDRollInput {
  const action = input.combatAction ?? 'none';
  if (action === 'none') return input;
  const combatInput: LiteDnDRollInput = { ...input, formula: undefined };
  if (action === 'heal') return { ...combatInput, dc: input.dc ?? LITE_DND_HEAL_DC };
  if (action === 'defend') return { ...combatInput, dc: undefined };
  const alive = trackers.filter((t) => t.status !== 'defeated' && t.status !== 'retreated');
  if (input.areaAttack && alive.length > 0) {
    return { ...combatInput, dc: undefined, targetId: undefined, targetName: undefined };
  }
  const target = input.targetId ? alive.find((t) => t.id === input.targetId) : alive[0];
  if (!target) throw new Error('Escolha um inimigo ativo do placar para atacar.');
  return {
    ...combatInput,
    dc: getLiteDnDEnemyStats(target.threatLevel).ac,
    targetId: target.id,
    targetName: target.name,
  };
}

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
      const heroPointsToSpend = input.system === 'hero_world_yze' ? (input.heroPointsSpent ?? 0) : 0;
      if (input.attribute || heroPointsToSpend > 0) {
        const player = await this.store.getPlayer(id);
        if (input.attribute && !Object.hasOwn(player.attributes, input.attribute)) throw new Error('Atributo inválido.');
        if (heroPointsToSpend > 0) {
          if (player.system !== 'hero_world_yze') throw new Error('Pontos Heroicos disponíveis apenas em Year Zero Engine.');
          if (player.heroPoints < heroPointsToSpend) {
            throw new Error(`Pontos Heroicos insuficientes (saldo: ${player.heroPoints}).`);
          }
          player.heroPoints -= heroPointsToSpend;
          await this.store.savePlayer(id, player);
        }
      }
      let normalizedInput = input;
      if (input.system === 'hero_world_yze') {
        const availableAdv = Math.max(0, episode.combatAdvantageDice ?? 0);
        const clampedAdv = Math.min(availableAdv, Math.max(0, input.advantageDiceUsed ?? 0));
        const matchedTarget = input.targetId
          ? (episode.combatTrackers ?? []).find((t) => t.id === input.targetId)
          : undefined;
        normalizedInput = {
          ...input,
          ...(clampedAdv > 0 ? { advantageDiceUsed: clampedAdv } : { advantageDiceUsed: undefined }),
          ...(matchedTarget && !input.targetName ? { targetName: matchedTarget.name } : {}),
        };
      }
      if (input.system === 'lite_dnd') {
        normalizedInput = prepareLiteDnDCombatInput(input, episode.combatTrackers ?? []);
      }
      const result = normalizedInput.system === 'lite_dnd' ? rollLiteDnD(normalizedInput) : rollYze(normalizedInput);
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
      let appliedAttributeDamage = 0;
      let appliedStressGain = 0;
      if (applyTrauma && (pushed.baseBanes || pushed.powerBanes)) {
        const player = await this.store.getPlayer(id);
        if (player.system !== 'hero_world_yze') throw new Error('Ficha incompatível.');
        if (pushed.attribute && pushed.baseBanes) {
          const attr = player.attributes[pushed.attribute];
          if (!attr) throw new Error('Atributo removido. Confira a ficha.');
          const prevCurrent = attr.current;
          attr.current = Math.max(0, prevCurrent - pushed.baseBanes);
          appliedAttributeDamage = prevCurrent - attr.current;
        }
        if (pushed.powerBanes > 0) {
          player.stress += pushed.powerBanes;
          appliedStressGain = pushed.powerBanes;
        }
        await this.store.savePlayer(id, player);
      }
      await this.store.saveEpisode(id, { ...episode, stagedRoll: pushed });
      await this.store.writeRecord(id, 'pushes', rollId, {
        result: pushed,
        applyTrauma,
        appliedAttributeDamage,
        appliedStressGain,
      });
      return pushed;
    });
  }

  spendHeroPoint(id: string, rollId: string, count = 1) {
    return this.store.transact(id, async () => {
      const spend = Math.max(1, Math.min(5, Math.floor(count)));
      const { episode, roll } = await this.pending(id, rollId);
      if (roll.system !== 'hero_world_yze') {
        throw new Error('Pontos Heroicos disponíveis apenas em Year Zero Engine.');
      }
      const player = await this.store.getPlayer(id);
      if (player.system !== 'hero_world_yze') throw new Error('Ficha incompatível.');
      if (player.heroPoints < spend) {
        throw new Error(`Pontos Heroicos insuficientes (saldo: ${player.heroPoints}).`);
      }
      player.heroPoints -= spend;
      await this.store.savePlayer(id, player);
      const updated: RollResult = {
        ...roll,
        heroicSuccesses: (roll.heroicSuccesses ?? 0) + spend,
        successes: roll.successes + spend,
        timestamp: new Date().toISOString(),
      };
      await this.store.saveEpisode(id, { ...episode, stagedRoll: updated });
      return updated;
    });
  }

  negatePushBanes(id: string, rollId: string) {
    return this.store.transact(id, async () => {
      const { episode, roll } = await this.pending(id, rollId);
      if (roll.system !== 'hero_world_yze') {
        throw new Error('Absorção heroica disponível apenas em Year Zero Engine.');
      }
      if (!roll.pushed || (roll.baseBanes === 0 && roll.powerBanes === 0)) {
        throw new Error('Esta rolagem não possui complicações de Push para absorver.');
      }
      if (roll.banesNegated) return roll;

      const player = await this.store.getPlayer(id);
      if (player.system !== 'hero_world_yze') throw new Error('Ficha incompatível.');
      if (player.heroPoints < 1) {
        throw new Error('Pontos Heroicos insuficientes para absorver as complicações.');
      }
      player.heroPoints -= 1;

      // If trauma/stress was applied during push, reverse ONLY the exact amount that was actually applied
      const pushRecord = await this.store.readRecord<{
        applyTrauma?: boolean;
        appliedAttributeDamage?: number;
        appliedStressGain?: number;
      }>(id, 'pushes', rollId);
      if (pushRecord?.applyTrauma) {
        const attrToRestore = pushRecord.appliedAttributeDamage ?? roll.baseBanes;
        const stressToRestore = pushRecord.appliedStressGain ?? roll.powerBanes;
        if (roll.attribute && attrToRestore > 0) {
          const attr = player.attributes[roll.attribute];
          if (attr) {
            attr.current = Math.min(attr.max, attr.current + attrToRestore);
          }
        }
        if (stressToRestore > 0) {
          player.stress = Math.max(0, player.stress - stressToRestore);
        }
      }
      await this.store.savePlayer(id, player);

      const updated: RollResult = {
        ...roll,
        banesNegated: true,
        timestamp: new Date().toISOString(),
      };
      await this.store.saveEpisode(id, { ...episode, stagedRoll: updated });
      return updated;
    });
  }

  applySelectedStunts(id: string, rollId: string, selectedStunts: string[]) {
    return this.store.transact(id, async () => {
      const { episode, roll } = await this.pending(id, rollId);
      if (roll.system !== 'hero_world_yze') return roll;
      const maxStunts = Math.max(0, roll.successes - 1);
      const cleaned = selectedStunts.map((s) => s.trim()).filter(Boolean).slice(0, maxStunts);
      if (cleaned.length === 0) return roll;

      // Apply mechanical Stress recovery if player chose "Recuperar Fôlego (-1 Stress)"
      const prevBreathCount = (roll.selectedStunts ?? []).filter((s) => s.includes('-1 Stress')).length;
      const nextBreathCount = cleaned.filter((s) => s.includes('-1 Stress')).length;
      const deltaRelief = nextBreathCount - prevBreathCount;
      if (deltaRelief > 0) {
        const player = await this.store.getPlayer(id);
        if (player.system === 'hero_world_yze' && player.stress > 0) {
          player.stress = Math.max(0, player.stress - deltaRelief);
          await this.store.savePlayer(id, player);
        }
      }

      const updated: RollResult = { ...roll, selectedStunts: cleaned };
      await this.store.saveEpisode(id, { ...episode, stagedRoll: updated });
      return updated;
    });
  }

  discard(id: string, rollId: string) {
    return this.store.transact(id, async () => {
      const { episode } = await this.current(id);
      const roll = episode.stagedRoll;
      if (!roll || roll.id !== rollId) {
        throw new Error('Rolagem ausente ou já confirmada.');
      }
      const wasOrphaned = Boolean(roll.requestId && roll.requestId !== episode.pendingRollRequest?.id);
      const pushRecord = await this.store.readRecord<{
        applyTrauma?: boolean;
        appliedAttributeDamage?: number;
        appliedStressGain?: number;
      }>(id, 'pushes', rollId);
      await this.store.saveEpisode(id, { ...episode, stagedRoll: undefined });
      const banesNegated = roll.system === 'hero_world_yze' && Boolean(roll.banesNegated);
      return {
        ok: true,
        discardedRollId: rollId,
        wasOrphaned,
        retainedCosts: {
          attributeDamage: !banesNegated && pushRecord?.applyTrauma ? (pushRecord.appliedAttributeDamage ?? 0) : 0,
          stressGain: !banesNegated && pushRecord?.applyTrauma ? (pushRecord.appliedStressGain ?? 0) : 0,
          heroPointsSpent:
            roll.system === 'hero_world_yze'
              ? (roll.heroicSuccesses ?? 0) + (banesNegated ? 1 : 0)
              : 0,
        },
      };
    });
  }
}
