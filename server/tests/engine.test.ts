import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  BESTIARY_JSON_TEMPLATE,
  CHARACTER_BATCH_JSON_TEMPLATE,
  CHARACTER_MARKDOWN_TEMPLATE,
  computeRelationProfile,
  computeRelationTier,
} from '@rps/shared';
import { rollLiteDnD, rollYze, pushYzeRoll } from '../src/rules/diceEngine.js';
import {
  advanceTimelineClock,
  describeDaylightForClock,
  estimateTurnElapsedMinutes,
  extractExplicitActionDuration,
  resolveProvisionalTurnMinutes,
  syncTimelineForwardToEpisodeStart,
} from '../src/rules/timeEngine.js';
import { FileMemoryStore } from '../src/storage/fileStore.js';
import { parseUploadedFile } from '../src/storage/contextIngest.js';
import { generatePortraitImage } from '../src/storage/portraitEngine.js';
import {
  AgentOrchestrator,
  clampScmRelationUpsertsForEpisode,
  evaluateArcAdvancementGate,
  parseNarratorDirectives,
  type EpisodeRelationDeltaTotals,
} from '../src/agents/orchestrator.js';
import { matchExistingCharacter } from '../src/agents/seasonLifecycle.js';

function sequenceRng(values: number[]) {
  let idx = 0;
  return (_min: number, _max: number) => {
    const val = values[idx % values.length];
    idx += 1;
    return val;
  };
}

describe('Dice Engines (LiteDnD & Hero World Year Zero Engine)', () => {
  it('rolls LiteDnD with advantage, modifiers, and detects natural 20', () => {
    const res = rollLiteDnD(
      {
        system: 'lite_dnd',
        reason: 'Escalar a muralha',
        attribute: 'FOR',
        skill: 'Atletismo',
        modifier: 4,
        advantage: 'advantage',
        dc: 18,
      },
      sequenceRng([7, 20])
    );

    expect(res.rolls).toEqual([7, 20]);
    expect(res.chosenRoll).toBe(20);
    expect(res.total).toBe(24);
    expect(res.isCriticalSuccess).toBe(true);
    expect(res.success).toBe(true);
  });

  it('rolls LiteDnD with disadvantage and detects natural 1 failure', () => {
    const res = rollLiteDnD(
      {
        system: 'lite_dnd',
        reason: 'Furtividade na chuva',
        modifier: 5,
        advantage: 'disadvantage',
        dc: 5,
      },
      sequenceRng([18, 1])
    );

    expect(res.chosenRoll).toBe(1);
    expect(res.isCriticalFailure).toBe(true);
    expect(res.success).toBe(false);
  });

  it('rolls Year Zero Engine pool and executes player-initiated Push Roll preserving locked 6s and 1s', () => {
    // 3 base dice [6, 1, 3], 2 skill dice [2, 1], 1 power die [4]
    const initial = rollYze(
      {
        system: 'hero_world_yze',
        reason: 'Saltar entre prédios com Pulso Cinético',
        attribute: 'Agilidade',
        skill: 'Atletismo',
        powerName: 'Pulso Cinético',
        baseDice: 3,
        skillDice: 2,
        powerDice: 1,
        modifier: 0,
      },
      sequenceRng([6, 1, 3, 2, 1, 4])
    );

    expect(initial.successes).toBe(1);
    expect(initial.baseBanes).toBe(1);
    expect(initial.powerBanes).toBe(0);
    expect(initial.canPush).toBe(true);
    expect(initial.pushed).toBe(false);

    // Locked dice: base[0]=6, base[1]=1. Unlocked: base[2]=3, skill[0]=2, skill[1]=1, power[0]=4
    // Push rerolls unlocked -> [6, 5, 6, 1]
    const pushed = pushYzeRoll(initial, sequenceRng([6, 5, 6, 1]));
    expect(pushed.pushed).toBe(true);
    expect(pushed.canPush).toBe(false);
    expect(pushed.successes).toBe(3); // original 6 + two new 6s
    expect(pushed.baseBanes).toBe(1); // original base 1 kept locked
    expect(pushed.powerBanes).toBe(1); // power die rolled 1 on push

    // Cannot push twice
    expect(() => pushYzeRoll(pushed)).toThrow();
  });
});

describe('Disk Memory Store & 4-Agent End-to-End Campaign Pipeline', () => {
  let tmpDir: string;
  let store: FileMemoryStore;
  let orchestrator: AgentOrchestrator;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rps-test-'));
    store = new FileMemoryStore(tmpDir);
    await store.init();
    orchestrator = new AgentOrchestrator(store);
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('persists full Campaign -> Season -> Arc -> Episode hierarchy on disk and runs SCM -> Keeper -> GMD pipeline', async () => {
    // 1. Create Hero World campaign
    const created = await store.createCampaign({
      name: 'Crônicas de Neo-Veridia',
      system: 'hero_world_yze',
      premise: 'Heróis urbanos investigam o desaparecimento de metahumanos.',
      playerName: 'Lucas Andrade',
    });

    const cid = created.meta.id;
    expect(created.player.system).toBe('hero_world_yze');

    // 2. Plan Season 1 via GMD with player Plot Seeds
    const planned = await orchestrator.planNewSeason(cid, {
      title: 'Temporada 1: Apagão',
      premise: 'Um blecaute misterioso drena poderes no Distrito Industrial.',
      plotSeeds: [
        {
          title: 'Traição na Divisão Metahumana',
          description: 'Alguém de dentro da polícia vaza rotas dos heróis.',
          priority: 'must_happen',
        },
        {
          title: 'Reencontro com um antigo mentor',
          description: 'Um herói aposentado reaparece com um aviso.',
          priority: 'may_happen',
        },
      ],
    });

    expect(planned.seasonId).toBe('season_01');
    expect(planned.arcId).toBe('arc_01');
    expect(planned.episodeId).toBe('ep_01');
    expect(planned.snapshot.characters.length).toBeGreaterThan(0);
    expect(planned.snapshot.locations.length).toBeGreaterThan(0);

    // 2B. Verify Fog-of-War isolation: GMD secrets & Season End Goal MUST NOT leak into Narrator's Context Pack!
    const pack = await orchestrator.getActiveContextPack(cid);
    expect(pack.stats.fogOfWarEnforced).toBe(true);
    expect(pack.contextText).toContain(pack.episode.centralTheme);
    expect(pack.contextText).not.toContain(pack.season.endGoal);
    expect(pack.contextText).not.toContain('SEGREDO DO GMD');

    // 2C. Fire Narrator's dedicated Episode Opening Command with custom Central Theme
    let openingStreamed = '';
    const opened = await orchestrator.startEpisodeWithNarrator(
      cid,
      { centralThemeOverride: 'Combate Brutal na Plataforma 4 (Sem Plot Armor)' },
      (tok) => {
        openingStreamed += tok;
      }
    );
    expect(openingStreamed.length).toBeGreaterThan(10);
    expect(opened.episode.openingGenerated).toBe(true);
    expect(opened.episode.centralTheme).toBe('Combate Brutal na Plataforma 4 (Sem Plot Armor)');

    // 3. Real-time Narrator turn triggers structured ROLL_REQUEST without taking player agency
    let streamed = '';
    const turn = await orchestrator.playNarratorTurn(
      cid,
      'Eu salto até a porta arrombada para investigar os sinais de energia com cuidado.',
      (tok) => {
        streamed += tok;
      }
    );

    expect(streamed.length).toBeGreaterThan(10);
    expect(turn.rollRequest).not.toBeNull();
    expect(turn.rollRequest?.system).toBe('hero_world_yze');

    // 4. Player rolls YZE dice and commits result -> Narrator resolves
    const diceResult = rollYze(
      {
        system: 'hero_world_yze',
        reason: turn.rollRequest!.reason,
        attribute: 'Mente',
        skill: 'Investigação',
        baseDice: 3,
        skillDice: 2,
        powerDice: 2,
        modifier: 0,
        requestId: turn.rollRequest!.id,
      },
      sequenceRng([6, 3, 2, 6, 4, 5, 2])
    );

    const committed = await orchestrator.recordRollAndResolve(cid, diceResult, true);
    expect(committed.rollEntry.role).toBe('roll_result');
    expect(committed.narratorEntry?.role).toBe('narrator');

    // 5. End Episode -> runs SCM -> Keeper -> GMD pipeline and activates Episode 2
    const pipeline = await orchestrator.endEpisodeAndRunPipeline(cid);
    expect(pipeline.steps.map((s) => s.agent)).toEqual(['scm', 'keeper', 'gmd']);
    expect(pipeline.nextEpisodeId).toBe('ep_02');

    // Verify files written on disk!
    const ep1SummaryPath = path.join(
      tmpDir,
      'campaigns',
      cid,
      'seasons',
      'season_01',
      'arcs',
      'arc_01',
      'episodes',
      'ep_01',
      'summary.md'
    );
    const summaryContent = await fs.readFile(ep1SummaryPath, 'utf-8');
    expect(summaryContent).toContain('Resumo');

    expect(pipeline.snapshot.timeline.currentDay).toBe(2);
    expect(pipeline.snapshot.timeline.events.length).toBeGreaterThan(0);
    expect(pipeline.snapshot.relations.relations.length).toBeGreaterThan(0);
    expect(pipeline.snapshot.meta.activeEpisodeId).toBe('ep_02');
  });

  it('clones & extends Year Zero rule system, switches campaign system, parses SillyTavern cards, and generates AI cast', async () => {
    // 1. Clone Year Zero and extend with Star Wars Force attribute & Dark Side resource
    const cloned = await store.cloneRuleSystem('hero_world_yze', 'Year Zero — Star Wars');
    cloned.attributes.push({
      key: 'A Força',
      label: 'A Força',
      defaultValue: 3,
      maxValue: 6,
      description: 'Conexão com a Força.',
    });
    cloned.skills.push('Sabre de Luz');
    cloned.extraResources.push({
      id: 'lado_sombrio',
      name: 'Lado Sombrio',
      defaultValue: 0,
      maxValue: 10,
      description: 'Corrupção acumulada.',
    });
    await store.saveRuleSystem(cloned);

    // 2. Create campaign using custom rule system
    const snap = await store.createCampaign({
      name: 'Sombras da Orla Exterior',
      ruleSystemId: cloned.id,
      universe: 'Star Wars',
      premise: 'Jedi exilado enfrenta inquisidores na Orla Exterior.',
      playerName: 'Kaelen Ordo',
    });
    expect(snap.meta.ruleSystemId).toBe(cloned.id);
    expect(snap.player.system).toBe('hero_world_yze');
    if (snap.player.system === 'hero_world_yze') {
      expect(snap.player.attributes['A Força']).toEqual({ current: 3, max: 3 });
      expect(snap.player.skills['Sabre de Luz']).toBe(1);
      expect(snap.player.customResources['Lado Sombrio']).toEqual({ current: 0, max: 10 });
    }

    // 3. Parse a SillyTavern Character Card v2 JSON
    const stCard = parseUploadedFile(
      'darth_malakor.json',
      JSON.stringify({
        spec: 'chara_card_v2',
        data: {
          name: 'Darth Malakor',
          description: 'Inquisidor implacável de armadura negra.',
          personality: 'Frio e calculista.',
          scenario: 'Caça sobreviventes da Ordem.',
        },
      })
    );
    expect(stCard.kind).toBe('character');
    if (stCard.kind === 'character') {
      expect(stCard.character.name).toBe('Darth Malakor');
    }

    // 4. Generate original AI cast (1 villain + 2 secondary + 1 tertiary)
    const aiCast = await orchestrator.generateOriginalCast({
      universe: 'Star Wars',
      genre: 'Space Opera',
      premise: snap.meta.premise,
      counts: { villain: 1, secondary: 2, tertiary: 1 },
    });
    expect(aiCast.characters).toHaveLength(4);

    // 5. Plan 2 seasons (Season 1 active, Season 2 planned)
    await orchestrator.planNewSeason(snap.meta.id, {
      title: 'Temporada 1: Exílio',
      premise: 'Sobreviver à caçada inicial.',
      plotSeeds: [{ title: 'Duelo nas docas de Nar Shaddaa', priority: 'must_happen' }],
      activate: true,
    });
    await orchestrator.planNewSeason(snap.meta.id, {
      title: 'Temporada 2: Contra-Ataque',
      premise: 'Desmantelar a base dos inquisidores.',
      plotSeeds: [{ title: 'Invasão da fortaleza orbital', priority: 'must_happen' }],
      activate: false,
    });

    const finalSnap = await store.getCampaignSnapshot(snap.meta.id);
    expect(finalSnap.seasons).toHaveLength(2);
    expect(finalSnap.meta.activeSeasonId).toBe('season_01');
    expect(finalSnap.seasons[1].season.status).toBe('planned');
  });

  it('advances realistic in-world clock (1m chat, 30m work, 3h road travel) and saves generated power-themed headshots to disk', async () => {
    const snap = await store.createCampaign({
      name: 'Teste Relógio e Retratos',
      ruleSystemId: 'hero_world_yze',
      universe: 'Marvel',
      playerName: 'Peter',
    });

    // 1. Realistic duration heuristics
    const chatEst = estimateTurnElapsedMinutes('Eu pergunto a ela o que aconteceu aqui.', '');
    expect(chatEst.minutes).toBe(1);

    const workEst = estimateTurnElapsedMinutes('Vou trabalhar no laboratório por 30 minutos analisando amostras.', '');
    expect(workEst.minutes).toBe(30);

    const roadEst = estimateTurnElapsedMinutes('Entrei no carro e fui pra cidade vizinha investigar na estrada.', '');
    expect(roadEst.minutes).toBe(180);

    // 2. Clock rollover across midnight updates date ISO and day number
    const baseTimeline = { ...snap.timeline, currentHour: 22, currentMinute: 30, currentDay: 1, currentDateISO: '2026-03-14' };
    const afterTravel = advanceTimelineClock(baseTimeline, 180, 'Estrada até cidade vizinha', 'Cidade Vizinha');
    expect(afterTravel.currentDay).toBe(2);
    expect(afterTravel.currentDateISO).toBe('2026-03-15');
    expect(afterTravel.currentHour).toBe(1);
    expect(afterTravel.currentMinute).toBe(30);
    expect(afterTravel.currentLocationName).toBe('Cidade Vizinha');

    // 3. Generate stylized power-themed headshot and persist on disk
    const img = await generatePortraitImage(
      { name: 'Pyro Lord', role: 'Vilão', tier: 'villain', universe: 'Marvel', powersOrTraits: 'Fogo e Plasma' },
      'stylized_svg'
    );
    expect(img.ext).toBe('svg');
    expect(img.buffer.toString('utf-8')).toContain('<svg');
    const url = await store.savePortraitFile(snap.meta.id, 'Pyro Lord', img.buffer, img.ext);
    expect(url).toContain(`/api/campaigns/${snap.meta.id}/portraits/`);
  });

  it('proposes factions & character network via GMD and runs World State Regenerator with direct reactions + unaffected personal lives', async () => {
    const worldHistory = [
      {
        id: 'wh_1',
        dateLabel: '2 anos antes',
        title: 'A Guerra Civil dos Heróis',
        description: 'Um confronto brutal dividiu heróis e vilões após uma traição pública.',
        involvedNames: ['Tony Stark', 'Steve Rogers'],
        relationshipImpact: 'Quebrou a confiança e gerou alta tensão entre os dois.',
      },
    ];
    const snap = await store.createCampaign({
      name: 'Universo Marvel Vivo',
      ruleSystemId: 'hero_world_yze',
      universe: 'Marvel',
      premise: 'Mutantes enfrentam o Apocalipse enquanto Nova York e Latvéria seguem seus rumos.',
      startEraLabel: 'Pós-Guerra Civil',
      startDateISO: '2026-05-10',
      startTimeOfDay: '19:30',
      worldHistory,
      playerName: 'Ciclope',
    });

    // Verify pre-campaign history seeded into Timeline with custom start date/era
    expect(snap.timeline.eraLabel).toBe('Pós-Guerra Civil');
    expect(snap.timeline.currentHour).toBe(19);
    expect(snap.timeline.currentMinute).toBe(30);
    expect(snap.timeline.events.some((e) => e.isPreCampaign && e.title === 'A Guerra Civil dos Heróis')).toBe(true);

    // 1. GMD proposes Factions (groups, solo actors, personal circles) + Character Connections from World History
    const proposal = await orchestrator.proposeFactionsAndNetwork({
      universe: 'Marvel',
      genre: 'Super-Heróis',
      premise: snap.meta.premise,
      playerName: 'Ciclope',
      startEraLabel: 'Pós-Guerra Civil',
      startDateISO: '2026-05-10',
      worldHistory,
      cast: [
        { name: 'Magneto', role: 'Líder da Irmandade', tier: 'villain' },
        { name: 'Wolverine', role: 'X-Men', tier: 'ally' },
        { name: 'Peter Parker', role: 'Fotógrafo / Homem-Aranha em NY', tier: 'tertiary' },
      ],
    });
    expect(proposal.factions.length).toBeGreaterThanOrEqual(3);
    expect(proposal.factions.some((f) => f.kind === 'personal_circle')).toBe(true);
    const civilWarRel = proposal.characterConnections.find(
      (c) => c.fromName === 'Tony Stark' && c.toName === 'Steve Rogers'
    );
    expect(civilWarRel).toBeDefined();
    expect(civilWarRel!.trust).toBeLessThan(0);
    expect(civilWarRel!.tension).toBeGreaterThanOrEqual(6);
    expect(computeRelationTier({ trust: -7, tension: 8, fear: 8 }).label).toBe('Inimigo Amedrontado');

    // Persist confirmed factions into worldState
    const ws = await store.getWorldState(snap.meta.id);
    ws.factions = proposal.factions.map((f) => ({
      ...f,
      memberIds: f.memberNames,
      minionIds: [],
      reactionToPlayer: '',
      factionRelations: [],
      recentEvents: [],
    }));
    await store.saveWorldState(snap.meta.id, ws);

    // 2. Run World State Regenerator after defeating Apocalypse
    const regen = await orchestrator.runWorldStateRegenerator(snap.meta.id, {
      trigger: 'between_seasons',
      recentOutcomeSummary: 'O Player e os X-Men derrotaram o Apocalipse.',
      timePassedHint: '1 mês',
    });

    expect(regen.report.events.some((e) => e.impactLevel === 'direct_reaction')).toBe(true);
    expect(regen.report.events.some((e) => e.impactLevel === 'unaffected_own_life')).toBe(true);
    expect(regen.snapshot.worldState.worldTurns).toHaveLength(1);
    expect(regen.snapshot.worldState.factions.some((f) => f.stanceTowardPlayer === 'fearful')).toBe(true);
    expect(regen.snapshot.timeline.currentDay).toBeGreaterThan(1);
  });

  it('computes 6-axis unique relationship archetypes (Logan/Ororo, Jean/Scott, Friendly vs Hostile Rivalry) and shards relations per entity on disk', async () => {
    // 1. Exact user archetypes
    const loganOroro = computeRelationProfile({
      affinity: 8,
      trust: 8,
      tension: 1,
      fear: 0,
      respect: 9,
      attachment: 10,
      isRomantic: false,
    });
    expect(loganOroro.archetype).toBe('Irmandade / Melhores Amigos');
    expect(loganOroro.attachmentCap).toBe(10);

    const jeanScott = computeRelationProfile({
      affinity: 9,
      trust: 8,
      tension: 2,
      fear: 0,
      respect: 8,
      attachment: 18,
      isRomantic: true,
    });
    expect(jeanScott.archetype).toBe('Romance Profundo');
    expect(jeanScott.attachmentCap).toBe(20);

    const friendlyRivalry = computeRelationProfile({
      affinity: 3,
      trust: 4,
      tension: 7,
      fear: 0,
      respect: 8,
      attachment: 5,
    });
    expect(friendlyRivalry.archetype).toBe('Rivalidade Amigável');

    const hostileRivalry = computeRelationProfile({
      affinity: -3,
      trust: -4,
      tension: 8,
      fear: 1,
      respect: -4,
      attachment: 2,
    });
    expect(hostileRivalry.archetype).toBe('Rivalidade Hostil');

    // 2. Verify sharded sparse storage on disk (world/relations/by_entity/<id>.json)
    const snap = await store.createCampaign({
      name: 'Mansão X — Relações Sharded',
      ruleSystemId: 'hero_world_yze',
      universe: 'Marvel',
      playerName: 'Logan',
    });

    const now = new Date().toISOString();
    await store.saveRelations(snap.meta.id, {
      relations: [
        {
          id: 'rel_1',
          fromId: 'player',
          toId: 'ororo',
          label: 'Melhores Amigos',
          affinity: 8,
          trust: 8,
          tension: 1,
          fear: 0,
          respect: 9,
          attachment: 10,
          isRomantic: false,
          summary: 'Confiam a vida um ao outro.',
          history: ['Anos nos X-Men'],
          updatedAt: now,
        },
        {
          id: 'rel_2',
          fromId: 'jean',
          toId: 'scott',
          label: 'Namorados',
          affinity: 9,
          trust: 8,
          tension: 2,
          fear: 0,
          respect: 8,
          attachment: 18,
          isRomantic: true,
          summary: 'Casal de longa data.',
          history: ['Relacionamento profundo'],
          updatedAt: now,
        },
      ],
      updatedAt: now,
    });

    // Verify per-entity shards exist on disk and O(k) query loads only requested actors
    const shardDir = path.join(tmpDir, 'campaigns', snap.meta.id, 'world', 'relations', 'by_entity');
    const shardFiles = await fs.readdir(shardDir);
    expect(shardFiles).toContain('player.json');
    expect(shardFiles).toContain('ororo.json');
    expect(shardFiles).toContain('jean.json');
    expect(shardFiles).toContain('scott.json');

    const onlyJean = await store.getRelationsForEntities(snap.meta.id, ['jean']);
    expect(onlyJean).toHaveLength(1);
    expect(onlyJean[0].toId).toBe('scott');
    expect(onlyJean[0].attachment).toBe(18);

    // 3. Verify On-Demand Mention Retrieval hydrates off-screen NPCs & their relations when mentioned in dialogue!
    await store.saveCharacter(snap.meta.id, {
      id: 'jean',
      name: 'Jean Grey',
      role: 'Telepata dos X-Men',
      tier: 'secondary',
      origin: 'user',
      sourceUrl: '',
      portraitUrl: '',
      powersOrTraits: 'Telepatia / Fênix',
      weaknesses: 'Sobrecarga emocional',
      status: 'active',
      subStatus: 'available',
      subStatusNote: '',
      currentLocationId: 'mansao_x_enfermaria',
      appearance: 'Cabelos ruivos',
      personality: 'Empática e intensa',
      speechStyle: 'Calma e acolhedora',
      exampleDialogue: '',
      backstory: '',
      actingSubtext: '',
      goals: [],
      secrets: [],
      memories: [],
      tags: [],
      updatedAt: now,
    });
    await store.saveCharacter(snap.meta.id, {
      id: 'scott',
      name: 'Scott Summers',
      role: 'Líder de Campo',
      tier: 'secondary',
      origin: 'user',
      sourceUrl: '',
      portraitUrl: '',
      powersOrTraits: 'Rajada Óptica',
      weaknesses: 'Visor danificado',
      status: 'active',
      subStatus: 'available',
      subStatusNote: '',
      currentLocationId: 'mansao_x_sala_comando',
      appearance: 'Visor de rubi',
      personality: 'Disciplinado',
      speechStyle: 'Tático e firme',
      exampleDialogue: '',
      backstory: '',
      actingSubtext: '',
      goals: [],
      secrets: [],
      memories: [],
      tags: [],
      updatedAt: now,
    });

    await orchestrator.planNewSeason(snap.meta.id, {
      title: 'Temporada 1',
      premise: 'Patrulha noturna na Estação Central.',
      plotSeeds: [],
    });

    // Mention Jean Grey and Scott Summers even though neither is featured in Ep 1!
    const afterMention = await orchestrator.playNarratorTurn(
      snap.meta.id,
      'Ei, como a Jean Grey e o Scott estão se dando ultimamente?',
      () => {}
    );
    expect(afterMention.entry.role).toBe('narrator');
    const pack = await orchestrator.getActiveContextPack(snap.meta.id);
    expect(pack.stats.mentionedOffScreenCharacters).toBeGreaterThanOrEqual(2);
    expect(pack.contextText).toContain('[FORA DE CENA] Jean Grey');
    expect(pack.contextText).toContain('[FORA DE CENA] Scott Summers');
    expect(pack.contextText).toContain('Romance Profundo');
  });

  it('parses RPS JSON & Markdown batch character templates (X-Men), factions/relations v2, and SillyTavern mes_example into Acting Cards', async () => {
    // 1. JSON template v2 (with factions + relations)
    const jsonRes = parseUploadedFile('xmen.json', JSON.stringify(CHARACTER_BATCH_JSON_TEMPLATE));
    expect(jsonRes.kind).toBe('characters_batch');
    if (jsonRes.kind === 'characters_batch') {
      expect(jsonRes.characters).toHaveLength(1);
      expect(jsonRes.characters[0].name).toContain('Logan');
      expect(jsonRes.characters[0].threatTier).toBe('elite');
      expect(jsonRes.characters[0].status).toBe('active');
      expect(jsonRes.characters[0].subStatus).toBe('available');
      expect(jsonRes.characters[0].subStatusNote).toContain('prontidão');
      expect(jsonRes.characters[0].currentLocationId).toBe('mansao_xmen');
      expect(jsonRes.characters[0].speechStyle).toContain('curtas');
      expect(jsonRes.characters[0].exampleDialogue).toContain('discurso');
      expect(jsonRes.characters[0].weaknesses).toContain('Magnetismo');
      expect(jsonRes.characters[0].actingSubtext).toContain('Canadá');
      expect(jsonRes.factions).toHaveLength(1);
      expect(jsonRes.factions?.[0].name).toContain('Instituto Xavier');
      expect(jsonRes.relations).toHaveLength(1);
      expect(jsonRes.relations?.[0].fromName).toContain('Logan');
      expect(jsonRes.relations?.[0].tension).toBe(7);
    }

    // 1b. Backwards-compatible v1 JSON with single character (no factions/relations)
    const v1SingleRes = parseUploadedFile(
      'xmen_v1.json',
      JSON.stringify({ rps_template_version: 1, characters: CHARACTER_BATCH_JSON_TEMPLATE.characters })
    );
    expect(v1SingleRes.kind).toBe('character');

    // 1c. Canonical short-name resolution and 6-axis clamping in relations
    const normRes = parseUploadedFile(
      'xmen_norm.json',
      JSON.stringify({
        rps_template_version: 2,
        characters: [
          { name: 'Emma Frost (Rainha Branca)', personality: 'Elitista' },
          { name: 'Katherine "Kitty" Pryde', personality: 'Corajosa' },
        ],
        relations: [
          {
            fromName: 'Emma Frost',
            toName: 'Kitty',
            label: 'Rivalidade',
            affinity: -99,
            trust: -8,
            tension: 12,
            fear: -2,
            respect: -3,
            attachment: 16,
            isRomantic: false,
            summary: 'Guerra fria',
          },
        ],
      })
    );
    expect(normRes.kind).toBe('characters_batch');
    if (normRes.kind === 'characters_batch') {
      const rel = normRes.relations?.[0];
      expect(rel?.fromName).toBe('Emma Frost (Rainha Branca)');
      expect(rel?.toName).toBe('Katherine "Kitty" Pryde');
      expect(rel?.affinity).toBe(-10);
      expect(rel?.tension).toBe(10);
      expect(rel?.fear).toBe(0);
      // attachment > 10 promotes isRomantic=true in schema (matches computeRelationProfile)
      expect(rel?.isRomantic).toBe(true);
      expect(rel?.attachment).toBe(16);
    }

    // 1d. Standalone Bestiary JSON template & faction minion auto-linking
    const bestiaryRes = parseUploadedFile('bestiary.json', JSON.stringify(BESTIARY_JSON_TEMPLATE));
    expect(bestiaryRes.kind).toBe('bestiary_batch');
    if (bestiaryRes.kind === 'bestiary_batch') {
      expect(bestiaryRes.bestiary).toHaveLength(1);
      expect(bestiaryRes.bestiary[0].id).toBe('purificador_choque');
      expect(bestiaryRes.bestiary[0].threatTier).toBe('minion');
      expect(bestiaryRes.bestiary[0].factionId).toBe('purificadores_stryker');
    }

    const linkedRes = parseUploadedFile(
      'bundled_bestiary.json',
      JSON.stringify({
        characters: [{ name: 'William Stryker', role: 'Líder', tier: 'villain', threatTier: 'trained' }],
        factions: [{ id: 'purificadores_stryker', name: 'Purificadores' }],
        bestiary: BESTIARY_JSON_TEMPLATE.bestiary,
      })
    );
    expect(linkedRes.kind).toBe('characters_batch');
    if (linkedRes.kind === 'characters_batch') {
      expect(linkedRes.characters[0].threatTier).toBe('trained');
      expect(linkedRes.factions?.[0].minionIds).toContain('purificador_choque');
      expect(linkedRes.bestiary).toHaveLength(1);
    }

    // 1e. Standalone Locations JSON import
    const locsRes = parseUploadedFile(
      'locations.json',
      JSON.stringify({
        rps_locations_version: 1,
        locations: [
          {
            id: 'ilha_de_genosha',
            name: 'Ilha de Genosha',
            scope: 'canonical',
            category: 'city_landmark',
            region: 'Oceano Índico',
            controlledBy: 'Magistrados',
            accessLevel: 'restricted',
            status: 'intact',
            description: 'Nação-ilha com regime de trabalho forçado mutante.',
            features: ['Coleiras inibidoras'],
            subLocations: [
              {
                id: 'cidadela_hammer_bay',
                name: 'Cidadela de Hammer Bay',
                floorOrWing: 'Centro Governamental',
                accessLevel: 'restricted',
                status: 'intact',
                description: 'Sede administrativa dos Magistrados.',
                notableObjects: ['Painel de controle das coleiras'],
                typicalOccupants: ['Magistrados'],
              },
            ],
            secrets: ['Economia baseada em Mutados'],
          },
        ],
      })
    );
    expect(locsRes.kind).toBe('locations_batch');
    if (locsRes.kind === 'locations_batch') {
      expect(locsRes.locations).toHaveLength(1);
      expect(locsRes.locations[0].id).toBe('ilha_de_genosha');
      expect(locsRes.locations[0].features).toContain('Coleiras inibidoras');
      expect(locsRes.locations[0].subLocations).toHaveLength(1);
      expect(locsRes.locations[0].subLocations[0].id).toBe('cidadela_hammer_bay');
      expect(locsRes.locations[0].subLocations[0].notableObjects).toContain('Painel de controle das coleiras');
    }

    // 2. Multi-character Markdown template (Ororo + Magneto)
    const mdRes = parseUploadedFile('xmen.md', CHARACTER_MARKDOWN_TEMPLATE);
    expect(mdRes.kind).toBe('characters_batch');
    if (mdRes.kind === 'characters_batch') {
      expect(mdRes.characters).toHaveLength(2);
      expect(mdRes.characters[0].name).toContain('Ororo');
      expect(mdRes.characters[0].threatTier).toBe('boss');
      expect(mdRes.characters[0].status).toBe('active');
      expect(mdRes.characters[0].subStatus).toBe('available');
      expect(mdRes.characters[0].currentLocationId).toBe('mansao_xmen');
      expect(mdRes.characters[0].speechStyle).toContain('firme');
      expect(mdRes.characters[0].actingSubtext).toContain('estática');
      expect(mdRes.characters[1].name).toContain('Magneto');
      expect(mdRes.characters[1].tier).toBe('villain');
      expect(mdRes.characters[1].threatTier).toBe('omega');
      expect(mdRes.characters[1].subStatus).toBe('on_mission');
      expect(mdRes.characters[1].currentLocationId).toBe('asteroide_m');
      expect(mdRes.characters[1].exampleDialogue).toContain('gaiolas');
    }

    // 3. SillyTavern v2 card with mes_example
    const stRes = parseUploadedFile(
      'rogue.json',
      JSON.stringify({
        spec: 'chara_card_v2',
        data: {
          name: 'Vampira (Rogue)',
          description: 'Mecha branca no cabelo castanho, luvas sempre vestidas.',
          personality: 'Forte, protetora e marcada pelo toque letal.',
          mes_example: '"Não encosta em mim sem luvas, docinho."',
        },
      })
    );
    expect(stRes.kind).toBe('character');
    if (stRes.kind === 'character') {
      expect(stRes.character.exampleDialogue).toContain('docinho');
    }
  });

  it('injects spoiler-free actingSubtext into Narrator context while keeping raw secrets hidden', async () => {
    const snap = await store.createCampaign({
      name: 'Campanha Subtexto',
      ruleSystemId: 'hero_world_yze',
      universe: 'Marvel',
      playerName: 'Alex',
    });
    const now = new Date().toISOString();
    await store.saveCharacter(snap.meta.id, {
      id: 'agente_vargas',
      name: 'Agente Vargas',
      role: 'Chefe de Segurança',
      tier: 'secondary',
      origin: 'user',
      sourceUrl: '',
      portraitUrl: '',
      powersOrTraits: '',
      weaknesses: '',
      status: 'active',
      subStatus: 'available',
      subStatusNote: '',
      currentLocationId: '',
      appearance: 'Terno escuro impecável',
      personality: 'Calmo e metódico',
      speechStyle: 'Formal e econômico',
      exampleDialogue: '',
      backstory: '',
      actingSubtext: 'Desvia o olhar sempre que mencionam o cofre do subsolo e checa o relógio.',
      goals: ['Manter a equipe longe do setor norte'],
      secrets: ['SEGREDO_BRUTO_TRAIDOR_LATVERIA_999'],
      memories: [],
      tags: [],
      updatedAt: now,
    });

    await orchestrator.planNewSeason(snap.meta.id, {
      title: 'Temporada 1',
      premise: 'Investigar falhas na segurança da base.',
      plotSeeds: [],
    });

    const pack = await orchestrator.getActiveContextPack(snap.meta.id);
    expect(pack.contextText).toContain('Subtexto de Atuação');
    expect(pack.contextText).toContain('Desvia o olhar sempre que mencionam o cofre do subsolo');
    expect(pack.contextText).not.toContain('SEGREDO_BRUTO_TRAIDOR_LATVERIA_999');
  });

  it('seeds global agnostic locations library, switches active location, and enforces Fog-of-War on location secrets', async () => {
    const library = await store.listGlobalLocations();
    expect(library.some((l) => l.id === 'agnostic_floresta_russa')).toBe(true);
    expect(library.some((l) => l.id === 'agnostic_ilha_pacifico')).toBe(true);

    const snap = await store.createCampaign({
      name: 'Campanha Locais',
      ruleSystemId: 'hero_world_yze',
      universe: 'Marvel',
      playerName: 'Natasha',
    });
    await orchestrator.planNewSeason(snap.meta.id, {
      title: 'Temporada 1',
      premise: 'Operações globais.',
      plotSeeds: [],
    });

    // Import Floresta Russa from global library into campaign & activate it
    const imported = await store.importGlobalLocationToCampaign(snap.meta.id, 'agnostic_floresta_russa');
    expect(imported.scope).toBe('agnostic');
    expect(imported.features.length).toBeGreaterThan(0);

    // Save a Canonical secret HQ with explicit secret marker
    await store.saveLocation(snap.meta.id, {
      id: 'base_secreta_shield',
      name: 'Base Secreta da S.H.I.E.L.D.',
      scope: 'canonical',
      category: 'secret_facility',
      region: 'Coordenadas Classificadas',
      controlledBy: 'S.H.I.E.L.D.',
      accessLevel: 'secret',
      status: 'under_lockdown',
      description: 'Instalação tática subterrânea.',
      atmosphere: 'Luzes táticas azuis e aço escovado.',
      currentState: 'Protocolo de lockdown ativo.',
      features: ['Hangar de Quinjets', 'Celas de contenção'],
      subLocations: [],
      hiddenCues: 'Um terminal do nível 7 recebe pacotes criptografados fora da rede oficial.',
      secrets: ['SEGREDO_LOCAL_CELULA_HYDRA_777'],
      connectedLocationIds: [],
      notableFacts: ['Credencial Nível 7 obrigatória.'],
      tags: ['shield'],
      updatedAt: new Date().toISOString(),
    });

    const switched = await store.setActiveLocation(snap.meta.id, 'base_secreta_shield');
    expect(switched.worldState.activeLocationId).toBe('base_secreta_shield');
    expect(switched.timeline.currentLocationName).toBe('Base Secreta da S.H.I.E.L.D.');

    const pack = await orchestrator.getActiveContextPack(snap.meta.id);
    expect(pack.contextText).toContain('Base Secreta da S.H.I.E.L.D.');
    expect(pack.contextText).toContain('Em Lockdown');
    expect(pack.contextText).toContain('Hangar de Quinjets');
    expect(pack.contextText).toContain('terminal do nível 7');
    expect(pack.contextText).not.toContain('SEGREDO_LOCAL_CELULA_HYDRA_777');
  });

  it('deduplicates GMD initialNpcs against existing characters by canonical name, alias, or nickname', () => {
    const now = new Date().toISOString();
    const base = {
      role: 'X-Man',
      tier: 'neutral' as const,
      origin: 'imported' as const,
      sourceUrl: '',
      portraitUrl: '',
      powersOrTraits: 'Telepatia',
      weaknesses: '',
      status: 'active' as const,
      subStatus: 'available' as const,
      subStatusNote: '',
      currentLocationId: '',
      appearance: '',
      personality: '',
      speechStyle: '',
      exampleDialogue: '',
      backstory: '',
      actingSubtext: '',
      goals: [],
      secrets: [],
      memories: [],
      tags: [],
      updatedAt: now,
    };
    const chars = [
      { ...base, id: 'emma_frost_rainha_branca', name: 'Emma Frost (Rainha Branca)' },
      { ...base, id: 'henry_hank_mccoy_fera', name: 'Henry "Hank" McCoy (Fera)' },
      { ...base, id: 'logan_wolverine', name: 'Logan (Wolverine)' },
    ];

    expect(matchExistingCharacter(chars, 'npc_emma_frost', 'Emma Frost')?.id).toBe('emma_frost_rainha_branca');
    expect(matchExistingCharacter(chars, 'npc_hank_mccoy', 'Hank McCoy')?.id).toBe('henry_hank_mccoy_fera');
    expect(matchExistingCharacter(chars, 'npc_logan_wolverine', 'Wolverine')?.id).toBe('logan_wolverine');
    expect(matchExistingCharacter(chars, 'npc_sargento_vargas', 'Sargento Vargas')).toBeUndefined();
  });

  it('supports regenerating the last Narrator reply and undoing the last turn while protecting SCM checkpoints', async () => {
    const snap = await store.createCampaign({
      name: 'Teste Undo & Regenerate',
      ruleSystemId: 'hero_world_yze',
      universe: 'Marvel',
      playerName: 'Juliano',
    });
    const plan = await orchestrator.planNewSeason(snap.meta.id, {
      title: 'Season 1',
      premise: 'Treino na mansão.',
      plotSeeds: [],
    });

    await orchestrator.startEpisodeWithNarrator(snap.meta.id, {}, () => {});
    await orchestrator.playNarratorTurn(snap.meta.id, 'Mensagem errada incompleta...', () => {});

    const beforeRegen = await store.getTranscript(snap.meta.id, plan.seasonId, plan.arcId, plan.episodeId);
    const oldNarratorId = beforeRegen.filter((t) => t.role === 'narrator').at(-1)?.id;

    // 1. Regenerate last Narrator reply -> replaces narrator entry with a fresh id while preserving player input
    const regen = await orchestrator.regenerateLastNarratorReply(snap.meta.id, () => {});
    expect(regen.entry.id).not.toBe(oldNarratorId);
    expect(regen.transcript.some((t) => t.role === 'player' && t.content === 'Mensagem errada incompleta...')).toBe(true);

    // 2. Undo last turn -> removes both narrator reply and player input and returns removedPlayerMessage
    const undone = await orchestrator.undoLastTurn(snap.meta.id, 'turn');
    expect(undone.removedPlayerMessage).toBe('Mensagem errada incompleta...');
    expect(undone.transcript.some((t) => t.role === 'player')).toBe(false);
    expect(undone.episode.openingGenerated).toBe(true);

    // 3. Run SCM checkpoint and verify undo refuses to delete checkpointed entries
    await orchestrator.runScm(snap.meta.id);
    await expect(orchestrator.undoLastTurn(snap.meta.id, 'turn')).rejects.toThrow(/Checkpoint SCM/i);
  });

  it('surfaces scheduled events on target day with serious warning while keeping secret future events hidden (Fog-of-War)', async () => {
    const snap = await store.createCampaign({
      name: 'Teste Calendario Eventos',
      ruleSystemId: 'hero_world_yze',
      universe: 'Marvel',
      playerName: 'Juliano',
    });
    const plan = await orchestrator.planNewSeason(snap.meta.id, {
      title: 'Season 1',
      premise: 'Rotina e shows em NY.',
      plotSeeds: [],
    });

    const tl = await store.getTimeline(snap.meta.id);
    tl.scheduledEvents = [
      {
        id: 'sched_today_secret',
        title: 'Emboscada no Hangar',
        description: 'Agentes invadem durante a noite.',
        targetDateISO: tl.currentDateISO,
        targetDay: tl.currentDay,
        targetTime: '20:00',
        locationName: 'Hangar',
        priority: 'mandatory',
        visibility: 'secret',
        source: 'manual',
        sourceMessageId: '',
        status: 'pending',
        createdAt: new Date().toISOString(),
      },
      {
        id: 'sched_future_public',
        title: 'Show da Cristal (Dazzler)',
        description: 'Combinado em roleplay para o dia 09.',
        targetDateISO: '',
        targetDay: tl.currentDay + 5,
        targetTime: '21:00',
        locationName: 'Manhattan',
        priority: 'mandatory',
        visibility: 'public',
        source: 'chat_pin',
        sourceMessageId: 'msg_1',
        status: 'pending',
        createdAt: new Date().toISOString(),
      },
      {
        id: 'sched_future_secret',
        title: 'Traicao Secreta Futura',
        description: 'Nao deve vazar antes do dia.',
        targetDateISO: '',
        targetDay: tl.currentDay + 5,
        targetTime: '',
        locationName: '',
        priority: 'mandatory',
        visibility: 'secret',
        source: 'manual',
        sourceMessageId: '',
        status: 'pending',
        createdAt: new Date().toISOString(),
      },
    ];
    await store.saveTimeline(snap.meta.id, tl);

    const pack = await orchestrator.getActiveContextPack(snap.meta.id);
    // Due today event (even secret!) triggers serious warning
    expect(pack.contextText).toContain('AVISO SÉRIO — EVENTOS AGENDADOS PARA HOJE');
    expect(pack.contextText).toContain('Emboscada no Hangar');
    // Public future event appears as reminder
    expect(pack.contextText).toContain('Show da Cristal (Dazzler)');
    // Secret future event is hidden by Fog-of-War
    expect(pack.contextText).not.toContain('Traicao Secreta Futura');

    // Keeper auto-registers new scheduled event and marks completed ones
    await store.applyKeeperUpdates(snap.meta.id, plan.seasonId, plan.arcId, plan.episodeId, {
      newDay: tl.currentDay + 1,
      newTimeOfDay: '09:00',
      newInWorldDate: `Dia ${tl.currentDay + 1} — 09:00`,
      timelineEvents: [],
      addActiveFacts: [],
      removeActiveFacts: [],
      clockUpdates: [],
      continuityAlerts: [],
      continuityBrief: 'Dia encerrado.',
      scheduledEventsToAdd: [
        {
          title: 'Reuniao com Xavier',
          description: 'Combinada para depois de amanha.',
          targetDateISO: '',
          targetDay: tl.currentDay + 3,
          targetTime: '14:00',
          locationName: 'Escritorio',
          priority: 'mandatory',
        },
      ],
      completedScheduledEventIds: ['sched_today_secret'],
    });

    const updatedTl = await store.getTimeline(snap.meta.id);
    expect(updatedTl.scheduledEvents.find((e) => e.id === 'sched_today_secret')?.status).toBe('completed');
    expect(updatedTl.scheduledEvents.some((e) => e.title === 'Reuniao com Xavier' && e.source === 'keeper_auto')).toBe(true);
  });

  it('resolves Physical Clock categories, explicit "- tempo -" actions (ignoring spoken dialogue), forward episode sync, and provisional-to-real Keeper reconciliation', async () => {
    // 1. Explicit duration inside "- ... -" wins over spoken dialogue ("espere 5 minutinhos" ignored, "9 minutos" used!)
    const showerMsg = 'Estou quase pronto, espere 5 minutinhos - Tomo um banho e volto em 9 minutos - Demorei demais?';
    expect(extractExplicitActionDuration(showerMsg)?.minutes).toBe(9);
    // Clock readings like "Vejo que é 8 horas da manhã" must NOT be mistaken for an 8-hour duration!
    expect(
      extractExplicitActionDuration('- olho o relógio e Vejo que é 8 horas da manhã, me movo para a cozinha -')
    ).toBeNull();
    expect(extractExplicitActionDuration('Vou dormir por 8 horas.')?.minutes).toBe(480);
    const provShower = resolveProvisionalTurnMinutes(
      showerMsg,
      'Ele olha o relogio.',
      { timeCategory: 'short_activity', timeReason: 'Banho' },
      false
    );
    expect(provShower.minutes).toBe(9);

    // 2. Closed categories map deterministically (+1, +5, +15, +30, +45, +120, +420)
    expect(resolveProvisionalTurnMinutes('Oi tudo bem?', 'Oi.', { timeCategory: 'dialogue' }, false).minutes).toBe(1);
    expect(resolveProvisionalTurnMinutes('- me visto -', 'Ok.', { timeCategory: 'quick_action' }, false).minutes).toBe(5);
    expect(resolveProvisionalTurnMinutes('- tomo um banho -', 'Ok.', { timeCategory: 'short_activity' }, false).minutes).toBe(15);
    expect(resolveProvisionalTurnMinutes('- investigo a sala -', 'Ok.', { timeCategory: 'work_or_search' }, false).minutes).toBe(30);
    expect(resolveProvisionalTurnMinutes('- pego o carro -', 'Ok.', { timeCategory: 'city_travel' }, false).minutes).toBe(45);
    expect(resolveProvisionalTurnMinutes('- treino pesado -', 'Ok.', { timeCategory: 'long_activity' }, false).minutes).toBe(120);
    expect(resolveProvisionalTurnMinutes('- durmo -', 'Ok.', { timeCategory: 'sleep' }, false).minutes).toBe(420);

    // 3. Sanity guard blocks wild legacy elapsedMinutes (e.g. 321 min during plain dialogue)
    const clamped = resolveProvisionalTurnMinutes('Oi, tudo certo?', 'Sim.', { elapsedMinutes: 321 }, false);
    expect(clamped.minutes).toBeLessThanOrEqual(15);

    // 4. Forward episode-start sync advances Day 2 22:00 -> Day 3 07:30, and never goes backward
    const snap = await store.createCampaign({
      name: 'Teste Relogio Fisico',
      ruleSystemId: 'hero_world_yze',
      universe: 'Marvel',
      playerName: 'Juliano',
    });
    const plan = await orchestrator.planNewSeason(snap.meta.id, {
      title: 'Season 1',
      premise: 'Rotina na mansao.',
      plotSeeds: [],
    });
    const tl = await store.getTimeline(snap.meta.id);
    const syncedForward = syncTimelineForwardToEpisodeStart(tl, 'Dia 3 — 07:30');
    expect(syncedForward.currentDay).toBe(3);
    expect(syncedForward.currentTimeOfDay).toBe('07:30');
    const noBackward = syncTimelineForwardToEpisodeStart(syncedForward, 'Dia 2 — 10:00');
    expect(noBackward.currentDay).toBe(3);
    expect(noBackward.currentTimeOfDay).toBe('07:30');

    // 5. Provisional turn gets upgraded to confirmed real clock by reconcileTurnClockWithKeeper
    await orchestrator.startEpisodeWithNarrator(snap.meta.id, {}, () => {});
    const beforeTurn = await store.getTimeline(snap.meta.id);
    const turn = await orchestrator.playNarratorTurn(snap.meta.id, showerMsg, () => {});
    expect(turn.entry.elapsedMinutes).toBe(9);

    const trBefore = await store.getTranscript(snap.meta.id, plan.seasonId, plan.arcId, plan.episodeId);
    const reconciled = await orchestrator.reconcileTurnClockWithKeeper({
      campaignId: snap.meta.id,
      seasonId: plan.seasonId,
      arcId: plan.arcId,
      episodeId: plan.episodeId,
      batchEntryIds: [turn.entry.id],
      batchEntries: trBefore.slice(-2),
      baseTimeline: beforeTurn,
      endLimit: 'Dia 1 — 23:59',
      availableMinutes: 120,
      provisionalMinutes: 9,
      provisionalReason: 'Banho',
      fallbackLocation: beforeTurn.currentLocationName,
    });
    expect(reconciled?.elapsedMinutes).toBe(9);
    const afterReconcileTl = await store.getTimeline(snap.meta.id);
    expect(afterReconcileTl.clockProvisional).toBe(false);
    const afterTr = await store.getTranscript(snap.meta.id, plan.seasonId, plan.arcId, plan.episodeId);
    const entryAfter = afterTr.find((e) => e.id === turn.entry.id);
    expect(entryAfter?.clockProvisional).toBe(false);
  });

  it('persists objects placed in rooms and new member bedrooms via SCM subLocationUpserts and surfaces them in Narrator context', async () => {
    const snap = await store.createCampaign({
      name: 'Teste SubLocais SCM',
      ruleSystemId: 'hero_world_yze',
      universe: 'Marvel',
      playerName: 'Juliano',
    });
    const plan = await orchestrator.planNewSeason(snap.meta.id, {
      title: 'Season 1',
      premise: 'Vida na mansao.',
      plotSeeds: [],
    });

    const activeLocId = (await store.getWorldState(snap.meta.id)).activeLocationId;
    const baseLoc = (await store.getLocation(snap.meta.id, activeLocId))!;
    await store.saveLocation(snap.meta.id, {
      ...baseLoc,
      subLocations: [
        {
          id: 'quarto_juliano',
          name: 'Quarto de Hospedes de Juliano',
          floorOrWing: '2º Andar',
          accessLevel: 'public',
          status: 'intact',
          description: 'Quarto simples com escrivaninha.',
          atmosphere: 'Silencioso.',
          currentState: 'Arrumado.',
          notableObjects: ['Criado-mudo'],
          typicalOccupants: ['Juliano'],
        },
      ],
    });

    // SCM places a 30-inch TV in Juliano's bedroom AND creates Nightcrawler's new bedroom
    await store.applyScmUpdates(snap.meta.id, plan.seasonId, plan.arcId, plan.episodeId, {
      summaryMarkdown: 'Juliano comprou uma TV de 30 polegadas pro quarto e Noturno ganhou seu proprio quarto.',
      keyEvents: [],
      characterUpserts: [
        {
          id: 'kurt_wagner',
          name: 'Kurt Wagner (Noturno)',
          status: 'active',
          subStatus: 'training',
          subStatusNote: 'Treinando na Sala de Perigo',
          currentLocationId: activeLocId,
          addGoals: [],
          addSecrets: [],
          addMemories: [],
        },
      ],
      locationUpserts: [
        {
          id: activeLocId,
          name: baseLoc.name,
          addFeatures: [],
          addSecrets: [],
          addNotableFacts: [],
          subLocationUpserts: [
            {
              id: 'quarto_juliano',
              name: 'Quarto de Hospedes de Juliano',
              addNotableObjects: ['TV de tubo de 30 polegadas'],
              removeNotableObjects: [],
              addTypicalOccupants: [],
              removeTypicalOccupants: [],
            },
            {
              id: 'quarto_noturno',
              name: 'Quarto de Kurt Wagner (Noturno)',
              floorOrWing: '2º Andar — Ala Jovem',
              description: 'Quarto com barra de trapezio no teto e posters de circo.',
              addNotableObjects: ['Trapezio preso ao teto'],
              removeNotableObjects: [],
              addTypicalOccupants: ['Kurt Wagner (Noturno)'],
              removeTypicalOccupants: [],
            },
          ],
        },
      ],
      relationUpserts: [],
      playerUpdates: { addNotes: [], addInventory: [], removeInventory: [], addConditions: [], removeConditions: [] },
    });

    await store.setActiveLocation(snap.meta.id, activeLocId, 'quarto_juliano');
    const pack = await orchestrator.getActiveContextPack(snap.meta.id);
    expect(pack.contextText).toContain('TV de tubo de 30 polegadas');
    expect(pack.contextText).toContain('Quarto de Kurt Wagner (Noturno)');
    expect(pack.contextText).toContain('Em Treinamento');
    expect(pack.contextText).toContain('Treinando na Sala de Perigo');
  });

  it('hydrates off-screen saved locations on-demand when mentioned in roleplay while enforcing Fog-of-War on secrets', async () => {
    const snap = await store.createCampaign({
      name: 'Teste Locais Sob Demanda',
      ruleSystemId: 'hero_world_yze',
      universe: 'Marvel',
      playerName: 'Juliano',
    });
    const plan = await orchestrator.planNewSeason(snap.meta.id, {
      title: 'Season 1',
      premise: 'Saidas pela cidade.',
      plotSeeds: [],
    });

    const now = new Date().toISOString();
    await store.saveLocation(snap.meta.id, {
      id: 'shopping_westchester',
      name: 'Shopping de Westchester',
      scope: 'canonical',
      category: 'city_landmark',
      region: 'Westchester, NY',
      controlledBy: 'Civil',
      accessLevel: 'public',
      status: 'intact',
      description: 'Shopping amplo dos anos 90 com loja de eletronicos e praca de alimentacao.',
      atmosphere: 'Musica pop nos alto-falantes e cheiro de pipoca.',
      currentState: 'Movimentado no fim de semana.',
      features: [],
      subLocations: [
        {
          id: 'loja_eletronicos',
          name: 'Loja de Eletronicos',
          floorOrWing: '2º Piso',
          accessLevel: 'public',
          status: 'intact',
          description: 'Prateleiras de TVs de tubo e videocassetes.',
          atmosphere: 'Barulho de dezenas de telas ligadas.',
          currentState: 'Aberta.',
          notableObjects: ['TV de 30 polegadas em promocao'],
          typicalOccupants: [],
        },
      ],
      hiddenCues: 'Um vigia observa mutantes perto das escadas rolantes.',
      secrets: ['SEGREDO_PURIFICADORES_SHOPPING_404'],
      connectedLocationIds: [],
      notableFacts: [],
      tags: ['westchester'],
      updatedAt: now,
    });

    // Before mentioning the mall: active context pack does NOT include Shopping de Westchester
    const beforePack = await orchestrator.getActiveContextPack(snap.meta.id);
    expect(beforePack.contextText).not.toContain('Shopping de Westchester');
    expect(beforePack.stats.locationsIncluded).toBe(1);

    // Player mentions going to Shopping de Westchester in dialogue
    await store.appendTranscript(snap.meta.id, plan.seasonId, plan.arcId, plan.episodeId, {
      id: 'msg_shop_1',
      role: 'player',
      content: 'Bora pegar o carro e ir no Shopping de Westchester comprar uma TV!',
      timestamp: now,
    });

    const afterPack = await orchestrator.getActiveContextPack(snap.meta.id);
    expect(afterPack.stats.locationsIncluded).toBe(2);
    expect(afterPack.contextText).toContain('Locais Mencionados / Destinos na Memória');
    expect(afterPack.contextText).toContain('Shopping de Westchester');
    expect(afterPack.contextText).toContain('Loja de Eletronicos');
    // Fog-of-War MUST still block the private secret!
    expect(afterPack.contextText).not.toContain('SEGREDO_PURIFICADORES_SHOPPING_404');
  });

  it('hydrates bestiary on-demand and keeps static contextPack prefix before dynamic tail for GPU KV-cache stability', async () => {
    const snap = await store.createCampaign({
      name: 'Teste Bestiario Sob Demanda',
      ruleSystemId: 'hero_world_yze',
      universe: 'Marvel',
      playerName: 'Juliano',
    });
    const plan = await orchestrator.planNewSeason(snap.meta.id, {
      title: 'Season 1',
      premise: 'Rotina tranquila na mansao.',
      plotSeeds: [],
    });

    const now = new Date().toISOString();
    const ws = await store.getWorldState(snap.meta.id);
    ws.factions = [
      {
        id: 'purificadores_stryker',
        name: 'Purificadores (Cruzada de William Stryker)',
        kind: 'faction',
        leader: 'William Stryker',
        territory: 'EUA',
        ideology: 'Antimutante',
        memberIds: [],
        minionIds: ['purificador_choque'],
        power: 7,
        influence: 6,
        stanceTowardPlayer: 'hostile',
        currentGoal: 'Cacar mutantes',
        currentActivity: 'Patrulha',
        reactionToPlayer: '',
        factionRelations: [],
        recentEvents: [],
      },
      {
        id: 'imperio_shiar',
        name: "Império Shi'ar (Corte Imperial)",
        kind: 'faction',
        leader: 'Lilandra',
        territory: 'Espaco',
        ideology: 'Imperial',
        memberIds: [],
        minionIds: ['comandos_morte_shiar'],
        power: 9,
        influence: 8,
        stanceTowardPlayer: 'neutral',
        currentGoal: 'Vigiar a Terra',
        currentActivity: 'Orbita',
        reactionToPlayer: '',
        factionRelations: [],
        recentEvents: [],
      },
    ];
    ws.bestiary = [
      {
        id: 'purificador_choque',
        name: 'Purificador de Choque',
        factionId: 'purificadores_stryker',
        threatTier: 'minion',
        role: 'Infantaria antimutante',
        description: 'Soldado de assalto equipado contra mutantes.',
        equipmentOrPowers: 'Rifle de pulso',
        tactics: 'Cerco em dupla',
        weaknesses: 'Pouca blindagem',
        tags: ['purificadores'],
      },
      {
        id: 'comandos_morte_shiar',
        name: "Comando da Morte Shi'ar",
        factionId: 'imperio_shiar',
        threatTier: 'elite',
        role: 'Assassino cosmico',
        description: 'Unidade de elite alienigena.',
        equipmentOrPowers: 'Armas de plasma',
        tactics: 'Emboscada',
        weaknesses: 'Sobrecarga energetica',
        tags: ['shiar'],
      },
    ];
    await store.saveWorldState(snap.meta.id, ws);

    // Quiet scene: neither Purifiers nor Shi'ar are mentioned -> 0 bestiary entries hydrated
    const quietPack = await orchestrator.getActiveContextPack(snap.meta.id);
    expect(quietPack.stats.bestiaryIncluded).toBe(0);
    expect(quietPack.contextText).not.toContain('Purificador de Choque');
    expect(quietPack.contextText).not.toContain("Comando da Morte Shi'ar");

    // Mention Purifiers in dialogue -> only Purifiers hydrate, Shi'ar stays unloaded!
    await store.appendTranscript(snap.meta.id, plan.seasonId, plan.arcId, plan.episodeId, {
      id: 'msg_purif_1',
      role: 'player',
      content: 'Vi um furgao dos Purificadores parado perto do portao!',
      timestamp: now,
    });

    const alertPack = await orchestrator.getActiveContextPack(snap.meta.id);
    expect(alertPack.stats.bestiaryIncluded).toBe(1);
    expect(alertPack.contextText).toContain('Purificador de Choque');
    expect(alertPack.contextText).not.toContain("Comando da Morte Shi'ar");

    // Static prefix (NPCs Presentes) MUST appear BEFORE dynamic Bestiary for KV-cache reuse!
    const npcsIdx = alertPack.contextText.indexOf('## Fichas de Atuação dos NPCs Presentes');
    const bestiaryIdx = alertPack.contextText.indexOf('## Bestiário de Capangas & Tropas Relevantes');
    expect(npcsIdx).toBeGreaterThan(-1);
    expect(bestiaryIdx).toBeGreaterThan(npcsIdx);
  });

  it('scrubs leaked internal clock stamps and <INTERNAL_STATE> tags from narrator prose', () => {
    const raw = [
      '[[NPC:logan_wolverine]] — "Não me deve nada, garoto."',
      '',
      '[RELÓGIO FÍSICO ATUAL: 16/05/1996 (Dia 3) · 15:58]',
      '<INTERNAL_STATE>Relógio oficial: 16/05/1996 (Dia 3) · 15:58</INTERNAL_STATE>',
      '<SCENE_STATE>{"timeCategory":"dialogue","timeReason":"Conversa","locationName":"Varanda","speakerId":"logan_wolverine","speakerName":"Logan"}</SCENE_STATE>',
    ].join('\n');
    const parsed = parseNarratorDirectives(raw, 'hero_world_yze');
    expect(parsed.prose).toBe('[[NPC:logan_wolverine]] — "Não me deve nada, garoto."');
    expect(parsed.prose).not.toContain('RELÓGIO FÍSICO');
    expect(parsed.prose).not.toContain('INTERNAL_STATE');
    expect(parsed.sceneState?.timeCategory).toBe('dialogue');
  });

  it('blocks arc advancement whenever any guaranteed (must_happen) Plot Seed linked to the current arc is still pending', () => {
    const arc = {
      linkedSeedIds: ['seed_1', 'seed_3', 'seed_opt'],
      milestones: [
        { id: 'm1', title: 'Marco 1', completed: true },
        { id: 'm2', title: 'Marco 2', completed: true },
        { id: 'm3', title: 'Marco 3', completed: true },
      ],
    };
    const seedsWithPendingGuaranteed = [
      { id: 'seed_1', title: 'Resgate SP', description: '', priority: 'must_happen' as const, status: 'resolved' as const, addedBy: 'player' as const },
      { id: 'seed_3', title: 'Alianca Pulse e Emma', description: '', priority: 'must_happen' as const, status: 'in_progress' as const, addedBy: 'player' as const },
      { id: 'seed_opt', title: 'Evento Opcional', description: '', priority: 'may_happen' as const, status: 'pending' as const, addedBy: 'player' as const },
    ];

    // Even with 3/3 milestones done and GMD requesting advance, pending must_happen seed BLOCKS!
    const blocked = evaluateArcAdvancementGate(arc, seedsWithPendingGuaranteed, true);
    expect(blocked.shouldAdvanceArc).toBe(false);
    expect(blocked.heldBackByGuaranteed).toBe(true);
    expect(blocked.pendingGuaranteedSeeds.map((s) => s.id)).toEqual(['seed_3']);

    // Once all linked must_happen seeds are resolved, optional may_happen seed does NOT block!
    const seedsAllGuaranteedDone = seedsWithPendingGuaranteed.map((s) =>
      s.id === 'seed_3' ? { ...s, status: 'resolved' as const } : s
    );
    const allowed = evaluateArcAdvancementGate(arc, seedsAllGuaranteedDone, true);
    expect(allowed.shouldAdvanceArc).toBe(true);
    expect(allowed.heldBackByGuaranteed).toBe(false);
  });

  it('computes season-aware daylight descriptions and supports guided redo without polluting transcript', async () => {
    // 16:00 in May in NY (Northern spring) is bright mid-afternoon, NOT sunset!
    const nySpring16 = describeDaylightForClock('1996-05-18', 16, 0, 'Westchester, NY');
    expect(nySpring16).toContain('Plena tarde clara');
    expect(nySpring16).toContain('primavera');
    expect(nySpring16).toContain('20:05');

    // 16:40 in December in NY (Northern winter) IS near sunset
    const nyWinter1640 = describeDaylightForClock('1996-12-18', 16, 40, 'Westchester, NY');
    expect(nyWinter1640).toContain('inverno');
    expect(nyWinter1640).toContain('Pôr do sol');

    // 16:00 in May in São Paulo (Southern autumn)
    const spMay16 = describeDaylightForClock('1996-05-18', 16, 0, 'São Paulo, Brasil');
    expect(spMay16).toContain('outono');

    // Guided redo regenerates the last narrator reply cleanly without persisting the correction instruction to transcript
    const snap = await store.createCampaign({
      name: 'Teste Redo Guiado',
      ruleSystemId: 'hero_world_yze',
      universe: 'Marvel',
      playerName: 'Juliano',
    });
    await orchestrator.planNewSeason(snap.meta.id, {
      title: 'Season 1',
      premise: 'Teste de redo guiado.',
      plotSeeds: [],
    });
    await orchestrator.playNarratorTurn(snap.meta.id, 'Olho pela janela da cozinha.', () => {});
    const redoRes = await orchestrator.regenerateLastNarratorReply(
      snap.meta.id,
      () => {},
      'O objeto azul no corredor já foi resolvido antes, não repita isso.'
    );
    expect(redoRes.entry.role).toBe('narrator');
    const allTexts = redoRes.transcript.map((m) => m.content).join('\n');
    expect(allTexts).not.toContain('O objeto azul no corredor já foi resolvido antes');
  });

  it('caps cumulative positive relation gains to +3 per episode across multiple SCM batches', () => {
    const totals: Record<string, EpisodeRelationDeltaTotals> = {};
    const batch1 = clampScmRelationUpsertsForEpisode(
      [
        {
          fromId: 'emma_frost_rainha_branca',
          toId: 'player',
          affinityDelta: 4,
          trustDelta: 2,
          tensionDelta: -4,
          fearDelta: 0,
          respectDelta: 5,
          attachmentDelta: 3,
          summary: 'Almoço na mansão',
        },
      ],
      totals
    );
    expect(batch1[0].affinityDelta).toBe(3);
    expect(batch1[0].trustDelta).toBe(2);
    expect(batch1[0].respectDelta).toBe(3);
    expect(batch1[0].attachmentDelta).toBe(3);
    expect(batch1[0].tensionDelta).toBe(-3);

    // Second SCM batch in the SAME episode tries to add +2 again -> affinity/respect/attachment clamped to 0, trust gets remaining +1!
    const batch2 = clampScmRelationUpsertsForEpisode(
      [
        {
          fromId: 'emma_frost_rainha_branca',
          toId: 'player',
          affinityDelta: 2,
          trustDelta: 2,
          tensionDelta: 4,
          fearDelta: 0,
          respectDelta: 1,
          attachmentDelta: 2,
          summary: 'Vinho no salão',
        },
      ],
      totals
    );
    expect(batch2[0].affinityDelta).toBe(0);
    expect(batch2[0].trustDelta).toBe(1);
    expect(batch2[0].respectDelta).toBe(0);
    expect(batch2[0].attachmentDelta).toBe(0);
    // Tension went from -3 + 4 = +1; and severe negative drops / tension spikes are NOT capped!
    expect(batch2[0].tensionDelta).toBe(4);
    expect(totals['emma_frost_rainha_branca->player'].affinity).toBe(3);
    expect(totals['emma_frost_rainha_branca->player'].trust).toBe(3);
    expect(totals['emma_frost_rainha_branca->player'].respect).toBe(3);

    // Severe betrayal in batch 3: negative trust/affinity drops and high tension spikes pass through uncapped!
    const batch3 = clampScmRelationUpsertsForEpisode(
      [
        {
          fromId: 'scott_summers_ciclope',
          toId: 'player',
          affinityDelta: -5,
          trustDelta: -5,
          tensionDelta: 5,
          fearDelta: 4,
          respectDelta: -4,
          attachmentDelta: 0,
          summary: 'Traição grave em missão',
        },
      ],
      totals
    );
    expect(batch3[0].affinityDelta).toBe(-5);
    expect(batch3[0].trustDelta).toBe(-5);
    expect(batch3[0].tensionDelta).toBe(5);
    expect(batch3[0].fearDelta).toBe(4);
    expect(batch3[0].respectDelta).toBe(-4);
  });
});
