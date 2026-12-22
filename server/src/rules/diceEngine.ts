import crypto from 'node:crypto';
import type {
  LiteDnDRollInput,
  LiteDnDRollResult,
  YzeDie,
  YzeRollInput,
  YzeRollResult,
} from '@rps/shared';

export type RandomIntFn = (min: number, max: number) => number;

export const defaultRandomInt: RandomIntFn = (min, max) => {
  return crypto.randomInt(min, max + 1);
};

function parseCustomFormula(formula: string, rng: RandomIntFn): { rolls: number[]; modifier: number; total: number } | null {
  const cleaned = formula.replace(/\s+/g, '').toLowerCase();
  const match = cleaned.match(/^(\d+)d(\d+)([+-]\d+)?$/);
  if (!match) return null;
  const count = Math.min(Math.max(parseInt(match[1], 10), 1), 50);
  const sides = Math.min(Math.max(parseInt(match[2], 10), 2), 100);
  const mod = match[3] ? parseInt(match[3], 10) : 0;
  const rolls: number[] = [];
  for (let i = 0; i < count; i++) {
    rolls.push(rng(1, sides));
  }
  const sum = rolls.reduce((acc, n) => acc + n, 0);
  return { rolls, modifier: mod, total: sum + mod };
}

export function rollLiteDnD(
  input: LiteDnDRollInput,
  rng: RandomIntFn = defaultRandomInt
): LiteDnDRollResult {
  const id = `roll_${crypto.randomUUID().slice(0, 8)}`;
  const timestamp = new Date().toISOString();

  if (input.formula && input.formula.trim().length > 0) {
    const parsed = parseCustomFormula(input.formula, rng);
    if (parsed) {
      const totalMod = parsed.modifier + input.modifier;
      const total = parsed.rolls.reduce((a, b) => a + b, 0) + totalMod;
      return {
        id,
        system: 'lite_dnd',
        reason: input.reason,
        attribute: input.attribute,
        skill: input.skill,
        formula: input.formula.trim(),
        advantage: 'normal',
        rolls: parsed.rolls,
        chosenRoll: parsed.rolls.reduce((a, b) => a + b, 0),
        modifier: totalMod,
        total,
        dc: input.dc,
        success: input.dc !== undefined ? total >= input.dc : undefined,
        isCriticalSuccess: false,
        isCriticalFailure: false,
        requestId: input.requestId,
        timestamp,
      };
    }
  }

  const rolls =
    input.advantage === 'normal'
      ? [rng(1, 20)]
      : [rng(1, 20), rng(1, 20)];

  const chosenRoll =
    input.advantage === 'advantage'
      ? Math.max(...rolls)
      : input.advantage === 'disadvantage'
        ? Math.min(...rolls)
        : rolls[0];

  const total = chosenRoll + input.modifier;
  const isCriticalSuccess = chosenRoll === 20;
  const isCriticalFailure = chosenRoll === 1;
  const success =
    input.dc !== undefined
      ? isCriticalSuccess
        ? true
        : isCriticalFailure
          ? false
          : total >= input.dc
      : undefined;

  const sign = input.modifier >= 0 ? `+${input.modifier}` : `${input.modifier}`;
  const advLabel =
    input.advantage === 'advantage'
      ? ' (Vantagem)'
      : input.advantage === 'disadvantage'
        ? ' (Desvantagem)'
        : '';

  return {
    id,
    system: 'lite_dnd',
    reason: input.reason,
    attribute: input.attribute,
    skill: input.skill,
    formula: `1d20${input.modifier !== 0 ? sign : ''}${advLabel}`,
    advantage: input.advantage,
    rolls,
    chosenRoll,
    modifier: input.modifier,
    total,
    dc: input.dc,
    success,
    isCriticalSuccess,
    isCriticalFailure,
    requestId: input.requestId,
    timestamp,
  };
}

function summarizeYzeDice(dice: YzeDie[]) {
  let successes = 0;
  let baseBanes = 0;
  let powerBanes = 0;
  for (const d of dice) {
    if (d.value === 6) successes += 1;
    if (d.value === 1 && d.kind === 'base') baseBanes += 1;
    if (d.value === 1 && d.kind === 'power') powerBanes += 1;
  }
  return { successes, baseBanes, powerBanes };
}

export function rollYze(
  input: YzeRollInput,
  rng: RandomIntFn = defaultRandomInt
): YzeRollResult {
  const id = `roll_${crypto.randomUUID().slice(0, 8)}`;
  const timestamp = new Date().toISOString();

  // Year Zero Engine rule: modifiers add/remove Skill dice first; if negative beyond skill dice, reduce base dice (min 1 if pool > 0).
  let baseCount = input.baseDice;
  let skillCount = input.skillDice + input.modifier;
  if (skillCount < 0) {
    baseCount = Math.max(0, baseCount + skillCount);
    skillCount = 0;
  }
  const powerCount = input.powerDice;

  const dice: YzeDie[] = [];
  const pushDice = (kind: YzeDie['kind'], count: number) => {
    for (let i = 0; i < count; i++) {
      const value = rng(1, 6);
      // 6s always lock; 1s on base/power lock so pushing cannot erase a bane
      const locked = value === 6 || (value === 1 && (kind === 'base' || kind === 'power'));
      dice.push({
        id: `${kind}_${i}_${crypto.randomUUID().slice(0, 4)}`,
        kind,
        value,
        locked,
      });
    }
  };

  pushDice('base', baseCount);
  pushDice('skill', skillCount);
  pushDice('power', powerCount);

  const { successes, baseBanes, powerBanes } = summarizeYzeDice(dice);
  const hasRerollable = dice.some((d) => !d.locked);

  return {
    id,
    system: 'hero_world_yze',
    reason: input.reason,
    attribute: input.attribute,
    skill: input.skill,
    powerName: input.powerName,
    dice,
    successes,
    baseBanes,
    powerBanes,
    pushed: false,
    canPush: hasRerollable,
    requestId: input.requestId,
    timestamp,
  };
}

export function pushYzeRoll(
  previous: YzeRollResult,
  rng: RandomIntFn = defaultRandomInt
): YzeRollResult {
  if (previous.pushed || !previous.canPush) {
    throw new Error('Esta rolagem Year Zero Engine já foi forçada ou não possui dados rerroláveis.');
  }

  const nextDice: YzeDie[] = previous.dice.map((die) => {
    if (die.locked) return die;
    const nextValue = rng(1, 6);
    const locked = nextValue === 6 || (nextValue === 1 && (die.kind === 'base' || die.kind === 'power'));
    return {
      ...die,
      value: nextValue,
      locked,
    };
  });

  const { successes, baseBanes, powerBanes } = summarizeYzeDice(nextDice);

  return {
    ...previous,
    dice: nextDice,
    successes,
    baseBanes,
    powerBanes,
    pushed: true,
    canPush: false,
    timestamp: new Date().toISOString(),
  };
}

export function formatRollResultText(result: LiteDnDRollResult | YzeRollResult): string {
  if (result.system === 'lite_dnd') {
    const crit = result.isCriticalSuccess
      ? ' [CRÍTICO NATURAL 20!]'
      : result.isCriticalFailure
        ? ' [FALHA CRÍTICA NATURAL 1!]'
        : '';
    const dcPart =
      result.dc !== undefined
        ? ` vs CD ${result.dc} → ${result.success ? 'SUCESSO' : 'FALHA'}`
        : '';
    return `🎲 [LiteDnD] ${result.reason}: ${result.formula} = [${result.rolls.join(', ')}] → Total ${result.total}${dcPart}${crit}`;
  }

  const pushTag = result.pushed ? ' (PUSH ROLL!)' : '';
  const baneText =
    result.pushed && (result.baseBanes > 0 || result.powerBanes > 0)
      ? ` | Complicações (1s): Base=${result.baseBanes}, Poder=${result.powerBanes}`
      : '';
  const outcome =
    result.successes === 0
      ? 'FALHA (0 sucessos)'
      : result.successes === 1
        ? 'SUCESSO (1 sucesso)'
        : `SUCESSO EXTRAORDINÁRIO (${result.successes} sucessos / ${result.successes - 1} stunt(s))`;
  return `🎲 [Year Zero Engine${pushTag}] ${result.reason}: ${outcome}${baneText}`;
}
