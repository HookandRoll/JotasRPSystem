import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CharacterFile, WorldClock, WorldState } from '@rps/shared';
import { FileMemoryStore } from '../src/storage/fileStore.js';
import { AgentOrchestrator, detectMajorWorldTurnTriggers } from '../src/agents/orchestrator.js';

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

function makeChar(overrides: Partial<CharacterFile> & { id: string; name: string }): CharacterFile {
  return {
    role: 'Comandante de Fronteira',
    tier: 'villain',
    status: 'active',
    subStatus: 'available',
    subStatusNote: '',
    currentLocationId: '',
    origin: 'user',
    sourceUrl: '',
    portraitUrl: '',
    appearance: 'Armadura cinza de escamas.',
    personality: 'Calculista.',
    speechStyle: 'Direto.',
    exampleDialogue: '',
    powersOrTraits: '',
    weaknesses: '',
    backstory: '',
    actingSubtext: '',
    goals: [],
    secrets: [],
    memories: [],
    tags: [],
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeClock(overrides: Partial<WorldClock> & { id: string; name: string }): WorldClock {
  return {
    current: 0,
    max: 6,
    description: 'Pressão da guilda rival no porto.',
    consequence: 'Embargo naval no estreito.',
    status: 'active',
    ...overrides,
  };
}

function makeWorld(clocks: WorldClock[]): WorldState {
  return {
    summary: 'Estado inicial.',
    activeLocationId: '',
    activeSubLocationId: '',
    activeFacts: [],
    clocks,
    factions: [],
    bestiary: [],
    worldTurns: [],
    continuityBrief: '',
    continuityAlerts: [],
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

async function setupMockCampaign() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rps-worldturn-'));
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
  const created = await store.createCampaign({
    name: 'Crônicas do Porto Cinzento',
    system: 'hero_world_yze',
    universe: 'Fantasia Náutica Original',
    genre: 'Aventura Tática',
    playerName: 'Tarek',
  });
  const id = created.meta.id;
  await orchestrator.planNewSeason(id, {
    title: 'Temporada do Estreito',
    premise: 'Disputa pelas rotas comerciais de Cais Velho',
    plotSeeds: [
      { title: 'O bloqueio do farol', description: 'Navios somem perto das rochas.', priority: 'must_happen' },
    ],
  });
  const ws = await store.getWorldState(id);
  ws.factions.push({
    id: 'liga_corsaria',
    name: 'Liga Corsária do Norte',
    kind: 'faction',
    leader: 'Almirante Breno',
    territory: 'Ilhas do Norte',
    ideology: 'Lucro acima de bandeiras',
    memberIds: ['Almirante Breno'],
    minionIds: [],
    power: 7,
    influence: 6,
    stanceTowardPlayer: 'hostile',
    currentGoal: 'Controlar o pedágio do estreito.',
    currentActivity: 'Patrulhando a baía.',
    reactionToPlayer: '',
    factionRelations: [],
    recentEvents: [],
  });
  await store.saveWorldState(id, ws);
  return { store, orchestrator, id };
}

describe('World State Regenerator · gatilhos de evento crítico', () => {
  it('detecta NPC morto, desaparecido, confirmação de óbito após sumiço e disparo de clock sem re-disparar antigos', () => {
    const before = {
      characters: [
        makeChar({ id: 'npc_breno', name: 'Almirante Breno', status: 'active' }),
        makeChar({ id: 'npc_mira', name: 'Capitã Mira', status: 'injured' }),
        makeChar({ id: 'npc_doran', name: 'Barão Doran', status: 'missing' }),
        makeChar({ id: 'npc_velho', name: 'Sábio Velho', status: 'dead' }),
        makeChar({ id: 'npc_sumido', name: 'Batedor Sumido', status: 'missing' }),
      ],
      worldState: makeWorld([
        makeClock({ id: 'clk_porto', name: 'Bloqueio do Porto', current: 5, max: 6, status: 'active' }),
        makeClock({ id: 'clk_antigo', name: 'Crise Antiga', current: 4, max: 4, status: 'triggered' }),
      ]),
    };

    const after = {
      characters: [
        makeChar({ id: 'npc_breno', name: 'Almirante Breno', status: 'dead' }),
        makeChar({ id: 'npc_mira', name: 'Capitã Mira', status: 'missing' }),
        makeChar({ id: 'npc_doran', name: 'Barão Doran', status: 'dead' }),
        makeChar({ id: 'npc_velho', name: 'Sábio Velho', status: 'dead' }),
        makeChar({ id: 'npc_sumido', name: 'Batedor Sumido', status: 'missing' }),
      ],
      worldState: makeWorld([
        makeClock({ id: 'clk_porto', name: 'Bloqueio do Porto', current: 6, max: 6, status: 'triggered' }),
        makeClock({ id: 'clk_antigo', name: 'Crise Antiga', current: 4, max: 4, status: 'triggered' }),
      ]),
    };

    const res = detectMajorWorldTurnTriggers(before, after, ['Capitã Mira (dado como desaparecido)']);
    expect(res.shouldTrigger).toBe(true);
    expect(res.characterEvents).toEqual([
      'Almirante Breno (dado como morto)',
      'Capitã Mira (dado como desaparecido)',
      'Barão Doran (dado como morto)',
    ]);
    expect(res.clockEvents).toEqual(['Clock "Bloqueio do Porto" disparou (6/6)']);
    // Sem duplicar Capitã Mira vinda de priorReasons
    expect(res.reasons).toHaveLength(4);
  });

  it('dispara World Turn com 0 dias quando um clock chega ao limite ao encerrar o episódio, sem perder continuityBrief', async () => {
    const { store, orchestrator, id } = await setupMockCampaign();
    const ws = await store.getWorldState(id);
    ws.clocks[0].current = ws.clocks[0].max - 1;
    await store.saveWorldState(id, ws);

    const meta = await store.getCampaignMeta(id);
    await store.appendTranscript(id, meta.activeSeasonId!, meta.activeArcId!, meta.activeEpisodeId!, {
      id: 'msg_p1',
      role: 'player',
      content: 'Sigo até o cais norte para inspecionar o bloqueio.',
      timestamp: '2026-01-01T10:00:00.000Z',
    });
    await store.appendTranscript(id, meta.activeSeasonId!, meta.activeArcId!, meta.activeEpisodeId!, {
      id: 'msg_n1',
      role: 'narrator',
      content: 'A névoa fecha o estreito enquanto os navios corsários avançam.',
      timestamp: '2026-01-01T10:01:00.000Z',
    });

    const result = await orchestrator.endEpisodeAndRunPipeline(id);
    const updatedWs = await store.getWorldState(id);
    expect(updatedWs.worldTurns).toHaveLength(1);
    expect(updatedWs.worldTurns[0].trigger).toBe('major_event');
    expect(updatedWs.worldTurns[0].timePassedDays).toBe(0);
    expect(result.steps.some((s) => s.summary.includes('Evento Crítico'))).toBe(true);
    // Preserva o continuityBrief do Keeper em vez de sobrescrever com resumo genérico de giro
    expect(updatedWs.continuityBrief).toContain('encerr');
  });

  it('não dispara World Turn de evento crítico quando nenhum clock disparou e ninguém morreu/sumiu', async () => {
    const { store, orchestrator, id } = await setupMockCampaign();
    const meta = await store.getCampaignMeta(id);
    await store.appendTranscript(id, meta.activeSeasonId!, meta.activeArcId!, meta.activeEpisodeId!, {
      id: 'msg_p1',
      role: 'player',
      content: 'Converso com o faroleiro sobre a maré.',
      timestamp: '2026-01-01T10:00:00.000Z',
    });
    await store.appendTranscript(id, meta.activeSeasonId!, meta.activeArcId!, meta.activeEpisodeId!, {
      id: 'msg_n1',
      role: 'narrator',
      content: 'O faroleiro comenta que o vento deve virar à noite.',
      timestamp: '2026-01-01T10:01:00.000Z',
    });

    await orchestrator.endEpisodeAndRunPipeline(id);
    const updatedWs = await store.getWorldState(id);
    expect(updatedWs.worldTurns).toHaveLength(0);
  });

  it('applyWorldRegeneration atualiza líder de facção via newLeader e respeita preserveContinuityBrief', async () => {
    const { store, id } = await setupMockCampaign();
    const wsBefore = await store.getWorldState(id);
    wsBefore.continuityBrief = 'Briefing cirúrgico da cena atual.';
    await store.saveWorldState(id, wsBefore);

    const { report, worldState } = await store.applyWorldRegeneration(
      id,
      'major_event',
      'Queda do Almirante Breno',
      {
        headline: 'Vácuo no comando corsário',
        timePassedLabel: 'Continuação imediata',
        timePassedDays: 0,
        events: [
          {
            factionId: 'liga_corsaria',
            actorName: 'Liga Corsária do Norte',
            impactLevel: 'direct_reaction',
            scope: 'regional',
            title: 'Sucessão imediata na frota',
            description: 'Com o desaparecimento de Breno, a imediata assumiu o leme da Liga.',
            howTheyViewPlayer: 'Alvo prioritário.',
          },
        ],
        factionUpdates: [
          {
            factionId: 'liga_corsaria',
            powerDelta: -1,
            influenceDelta: 0,
            newStanceTowardPlayer: 'hostile',
            newLeader: 'Imediata Soraya',
            newGoal: 'Vingar o ataque e retomar o estreito.',
            newActivity: 'Reunindo navios no arquipélago.',
            reactionToPlayer: 'Retaliação aberta.',
            addRecentEvent: 'Soraya assumiu o comando após a queda de Breno.',
          },
        ],
        characterMemoryUpdates: [],
        addPublicFacts: ['A Liga Corsária trocou de comando no estreito.'],
        updatedContinuityBrief: 'Resumo genérico que não deve sobrescrever.',
      },
      { preserveContinuityBrief: true }
    );

    expect(report.trigger).toBe('major_event');
    expect(worldState.factions.find((f) => f.id === 'liga_corsaria')?.leader).toBe('Imediata Soraya');
    expect(worldState.factions.find((f) => f.id === 'liga_corsaria')?.power).toBe(6);
    expect(worldState.continuityBrief).toBe('Briefing cirúrgico da cena atual.');
  });
});
