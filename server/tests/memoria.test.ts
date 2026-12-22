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
});
