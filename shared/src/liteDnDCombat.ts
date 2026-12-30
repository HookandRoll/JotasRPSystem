import type { CombatActionKind, CampaignSystem, LiteDnDPlayerSheet } from './rules.js';
import { liteDnDModifier } from './rules.js';
import { computeRequiredSuccesses, THREAT_LEVEL_META } from './world.js';

export interface DiceSpec {
  count: number;
  sides: number;
  bonus: number;
}

export interface LiteDnDEnemyStats {
  ac: number;
  hp: number;
  attackBonus: number;
  damage: DiceSpec;
}

const ENEMY_COMBAT_STATS: Record<number, Omit<LiteDnDEnemyStats, 'ac'>> = {
  1: { hp: 5, attackBonus: 1, damage: { count: 1, sides: 4, bonus: 0 } },
  2: { hp: 9, attackBonus: 3, damage: { count: 1, sides: 6, bonus: 1 } },
  3: { hp: 18, attackBonus: 4, damage: { count: 1, sides: 8, bonus: 2 } },
  4: { hp: 32, attackBonus: 5, damage: { count: 2, sides: 6, bonus: 3 } },
  5: { hp: 50, attackBonus: 6, damage: { count: 2, sides: 8, bonus: 3 } },
  6: { hp: 75, attackBonus: 7, damage: { count: 2, sides: 10, bonus: 4 } },
  7: { hp: 105, attackBonus: 8, damage: { count: 3, sides: 8, bonus: 5 } },
  8: { hp: 140, attackBonus: 10, damage: { count: 3, sides: 10, bonus: 6 } },
  9: { hp: 180, attackBonus: 12, damage: { count: 4, sides: 10, bonus: 7 } },
  10: { hp: 230, attackBonus: 14, damage: { count: 6, sides: 10, bonus: 8 } },
};

export const LITE_DND_WEAPON_DICE = ['1d4', '1d6', '1d8', '1d10', '1d12', '2d6', '2d8'] as const;
export const LITE_DND_HEAL_DC = 10;
export const LITE_DND_DEFEND_AC_BONUS = 2;

export function getLiteDnDEnemyStats(threatLevel: number): LiteDnDEnemyStats {
  const tier = Math.max(1, Math.min(10, Math.round(threatLevel)));
  return { ac: THREAT_LEVEL_META[tier].dndDc, ...ENEMY_COMBAT_STATS[tier] };
}

export function computeTrackerCapacity(
  system: CampaignSystem,
  threatLevel: number,
  constitution?: number
): number {
  return system === 'lite_dnd'
    ? getLiteDnDEnemyStats(threatLevel).hp
    : computeRequiredSuccesses(threatLevel, constitution);
}

export function parseDiceSpec(formula: string): DiceSpec {
  const match = /^(\d+)d(\d+)([+-]\d+)?$/.exec(formula);
  if (!match) throw new Error(`Fórmula de dano inválida: ${formula}`);
  return { count: Number(match[1]), sides: Number(match[2]), bonus: Number(match[3] ?? 0) };
}

export function formatDiceSpec({ count, sides, bonus }: DiceSpec): string {
  const suffix = bonus > 0 ? `+${bonus}` : bonus < 0 ? `${bonus}` : '';
  return `${count}d${sides}${suffix}`;
}

export type LiteDnDPhysicalAttribute = 'strength' | 'dexterity' | 'constitution';

const PHYSICAL_ATTRIBUTE_PATTERNS: Record<LiteDnDPhysicalAttribute, RegExp> = {
  strength: /^(for|str)$|^forca|^strength/,
  dexterity: /^(des|dex|agi)$|^destreza|^dexterity|^agili|^reflex/,
  constitution: /^(con|vig)$|^constitui|^constitution|^vigor|^resist|^vitali/,
};

export function findLiteDnDAttributeKey(
  attributes: Record<string, number>,
  attribute: LiteDnDPhysicalAttribute
): string | undefined {
  const pattern = PHYSICAL_ATTRIBUTE_PATTERNS[attribute];
  return Object.keys(attributes).find((key) =>
    pattern.test(key.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase())
  );
}

export function getLiteDnDConstitution(attributes: Record<string, number>): number {
  const key = findLiteDnDAttributeKey(attributes, 'constitution');
  return key === undefined ? 10 : attributes[key];
}

export function liteDnDProficiencyForLevel(level: number): number {
  return 2 + Math.floor((Math.max(1, level) - 1) / 4);
}

export function liteDnDHpGainPerLevel(constitution: number): number {
  return Math.max(4, 6 + liteDnDModifier(constitution));
}

export function liteDnDSuggestedMaxHp(level: number, constitution: number): number {
  return 16 + (Math.max(1, level) - 1) * liteDnDHpGainPerLevel(constitution);
}

/** Weapon dice scale with level on the 5e tiers of play (levels 5, 11 and 17). */
export function getLiteDnDAttackDamage(
  player: Pick<LiteDnDPlayerSheet, 'level' | 'attributes' | 'weaponDamage'>,
  attribute?: string
): DiceSpec {
  const weapon = parseDiceSpec(player.weaponDamage);
  const multiplier = 1 + [5, 11, 17].filter((tier) => player.level >= tier).length;
  const attributeMod = attribute ? liteDnDModifier(player.attributes[attribute] ?? 10) : 0;
  return { ...weapon, count: weapon.count * multiplier, bonus: weapon.bonus + attributeMod };
}

export function computeLiteDnDRollModifier(
  player: Pick<LiteDnDPlayerSheet, 'attributes' | 'skills' | 'proficiencyBonus'>,
  roll: { attribute: string; skill?: string; action: CombatActionKind; bonus: number }
): { attribute: number; skill: number; proficiency: number; bonus: number; total: number } {
  const attribute = liteDnDModifier(player.attributes[roll.attribute] ?? 10);
  const skill = roll.skill ? (player.skills[roll.skill] ?? 0) : 0;
  const proficiency = roll.action === 'attack' || skill > 0 ? player.proficiencyBonus : 0;
  return { attribute, skill, proficiency, bonus: roll.bonus, total: attribute + skill + proficiency + roll.bonus };
}
