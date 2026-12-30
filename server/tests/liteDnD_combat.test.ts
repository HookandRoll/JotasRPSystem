import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BUILTIN_RULE_SYSTEMS,
  computeLiteDnDRollModifier,
  createDefaultPlayerSheet,
  findLiteDnDAttributeKey,
  getLiteDnDConstitution,
  getLiteDnDAttackDamage,
  getLiteDnDEnemyStats,
  LiteDnDPlayerSheetSchema,
  type CombatTargetTracker,
  type LiteDnDPlayerSheet,
  type LiteDnDRollResult,
} from '@rps/shared';
import { FileMemoryStore } from '../src/storage/fileStore.js';
import { AgentOrchestrator, applyCombatUpdateToTrackers } from '../src/agents/orchestrator.js';
import { spendPlayerXp } from '../src/rules/xpEngine.js';
import { RollSession } from '../src/rules/rollSession.js';
import { buildNarratorContextPack } from '../src/agents/contextBuilder.js';
import { formatLiteDnDCombatForNarrator, resolveLiteDnDCombatTurn } from '../src/rules/liteDnDCombatEngine.js';

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

function makePlayer(overrides: Partial<LiteDnDPlayerSheet> = {}): LiteDnDPlayerSheet {
  return LiteDnDPlayerSheetSchema.parse({ ...createDefaultPlayerSheet('lite_dnd', 'Rina'), ...overrides });
}

function makeTracker(overrides: Partial<CombatTargetTracker> = {}): CombatTargetTracker {
  return {
    id: 'cmb_a',
    name: 'Mercenário',
    threatLevel: 3,
    currentSuccesses: 0,
    requiredSuccesses: 18,
    status: 'active',
    engaged: true,
    notes: '',
    ...overrides,
  };
}

function makeRoll(overrides: Partial<LiteDnDRollResult> = {}): LiteDnDRollResult {
  return {
    id: 'roll_1',
    system: 'lite_dnd',
    reason: 'Ataque',
    attribute: 'FOR',
    formula: '1d20+4',
    advantage: 'normal',
    rolls: [10],
    chosenRoll: 10,
    modifier: 4,
    total: 14,
    isCriticalSuccess: false,
    isCriticalFailure: false,
    combatAction: 'attack',
    targetId: 'cmb_a',
    timestamp: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function sequence(values: number[]): () => number {
  let index = 0;
  return () => {
    if (index >= values.length) throw new Error('Rolagem inesperada');
    return values[index++];
  };
}

async function setup() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rps-litednd-'));
  tempDirs.push(dir);
  const store = new FileMemoryStore(dir);
  await store.init();
  const settings = await store.getSettings();
  for (const agent of Object.values(settings.agents)) {
    agent.provider = 'mock';
    agent.apiKey = '';
  }
  await store.saveSettings(settings);
  const orchestrator = new AgentOrchestrator(store);
  const campaign = await store.createCampaign({
    name: 'Campanha d20',
    system: 'lite_dnd',
    universe: 'Original',
    genre: 'Fantasia',
    playerName: 'Rina',
  });
  const id = campaign.meta.id;
  const { seasonId, arcId, episodeId } = await orchestrator.planNewSeason(id, {
    title: 'Temporada 1',
    premise: 'Cerco à fortaleza',
    plotSeeds: [],
  });
  const episode = await store.getEpisode(id, seasonId, arcId, episodeId);
  await store.saveEpisode(id, {
    ...episode,
    openingGenerated: true,
    sceneMode: 'combat',
    combatTrackers: [makeTracker({ threatLevel: 10, requiredSuccesses: 230 })],
  });
  const load = () => store.getEpisode(id, seasonId, arcId, episodeId);
  return { store, orchestrator, rolls: new RollSession(store), id, seasonId, arcId, episodeId, load };
}

describe('LiteDnD · regras compartilhadas', () => {
  it('soma proficiência em ataques e perícias treinadas, uma única vez', () => {
    const player = makePlayer({ proficiencyBonus: 3, skills: { Atletismo: 2, Arcanismo: 0 } });
    const total = (skill: string | undefined, action: 'none' | 'attack') =>
      computeLiteDnDRollModifier(player, { attribute: 'FOR', skill, action, bonus: 1 }).total;
    expect(total(undefined, 'none')).toBe(3);
    expect(total('Arcanismo', 'none')).toBe(3);
    expect(total('Atletismo', 'none')).toBe(8);
    expect(total(undefined, 'attack')).toBe(6);
    expect(total('Atletismo', 'attack')).toBe(8);
  });

  it('aumenta os dados da arma nos níveis 5, 11 e 17', () => {
    const count = (level: number) => getLiteDnDAttackDamage(makePlayer({ level, weaponDamage: '2d6+1' }), 'FOR');
    expect(count(4)).toEqual({ count: 2, sides: 6, bonus: 3 });
    expect([5, 11, 17].map((l) => count(l).count)).toEqual([4, 6, 8]);
  });

  it.each([
    [{ FOR: 16, DES: 12, CON: 14 }, ['FOR', 'DES', 'CON']],
    [{ STR: 16, DEX: 12, CON: 14 }, ['STR', 'DEX', 'CON']],
    [{ Força: 16, Destreza: 12, Constituição: 14 }, ['Força', 'Destreza', 'Constituição']],
    [{ Strength: 16, Agilidade: 12, Vigor: 14 }, ['Strength', 'Agilidade', 'Vigor']],
    [{ Mente: 16, Conhecimento: 12, Formação: 14 }, [undefined, undefined, undefined]],
  ])('reconhece os atributos físicos de %j', (attributes, expected) => {
    const found = (['strength', 'dexterity', 'constitution'] as const).map((name) =>
      findLiteDnDAttributeKey(attributes as Record<string, number>, name)
    );
    expect(found).toEqual(expected);
  });

  it('cura e subida de nível usam a constituição de um sistema customizado', () => {
    const player = makePlayer({ attributes: { Força: 10, Destreza: 10, Constituição: 18 }, hp: { current: 1, max: 40 }, xp: 300 });
    expect(getLiteDnDConstitution(player.attributes)).toBe(18);
    const heal = resolveLiteDnDCombatTurn({
      player,
      trackers: [],
      roll: makeRoll({ combatAction: 'heal', total: 10, dc: 10 }),
      rng: sequence([1]),
    });
    expect(heal.resolution).toMatchObject({ effectFormula: '1d8+5', healedHp: 6 });
    const system = BUILTIN_RULE_SYSTEMS.find((s) => s.id === 'lite_dnd')!;
    const leveled = spendPlayerXp(player, system, { kind: 'level_up' }).player as LiteDnDPlayerSheet;
    expect(leveled.hp.max).toBe(50);
  });

  it('fichas antigas sem dano de arma recebem 1d8 e fórmulas inválidas são recusadas', () => {
    const { weaponDamage: _removed, ...legacy } = makePlayer();
    expect(LiteDnDPlayerSheetSchema.parse(legacy).weaponDamage).toBe('1d8');
    expect(() => makePlayer({ weaponDamage: 'espada' })).toThrow();
  });
});

describe('LiteDnD · resolução do turno', () => {
  it('acerto causa dano em PV e o inimigo vivo ataca a CA do jogador', () => {
    const player = makePlayer();
    const out = resolveLiteDnDCombatTurn({
      player,
      trackers: [makeTracker()],
      roll: makeRoll(),
      rng: sequence([7, 12, 5]),
    });
    expect(out.nextTrackers[0]).toMatchObject({ currentSuccesses: 9, status: 'staggered' });
    expect(out.resolution.targetHits[0]).toMatchObject({ ac: 13, hit: true, damage: 9, hpAfter: 9, hpMax: 18 });
    expect(out.resolution.enemyAttacks[0]).toMatchObject({ d20: 12, total: 16, hit: true, damage: 7 });
    expect(out.nextPlayer.hp).toEqual({ current: 9, max: 16 });
    expect(player.hp.current).toBe(16);
  });

  it('total abaixo da CA e 1 natural erram; 20 natural acerta sempre e dobra os dados', () => {
    const rogue = makeTracker({ engaged: false });
    const miss = resolveLiteDnDCombatTurn({ player: makePlayer(), trackers: [rogue], roll: makeRoll({ total: 12 }), rng: sequence([]) });
    expect(miss.nextTrackers[0].currentSuccesses).toBe(0);
    const fumble = resolveLiteDnDCombatTurn({
      player: makePlayer(),
      trackers: [rogue],
      roll: makeRoll({ total: 30, isCriticalFailure: true }),
      rng: sequence([]),
    });
    expect(fumble.resolution.targetHits[0].hit).toBe(false);
    const crit = resolveLiteDnDCombatTurn({
      player: makePlayer(),
      trackers: [makeTracker({ threatLevel: 10, requiredSuccesses: 230, engaged: false })],
      roll: makeRoll({ total: 24, isCriticalSuccess: true }),
      rng: sequence([3, 4]),
    });
    expect(crit.resolution).toMatchObject({ critical: true, effectFormula: '2d8+2', effectDice: [3, 4] });
    expect(crit.resolution.targetHits[0].damage).toBe(9);
  });

  it('inimigo derrotado, pausado ou em fuga não revida', () => {
    const out = resolveLiteDnDCombatTurn({
      player: makePlayer(),
      trackers: [
        makeTracker({ currentSuccesses: 15 }),
        makeTracker({ id: 'cmb_b', engaged: false }),
        makeTracker({ id: 'cmb_c', status: 'retreated' }),
      ],
      roll: makeRoll(),
      rng: sequence([8]),
    });
    expect(out.resolution.targetHits[0]).toMatchObject({ defeatedNow: true, hpAfter: 0 });
    expect(out.resolution.enemyAttacks).toEqual([]);
    expect(out.nextPlayer.hp.current).toBe(16);
  });

  it('ataque em área compara a mesma rolagem com cada CA e causa metade do dano', () => {
    const out = resolveLiteDnDCombatTurn({
      player: makePlayer(),
      trackers: [makeTracker(), makeTracker({ id: 'cmb_b', threatLevel: 6, requiredSuccesses: 75 })],
      roll: makeRoll({ areaAttack: true, targetId: undefined }),
      rng: sequence([7, 1, 1]),
    });
    expect(out.resolution.targetHits.map((t) => [t.hit, t.damage])).toEqual([
      [true, 4],
      [false, 0],
    ]);
  });

  it('defesa troca a CA do turno e recuperação não passa do PV máximo', () => {
    const defend = resolveLiteDnDCombatTurn({
      player: makePlayer(),
      trackers: [makeTracker()],
      roll: makeRoll({ combatAction: 'defend', total: 19 }),
      rng: sequence([14]),
    });
    expect(defend.resolution.effectiveAc).toBe(19);
    expect(defend.resolution.damageTaken).toBe(0);
    const heal = resolveLiteDnDCombatTurn({
      player: makePlayer({ hp: { current: 14, max: 16 } }),
      trackers: [],
      roll: makeRoll({ combatAction: 'heal', total: 10, dc: 10 }),
      rng: sequence([8]),
    });
    expect(heal.resolution.healedHp).toBe(2);
    expect(heal.nextPlayer.hp.current).toBe(16);
  });

  it('0 PV incapacita o protagonista e o Narrator recebe esse estado', () => {
    const out = resolveLiteDnDCombatTurn({
      player: makePlayer({ hp: { current: 3, max: 16 } }),
      trackers: [makeTracker()],
      roll: makeRoll({ total: 5 }),
      rng: sequence([20, 4, 4]),
    });
    expect(out.resolution.enemyAttacks[0]).toMatchObject({ critical: true, damage: 10 });
    expect(out.resolution).toMatchObject({ playerHpAfter: 0, playerDown: true });
    const text = formatLiteDnDCombatForNarrator(out.resolution, 'combat', 'Rina');
    expect(text).toContain('INCAPACITADO');
    expect(text).not.toContain('sucesso');
  });
});

describe('LiteDnD · fluxo da mesa', () => {
  it('a preparação usa a CA do alvo e só a confirmação altera PV; desfazer restaura ficha e placar', async () => {
    const { store, orchestrator, rolls, id, load } = await setup();
    const staged = (await rolls.roll(id, {
      system: 'lite_dnd',
      reason: 'Ataque',
      attribute: 'FOR',
      modifier: 100,
      dc: 5,
      formula: '9d6',
      combatAction: 'attack',
      targetId: 'cmb_a',
    })) as LiteDnDRollResult;
    expect(staged).toMatchObject({ dc: 25, targetName: 'Mercenário', combatAction: 'attack' });
    expect(staged.rolls).toHaveLength(1);
    expect((await load()).combatTrackers?.[0].currentSuccesses).toBe(0);

    const { rollEntry } = await orchestrator.recordRollAndResolve(id, staged, false);
    const result = rollEntry.rollResult as LiteDnDRollResult;
    const combat = result.combatResolution!;
    expect(rollEntry.content).toContain('PV');
    expect((await load()).combatTrackers?.[0].currentSuccesses).toBe(combat.targetHits[0].damage);
    const hurt = (await store.getPlayer(id)) as LiteDnDPlayerSheet;
    expect(hurt.hp.current).toBe(combat.playerHpAfter);
    await expect(orchestrator.recordRollAndResolve(id, staged, false)).rejects.toThrow();

    await orchestrator.undoLastTurn(id, 'turn');
    expect((await load()).combatTrackers?.[0].currentSuccesses).toBe(0);
    expect(((await store.getPlayer(id)) as LiteDnDPlayerSheet).hp.current).toBe(16);
  });

  it('recusa ataque a alvo inexistente sem prender a rolagem', async () => {
    const { rolls, id, load } = await setup();
    await expect(
      rolls.roll(id, { system: 'lite_dnd', reason: 'Ataque', combatAction: 'attack', targetId: 'nada' })
    ).rejects.toThrow('Escolha um inimigo');
    expect((await load()).stagedRoll).toBeUndefined();
  });

  it('COMBAT_UPDATE cria inimigos com PV do nível de ameaça e limita o dano narrado', () => {
    const world = { characters: [], worldState: { bestiary: [] } } as unknown as Parameters<typeof applyCombatUpdateToTrackers>[0];
    const created = applyCombatUpdateToTrackers(world, [], { targets: [{ name: 'Troll', threatLevel: 5 }] }, undefined, 'lite_dnd');
    expect(created[0].requiredSuccesses).toBe(getLiteDnDEnemyStats(5).hp);
    const hit = (source: 'player' | 'ally') =>
      applyCombatUpdateToTrackers(
        world,
        created,
        { targets: [{ name: 'Troll', addSuccesses: 45, source }] },
        { confirmedPlayerSuccesses: 0 },
        'lite_dnd'
      )[0].currentSuccesses;
    expect(hit('player')).toBe(0);
    expect(hit('ally')).toBe(20);
  });

  it('contexto do Narrator mostra CA e PV, não sucessos', async () => {
    const { store, id, seasonId, arcId, episodeId } = await setup();
    const snapshot = await store.getCampaignSnapshot(id);
    const pack = buildNarratorContextPack(snapshot, seasonId, arcId, episodeId, [], [], '');
    const text = JSON.stringify(pack);
    expect(text).toContain('230/230 PV');
    expect(text).toContain('CA 25');
    expect(text).not.toContain('230 sucessos');
  });

  it('trocar de sistema converte o placar mantendo a proporção de dano', async () => {
    const { store, id, load } = await setup();
    const episode = await load();
    await store.saveEpisode(id, { ...episode, combatTrackers: [makeTracker({ currentSuccesses: 9 })] });
    await store.switchCampaignRuleSystem(id, 'hero_world_yze');
    expect((await load()).combatTrackers?.[0]).toMatchObject({ currentSuccesses: 3, requiredSuccesses: 6 });
  });
});
