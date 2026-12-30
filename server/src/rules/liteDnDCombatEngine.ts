import crypto from 'node:crypto';
import {
  formatDiceSpec,
  getLiteDnDAttackDamage,
  getLiteDnDConstitution,
  getLiteDnDEnemyStats,
  liteDnDModifier,
  LITE_DND_DEFEND_AC_BONUS,
  LITE_DND_HEAL_DC,
  type CombatTargetTracker,
  type DiceSpec,
  type LiteDnDCombatResolution,
  type LiteDnDEnemyAttack,
  type LiteDnDPlayerSheet,
  type LiteDnDRollResult,
  type LiteDnDTargetHit,
  type SceneMode,
} from '@rps/shared';
import type { CombatRandomIntFn } from './combatEngine.js';

const defaultRandomInt: CombatRandomIntFn = (min, max) => crypto.randomInt(min, max + 1);

export interface ResolveLiteDnDCombatInput {
  player: LiteDnDPlayerSheet;
  trackers: CombatTargetTracker[];
  roll: LiteDnDRollResult;
  rng?: CombatRandomIntFn;
}

export interface ResolveLiteDnDCombatOutput {
  resolution: LiteDnDCombatResolution;
  nextTrackers: CombatTargetTracker[];
  nextPlayer: LiteDnDPlayerSheet;
}

const isAlive = (t: CombatTargetTracker): boolean => t.status !== 'defeated' && t.status !== 'retreated';

export function isLiteDnDCombatRoll(roll: LiteDnDRollResult): boolean {
  return (roll.combatAction ?? 'none') !== 'none' || Boolean(roll.triggerEnemyCounterAttack);
}

function rollDamage(spec: DiceSpec, critical: boolean, rng: CombatRandomIntFn): { dice: number[]; total: number; formula: string } {
  const rolled: DiceSpec = { ...spec, count: critical ? spec.count * 2 : spec.count };
  const dice = Array.from({ length: rolled.count }, () => rng(1, rolled.sides));
  return {
    dice,
    total: Math.max(1, dice.reduce((sum, d) => sum + d, 0) + rolled.bonus),
    formula: formatDiceSpec(rolled),
  };
}

function selectTargets(trackers: CombatTargetTracker[], roll: LiteDnDRollResult): CombatTargetTracker[] {
  const alive = trackers.filter(isAlive);
  if (!roll.areaAttack) return alive.filter((t) => t.id === roll.targetId);
  const engaged = alive.filter((t) => t.engaged !== false);
  return engaged.length > 0 ? engaged : alive;
}

export function resolveLiteDnDCombatTurn({
  player,
  trackers,
  roll,
  rng = defaultRandomInt,
}: ResolveLiteDnDCombatInput): ResolveLiteDnDCombatOutput {
  const action = roll.combatAction ?? 'none';
  const nextTrackers = structuredClone(trackers);
  const hpBefore = Math.max(0, player.hp.current);
  const critical = roll.isCriticalSuccess;
  const targetHits: LiteDnDTargetHit[] = [];
  let effect: { dice: number[]; total: number; formula: string } | null = null;
  let healedHp = 0;

  if (action === 'attack') {
    const targets = selectTargets(nextTrackers, roll);
    const lands = (t: CombatTargetTracker): boolean =>
      critical || (!roll.isCriticalFailure && roll.total >= getLiteDnDEnemyStats(t.threatLevel).ac);
    if (targets.some(lands)) {
      effect = rollDamage(getLiteDnDAttackDamage(player, roll.attribute), critical, rng);
    }
    for (const target of targets) {
      const hit = lands(target);
      const hpMax = target.requiredSuccesses;
      const taken = Math.min(hpMax, target.currentSuccesses);
      const fullDamage = hit && effect ? effect.total : 0;
      const damage = roll.areaAttack && hit ? Math.max(1, Math.floor(fullDamage / 2)) : fullDamage;
      if (hit) {
        target.currentSuccesses = Math.min(hpMax, taken + damage);
        target.status =
          target.currentSuccesses >= hpMax
            ? 'defeated'
            : target.currentSuccesses >= Math.ceil(hpMax / 2)
              ? 'staggered'
              : target.status;
      }
      targetHits.push({
        targetId: target.id,
        targetName: target.name,
        ac: getLiteDnDEnemyStats(target.threatLevel).ac,
        hit,
        damage,
        hpBefore: hpMax - taken,
        hpAfter: hpMax - Math.min(hpMax, target.currentSuccesses),
        hpMax,
        newStatus: target.status,
        defeatedNow: target.status === 'defeated',
      });
    }
  } else if (action === 'heal' && !roll.isCriticalFailure && (critical || roll.total >= (roll.dc ?? LITE_DND_HEAL_DC))) {
    const bonus = Math.max(0, liteDnDModifier(getLiteDnDConstitution(player.attributes))) + player.level;
    effect = rollDamage({ count: 1, sides: 8, bonus }, critical, rng);
    healedHp = Math.min(Math.max(0, player.hp.max - hpBefore), effect.total);
  }

  const effectiveAc =
    action === 'defend' ? Math.max(player.ac + LITE_DND_DEFEND_AC_BONUS, roll.total) : player.ac;
  const enemyAttacks: LiteDnDEnemyAttack[] = nextTrackers
    .filter((t) => isAlive(t) && t.engaged !== false)
    .map((enemy) => {
      const stats = getLiteDnDEnemyStats(enemy.threatLevel);
      const d20 = rng(1, 20);
      const total = d20 + stats.attackBonus;
      const enemyCritical = d20 === 20;
      const hit = enemyCritical || (d20 !== 1 && total >= effectiveAc);
      const damage = hit ? rollDamage(stats.damage, enemyCritical, rng) : null;
      return {
        targetId: enemy.id,
        targetName: enemy.name,
        threatLevel: enemy.threatLevel,
        d20,
        attackBonus: stats.attackBonus,
        total,
        hit,
        critical: enemyCritical,
        damageFormula: damage?.formula ?? formatDiceSpec(stats.damage),
        damageDice: damage?.dice ?? [],
        damage: damage?.total ?? 0,
      };
    });

  const damageTaken = enemyAttacks.reduce((sum, a) => sum + a.damage, 0);
  const hpAfter = Math.max(0, hpBefore + healedHp - damageTaken);

  return {
    nextTrackers,
    nextPlayer: { ...structuredClone(player), hp: { ...player.hp, current: hpAfter } },
    resolution: {
      action,
      areaAttack: Boolean(roll.areaAttack),
      critical,
      ...(effect ? { effectFormula: effect.formula } : {}),
      effectDice: effect?.dice ?? [],
      targetHits,
      healedHp,
      playerAc: player.ac,
      effectiveAc,
      enemyAttacks,
      damageTaken,
      playerHpBefore: hpBefore,
      playerHpAfter: hpAfter,
      playerMaxHp: player.hp.max,
      playerDown: hpAfter === 0,
    },
  };
}

function targetStatusLabel(hit: LiteDnDTargetHit): string {
  if (hit.newStatus === 'defeated') return 'DERROTADO';
  return hit.newStatus === 'staggered' ? 'Abalado' : 'De pé';
}

function describeEnemyAttack(attack: LiteDnDEnemyAttack, ac: number): string {
  const roll = `1d20+${attack.attackBonus} = ${attack.total} vs CA ${ac}`;
  if (!attack.hit) return `${attack.targetName}: ${roll} → errou`;
  return `${attack.targetName}: ${roll} → ${attack.critical ? 'CRÍTICO' : 'acertou'}, ${attack.damage} de dano (${attack.damageFormula})`;
}

export function formatLiteDnDCombatSummary(res: LiteDnDCombatResolution): string {
  const parts: string[] = [];
  if (res.action === 'attack') {
    const hits = res.targetHits.map((t) =>
      t.hit
        ? `${t.targetName} -${t.damage} PV (${t.hpAfter}/${t.hpMax} · ${targetStatusLabel(t)})`
        : `${t.targetName} errou (CA ${t.ac})`
    );
    parts.push(`⚔ Ataque${res.areaAttack ? ' (Área)' : ''}: ${hits.join(' ; ')}`);
  } else if (res.action === 'heal') {
    parts.push(`💚 Recuperação: +${res.healedHp} PV`);
  } else if (res.action === 'defend') {
    parts.push(`🛡 Defesa: CA ${res.effectiveAc} neste turno`);
  }
  if (res.enemyAttacks.length > 0) {
    parts.push(`🔥 Contra-ataque: ${res.enemyAttacks.map((a) => describeEnemyAttack(a, res.effectiveAc)).join(' | ')}`);
  }
  parts.push(
    res.playerDown
      ? `💀 PV ZERADO (0/${res.playerMaxHp}) — PROTAGONISTA INCAPACITADO!`
      : `❤️ PV: ${res.playerHpBefore}→${res.playerHpAfter}/${res.playerMaxHp}`
  );
  return parts.join(' || ');
}

export function formatLiteDnDCombatForNarrator(
  res: LiteDnDCombatResolution,
  sceneMode: SceneMode,
  playerName: string
): string {
  const lines: string[] = [`[RESOLUÇÃO DE COMBATE CALCULADA PELO SERVIDOR — OBEDEÇA ESTES NÚMEROS EXATOS!]`];
  if (res.action === 'attack') {
    for (const t of res.targetHits) {
      lines.push(
        t.hit
          ? `- Ação do jogador (${res.areaAttack ? 'Ataque em Área' : 'Ataque'}): ${res.critical ? 'ACERTO CRÍTICO em' : 'acertou'} ${t.targetName}, ${t.damage} de dano → PV JÁ ATUALIZADO: ${t.hpBefore} → ${t.hpAfter}/${t.hpMax} (${t.defeatedNow ? 'DERROTADO AGORA, cai antes de revidar' : targetStatusLabel(t)}).`
          : `- Ação do jogador: errou ${t.targetName} (CA ${t.ac}); nenhum dano.`
      );
    }
  } else if (res.action === 'heal') {
    lines.push(
      res.healedHp > 0
        ? `- Ação do jogador (Recuperação): recuperou ${res.healedHp} PV.`
        : `- Ação do jogador (Recuperação): não recuperou PV.`
    );
  } else if (res.action === 'defend') {
    lines.push(`- Ação do jogador (Defesa): CA ${res.effectiveAc} contra os ataques deste turno (normal: ${res.playerAc}).`);
  }
  if (res.enemyAttacks.length > 0) {
    lines.push(`- Ataques automáticos dos inimigos contra ${playerName}:`);
    for (const attack of res.enemyAttacks) lines.push(`  • ${describeEnemyAttack(attack, res.effectiveAc)}.`);
  } else {
    lines.push(`- Nenhum inimigo engajado contra-atacou neste turno.`);
  }
  lines.push(`- PV de ${playerName}: ${res.playerHpBefore} → ${res.playerHpAfter}/${res.playerMaxHp} (dano recebido: ${res.damageTaken}).`);
  if (res.playerDown) {
    lines.push(
      sceneMode === 'combat'
        ? `💀 PROTAGONISTA INCAPACITADO (0 PV) EM COMBATE REAL: risco letal imediato; narre ${playerName} caindo incapacitado ou à beira da morte.`
        : `💀 PROTAGONISTA INCAPACITADO (0 PV): nocaute não-letal; ${playerName} desaba e o confronto é interrompido.`
    );
  }
  lines.push(
    `REGRA DE PLACAR: o servidor JÁ aplicou o dano do jogador, os ataques inimigos e os PV acima. NÃO emita "addDamage" para o ataque do jogador em <COMBAT_UPDATE>.`
  );
  return lines.join('\n');
}
