/**
 * Testes automatizados do Bloco 3 (Evoluções de Campanha Longa, Relações, KV-Cache, GMD e JSON Retry).
 * Todos os cenários rodam em diretórios temporários isolados com provedores simulados (sem rede nem data/).
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  CharacterFileSchema,
  computeRelationProfile,
  RelationEntrySchema,
  type GmdNextEpisodeOutput,
} from '@rps/shared';
import { FileMemoryStore } from '../src/storage/fileStore.js';
import {
  AgentOrchestrator,
  ROLLING_SUMMARY_MAX_CHARS,
  ROLLING_SUMMARY_MIN_OVERFLOW,
} from '../src/agents/orchestrator.js';
import { findRelevantOlderNpcMemories } from '../src/agents/contextBuilder.js';
import { completeStructuredJson } from '../src/llm/llmClient.js';

let root: string;
let store: FileMemoryStore;
let orchestrator: AgentOrchestrator;
let id: string;
let first: [string, string, string];

function makeOpenAiJsonResponse(content: string): Response {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content }, finish_reason: 'stop' }],
    }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  );
}

async function setProviderOpenAi(role: 'narrator' | 'keeper' | 'scm' | 'gmd', baseUrl = 'https://exemplo.invalid') {
  const settings = await store.getSettings();
  settings.agents[role].provider = 'openai_compatible';
  settings.agents[role].baseUrl = baseUrl;
  await store.saveSettings(settings);
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'rps-bloco3-'));
  store = new FileMemoryStore(root);
  await store.init();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Rede desativada nos testes')));
  const settings = await store.getSettings();
  for (const a of Object.values(settings.agents)) {
    a.provider = 'mock';
    a.apiKey = '';
  }
  await store.saveSettings(settings);
  orchestrator = new AgentOrchestrator(store);
  const created = await store.createCampaign({
    name: 'Campanha Bloco 3',
    system: 'hero_world_yze',
    playerName: 'Dario',
    startDateISO: '2026-03-14',
  });
  id = created.meta.id;
  const planned = await orchestrator.planNewSeason(id, {
    title: 'Temporada 1',
    premise: 'Investigação de longo prazo na cidade.',
    plotSeeds: [
      {
        title: 'Confronto no Cais',
        description: 'Evento obrigatório antes de avançar para o Arco 2.',
        priority: 'must_happen',
      },
    ],
  });
  first = [planned.seasonId, planned.arcId, planned.episodeId];
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (root && path.dirname(root) === os.tmpdir() && path.basename(root).startsWith('rps-bloco3-')) {
    await fs.rm(root, { recursive: true, force: true });
  }
});

describe('Bloco 3 · Campanha Longa, Relações, KV-Cache e Qualidade', () => {
  it('B3-1: separa baseAffinity vs afinidade expressa (reversível quando medo recua) e classifica Aliado Leal (Amedrontado)', async () => {
    const profileScaredAlly = computeRelationProfile({
      baseAffinity: 8,
      affinity: 4,
      trust: 10,
      respect: 10,
      fear: 8,
      tension: 8,
      attachment: 6,
    });
    expect(profileScaredAlly.archetype).toBe('Aliado Leal (Amedrontado)');
    expect(profileScaredAlly.baseAffinity).toBe(8);
    expect(profileScaredAlly.expressedAffinity).toBe(4);
    expect(profileScaredAlly.affinityCappedByFear).toBe(true);
    expect(profileScaredAlly.uniqueTags).not.toContain('Rivalidade Amigável');
    expect(profileScaredAlly.behavioralDirective).toMatch(/continua ajudando/i);

    // Persist relation with affinity 8, fear 0 -> spike fear to 8 -> affinity drops to 4, baseAffinity stays 8!
    await store.saveRelations(id, {
      relations: [
        RelationEntrySchema.parse({
          id: 'rel_ally_fear',
          fromId: 'inspetora_valeria',
          toId: 'player',
          label: 'Aliada',
          affinity: 8,
          trust: 10,
          tension: 2,
          fear: 0,
          respect: 10,
          attachment: 6,
          summary: 'Parceria sólida.',
          updatedAt: new Date().toISOString(),
        }),
      ],
      updatedAt: new Date().toISOString(),
    });

    await store.applyScmUpdates(id, ...first, {
      summaryMarkdown: 'Demonstração brutal de poder assustou Valéria.',
      keyEvents: [],
      characterUpserts: [],
      locationUpserts: [],
      relationUpserts: [
        {
          fromId: 'inspetora_valeria',
          toId: 'player',
          affinityDelta: 0,
          trustDelta: 0,
          tensionDelta: 6,
          fearDelta: 8,
          respectDelta: 0,
          attachmentDelta: 0,
        },
      ],
      playerUpdates: { addNotes: [], addInventory: [], removeInventory: [], addConditions: [], removeConditions: [] },
    });

    const scaredRel = (await store.getRelations(id)).relations.find(
      (r) => r.fromId === 'inspetora_valeria' && r.toId === 'player'
    )!;
    expect(scaredRel.affinity).toBe(4); // Expressed capped at +4 by fear 8
    expect(scaredRel.baseAffinity).toBe(8); // True base preserved!

    // Context pack surfaces expressed + base affinity and Aliado Leal (Amedrontado)
    const scaredPack = await orchestrator.getActiveContextPack(id);
    expect(scaredPack.contextText).toContain('Aliado Leal (Amedrontado)');
    expect(scaredPack.contextText).toContain('base +8');

    // Later repair: fear drops by -6 (8 -> 2) with affinityDelta 0 -> expressed affinity rebounds automatically to 8!
    await store.applyScmUpdates(id, ...first, {
      summaryMarkdown: 'Dario recuperou os mapas e reconquistou a confiança da equipe.',
      keyEvents: [],
      characterUpserts: [],
      locationUpserts: [],
      relationUpserts: [
        {
          fromId: 'inspetora_valeria',
          toId: 'player',
          affinityDelta: 0,
          trustDelta: 0,
          tensionDelta: -4,
          fearDelta: -6,
          respectDelta: 0,
          attachmentDelta: 0,
        },
      ],
      playerUpdates: { addNotes: [], addInventory: [], removeInventory: [], addConditions: [], removeConditions: [] },
    });

    const recoveredRel = (await store.getRelations(id)).relations.find(
      (r) => r.fromId === 'inspetora_valeria' && r.toId === 'player'
    )!;
    expect(recoveredRel.fear).toBe(2);
    expect(recoveredRel.baseAffinity).toBe(8);
    expect(recoveredRel.affinity).toBe(8);
  });

  it('B3-2: resumo provisório deslizante do Keeper respeita mínimo de entradas fora da janela, avança incrementalmente, limita chars, não trava Undo e limpa no Checkpoint SCM', async () => {
    const now = new Date().toISOString();
    // Seed 65 entries total (1 system + 64 messages -> only 5 exited < ROLLING_SUMMARY_MIN_OVERFLOW = 10)
    await store.appendTranscript(id, ...first, {
      id: 'msg_early_promise',
      role: 'player',
      content: 'Prometo devolver o colar azul de cristal na Ponte Norte antes do amanhecer.',
      timestamp: now,
    });
    for (let i = 1; i <= 63; i++) {
      await store.appendTranscript(id, ...first, {
        id: `msg_pad_${i}`,
        role: i % 2 === 1 ? 'narrator' : 'player',
        content: `Troca intermediária número ${i} no episódio.`,
        timestamp: now,
      });
    }

    // Below minimum overflow threshold -> MUST return null!
    const tooEarly = await orchestrator.refreshRollingEpisodeSummary(id, ...first);
    expect(tooEarly).toBeNull();

    // Add 8 more entries (total 73 entries -> 13 exited >= 10 threshold!)
    for (let i = 64; i <= 71; i++) {
      await store.appendTranscript(id, ...first, {
        id: `msg_pad_${i}`,
        role: i % 2 === 1 ? 'narrator' : 'player',
        content: `Continuação do diálogo número ${i}.`,
        timestamp: now,
      });
    }

    // Mock Keeper returning an oversized 4500-char summary -> MUST be strictly clamped <= ROLLING_SUMMARY_MAX_CHARS (3000)!
    const hugeKeeperText =
      'Promessa inicial: devolver o colar azul de cristal na Ponte Norte antes do amanhecer. ' +
      'Detalhe extra repetido para testar o limite estrito de caracteres. '.repeat(75);
    expect(hugeKeeperText.length).toBeGreaterThan(ROLLING_SUMMARY_MAX_CHARS);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => makeOpenAiJsonResponse(JSON.stringify({ summary: hugeKeeperText })))
    );
    await setProviderOpenAi('keeper');

    const beforeChars = await store.listCharacters(id);
    const beforeRels = await store.getRelations(id);

    const firstRolling = await orchestrator.refreshRollingEpisodeSummary(id, ...first);
    expect(firstRolling).not.toBeNull();
    expect(firstRolling!.coveredEntryIds.length).toBeGreaterThanOrEqual(ROLLING_SUMMARY_MIN_OVERFLOW);
    expect(firstRolling!.coveredEntryIds).toContain('msg_early_promise');
    expect(firstRolling!.summary.length).toBeLessThanOrEqual(ROLLING_SUMMARY_MAX_CHARS);

    // Zero world side effects!
    expect(await store.listCharacters(id)).toEqual(beforeChars);
    expect((await store.getRelations(id)).relations).toEqual(beforeRels.relations);

    // Context pack now injects the provisional rolling summary with the early promise!
    const pack = await orchestrator.getActiveContextPack(id);
    expect(pack.contextText).toContain('Memória Provisória do Início Deste Episódio');
    expect(pack.contextText).toContain('colar azul de cristal');

    // Undo STILL works freely (rolling summary NEVER blocks Undo!)
    const undone = await orchestrator.undoLastTurn(id, 'turn');
    expect(undone.transcript.length).toBeLessThan(73);

    // Add 14 more entries so >= 10 NEW entries exit the window -> incremental update extends coveredEntryIds!
    for (let i = 72; i <= 85; i++) {
      await store.appendTranscript(id, ...first, {
        id: `msg_inc_${i}`,
        role: i % 2 === 1 ? 'narrator' : 'player',
        content: `Nova pista descoberta no corredor ${i}.`,
        timestamp: now,
      });
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        makeOpenAiJsonResponse(
          JSON.stringify({ summary: 'Promessa do colar azul mantida; novas pistas descobertas no corredor.' })
        )
      )
    );
    const secondRolling = await orchestrator.refreshRollingEpisodeSummary(id, ...first);
    expect(secondRolling).not.toBeNull();
    expect(secondRolling!.coveredEntryIds.length).toBeGreaterThan(firstRolling!.coveredEntryIds.length);
    expect(secondRolling!.summary.length).toBeLessThanOrEqual(ROLLING_SUMMARY_MAX_CHARS);

    // Official SCM checkpoint MUST clear the superseded provisional rolling summary!
    const settings = await store.getSettings();
    settings.agents.keeper.provider = 'mock';
    await store.saveSettings(settings);
    await orchestrator.runScm(id);

    const afterScmRecord = await store.readRecord(id, 'rolling_summaries', first.join('--'));
    expect(afterScmRecord).toBeNull();
  });

  it('B3-3: busca sob demanda recupera memórias antigas de NPCs relevantes sem vazar segredos privados', async () => {
    const now = new Date().toISOString();
    const olderMemories = [
      '[Dia 2 · 15/03/2026] Prometeu entregar os códigos da subestação secreta na Estação Central.',
      ...Array.from({ length: 12 }, (_, idx) => `[Dia ${idx + 3}] Rotina normal de patrulha número ${idx + 1}.`),
    ];
    await store.saveCharacter(
      id,
      CharacterFileSchema.parse({
        id: 'helena_mem',
        name: 'Helena Castro',
        role: 'Engenheira',
        status: 'active',
        currentLocationId: 'outro_distrito',
        memories: olderMemories,
        secrets: ['SEGREDO_PRIVADO_HELENA_NAO_VAZAR_777'],
        updatedAt: now,
      })
    );

    const directHits = findRelevantOlderNpcMemories({
      presentCharacters: [],
      otherReferencedCharacters: [(await store.getCharacter(id, 'helena_mem'))!],
      queryTexts: ['O que a Helena prometeu sobre os códigos da subestação na estação?'],
      maxResults: 3,
    });
    expect(directHits).toHaveLength(1);
    expect(directHits[0].memory).toContain('códigos da subestação secreta');

    // End-to-end inside Context Pack!
    await store.appendTranscript(id, ...first, {
      id: 'msg_mem_query',
      role: 'player',
      content: 'O que Helena Castro prometeu sobre os códigos da subestação na Estação Central?',
      timestamp: now,
    });
    const pack = await orchestrator.getActiveContextPack(id);
    expect(pack.contextText).toContain('Lembranças Antigas Recuperadas Sob Demanda');
    expect(pack.contextText).toContain('códigos da subestação secreta');
    expect(pack.contextText).not.toContain('SEGREDO_PRIVADO_HELENA_NAO_VAZAR_777');
  });

  it('B3-4: GMD recebe status/subStatus/local dos NPCs e objetivo do próximo arco, e realinha briefing quando o gate segura avanço', async () => {
    const valeria = (await store.getCharacter(id, 'inspetora_valeria'))!;
    await store.saveCharacter(id, {
      ...valeria,
      status: 'injured',
      subStatus: 'recovering',
      subStatusNote: 'Braço imobilizado na enfermaria',
    });

    // Capture exact GMD prompt and force GMD to request advanceToNextArc: true while must_happen seed is still pending!
    let capturedGmdPrompt = '';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}'));
        capturedGmdPrompt = (body.messages ?? []).find((m: { role: string }) => m.role === 'user')?.content ?? '';
        const fakeNext: GmdNextEpisodeOutput = {
          rewriteNeeded: false,
          rewriteRationale: '',
          updatedSeasonNotes: 'Nota privada GMD acumulada.',
          updatedArcObjective: '',
          completedMilestoneTitles: [],
          resolvedSeedIds: [],
          advanceToNextArc: true,
          carryOverMilestoneTitles: [],
          nextEpisode: {
            title: 'Início do Novo Arco',
            centralTheme: 'Nova etapa',
            briefing: 'Os heróis partem para o território inimigo.',
            directorSecretNotes: 'Segredo interno.',
            openingScene: 'Abertura na fronteira.',
            focusBeats: ['Explorar fronteira'],
            timeframe: {
              startTime: '15/03/2026 (Dia 2) · 09:00',
              endLimit: '15/03/2026 (Dia 2) · 18:00',
              durationLabel: '9 horas',
              hardBoundaryNote: 'Encerrar às 18:00',
            },
            featuredCharacterIds: ['inspetora_valeria'],
            featuredLocationId: 'estacao_central_setor_4',
          },
        };
        return makeOpenAiJsonResponse(JSON.stringify(fakeNext));
      })
    );
    await setProviderOpenAi('gmd');

    const res = await orchestrator.endEpisodeAndRunPipeline(id);

    // GMD prompt MUST contain NPC status/subStatus/note AND next planned arc preview!
    expect(capturedGmdPrompt).toContain('status=injured/recovering');
    expect(capturedGmdPrompt).toContain('Braço imobilizado na enfermaria');
    expect(capturedGmdPrompt).toContain('Próximo Arco Planejado');

    // Because must_happen seed "Confronto no Cais" was still pending, gate HELD BACK arc advancement
    // AND re-aligned the next episode briefing to explicitly anchor in Arco 1!
    expect(res.nextArcId).toBe(first[1]);
    const nextEp = await store.getEpisode(id, first[0], res.nextArcId, res.nextEpisodeId);
    expect(nextEp.briefing).toContain('Continuação direta no Arco 1');
    expect(nextEp.directorSecretNotes).toContain('Confronto no Cais');
  });

  it('B3-5: otimização KV-Cache mantém prefixo estático (até Fichas de NPCs Presentes) idêntico quando mudam Stress, Pontos Heroicos, Condições e Placar de Combate', async () => {
    const packBefore = await orchestrator.getActiveContextPack(id);
    const splitMarker = '## Protagonista';
    const staticIdxBefore = packBefore.contextText.indexOf(splitMarker);
    const npcIdxBefore = packBefore.contextText.indexOf('## Fichas de Atuação dos NPCs Presentes');
    expect(npcIdxBefore).toBeGreaterThan(-1);
    expect(staticIdxBefore).toBeGreaterThan(npcIdxBefore);
    const staticPrefixBefore = packBefore.contextText.slice(0, staticIdxBefore);

    // Mutate volatile turn state: player Stress, Hero Points, Conditions, Inventory + Combat Tracker!
    const player = await store.getPlayer(id);
    if (player.system !== 'hero_world_yze') throw new Error('Esperado YZE');
    await store.savePlayer(id, {
      ...player,
      stress: 3,
      heroPoints: 1,
      conditions: ['Ferido no ombro'],
      inventory: [...player.inventory, 'Chave magnética'],
    });
    const ep = await store.getEpisode(id, ...first);
    await store.saveEpisode(id, {
      ...ep,
      combatTrackers: [
        {
          id: 'cmb_drone_kv',
          name: 'Drone Tático',
          threatLevel: 3,
          constitution: 3,
          requiredSuccesses: 6,
          currentSuccesses: 2,
          status: 'active',
          notes: 'Sob fogo',
        },
      ],
    });

    const packAfter = await orchestrator.getActiveContextPack(id);
    const staticPrefixAfter = packAfter.contextText.slice(0, packAfter.contextText.indexOf(splitMarker));
    expect(staticPrefixAfter).toBe(staticPrefixBefore);
    expect(packAfter.contextText).toContain('Ferido no ombro');
    expect(packAfter.contextText).toContain('Drone Tático');
  });

  it('B3-6: completeStructuredJson reenvia o trecho JSON inválido do assistente no retry para facilitar reparo', async () => {
    let calls = 0;
    let secondCallMessages: Array<{ role: string; content: string }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        calls += 1;
        const body = JSON.parse(String(init?.body ?? '{}'));
        if (calls === 1) {
          // Invalid schema: `count` is string instead of number
          return makeOpenAiJsonResponse('{"title": "Teste", "count": "errado_nao_numero"}');
        }
        secondCallMessages = body.messages ?? [];
        return makeOpenAiJsonResponse('{"title": "Teste", "count": 42}');
      })
    );

    const schema = z.object({ title: z.string(), count: z.number() });
    const result = await completeStructuredJson(
      {
        provider: 'openai_compatible',
        baseUrl: 'https://retry.invalid',
        apiKey: '',
        model: 'test-model',
        temperature: 0.2,
        maxTokens: 512,
        systemPromptExtra: '',
      },
      [
        { role: 'system', content: 'Retorne JSON.' },
        { role: 'user', content: 'Gere objeto.' },
      ],
      schema,
      () => ({ title: 'mock', count: 0 })
    );

    expect(calls).toBe(2);
    expect(result).toEqual({ title: 'Teste', count: 42 });
    expect(
      secondCallMessages.some((m) => m.role === 'assistant' && m.content.includes('errado_nao_numero'))
    ).toBe(true);
    expect(
      secondCallMessages.some((m) => m.role === 'user' && m.content.includes('Corrija o JSON acima'))
    ).toBe(true);
  });
});
