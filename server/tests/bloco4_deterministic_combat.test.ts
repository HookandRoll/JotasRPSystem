import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeYzeCombatMaxHp,
  createDefaultPlayerSheet,
  type CombatTargetTracker,
  type Episode,
  type YzePlayerSheet,
  type YzeRollResult,
} from '@rps/shared';
import { FileMemoryStore } from '../src/storage/fileStore.js';
import {
  AgentOrchestrator,
  computeStableTranscriptWindowStart,
} from '../src/agents/orchestrator.js';
import { RollSession } from '../src/rules/rollSession.js';
import {
  formatCombatResolutionForNarrator,
  resolveYzeCombatTurn,
} from '../src/rules/combatEngine.js';

const tempDirs: string[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

function makeHeroPlayer(): YzePlayerSheet {
  const base = createDefaultPlayerSheet('hero_world_yze', 'Alex Costa') as YzePlayerSheet;
  return {
    ...base,
    codename: 'Volt',
    attributes: {
      Força: { current: 4, max: 4 },
      Agilidade: { current: 4, max: 4 },
      Mente: { current: 3, max: 3 },
      Presença: { current: 3, max: 3 },
      Constituição: { current: 5, max: 5 },
    },
    skills: {
      ...base.skills,
      Combate: 2,
      Vigor: 3,
    },
    powers: [
      { id: 'pwr_heart', name: 'Núcleo Cinético', dice: 4, description: 'Overdrive ofensivo' },
      { id: 'pwr_regen', name: 'Regeneração Celular', dice: 3, description: 'Regenera ferimentos' },
    ],
    stress: 2,
    heroPoints: 2,
  };
}

function makeEpisode(trackers: CombatTargetTracker[], overrides: Partial<Episode> = {}): Episode {
  const now = new Date().toISOString();
  return {
    id: 'ep_01',
    seasonId: 'season_01',
    arcId: 'arc_01',
    number: 1,
    title: 'Infiltração na Torre Central',
    centralTheme: 'Combate contra o Sindicato Cinza',
    briefing: 'Confronto no andar executivo da Torre Central.',
    directorSecretNotes: '',
    openingScene: '',
    openingGenerated: true,
    focusBeats: [],
    timeframe: {
      startTime: '14/03/2026 (Dia 1) — 18:00',
      endLimit: '14/03/2026 (Dia 1) — 23:00',
      durationLabel: '5 horas',
      hardBoundaryNote: 'Manter na torre.',
    },
    featuredCharacterIds: [],
    featuredLocationId: 'loc_tower',
    sceneMode: 'combat',
    combatTrackers: trackers,
    emergencyNotes: '',
    status: 'active',
    pendingRollRequest: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeYzeRoll(overrides: Partial<YzeRollResult>): YzeRollResult {
  return {
    id: `roll_${Math.random().toString(36).slice(2, 8)}`,
    system: 'hero_world_yze',
    reason: 'Ataque em Combate',
    attribute: 'Força',
    skill: 'Combate',
    powerName: 'Núcleo Cinético',
    dice: [],
    successes: 2,
    baseBanes: 0,
    powerBanes: 0,
    pushed: false,
    canPush: false,
    timestamp: new Date().toISOString(),
    ...overrides,
  };
}

function makeSeqRng(values: number[]) {
  let idx = 0;
  return () => {
    const val = values[idx % values.length];
    idx += 1;
    return val;
  };
}

function makeOpenAiStreamResponse(content: string) {
  const sseBody = [
    `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`,
    `data: [DONE]\n\n`,
  ].join('');
  return new Response(sseBody, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

async function setupCampaignEnv() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rps-bloco4-'));
  tempDirs.push(dir);
  const store = new FileMemoryStore(dir);
  await store.init();
  const settings = await store.getSettings();
  for (const ag of Object.values(settings.agents)) {
    ag.provider = 'mock';
    ag.apiKey = '';
  }
  await store.saveSettings(settings);
  const orchestrator = new AgentOrchestrator(store);
  const rolls = new RollSession(store);
  const campaign = await store.createCampaign({
    name: 'Campanha Combate B4',
    system: 'hero_world_yze',
    universe: 'Original',
    genre: 'Super-Heróis',
    playerName: 'Alex Costa',
  });
  const id = campaign.meta.id;
  const hero = makeHeroPlayer();
  await store.savePlayer(id, hero);
  const planned = await orchestrator.planNewSeason(id, {
    title: 'Temporada 1',
    premise: 'Infiltração na Torre Central contra o Sindicato Cinza',
    plotSeeds: [],
  });
  const s = planned.seasonId;
  const a = planned.arcId;
  const e = planned.episodeId;
  const ep = await store.getEpisode(id, s, a, e);
  ep.openingGenerated = true;
  ep.sceneMode = 'combat';
  ep.combatTrackers = [
    {
      id: 'tgt_boss',
      name: 'Barão Ferro',
      threatLevel: 9,
      constitution: 8,
      currentSuccesses: 0,
      requiredSuccesses: 18,
      status: 'active',
      engaged: true,
      notes: '',
    },
  ];
  ep.combatAdvantageDice = 1;
  await store.saveEpisode(id, ep);

  return { store, orchestrator, rolls, id, s, a, e };
}

describe('Bloco 4 · Combate Determinístico Player-Facing + Contra-Ataque Automático + HP de Combate', () => {
  it('B4-1 · calcula HP total de combate como 2×Constituição + max(Força, Agilidade) + 2×Vigor (10+4+6=20)', () => {
    const hero = makeHeroPlayer();
    const spec = computeYzeCombatMaxHp(hero);
    expect(spec.constitutionKey).toBe('Constituição');
    expect(spec.constitutionMax).toBe(5);
    expect(spec.secondAttrMax).toBe(4);
    expect(spec.vigorSkill).toBe(3);
    expect(spec.maxHp).toBe(20);

    // Fallback for default YZE sheet without Constituição or Vigor
    const defaultYze = createDefaultPlayerSheet('hero_world_yze', 'Herói Padrão') as YzePlayerSheet;
    const defaultSpec = computeYzeCombatMaxHp(defaultYze);
    expect(defaultSpec.maxHp).toBe(10); // 2×Força(3) + Agilidade(4) + 2×Vigor(0)
  });

  it('B4-2 · aplica dano + stunts no servidor, pula inimigo derrotado/pausado e rola (Threat Tier + 2) d6 dos engajados', () => {
    const player = makeHeroPlayer();
    const trackers: CombatTargetTracker[] = [
      {
        id: 'tgt_boss',
        name: 'Barão Ferro',
        threatLevel: 9,
        constitution: 8,
        currentSuccesses: 0,
        requiredSuccesses: 18,
        status: 'active',
        engaged: true,
        notes: '',
      },
      {
        id: 'tgt_guard_1',
        name: 'Guarda 1',
        threatLevel: 4,
        constitution: 3,
        currentSuccesses: 0,
        requiredSuccesses: 8,
        status: 'active',
        engaged: true,
        notes: '',
      },
      {
        id: 'tgt_guard_2',
        name: 'Guarda 2 (Segurado por Aliados)',
        threatLevel: 4,
        constitution: 3,
        currentSuccesses: 0,
        requiredSuccesses: 8,
        status: 'active',
        engaged: false,
        notes: '',
      },
    ];

    // Turn 1: Player defeats Guarda 1 with 8 successes -> Guarda 1 does NOT counter-attack, Guarda 2 is paused, ONLY Barão Ferro rolls 11d6 (9+2)!
    const ep1 = makeEpisode(trackers, { playerCombatHp: 20 });
    const roll1 = makeYzeRoll({
      combatAction: 'attack',
      targetId: 'tgt_guard_1',
      targetName: 'Guarda 1',
      successes: 8,
    });
    // 11 dice for Boss (9 + 2): two 6s -> 2 hits
    const out1 = resolveYzeCombatTurn({
      player,
      episode: ep1,
      roll: roll1,
      rng: makeSeqRng([6, 2, 3, 6, 1, 4, 5, 2, 3, 4, 2]),
    });

    expect(out1.resolution.targetHits).toHaveLength(1);
    expect(out1.resolution.targetHits[0].defeatedNow).toBe(true);
    expect(out1.nextTrackers.find((t) => t.id === 'tgt_guard_1')?.status).toBe('defeated');

    // Boss rolled 11d6 (2 hits); Guarda 1 was skipped because defeated; Guarda 2 was skipped because engaged=false!
    expect(out1.resolution.enemyRolls).toHaveLength(2);
    const bossRoll = out1.resolution.enemyRolls.find((e) => e.targetId === 'tgt_boss')!;
    const guard1Roll = out1.resolution.enemyRolls.find((e) => e.targetId === 'tgt_guard_1')!;
    expect(bossRoll.baseDice).toBe(11);
    expect(bossRoll.hits).toBe(2);
    expect(guard1Roll.skippedReason).toContain('Derrotado');
    expect(out1.resolution.enemyRolls.find((e) => e.targetId === 'tgt_guard_2')).toBeUndefined();
    expect(out1.nextPlayerCombatHp).toBe(18); // 20 - 2

    // Turn 2: Player attacks Boss with 5 successes + mechanical stunts (Dano Extra, Derrubar -2d6, Cobertura -1 hit, Vantagem +1d6)
    const ep2 = makeEpisode(out1.nextTrackers, { playerCombatHp: out1.nextPlayerCombatHp });
    const roll2 = makeYzeRoll({
      combatAction: 'attack',
      targetId: 'tgt_boss',
      targetName: 'Barão Ferro',
      successes: 5,
      selectedStunts: [
        'Dano / Impacto Extra',
        'Derrubar ou Desarmar',
        'Reposicionar / Cobertura',
        'Vantagem (+1d6 próx. ação)',
      ],
    });
    // Boss should roll (9 + 2) - 2 = 9d6! Feed 9 dice with two 6s -> 2 raw hits - 1 cover = 1 net hit!
    const out2 = resolveYzeCombatTurn({
      player,
      episode: ep2,
      roll: roll2,
      rng: makeSeqRng([6, 4, 2, 6, 3, 1, 5, 2, 4]),
    });

    const bossAfter = out2.nextTrackers.find((t) => t.id === 'tgt_boss')!;
    expect(bossAfter.currentSuccesses).toBe(6); // 5 + 1 extra damage stunt
    expect(bossAfter.conditions).toContain('Derrubado/Desarmado');
    expect(out2.resolution.enemyRolls[0].baseDice).toBe(9); // (9 + 2) - 2 penalty from knockdown
    expect(out2.resolution.enemyRolls[0].penaltyDice).toBe(2);
    expect(out2.resolution.totalEnemyHitsRaw).toBe(2);
    expect(out2.resolution.coverBlockedHits).toBe(1);
    expect(out2.resolution.netEnemyHitsTaken).toBe(1);
    expect(out2.nextPlayerCombatHp).toBe(17); // 18 - 1
    expect(out2.nextCombatAdvantageDice).toBe(1);
  });

  it('B4-3 · Regeneração recupera +2 HP por sucesso antes do contra-ataque e Defesa bloqueia acertos', () => {
    const player = makeHeroPlayer();
    const boss: CombatTargetTracker = {
      id: 'tgt_boss',
      name: 'Barão Ferro',
      threatLevel: 9,
      constitution: 8,
      currentSuccesses: 0,
      requiredSuccesses: 18,
      status: 'active',
      engaged: true,
      notes: '',
    };

    // Heal action at 10/20 HP with 2 successes (+4 HP -> 14/20), then Boss (11d6) hits twice -> 12/20 HP!
    const healOut = resolveYzeCombatTurn({
      player,
      episode: makeEpisode([boss], { playerCombatHp: 10 }),
      roll: makeYzeRoll({
        combatAction: 'heal',
        powerName: 'Regeneração Celular',
        successes: 2,
      }),
      rng: makeSeqRng([6, 2, 3, 4, 5, 6, 1, 2, 3, 4, 5]),
    });
    expect(healOut.resolution.healedHp).toBe(4);
    expect(healOut.resolution.totalEnemyHitsRaw).toBe(2);
    expect(healOut.nextPlayerCombatHp).toBe(12);
    expect(healOut.resolution.playerBroken).toBe(false);

    // Defend action with 2 successes vs 3 raw hits from Boss (11d6) -> blocks 2, takes only 1 net hit (12 -> 11/20)
    const defOut = resolveYzeCombatTurn({
      player,
      episode: makeEpisode([boss], { playerCombatHp: 12 }),
      roll: makeYzeRoll({
        combatAction: 'defend',
        successes: 2,
      }),
      rng: makeSeqRng([6, 6, 6, 2, 3, 4, 5, 1, 2, 3, 4]),
    });
    expect(defOut.resolution.defenseBlockedHits).toBe(2);
    expect(defOut.resolution.netEnemyHitsTaken).toBe(1);
    expect(defOut.nextPlayerCombatHp).toBe(11);
  });

  it('B4-4 · barra única de HP: zerar HP (0/20) incapacita/derruba protagonista sem resetar barra nem mexer em Constituição', () => {
    const player = makeHeroPlayer();
    const boss: CombatTargetTracker = {
      id: 'tgt_boss',
      name: 'Barão Ferro',
      threatLevel: 9,
      constitution: 8,
      currentSuccesses: 0,
      requiredSuccesses: 18,
      status: 'active',
      engaged: true,
      notes: '',
    };

    // Player at 2/20 HP takes 3 hits -> HP reaches 0, playerBroken=true (NO bar reset, Constitution unchanged!)
    const lethalOut = resolveYzeCombatTurn({
      player,
      episode: makeEpisode([boss], { playerCombatHp: 2 }),
      roll: makeYzeRoll({ combatAction: 'attack', targetId: 'tgt_boss', successes: 0 }),
      rng: makeSeqRng([6, 6, 6, 2, 3, 4, 5, 1, 2, 3, 4]),
    });
    expect(lethalOut.resolution.playerBroken).toBe(true);
    expect(lethalOut.resolution.heavyBlowTriggered).toBe(false);
    expect(lethalOut.nextPlayer.attributes['Constituição'].current).toBe(5);
    expect(lethalOut.nextPlayer.stress).toBe(2);
    expect(lethalOut.nextPlayerCombatHp).toBe(0);
    expect(formatCombatResolutionForNarrator(lethalOut.resolution, 'combat', player.name)).toContain(
      'PROTAGONISTA INCAPACITADO (HP ZERADO 0/20)'
    );
  });

  it('B4-5 · staging/discard não rola inimigo, commit ignora <COMBAT_UPDATE> duplicado do jogador e Regenerar NÃO re-rola inimigos', async () => {
    const { store, orchestrator, rolls, id, s, a, e } = await setupCampaignEnv();

    // Configure narrator to mock-openai fetch returning a response that ALSO tries to add duplicate player successes + 1 ally hit
    const settings = await store.getSettings();
    settings.agents.narrator = {
      ...settings.agents.narrator,
      provider: 'openai_compatible',
      baseUrl: 'http://127.0.0.1:9999/v1',
      model: 'mock-gemma',
    };
    settings.agents.keeper = { ...settings.agents.keeper, provider: 'mock' };
    await store.saveSettings(settings);

    const mockNarratorText =
      '[[NARRATOR]] Você descarrega o Núcleo Cinético no peito de Barão Ferro enquanto seu aliado ataca pelo flanco! ' +
      '<SCENE_STATE>{"timeCategory":"dialogue","locationName":"Torre Central"}</SCENE_STATE>' +
      '<COMBAT_UPDATE>{"targets":[{"name":"Barão Ferro","addSuccesses":5},{"name":"Barão Ferro","source":"ally","addSuccesses":1}]}</COMBAT_UPDATE>';

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => makeOpenAiStreamResponse(mockNarratorText))
    );

    // 1. Stage a misclicked roll -> ZERO enemies rolled, ZERO HP/tracker/advantage mutated!
    const stagedWrong = await rolls.roll(id, {
      system: 'hero_world_yze',
      reason: 'Rolagem errada',
      attribute: 'Mente',
      baseDice: 3,
      skillDice: 0,
      powerDice: 0,
      modifier: 0,
      combatAction: 'attack',
      targetId: 'tgt_boss',
      advantageDiceUsed: 1,
    });
    expect(stagedWrong.system).toBe('hero_world_yze');
    expect((stagedWrong as YzeRollResult).combatResolution).toBeUndefined();
    let epNow = await store.getEpisode(id, s, a, e);
    expect(epNow.combatTrackers?.[0].currentSuccesses).toBe(0);
    expect(epNow.playerCombatHp).toBeUndefined();
    expect(epNow.combatAdvantageDice).toBe(1); // NOT consumed yet!

    // 2. Discard misclicked roll -> advantage dice STILL intact, trackers & HP untouched!
    await rolls.discard(id, stagedWrong.id);
    epNow = await store.getEpisode(id, s, a, e);
    expect(epNow.stagedRoll).toBeUndefined();
    expect(epNow.combatAdvantageDice).toBe(1);
    expect(epNow.combatTrackers?.[0].currentSuccesses).toBe(0);

    // 3. Stage corrected attack roll + commit once
    const stagedRight = (await rolls.roll(id, {
      system: 'hero_world_yze',
      reason: 'Ataque contra Barão Ferro',
      attribute: 'Força',
      skill: 'Combate',
      powerName: 'Núcleo Cinético',
      baseDice: 4,
      skillDice: 2,
      powerDice: 4,
      modifier: 0,
      combatAction: 'attack',
      targetId: 'tgt_boss',
      advantageDiceUsed: 1,
    })) as YzeRollResult;

    // Guarantee at least 2 successes via hero point so attack definitely lands
    const boosted = await rolls.spendHeroPoint(id, stagedRight.id, 2);
    const committed = await orchestrator.recordRollAndResolve(id, boosted, true);

    const committedRoll = committed.rollEntry.rollResult as YzeRollResult;
    expect(committedRoll.combatResolution).toBeDefined();
    expect(committedRoll.combatResolution!.enemyRolls).toHaveLength(1);
    expect(committedRoll.combatResolution!.enemyRolls[0].baseDice).toBe(11);

    const expectedPlayerHits = boosted.successes;
    const epAfterCommit = await store.getEpisode(id, s, a, e);
    // Player hits applied ONCE by server + 1 ally hit from <COMBAT_UPDATE>; duplicate player "addSuccesses":5 was IGNORED!
    expect(epAfterCommit.combatTrackers?.[0].currentSuccesses).toBe(expectedPlayerHits + 1);
    expect(epAfterCommit.combatAdvantageDice).toBe(0); // consumed on commit!
    const hpAfterCommit = epAfterCommit.playerCombatHp;
    const enemyDiceAfterCommit = [...committedRoll.combatResolution!.enemyRolls[0].dice];

    // 4. Regenerate Narrator reply -> enemies are NOT rolled again, HP & Boss successes stay IDENTICAL!
    await orchestrator.regenerateLastNarratorReply(id, () => {});
    const epAfterRegen = await store.getEpisode(id, s, a, e);
    expect(epAfterRegen.combatTrackers?.[0].currentSuccesses).toBe(expectedPlayerHits + 1);
    expect(epAfterRegen.playerCombatHp).toBe(hpAfterCommit);

    const transcript = await store.getTranscript(id, s, a, e);
    const rollEntries = transcript.filter((t) => t.role === 'roll_result');
    expect(rollEntries).toHaveLength(1);
    expect((rollEntries[0].rollResult as YzeRollResult).combatResolution!.enemyRolls[0].dice).toEqual(
      enemyDiceAfterCommit
    );
  });

  it('B4-6 · Undo da entrada roll_result reverte placar, HP de combate e Vantagem Tática', async () => {
    const { store, orchestrator, rolls, id, s, a, e } = await setupCampaignEnv();

    const staged = (await rolls.roll(id, {
      system: 'hero_world_yze',
      reason: 'Ataque contra Barão Ferro',
      attribute: 'Força',
      baseDice: 4,
      skillDice: 2,
      powerDice: 4,
      modifier: 0,
      combatAction: 'attack',
      targetId: 'tgt_boss',
      advantageDiceUsed: 1,
    })) as YzeRollResult;
    const boosted = await rolls.spendHeroPoint(id, staged.id, 1);

    await orchestrator.recordRollAndResolve(id, boosted, false);
    let ep = await store.getEpisode(id, s, a, e);
    expect(ep.combatTrackers?.[0].currentSuccesses).toBe(boosted.successes);
    expect(ep.combatAdvantageDice).toBe(0);
    expect(ep.playerCombatHp).toBeDefined();

    // Undo the roll_result entry -> reverts tracker, combat HP, and advantage dice!
    await orchestrator.undoLastTurn(id, 'turn');
    ep = await store.getEpisode(id, s, a, e);
    expect(ep.combatTrackers?.[0].currentSuccesses).toBe(0);
    expect(ep.combatAdvantageDice).toBe(1);
    expect(ep.playerCombatHp).toBeUndefined();
  });

  it('B4-7 · Registrar no log sem narrar + narração própria do jogador vincula o combate resolvido e impede dano duplicado', async () => {
    const { store, orchestrator, rolls, id, s, a, e } = await setupCampaignEnv();

    const settings = await store.getSettings();
    settings.agents.narrator = {
      ...settings.agents.narrator,
      provider: 'openai_compatible',
      baseUrl: 'http://127.0.0.1:9999/v1',
      model: 'mock-gemma',
    };
    settings.agents.keeper = { ...settings.agents.keeper, provider: 'mock' };
    await store.saveSettings(settings);

    const capturedPrompts: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        capturedPrompts.push(String(init?.body ?? ''));
        return makeOpenAiStreamResponse(
          '[[NARRATOR]] Barão Ferro absorve o choque e contra-ataca! ' +
            '<SCENE_STATE>{"timeCategory":"dialogue","locationName":"Torre Central"}</SCENE_STATE>' +
            '<COMBAT_UPDATE>{"targets":[{"name":"Barão Ferro","addSuccesses":4}]}</COMBAT_UPDATE>'
        );
      })
    );

    const staged = (await rolls.roll(id, {
      system: 'hero_world_yze',
      reason: 'Ataque contra Barão Ferro',
      attribute: 'Força',
      skill: 'Combate',
      powerName: 'Núcleo Cinético',
      baseDice: 4,
      skillDice: 2,
      powerDice: 4,
      modifier: 0,
      combatAction: 'attack',
      targetId: 'tgt_boss',
    })) as YzeRollResult;
    const boosted = await rolls.spendHeroPoint(id, staged.id, 2);

    // 1. Player clicks "Registrar Stats e Escrever Minha Narração" (resolveWithNarrator = false)
    const committed = await orchestrator.recordRollAndResolve(id, boosted, false);
    expect(committed.narratorEntry).toBeUndefined();
    const res = (committed.rollEntry.rollResult as YzeRollResult).combatResolution!;
    expect(res.enemyRolls).toHaveLength(1);
    expect(res.enemyRolls[0].baseDice).toBe(11);
    const hpAfterLog = (await store.getEpisode(id, s, a, e)).playerCombatHp;

    // 2. Player writes their OWN narration after seeing the enemy dice & combat card
    await orchestrator.playNarratorTurn(
      id,
      'Eu descarrego o Núcleo Cinético no peito de Barão Ferro e aguento firme o contragolpe dele!',
      () => {}
    );

    // Narrator MUST have received [RESOLUÇÃO DE COMBATE CALCULADA PELO SERVIDOR] AND duplicate player addSuccesses=4 MUST be blocked!
    expect(capturedPrompts).toHaveLength(1);
    expect(capturedPrompts[0]).toContain('RESOLUÇÃO DE COMBATE CALCULADA PELO SERVIDOR');
    const epAfterPlayerNarration = await store.getEpisode(id, s, a, e);
    expect(epAfterPlayerNarration.combatTrackers?.[0].currentSuccesses).toBe(boosted.successes);
    expect(epAfterPlayerNarration.playerCombatHp).toBe(hpAfterLog);

    // 3. Regenerating that narrator reply STILL blocks duplicate player damage and never re-rolls enemies!
    await orchestrator.regenerateLastNarratorReply(id, () => {});
    const epAfterRegen = await store.getEpisode(id, s, a, e);
    expect(epAfterRegen.combatTrackers?.[0].currentSuccesses).toBe(boosted.successes);
    expect(epAfterRegen.playerCombatHp).toBe(hpAfterLog);
  });

  it('B4-8 · KV-Cache GPU: staticContextText em messages[1] fica 100% idêntico no combate e janela em blocos preserva prefixo por 12 turnos', async () => {
    // 1. Block-strided window stays frozen across 11/12 consecutive turns
    expect(computeStableTranscriptWindowStart(60)).toBe(0);
    expect(computeStableTranscriptWindowStart(71)).toBe(0);
    expect(computeStableTranscriptWindowStart(72)).toBe(12);
    expect(computeStableTranscriptWindowStart(83)).toBe(12);
    expect(computeStableTranscriptWindowStart(84)).toBe(24);
    expect(computeStableTranscriptWindowStart(95)).toBe(24);

    // 2. Live prompt messages[0] + messages[1] stay byte-identical across combat turns when HP, Stress & Combat Trackers change!
    const { store, orchestrator, id, s, a, e } = await setupCampaignEnv();
    const settings = await store.getSettings();
    settings.agents.narrator = {
      ...settings.agents.narrator,
      provider: 'openai_compatible',
      baseUrl: 'http://127.0.0.1:9999/v1',
      model: 'mock-gemma',
    };
    settings.agents.keeper = { ...settings.agents.keeper, provider: 'mock' };
    await store.saveSettings(settings);

    const sentMessageBatches: Array<Array<{ role: string; content: string }>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { messages: Array<{ role: string; content: string }> };
        sentMessageBatches.push(body.messages);
        return makeOpenAiStreamResponse(
          '[[NARRATOR]] Barão Ferro avança pelo salão sob fumaça! <SCENE_STATE>{"timeCategory":"dialogue","locationName":"Torre Central"}</SCENE_STATE>'
        );
      })
    );

    await orchestrator.playNarratorTurn(id, 'Eu avanço para pressionar Barão Ferro.', () => {});

    // Mutate HP, Stress, Constitution, and Boss combat tracker between turns!
    const player = (await store.getPlayer(id)) as YzePlayerSheet;
    player.attributes['Constituição'].current = 4;
    player.stress = 5;
    await store.savePlayer(id, player);
    const ep = await store.getEpisode(id, s, a, e);
    ep.playerCombatHp = 7;
    ep.combatTrackers![0].currentSuccesses = 9;
    await store.saveEpisode(id, ep);

    await orchestrator.playNarratorTurn(id, 'Eu esquivo da investida dele!', () => {});

    expect(sentMessageBatches).toHaveLength(2);
    // messages[0] (System 1) and messages[1] (System 2 static prefix) MUST be 100% byte-identical!
    expect(sentMessageBatches[1][0].content).toBe(sentMessageBatches[0][0].content);
    expect(sentMessageBatches[1][1].content).toBe(sentMessageBatches[0][1].content);
    // Volatile combat state (HP 7/20, Boss 9/18) MUST be in System 3 AFTER chat history (right before final user message)!
    const turn2Msgs = sentMessageBatches[1];
    const sys3 = turn2Msgs[turn2Msgs.length - 2];
    expect(sys3.role).toBe('system');
    expect(sys3.content).toContain('HP de Combate: 7/20');
    expect(sys3.content).toContain('9/18 sucessos');
    // And messages[1] must NOT contain volatile combat numbers!
    expect(turn2Msgs[1].content).not.toContain('HP de Combate');
    expect(turn2Msgs[1].content).not.toContain('Placar de Combate Ativo');
  });
});
