import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileMemoryStore } from '../src/storage/fileStore.js';
import { AgentOrchestrator } from '../src/agents/orchestrator.js';
import { buildNarratorContextPack } from '../src/agents/contextBuilder.js';

describe('Memória Hierárquica, Diário do Protagonista e Blindagem do SCM', () => {
  let tmpDir: string;
  let store: FileMemoryStore;
  let orch: AgentOrchestrator;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rps-memoria-test-'));
    store = new FileMemoryStore(tmpDir);
    orch = new AgentOrchestrator(store);
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  async function setupActiveCampaign() {
    const snap = await store.createCampaign({
      name: 'Campanha Teste Memória',
      system: 'hero_world_yze',
      genre: 'Super-Heróis',
      playerName: 'Juliano',
    });
    const player = await store.getPlayer(snap.meta.id);
    player.biography = 'Idade: 23 anos. 1,86m, físico parrudo, cabelos castanho-escuros longos.';
    player.inventory = ['Medalha do pai', 'Uniforme tático'];
    player.conditions = [
      'Cansaço muscular residual da jardinagem do dia anterior',
      'Coração-Reator estável',
    ];
    await store.savePlayer(snap.meta.id, player);

    const plan = await orch.planNewSeason(snap.meta.id, {
      title: 'Season 1',
      premise: 'Teste de memória e diário.',
      plotSeeds: [{ title: 'Treino inicial', description: 'Avaliação na sala', priority: 'must_happen' }],
    });
    return { id: snap.meta.id, ...plan };
  }

  it('protege appearance/personality de NPCs existentes, carimba data nas memórias e limpa conditions antigas', async () => {
    const ctx = await setupActiveCampaign();
    const now = new Date().toISOString();

    await store.saveCharacter(ctx.id, {
      id: 'charles_xavier',
      name: 'Charles Xavier',
      role: 'Mentor',
      tier: 'ally',
      origin: 'imported',
      sourceUrl: '',
      portraitUrl: '',
      powersOrTraits: 'Telepatia',
      weaknesses: 'Paraplegia',
      status: 'active',
      subStatus: 'available',
      subStatusNote: '',
      currentLocationId: '',
      appearance: 'Homem careca em cadeira de rodas motorizada (NUNCA se levanta).',
      personality: 'Diplomático, empático e estrategista.',
      speechStyle: 'Calmo e culto',
      exampleDialogue: '',
      backstory: '',
      actingSubtext: '',
      goals: [],
      secrets: [],
      memories: ['[7-8 meses antes] Batalha do Clube do Inferno.'],
      tags: [],
      updatedAt: now,
    });

    await store.applyScmUpdates(ctx.id, ctx.seasonId, ctx.arcId, ctx.episodeId, {
      summaryMarkdown: 'Resumo teste.',
      keyEvents: [],
      characterUpserts: [
        {
          id: 'charles_xavier',
          name: 'Charles Xavier',
          appearance: 'Expressão acolhedora durante o chá.',
          personality: 'Calmo na cena.',
          actingSubtext: 'Preocupado com os recrutas.',
          addGoals: [],
          addSecrets: [],
          addMemories: ['Conversou com Juliano no escritório.', '[Dia 1 · 14/05/1996] Já tinha data.'],
        },
        {
          id: 'novo_npc_teste',
          name: 'Novo NPC',
          appearance: 'Jaqueta preta e cicatriz no queixo.',
          personality: 'Desconfiado.',
          addGoals: [],
          addSecrets: [],
          addMemories: ['Conheceu Juliano na entrada.'],
        },
      ],
      locationUpserts: [],
      relationUpserts: [],
      playerUpdates: {
        addNotes: ['Conversou com Xavier sobre limites do poder.'],
        addInventory: ['Comunicador auricular'],
        removeInventory: ['Uniforme tático'],
        addConditions: ['Fadiga leve do treino'],
        removeConditions: ['jardinagem do dia anterior'],
      },
    });

    const xavier = await store.getCharacter(ctx.id, 'charles_xavier');
    expect(xavier?.appearance).toContain('cadeira de rodas');
    expect(xavier?.personality).toBe('Diplomático, empático e estrategista.');
    expect(xavier?.actingSubtext).toBe('Preocupado com os recrutas.');
    expect(xavier?.memories[1]).toMatch(/^\[Dia \d+ · \d{2}\/\d{2}\/\d{4}\] Conversou com Juliano/);
    expect(xavier?.memories[2]).toBe('[Dia 1 · 14/05/1996] Já tinha data.');

    const novo = await store.getCharacter(ctx.id, 'novo_npc_teste');
    expect(novo?.appearance).toBe('Jaqueta preta e cicatriz no queixo.');
    expect(novo?.personality).toBe('Desconfiado.');

    const player = await store.getPlayer(ctx.id);
    expect(player.conditions).not.toContain('Cansaço muscular residual da jardinagem do dia anterior');
    expect(player.conditions).toContain('Coração-Reator estável');
    expect(player.conditions).toContain('Fadiga leve do treino');
    expect(player.inventory).toContain('Comunicador auricular');
    expect(player.inventory).not.toContain('Uniforme tático');
    expect(player.latestDayMemories).toContain('Conversou com Xavier sobre limites do poder.');
  });

  it('compacta o último dia do protagonista no Diário ao virar o dia no runScm e injeta tudo no Context Pack', async () => {
    const ctx = await setupActiveCampaign();

    // Dia 1: adiciona uma mensagem no transcript e roda SCM -> vai para latestDayMemories (Dia 1)
    await store.appendTranscript(ctx.id, ctx.seasonId, ctx.arcId, ctx.episodeId, {
      id: 't1',
      role: 'player',
      content: 'Conversei com Scott no hangar sobre o reparo do jato.',
      timestamp: new Date().toISOString(),
    });
    await orch.runScm(ctx.id);

    const playerDay1 = await store.getPlayer(ctx.id);
    expect(playerDay1.latestDayNumber).toBe(1);
    expect(playerDay1.latestDayMemories?.length ?? 0).toBeGreaterThan(0);
    expect(playerDay1.diary ?? []).toHaveLength(0);

    // Vira o calendário para Dia 2 e adiciona novo turno
    const tl = await store.getTimeline(ctx.id);
    tl.currentDay = 2;
    tl.currentDateISO = '2026-03-15';
    tl.currentInWorldDate = '15/03/2026 (Dia 2) · 09:00';
    await store.saveTimeline(ctx.id, tl);

    await store.appendTranscript(ctx.id, ctx.seasonId, ctx.arcId, ctx.episodeId, {
      id: 't2',
      role: 'player',
      content: 'No Dia 2, fiz o primeiro treino controlado na Sala de Perigo.',
      timestamp: new Date().toISOString(),
    });
    await orch.runScm(ctx.id);

    const playerDay2 = await store.getPlayer(ctx.id);
    expect(playerDay2.diary).toHaveLength(1);
    expect(playerDay2.diary?.[0].day).toBe(1);
    expect(playerDay2.diary?.[0].dateLabel).toContain('Dia 1');
    expect(playerDay2.diary?.[0].summary.length).toBeGreaterThan(10);
    expect(playerDay2.latestDayNumber).toBe(2);
    expect(playerDay2.latestDayDateLabel).toContain('Dia 2');
    expect(playerDay2.latestDayMemories?.length ?? 0).toBeGreaterThan(0);

    // Verifica que o Context Pack do Narrator injeta Aparência, Inventário, Diário e Último Dia
    const snap = await store.getCampaignSnapshot(ctx.id);
    const pack = buildNarratorContextPack(snap, ctx.seasonId, ctx.arcId, ctx.episodeId, [], []);
    expect(pack.contextText).toContain('Inventário:');
    expect(pack.contextText).toContain('Aparência / Perfil:');
    expect(pack.contextText).toContain('Diário do Protagonista (Resumo por Dia):');
    expect(pack.contextText).toContain('Memórias Diretas do Último Dia');
  });

  it('gera e injeta memória hierárquica em 3 camadas (5 recentes + 20 médio + longo >25) para NPCs', async () => {
    const ctx = await setupActiveCampaign();
    const now = new Date().toISOString();

    // Cria NPC com 28 memórias pré-existentes (> 25 para acionar médio E longo prazo)
    const seedMemories = Array.from({ length: 28 }, (_, i) => `[Dia ${(i % 4) + 1} · 1${(i % 4) + 4}/05/1996] Evento memorável #${i + 1} com Juliano.`);
    const snap0 = await store.getCampaignSnapshot(ctx.id);
    const firstLocId = snap0.locations[0]?.id ?? '';

    await store.saveCharacter(ctx.id, {
      id: 'emma_teste',
      name: 'Emma Teste',
      role: 'Telepata',
      tier: 'neutral',
      origin: 'imported',
      sourceUrl: '',
      portraitUrl: '',
      powersOrTraits: 'Telepatia',
      weaknesses: '',
      status: 'active',
      subStatus: 'available',
      subStatusNote: '',
      currentLocationId: firstLocId,
      appearance: 'Cabelos loiros platinados e traje branco.',
      personality: 'Sarcástica e orgulhosa.',
      speechStyle: 'Refinada',
      exampleDialogue: '',
      backstory: '',
      actingSubtext: '',
      goals: [],
      secrets: [],
      memories: seedMemories,
      tags: [],
      updatedAt: now,
    });

    // Coloca Emma como primeiro NPC da cena para o mock SCM adicionar memória a ela
    const ep = await store.getEpisode(ctx.id, ctx.seasonId, ctx.arcId, ctx.episodeId);
    ep.featuredCharacterIds = ['emma_teste'];
    await store.saveEpisode(ctx.id, ep);

    await store.appendTranscript(ctx.id, ctx.seasonId, ctx.arcId, ctx.episodeId, {
      id: 't_emma',
      role: 'player',
      content: 'Conversei com Emma Teste no salão.',
      timestamp: now,
    });
    await orch.runScm(ctx.id);

    const emma = await store.getCharacter(ctx.id, 'emma_teste');
    expect(emma?.memories.length).toBeGreaterThanOrEqual(29);
    expect(emma?.mediumTermMemorySummary).toBeTruthy();
    expect(emma?.longTermMemorySummary).toBeTruthy();
    expect(emma?.memoryDigestCount).toBe(emma?.memories.length);

    const snap = await store.getCampaignSnapshot(ctx.id);
    const pack = buildNarratorContextPack(snap, ctx.seasonId, ctx.arcId, ctx.episodeId, [], []);
    expect(pack.contextText).toContain('Memória de Longo Prazo (Histórico Antigo):');
    expect(pack.contextText).toContain('Memória de Médio Prazo (20 anteriores):');
    expect(pack.contextText).toContain('Memórias Recentes (Últimas 5):');
  });

  it('evita duplicar NPC quando SCM emite ID abreviado, preserva retrato e consolida relações no ID canônico', async () => {
    const ctx = await setupActiveCampaign();
    const now = new Date().toISOString();

    await store.saveCharacter(ctx.id, {
      id: 'robert_bobby_drake_homem_de_gelo_iceman',
      name: 'Robert "Bobby" Drake (Homem de Gelo / Iceman)',
      role: 'Integrante dos X-Men',
      tier: 'neutral',
      origin: 'imported',
      sourceUrl: '',
      portraitUrl: '/api/campaigns/x/portraits/bobby.jpg',
      powersOrTraits: 'Criocinese',
      weaknesses: '',
      status: 'active',
      subStatus: 'available',
      subStatusNote: '',
      currentLocationId: 'mansao_xavier',
      appearance: 'Jovem atlético de sorriso fácil.',
      personality: 'Brincalhão e leal.',
      speechStyle: 'Informal',
      exampleDialogue: '',
      backstory: '',
      actingSubtext: '',
      goals: [],
      secrets: [],
      memories: [],
      tags: [],
      updatedAt: now,
    });

    await store.applyScmUpdates(ctx.id, ctx.seasonId, ctx.arcId, ctx.episodeId, {
      summaryMarkdown: 'Bobby ajudou no almoço.',
      keyEvents: [],
      characterUpserts: [
        {
          id: 'robert_bobby_drake_homem_de_gelo',
          name: 'Robert "Bobby" Drake (Homem de Gelo / Iceman)',
          addGoals: [],
          addSecrets: [],
          addMemories: ['Ajudou a montar a mesa do almoço.'],
        },
      ],
      locationUpserts: [],
      relationUpserts: [
        {
          fromId: 'robert_bobby_drake_homem_de_gelo',
          toId: 'player',
          label: 'Camaradagem',
          affinityDelta: 1,
          trustDelta: 0,
          tensionDelta: 0,
          fearDelta: 0,
          respectDelta: 0,
          attachmentDelta: 0,
          summary: 'Ajudou no almoço.',
          addHistory: 'Montou a mesa.',
        },
      ],
      playerUpdates: { addNotes: [], addInventory: [], removeInventory: [], addConditions: [], removeConditions: [] },
    });

    const chars = await store.listCharacters(ctx.id);
    const bobbies = chars.filter((c) => c.id.includes('bobby'));
    expect(bobbies).toHaveLength(1);
    expect(bobbies[0].id).toBe('robert_bobby_drake_homem_de_gelo_iceman');
    expect(bobbies[0].portraitUrl).toBe('/api/campaigns/x/portraits/bobby.jpg');
    expect(bobbies[0].memories.some((m) => m.includes('mesa do almoço'))).toBe(true);

    const rels = await store.getRelations(ctx.id);
    expect(rels.relations.some((r) => r.fromId === 'robert_bobby_drake_homem_de_gelo_iceman' && r.toId === 'player')).toBe(true);
    expect(rels.relations.some((r) => r.fromId === 'robert_bobby_drake_homem_de_gelo')).toBe(false);
  });

  it('mantém o checkpoint válido após reconciliação de relógio e injeta summary.md do episódio ativo no Context Pack', async () => {
    const ctx = await setupActiveCampaign();
    await orch.playNarratorTurn(ctx.id, 'Investigo os dutos do laboratório.', () => {});
    await orch.runScm(ctx.id);

    // Simula o Timekeeper assíncrono alterando metadados de relógio em turnos anteriores ao checkpoint
    const transcript = await store.getTranscript(ctx.id, ctx.seasonId, ctx.arcId, ctx.episodeId);
    const mutated = transcript.map((t) =>
      t.role === 'narrator'
        ? { ...t, clockProvisional: false, inWorldClock: '14/03/2026 (Dia 1) · 10:15', clockReason: 'Keeper reconciliou' }
        : t
    );
    await store.replaceTranscript(ctx.id, ctx.seasonId, ctx.arcId, ctx.episodeId, mutated);

    // Novo turno + novo checkpoint NÃO devem falhar por digest incompatível
    await orch.playNarratorTurn(ctx.id, 'Volto para a sala de jantar.', () => {});
    const res = await orch.runScm(ctx.id);
    expect(res.output.summaryMarkdown.length).toBeGreaterThan(0);

    // Context Pack do episódio em andamento deve incluir o resumo do checkpoint ativo
    const pack = await orch.getActiveContextPack(ctx.id);
    expect(pack.contextText).toContain('Resumo do Que Já Aconteceu Neste Episódio (Checkpoint SCM — Episódio em Andamento)');
  });

  it('gera crônica hierárquica (Resumo do Arco -> Compacto em Tópicos -> Resumo da Season) no Context Pack', async () => {
    const ctx = await setupActiveCampaign();
    // Planeja Season 2 (inativa) para testar a transição Season 1 -> Season 2
    const s2 = await orch.planNewSeason(ctx.id, {
      title: 'Season 2',
      premise: 'Continuação da história.',
      plotSeeds: [],
      activate: false,
    });

    // Garante que Season 1 tenha 3 arcos para testar Arco 1 -> Arco 2 -> Arco 3 -> Season 2
    const season1 = await store.getSeason(ctx.id, 'season_01');
    const now = new Date().toISOString();
    if (!season1.arcOrder.includes('arc_03')) {
      await store.saveArc(ctx.id, {
        id: 'arc_03',
        seasonId: 'season_01',
        number: 3,
        title: 'Arco 3 — Desfecho',
        objective: 'Encerrar a Season 1',
        stakes: 'Altos',
        connectedArcIds: ['arc_02'],
        linkedSeedIds: [],
        milestones: [{ id: 'ms_3_1', title: 'Clímax final', completed: false }],
        episodeOrder: [],
        directorNotes: '',
        status: 'planned',
        createdAt: now,
        updatedAt: now,
      });
      season1.arcOrder = [...season1.arcOrder, 'arc_03'];
      await store.saveSeason(ctx.id, season1);
    }

    // 1. Conclui Arco 1 (avançando para Arco 2)
    let state = await store.getCampaignSnapshot(ctx.id);
    for (let i = 0; i < 6 && state.meta.activeArcId === 'arc_01'; i++) {
      await orch.playNarratorTurn(ctx.id, `Ação do Arco 1 turno ${i + 1}`, () => {});
      state = (await orch.endEpisodeAndRunPipeline(ctx.id)).snapshot;
    }
    expect(state.meta.activeArcId).toBe('arc_02');
    const arc1Summary = await store.getArcSummary(ctx.id, 'season_01', 'arc_01');
    expect(arc1Summary.length).toBeGreaterThan(20);
    expect(arc1Summary.length).toBeLessThanOrEqual(10000);

    // No início do Arco 2, Narrator recebe o Resumo Completo do Arco 1 (e NÃO episódios soltos do Arco 1)
    const packArc2 = await orch.getActiveContextPack(ctx.id);
    expect(packArc2.contextText).toContain('Resumo Completo do Arco Anterior (SCM)');
    expect(packArc2.contextText).not.toContain('Passado Canônico (Episódios Anteriores do Arco Atual — SCM)');

    // 2. Conclui Arco 2 (avançando para Arco 3) -> deve compactar Arco 1 em bullet points!
    for (let i = 0; i < 6 && state.meta.activeArcId === 'arc_02'; i++) {
      await orch.playNarratorTurn(ctx.id, `Ação do Arco 2 turno ${i + 1}`, () => {});
      state = (await orch.endEpisodeAndRunPipeline(ctx.id)).snapshot;
    }
    expect(state.meta.activeArcId).toBe('arc_03');
    const arc1Compact = await store.getArcCompactSummary(ctx.id, 'season_01', 'arc_01');
    const arc2Summary = await store.getArcSummary(ctx.id, 'season_01', 'arc_02');
    expect(arc1Compact.length).toBeGreaterThan(20);
    expect(arc1Compact.length).toBeLessThanOrEqual(3300);
    expect(arc2Summary.length).toBeGreaterThan(20);

    const packArc3 = await orch.getActiveContextPack(ctx.id);
    expect(packArc3.contextText).toContain('Arcos Anteriores desta Temporada — Marcos em Tópicos com Datas (SCM)');
    expect(packArc3.contextText).toContain('Resumo Completo do Arco Anterior (SCM)');

    // 3. Conclui Arco 3 (encerrando Season 1 e ativando Season 2) -> gera Resumo Consolidado da Season 1!
    for (let i = 0; i < 6 && state.meta.activeSeasonId === 'season_01'; i++) {
      await orch.playNarratorTurn(ctx.id, `Ação do Arco 3 turno ${i + 1}`, () => {});
      state = (await orch.endEpisodeAndRunPipeline(ctx.id)).snapshot;
    }
    expect(state.meta.activeSeasonId).toBe(s2.seasonId);
    const season1Summary = await store.getSeasonSummary(ctx.id, 'season_01');
    expect(season1Summary.length).toBeGreaterThan(20);
    expect(season1Summary.length).toBeLessThanOrEqual(6200);

    // Na Season 2, Narrator recebe APENAS o resumo consolidado da Season 1 (sem arcos/episódios soltos da Season 1!)
    const packSeason2 = await orch.getActiveContextPack(ctx.id);
    expect(packSeason2.contextText).toContain('Crônica de Temporadas Anteriores (Resumo Consolidado — SCM)');
    expect(packSeason2.contextText).not.toContain('Resumo Completo do Arco Anterior (SCM)');
    expect(packSeason2.contextText).not.toContain('Arcos Anteriores desta Temporada');
  }, 20000);
});
