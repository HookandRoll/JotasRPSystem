import crypto from 'node:crypto';
import {
  computeYzeCombatMaxHp,
  type CombatTargetHitSummary,
  type CombatTargetTracker,
  type CombatTurnResolution,
  type EnemyCounterRoll,
  type Episode,
  type SceneMode,
  type YzePlayerSheet,
  type YzeRollResult,
} from '@rps/shared';

export type CombatRandomIntFn = (min: number, max: number) => number;
const defaultCombatRandomInt: CombatRandomIntFn = (min, max) => crypto.randomInt(min, max + 1);

export const YZE_HEAL_HP_PER_SUCCESS = 2;
export const YZE_CONTROL_STUNT_PENALTY_DICE = 2;
export const ENEMY_COUNTER_BONUS_DICE = 2;

export interface ParsedYzeStuntCounts {
  extraDamage: number;
  knockdown: number;
  grapple: number;
  cover: number;
  advantage: number;
  info: number;
  breath: number;
}

export function countYzeSelectedStunts(selectedStunts?: string[]): ParsedYzeStuntCounts {
  const counts: ParsedYzeStuntCounts = {
    extraDamage: 0,
    knockdown: 0,
    grapple: 0,
    cover: 0,
    advantage: 0,
    info: 0,
    breath: 0,
  };
  for (const raw of selectedStunts ?? []) {
    const s = raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    if (/dano|impacto extra/.test(s)) counts.extraDamage += 1;
    else if (/derrubar|desarmar/.test(s)) counts.knockdown += 1;
    else if (/agarrar|imobilizar/.test(s)) counts.grapple += 1;
    else if (/reposicionar|cobertura/.test(s)) counts.cover += 1;
    else if (/vantagem|\+1d6/.test(s)) counts.advantage += 1;
    else if (/informa|detalhe extra/.test(s)) counts.info += 1;
    else if (/folego|-1 stress/.test(s)) counts.breath += 1;
  }
  return counts;
}

export function isDeterministicCombatRoll(roll: YzeRollResult): boolean {
  const action = roll.combatAction ?? 'none';
  return action !== 'none' || Boolean(roll.triggerEnemyCounterAttack);
}

export interface ResolveYzeCombatInput {
  player: YzePlayerSheet;
  episode: Episode;
  roll: YzeRollResult;
  rng?: CombatRandomIntFn;
}

export interface ResolveYzeCombatOutput {
  resolution: CombatTurnResolution;
  nextTrackers: CombatTargetTracker[];
  nextPlayer: YzePlayerSheet;
  nextPlayerCombatHp: number;
  nextCombatAdvantageDice: number;
  playerChanged: boolean;
}

/**
 * Deterministic Year Zero Engine combat turn resolver executed ONCE at roll commit time:
 * 1. Resolves player action (attack / heal / defend / narrative) & mechanical stunts.
 * 2. Rolls pure base d6 counter-attacks ((Threat Tier + 2) d6) for each alive, engaged enemy.
 *    Enemies defeated by the player's attack this turn do NOT counter-attack.
 * 3. Applies net enemy hits against protagonist single-bar Combat HP (`2*CON + max(FOR,AGI) + 2*Vigor`).
 *    When Combat HP reaches 0: protagonist falls Incapacitated / Dying (playerBroken = true).
 */
export function resolveYzeCombatTurn({
  player,
  episode,
  roll,
  rng = defaultCombatRandomInt,
}: ResolveYzeCombatInput): ResolveYzeCombatOutput {
  const action = roll.combatAction ?? 'none';
  const stunts = countYzeSelectedStunts(roll.selectedStunts);
  const hpSpec = computeYzeCombatMaxHp(player);
  const nextPlayer: YzePlayerSheet = structuredClone(player);
  const nextTrackers: CombatTargetTracker[] = (episode.combatTrackers ?? []).map((t) => ({
    ...t,
    ...(t.conditions ? { conditions: [...t.conditions] } : {}),
  }));

  const hpBefore =
    episode.playerCombatHp !== undefined
      ? Math.min(hpSpec.maxHp, Math.max(0, episode.playerCombatHp))
      : hpSpec.maxHp;
  let hpWorking = hpBefore;

  const targetHits: CombatTargetHitSummary[] = [];
  const defeatedThisTurnIds = new Set<string>();
  const controlPenalizedTargetIds = new Set<string>();
  const controlPenaltyDice = (stunts.knockdown + stunts.grapple) * YZE_CONTROL_STUNT_PENALTY_DICE;

  // Step 1: Player action resolution
  let healedHp = 0;
  let defenseBlocks = 0;

  if (action === 'attack') {
    const aliveTrackers = nextTrackers.filter((t) => t.status !== 'defeated' && t.status !== 'retreated');
    let selectedTargets: CombatTargetTracker[] = [];
    if (roll.areaAttack) {
      const engagedAlive = aliveTrackers.filter((t) => t.engaged !== false);
      selectedTargets = engagedAlive.length > 0 ? engagedAlive : aliveTrackers;
    } else if (roll.targetId) {
      const exact = nextTrackers.find((t) => t.id === roll.targetId);
      if (exact && exact.status !== 'defeated' && exact.status !== 'retreated') {
        selectedTargets = [exact];
      }
    } else if (aliveTrackers.length > 0) {
      selectedTargets = [aliveTrackers[0]];
    }

    const totalAppliedPerTarget = roll.successes > 0 ? roll.successes + stunts.extraDamage : 0;
    const appliedConditions: string[] = [];
    if (roll.successes > 0 && stunts.knockdown > 0) appliedConditions.push('Derrubado/Desarmado');
    if (roll.successes > 0 && stunts.grapple > 0) appliedConditions.push('Imobilizado');

    for (const target of selectedTargets) {
      const previousSuccesses = target.currentSuccesses;
      const newSuccesses = previousSuccesses + totalAppliedPerTarget;
      const newStatus: CombatTargetTracker['status'] =
        newSuccesses >= target.requiredSuccesses
          ? 'defeated'
          : newSuccesses >= Math.ceil(target.requiredSuccesses / 2)
            ? 'staggered'
            : 'active';
      const defeatedNow = target.status !== 'defeated' && newStatus === 'defeated';

      target.currentSuccesses = newSuccesses;
      target.status = newStatus;

      if (appliedConditions.length > 0) {
        const curConds = new Set(target.conditions ?? []);
        for (const c of appliedConditions) curConds.add(c);
        target.conditions = [...curConds];
      }

      if (defeatedNow) {
        defeatedThisTurnIds.add(target.id);
      }
      if (roll.successes > 0 && controlPenaltyDice > 0) {
        controlPenalizedTargetIds.add(target.id);
      }

      targetHits.push({
        targetId: target.id,
        targetName: target.name,
        successesApplied: totalAppliedPerTarget,
        previousSuccesses,
        newSuccesses,
        requiredSuccesses: target.requiredSuccesses,
        newStatus,
        defeatedNow,
        appliedConditions: [...appliedConditions],
      });
    }
  } else if (action === 'heal') {
    if (roll.successes > 0 && hpWorking < hpSpec.maxHp) {
      const rawHeal = roll.successes * YZE_HEAL_HP_PER_SUCCESS;
      healedHp = Math.min(hpSpec.maxHp - hpWorking, rawHeal);
      hpWorking += healedHp;
    }
  } else if (action === 'defend') {
    defenseBlocks = roll.successes;
    // If defending against a highlighted enemy with control stunts, apply penalty to that target too
    if (roll.successes > 0 && controlPenaltyDice > 0 && roll.targetId) {
      controlPenalizedTargetIds.add(roll.targetId);
    }
  }

  // Step 2: Enemy Counter-Attack Rolls (pure Threat Tier base d6 for every alive, engaged enemy)
  const enemyRolls: EnemyCounterRoll[] = [];
  let totalEnemyHitsRaw = 0;

  for (const tracker of nextTrackers) {
    if (tracker.status === 'retreated') continue;
    if (defeatedThisTurnIds.has(tracker.id)) {
      enemyRolls.push({
        targetId: tracker.id,
        targetName: tracker.name,
        threatLevel: tracker.threatLevel,
        baseDice: 0,
        penaltyDice: 0,
        dice: [],
        hits: 0,
        skippedReason: 'Derrotado antes de contra-atacar',
      });
      continue;
    }
    if (tracker.status === 'defeated') continue;
    if (tracker.engaged === false) continue;

    const rawEnemyPool = tracker.threatLevel + ENEMY_COUNTER_BONUS_DICE;
    const penaltyDice = controlPenalizedTargetIds.has(tracker.id)
      ? Math.min(rawEnemyPool, controlPenaltyDice)
      : 0;
    const baseDice = Math.max(0, rawEnemyPool - penaltyDice);
    const dice: number[] = [];
    for (let i = 0; i < baseDice; i++) {
      dice.push(rng(1, 6));
    }
    const hits = dice.filter((d) => d === 6).length;
    totalEnemyHitsRaw += hits;

    enemyRolls.push({
      targetId: tracker.id,
      targetName: tracker.name,
      threatLevel: tracker.threatLevel,
      baseDice,
      penaltyDice,
      dice,
      hits,
      ...(baseDice === 0 && penaltyDice > 0 ? { skippedReason: 'Neutralizado por stunt neste turno' } : {}),
    });
  }

  // Step 3: Mitigate & Apply Enemy Damage to Protagonist Single-Bar Combat HP (0 HP -> Incapacitated / Dying!)
  const actualDefenseBlocked = Math.min(totalEnemyHitsRaw, defenseBlocks);
  const afterDefenseHits = Math.max(0, totalEnemyHitsRaw - actualDefenseBlocked);
  const actualCoverBlocked = Math.min(afterDefenseHits, stunts.cover);
  const netEnemyHitsTaken = Math.max(0, afterDefenseHits - actualCoverBlocked);

  const hpAfter = Math.max(0, Math.min(hpSpec.maxHp, hpWorking - netEnemyHitsTaken));
  const heavyBlowTriggered = false;
  const stressAdded = 0;
  const playerBroken = netEnemyHitsTaken > 0 && hpAfter <= 0;
  const playerChanged = false;

  // Step 4: Advantage Dice Bookkeeping (consume used, grant newly won)
  const currentAdv = Math.max(0, episode.combatAdvantageDice ?? 0);
  const advantageConsumedDice = Math.min(currentAdv, Math.max(0, roll.advantageDiceUsed ?? 0));
  const nextCombatAdvantageDice = Math.min(6, Math.max(0, currentAdv - advantageConsumedDice) + stunts.advantage);

  const resolution: CombatTurnResolution = {
    action,
    areaAttack: Boolean(roll.areaAttack),
    targetHits,
    healedHp,
    defenseBlockedHits: actualDefenseBlocked,
    coverBlockedHits: actualCoverBlocked,
    advantageGrantedDice: stunts.advantage,
    advantageConsumedDice,
    infoStuntCount: stunts.info,
    enemyRolls,
    totalEnemyHitsRaw,
    netEnemyHitsTaken,
    playerHpBefore: hpBefore,
    playerHpAfter: hpAfter,
    playerMaxHp: hpSpec.maxHp,
    heavyBlowTriggered,
    stressAdded,
    playerBroken,
  };

  return {
    resolution,
    nextTrackers,
    nextPlayer,
    nextPlayerCombatHp: hpAfter,
    nextCombatAdvantageDice,
    playerChanged,
  };
}

export function formatCombatResolutionSummaryLine(res: CombatTurnResolution): string {
  const parts: string[] = [];

  if (res.action === 'attack') {
    if (res.targetHits.length > 0) {
      const hitStr = res.targetHits
        .map((t) => {
          const st =
            t.defeatedNow
              ? 'DERROTADO!'
              : t.newStatus === 'staggered'
                ? 'Abalado'
                : 'De pé';
          const cond = t.appliedConditions.length > 0 ? ` [${t.appliedConditions.join(', ')}]` : '';
          return `${t.targetName} +${t.successesApplied} (${t.newSuccesses}/${t.requiredSuccesses} · ${st})${cond}`;
        })
        .join(' ; ');
      parts.push(`⚔ Ataque${res.areaAttack ? ' (Área)' : ''}: ${hitStr}`);
    }
  } else if (res.action === 'heal') {
    parts.push(res.healedHp > 0 ? `💚 Regeneração: +${res.healedHp} HP` : `💚 Regeneração: +0 HP`);
  } else if (res.action === 'defend') {
    parts.push(`🛡 Defesa: ${res.defenseBlockedHits} acerto(s) bloqueado(s)`);
  }

  if (res.coverBlockedHits > 0) {
    parts.push(`Cobertura bloqueou -${res.coverBlockedHits} acerto(s)`);
  }
  if (res.advantageGrantedDice > 0) {
    parts.push(`Vantagem: +${res.advantageGrantedDice}d6 na próxima ação`);
  }

  if (res.enemyRolls.length > 0) {
    const enemyStr = res.enemyRolls
      .map((e) => {
        if (e.skippedReason) return `${e.targetName} (${e.skippedReason})`;
        const pen = e.penaltyDice > 0 ? ` [-${e.penaltyDice}d6 stunt]` : '';
        return `${e.targetName} (${e.baseDice}d6${pen}: [${e.dice.join(',')}] → ${e.hits} acerto${e.hits === 1 ? '' : 's'})`;
      })
      .join(' | ');
    parts.push(`🔥 Contra-ataque: ${enemyStr}`);
  }

  if (res.playerBroken) {
    parts.push(`💀 HP ZERADO (${res.playerHpAfter}/${res.playerMaxHp}) — PROTAGONISTA INCAPACITADO / MORRENDO!`);
  } else {
    parts.push(`❤️ HP Combate: ${res.playerHpBefore}→${res.playerHpAfter}/${res.playerMaxHp}`);
  }

  return parts.join(' || ');
}

export function formatCombatResolutionForNarrator(
  res: CombatTurnResolution,
  sceneMode: SceneMode,
  playerName: string
): string {
  const lines: string[] = [
    `[RESOLUÇÃO DE COMBATE CALCULADA PELO SERVIDOR — OBEDEÇA ESTES NÚMEROS EXATOS!]`,
  ];

  if (res.action === 'attack') {
    for (const t of res.targetHits) {
      const statusText = t.defeatedNow
        ? 'DERROTADO AGORA (cai fora de combate antes de poder revidar!)'
        : t.newStatus === 'staggered'
          ? 'ABALADO / FERIDO (ainda de pé)'
          : 'DE PÉ';
      const condText =
        t.appliedConditions.length > 0 ? ` · Condição tática aplicada por Stunt: ${t.appliedConditions.join(', ')}` : '';
      lines.push(
        `- Ação do jogador (${res.areaAttack ? 'Ataque em Área' : 'Ataque'}): ${t.successesApplied > 0 ? `acertou ${t.targetName} com +${t.successesApplied} sucesso(s)` : `errou ${t.targetName} (0 sucessos)`} → Placar JÁ ATUALIZADO: ${t.newSuccesses}/${t.requiredSuccesses} (${statusText})${condText}.`
      );
    }
  } else if (res.action === 'heal') {
    lines.push(
      `- Ação do jogador (Regeneração / Recuperação): ${res.healedHp > 0 ? `regenerou +${res.healedHp} HP de combate (fechando cortes/estabilizando o corpo sob fogo inimigo)` : `falhou em regenerar HP (0 sucessos)`}.`
    );
  } else if (res.action === 'defend') {
    lines.push(
      `- Ação do jogador (Defesa / Esquiva): bloqueou/esquivou de ${res.defenseBlockedHits} acerto(s) inimigo(s) neste turno.`
    );
  }

  if (res.coverBlockedHits > 0) {
    lines.push(`- Stunt Reposicionar/Cobertura: reduziu -${res.coverBlockedHits} acerto(s) inimigo(s) neste turno.`);
  }
  if (res.advantageGrantedDice > 0) {
    lines.push(`- Stunt Vantagem: ${playerName} ganhou abertura tática (+${res.advantageGrantedDice}d6 automático na próxima rolagem).`);
  }
  if (res.infoStuntCount > 0) {
    lines.push(`- Stunt Informação/Detalhe Extra (${res.infoStuntCount}×): revele um detalhe tático útil ou abertura real do inimigo/cenário na narração.`);
  }

  if (res.enemyRolls.length > 0) {
    lines.push(`- Rolagens automáticas de contra-ataque dos inimigos (dados d6 base = Threat Tier + 2):`);
    for (const e of res.enemyRolls) {
      if (e.skippedReason) {
        lines.push(`  • ${e.targetName}: NÃO atacou (${e.skippedReason}).`);
      } else {
        const pen = e.penaltyDice > 0 ? ` (reduzido em -${e.penaltyDice}d6 por stunt de controle)` : '';
        lines.push(
          `  • ${e.targetName} [T${e.threatLevel}]: rolou ${e.baseDice}d6${pen} = [${e.dice.join(', ')}] → ${e.hits} acerto(s)${e.hits === 0 ? ' (errou / sem dano limpo)' : '!'}`
        );
      }
    }
    lines.push(
      `- Dano líquido recebido por ${playerName}: ${res.netEnemyHitsTaken} acerto(s) (${res.totalEnemyHitsRaw} bruto(s)${res.defenseBlockedHits + res.coverBlockedHits > 0 ? `, -${res.defenseBlockedHits + res.coverBlockedHits} bloqueado(s)` : ''}) → HP de Combate: ${res.playerHpBefore} → ${res.playerHpAfter}/${res.playerMaxHp}.`
    );
  } else {
    lines.push(`- Nenhum inimigo engajado contra-atacou neste turno. HP de Combate de ${playerName}: ${res.playerHpAfter}/${res.playerMaxHp}.`);
  }

  if (res.playerBroken) {
    const modeTail =
      sceneMode === 'combat'
        ? 'MODO COMBATE REAL: risco letal imediato — narre o golpe decisivo derrubando o protagonista incapacitado ou à beira da morte!'
        : 'MODO TREINO/SIMULAÇÃO: nocaute / incapacitação (não-letal) — o protagonista desaba e o exercício é interrompido!';
    lines.push(
      `💀 ALERTA CRÍTICO — PROTAGONISTA INCAPACITADO (HP ZERADO 0/${res.playerMaxHp}): A vida total de ${playerName} chegou a ZERO! ${modeTail}`
    );
  }

  lines.push(
    `REGRA DE PLACAR: O servidor JÁ aplicou o ataque do jogador, os stunts, o contra-ataque inimigo e o HP de combate acima. NÃO emita "addSuccesses" para o ataque do jogador em <COMBAT_UPDATE> (use <COMBAT_UPDATE> apenas se um reforço novo entrar na luta ou um NPC aliado acertar com "source":"ally").`
  );

  return lines.join('\n');
}
