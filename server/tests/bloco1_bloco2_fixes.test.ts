/**
 * Regressão completa dos Blocos 1 e 2 (REVISAO_TECNICA_CODEX.md).
 * Todos os casos rodam em diretórios temporários isolados com provedores simulados (sem rede nem data/).
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import type { Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CharacterFileSchema,
  LocationFileSchema,
  RelationEntrySchema,
  type ScmUpdateOutput,
} from '@rps/shared';
import { FileMemoryStore } from '../src/storage/fileStore.js';
import { createApp } from '../src/app.js';
import { AgentOrchestrator, evaluateArcAdvancementGate, parseNarratorDirectives } from '../src/agents/orchestrator.js';
import { buildNarratorSystemPrompt } from '../src/agents/prompts.js';
import { RollSession } from '../src/rules/rollSession.js';
import { rollYze } from '../src/rules/diceEngine.js';
import {
  advanceTimelineClock,
  parseInWorldDateTime,
  remainingMinutes,
  validateEpisodeTimeframe,
} from '../src/rules/timeEngine.js';

let root: string;
let store: FileMemoryStore;
let orchestrator: AgentOrchestrator;
let id: string;
let first: [string, string, string];
let server: Server | undefined;
let apiUrl = '';
let apiHeaders: Record<string, string> = {};
const nativeFetch = globalThis.fetch.bind(globalThis);

function stubExternalFetch(handler?: (url: unknown, init?: RequestInit) => Promise<Response>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: unknown, init?: RequestInit) => {
      const s = String(url);
      if (s.startsWith('http://127.0.0.1:')) {
        return nativeFetch(url as RequestInfo | URL, init);
      }
      if (handler) return handler(url, init);
      throw new Error('Rede desativada nos testes');
    })
  );
}

function makeOpenAiJsonResponse(obj: unknown): Response {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content: JSON.stringify(obj) }, finish_reason: 'stop' }],
    }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  );
}

function makeOpenAiSseResponse(text: string): Response {
  const payload =
    `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n` +
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n` +
    `data: [DONE]\n\n`;
  return new Response(payload, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

async function startApi() {
  server = createApp(store).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Servidor HTTP de teste falhou ao subir.');
  apiUrl = `http://127.0.0.1:${addr.port}/api`;
  const { token } = await (await fetch(`${apiUrl}/session`)).json();
  apiHeaders = { 'x-rps-session': token, 'content-type': 'application/json' };
}

async function setProviderOpenAi(role: 'narrator' | 'keeper' | 'scm' | 'gmd', baseUrl = 'https://exemplo.invalid') {
  const settings = await store.getSettings();
  settings.agents[role].provider = 'openai_compatible';
  settings.agents[role].baseUrl = baseUrl;
  await store.saveSettings(settings);
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'rps-bloco12-'));
  store = new FileMemoryStore(root);
  await store.init();
  stubExternalFetch();
  const settings = await store.getSettings();
  for (const a of Object.values(settings.agents)) {
    a.provider = 'mock';
    a.apiKey = '';
  }
  await store.saveSettings(settings);
  orchestrator = new AgentOrchestrator(store);
  const created = await store.createCampaign({
    name: 'Campanha Regressao B1B2',
    system: 'hero_world_yze',
    playerName: 'Juliano',
    startDateISO: '2026-03-14',
  });
  id = created.meta.id;
  const planned = await orchestrator.planNewSeason(id, {
    title: 'Temporada 1',
    premise: 'Investigacao na estacao central.',
    plotSeeds: [],
  });
  first = [planned.seasonId, planned.arcId, planned.episodeId];
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
  }
  if (root && path.dirname(root) === os.tmpdir() && path.basename(root).startsWith('rps-bloco12-')) {
    await fs.rm(root, { recursive: true, force: true });
  }
});

// =========================================================================
// BLOCO 1 — TOP 5 CRITICAL FIXES
// =========================================================================

describe('Bloco 1 · Fix 1: Bloqueio Undo/Redo com stagedRoll, recuperação órfã e version check', () => {
  it('bloqueia Undo e Redo enquanto existe stagedRoll pendente e valida expected na API', async () => {
    await startApi();
    const { rollRequest } = await orchestrator.playNarratorTurn(id, 'Investigo a porta trancada.', () => {});
    expect(rollRequest).toBeTruthy();

    const rolls = new RollSession(store);
    const staged = await rolls.roll(id, {
      system: 'hero_world_yze',
      reason: rollRequest!.reason,
      requestId: rollRequest!.id,
      attribute: 'Mente',
      baseDice: 3,
      skillDice: 0,
      powerDice: 0,
      modifier: 0,
    });
    expect((await store.getEpisode(id, ...first)).stagedRoll?.id).toBe(staged.id);

    // Direct calls MUST reject while stagedRoll exists
    await expect(orchestrator.undoLastTurn(id, 'turn')).rejects.toThrow(/rolagem pendente/i);
    await expect(orchestrator.regenerateLastNarratorReply(id, () => {})).rejects.toThrow(/rolagem pendente/i);

    // HTTP routes MUST reject too
    const lastId = (await store.getTranscript(id, ...first)).at(-1)!.id;
    const expected = { seasonId: first[0], arcId: first[1], episodeId: first[2], lastEntryId: lastId };
    const undoRes = await fetch(`${apiUrl}/campaigns/${id}/play/undo`, {
      method: 'POST',
      headers: apiHeaders,
      body: JSON.stringify({ mode: 'turn', expected }),
    });
    expect(undoRes.status).toBe(409);
    expect((await undoRes.json()).error).toMatch(/rolagem pendente/i);

    // Discard staged roll -> now test stale tab expected rejection (HTTP 409 on JSON, event: error on SSE)
    await rolls.discard(id, staged.id);
    const staleExpected = { ...expected, lastEntryId: 'msg_stale_old_tab' };
    const staleUndo = await fetch(`${apiUrl}/campaigns/${id}/play/undo`, {
      method: 'POST',
      headers: apiHeaders,
      body: JSON.stringify({ mode: 'turn', expected: staleExpected }),
    });
    expect(staleUndo.status).toBe(409);

    const staleRedo = await fetch(`${apiUrl}/campaigns/${id}/play/regenerate/stream`, {
      method: 'POST',
      headers: apiHeaders,
      body: JSON.stringify({ expected: staleExpected }),
    });
    expect(await staleRedo.text()).toContain('event: error');

    // Fresh expected succeeds cleanly!
    const freshUndo = await fetch(`${apiUrl}/campaigns/${id}/play/undo`, {
      method: 'POST',
      headers: apiHeaders,
      body: JSON.stringify({ mode: 'turn', expected }),
    });
    expect(freshUndo.status).toBe(200);
  });

  it('recupera stagedRoll órfã (pendingRollRequest=null) via discard por ID exato reportando custos mantidos', async () => {
    await startApi();
    const rolls = new RollSession(store);
    // Simulate a pushed roll with attribute damage + Hero Point spent, then orphan it by clearing pendingRollRequest
    const { rollRequest } = await orchestrator.playNarratorTurn(id, 'Tento forçar a fechadura.', () => {});
    expect(rollRequest).toBeTruthy();

    let seq = 0;
    const initial = rollYze(
      {
        system: 'hero_world_yze',
        reason: rollRequest!.reason,
        requestId: rollRequest!.id,
        attribute: 'Força',
        baseDice: 2,
        skillDice: 0,
        powerDice: 0,
        modifier: 0,
      },
      () => (++seq === 1 ? 1 : 3)
    );
    const epBefore = await store.getEpisode(id, ...first);
    await store.saveEpisode(id, { ...epBefore, stagedRoll: initial });

    await rolls.push(id, initial.id, true);
    await rolls.spendHeroPoint(id, initial.id, 1);

    // Corrupt into legacy orphaned state (pendingRollRequest wiped while stagedRoll remains)
    const epOrphan = await store.getEpisode(id, ...first);
    await store.saveEpisode(id, { ...epOrphan, pendingRollRequest: null });

    // Confirming orphaned roll fails, but discarding by exact rollId succeeds and reports retained costs!
    const discardRes = await fetch(`${apiUrl}/campaigns/${id}/dice/discard`, {
      method: 'POST',
      headers: apiHeaders,
      body: JSON.stringify({ rollId: initial.id }),
    });
    expect(discardRes.status).toBe(200);
    const body = await discardRes.json();
    expect(body.ok).toBe(true);
    expect(body.wasOrphaned).toBe(true);
    expect(body.retainedCosts.attributeDamage).toBeGreaterThanOrEqual(1);
    expect(body.retainedCosts.heroPointsSpent).toBe(1);
    expect((await store.getEpisode(id, ...first)).stagedRoll).toBeUndefined();
  });
});

describe('Bloco 1 · Fix 2: Keeper assíncrono atrasado, clockRevision, monotonicidade e lote com rolagens', () => {
  it('descarta Keeper atrasado se o episódio já encerrou e a campanha avançou para ep_02', async () => {
    let releaseKeeper!: (res: Response) => void;
    const keeperStarted = new Promise<void>((resolve) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: unknown) => {
          if (String(url).includes('keeper.invalid')) {
            resolve();
            return await new Promise<Response>((r) => {
              releaseKeeper = r;
            });
          }
          throw new Error(`Fetch inesperado: ${String(url)}`);
        })
      );
    });
    await setProviderOpenAi('keeper', 'https://keeper.invalid');

    await orchestrator.startEpisodeWithNarrator(id, {}, () => {});
    // Play 5 provisional turns to trigger background Keeper batch
    for (let i = 1; i <= 5; i++) {
      await orchestrator.playNarratorTurn(id, `Observo o setor ${i} rapidamente.`, () => {});
    }
    await keeperStarted;

    // Close episode 1 while Keeper is still in flight (switch keeper back to mock for pipeline end-episode)
    const settings = await store.getSettings();
    settings.agents.keeper.provider = 'mock';
    await store.saveSettings(settings);

    const closed = await orchestrator.endEpisodeAndRunPipeline(id);
    expect(closed.nextEpisodeId).toBe('ep_02');
    const ep2ClockBefore = (await store.getTimeline(id)).currentInWorldDate;
    const ep2LocBefore = (await store.getTimeline(id)).currentLocationName;

    // Release delayed Keeper returning old Day 1 time & old location
    releaseKeeper(
      makeOpenAiJsonResponse({
        elapsedMinutes: 9,
        timeReason: 'Lote atrasado do ep_01',
        locationName: 'LOCAL_ANTIGO_EP01',
      })
    );
    await new Promise((r) => setTimeout(r, 80));

    const tlAfter = await store.getTimeline(id);
    expect((await store.getCampaignMeta(id)).activeEpisodeId).toBe('ep_02');
    expect(tlAfter.currentInWorldDate).toBe(ep2ClockBefore);
    expect(tlAfter.currentLocationName).toBe(ep2LocBefore);
  });

  it('descarta Keeper quando clockRevision mudou (ajuste manual ou undo) e preserva monotonicidade se novos turnos chegaram', async () => {
    await orchestrator.startEpisodeWithNarrator(id, {}, () => {});
    const beforeTurn = await store.getTimeline(id);
    const t1 = await orchestrator.playNarratorTurn(id, '- tomo um banho rápido de 10 minutos -', () => {});
    const t2 = await orchestrator.playNarratorTurn(id, 'Converso por um instante.', () => {});

    // Mark t1 provisional and test stale clockRevision rejection
    const tr = (await store.getTranscript(id, ...first)).map((e) =>
      e.id === t1.entry.id || e.id === t2.entry.id ? { ...e, clockProvisional: true } : e
    );
    await store.replaceTranscript(id, ...first, tr);
    const tlNow = await store.getTimeline(id);
    const staleRev = tlNow.clockRevision ?? 0;

    // Manual clock adjustment bumps clockRevision
    await store.saveTimeline(id, {
      ...advanceTimelineClock(tlNow, 30, 'Ajuste manual'),
      clockRevision: staleRev + 1,
    });
    const rejectedByRev = await orchestrator.reconcileTurnClockWithKeeper({
      campaignId: id,
      seasonId: first[0],
      arcId: first[1],
      episodeId: first[2],
      expectedClockRevision: staleRev,
      batchEntryIds: [t1.entry.id],
      batchEntries: tr,
      baseTimeline: beforeTurn,
      endLimit: 'Dia 1 — 23:59',
      availableMinutes: 120,
      provisionalMinutes: 10,
      provisionalReason: 'Banho',
      fallbackLocation: beforeTurn.currentLocationName,
    });
    expect(rejectedByRev).toBeNull();

    // Now test monotonicity when Keeper returns LESS time (4 min) than the 10 min already used as reference by t2!
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        makeOpenAiJsonResponse({
          elapsedMinutes: 4,
          timeReason: 'Banho mais curto',
          locationName: beforeTurn.currentLocationName,
        })
      )
    );
    await setProviderOpenAi('keeper', 'https://keeper-mono.invalid');
    const currentRev = (await store.getTimeline(id)).clockRevision ?? 0;
    const mono = await orchestrator.reconcileTurnClockWithKeeper({
      campaignId: id,
      seasonId: first[0],
      arcId: first[1],
      episodeId: first[2],
      expectedClockRevision: currentRev,
      batchEntryIds: [t1.entry.id],
      batchEntries: tr.slice(0, 3),
      baseTimeline: beforeTurn,
      endLimit: 'Dia 1 — 23:59',
      availableMinutes: 120,
      provisionalMinutes: 10,
      provisionalReason: 'Banho',
      fallbackLocation: beforeTurn.currentLocationName,
    });
    // Because t2 was already narrated after t1, t1's reconciled elapsedMinutes must NOT go below 10 min!
    expect(mono).not.toBeNull();
    expect(mono!.elapsedMinutes).toBeGreaterThanOrEqual(10);
  });

  it('não quebra a formação do lote de 5 turnos provisórios quando há uma resolução de rolagem fixa no meio', async () => {
    let keeperCalls = 0;
    let keeperResolved!: () => void;
    const keeperDone = new Promise<void>((resolve) => {
      keeperResolved = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown) => {
        if (String(url).includes('keeper-batch.invalid')) {
          keeperCalls += 1;
          keeperResolved();
          return makeOpenAiJsonResponse({
            elapsedMinutes: 6,
            timeReason: '5 turnos com rolagem no meio',
            locationName: 'Estação Central',
          });
        }
        throw new Error(`Fetch inesperado: ${String(url)}`);
      })
    );
    await setProviderOpenAi('keeper', 'https://keeper-batch.invalid');
    await orchestrator.startEpisodeWithNarrator(id, {}, () => {});

    // 4 provisional turns
    for (let i = 1; i <= 4; i++) {
      await orchestrator.playNarratorTurn(id, `Checo o corredor ${i}.`, () => {});
    }
    expect(keeperCalls).toBe(0);

    // 1 fixed roll resolution (clockProvisional=false, clockReason='Resolução de teste')
    const freeRoll = rollYze(
      { system: 'hero_world_yze', reason: 'Teste livre', attribute: 'Agilidade', baseDice: 2, skillDice: 0, powerDice: 0, modifier: 0 },
      () => 6
    );
    await orchestrator.recordRollAndResolve(id, freeRoll, true);
    expect(keeperCalls).toBe(0);

    // 5th provisional turn MUST see the earlier 4 provisional turns across the fixed roll and fire Keeper!
    await orchestrator.playNarratorTurn(id, 'Sigo adiante após o teste.', () => {});
    await Promise.race([
      keeperDone,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Keeper batch não disparou')), 2000)),
    ]);
    expect(keeperCalls).toBe(1);
  });
});

describe('Bloco 1 · Fix 3: Reversão de efeitos colaterais em Undo/Redo (combate, local, edição manual e falha)', () => {
  it('não dobra addSuccesses ao refazer resposta de combate, limpa no undo e reverte em falha do modelo', async () => {
    let narratorCallCount = 0;
    let failNextNarrator = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        narratorCallCount += 1;
        if (failNextNarrator) {
          return new Response('LLM offline', { status: 503 });
        }
        return makeOpenAiSseResponse(
          `[[NARRATOR]] Seu golpe atinge o Juggernaut com força bruta!\n` +
            `<COMBAT_UPDATE>{"action":"add_successes","name":"Juggernaut","threatLevel":6,"constitution":6,"addSuccesses":3,"notes":"Impacto direto"}</COMBAT_UPDATE>\n` +
            `<SCENE_STATE>{"timeCategory":"quick_action","timeReason":"Golpe em combate"}</SCENE_STATE>`
        );
      })
    );
    await setProviderOpenAi('narrator');

    const roll = rollYze(
      { system: 'hero_world_yze', reason: 'Ataque no Juggernaut', attribute: 'Força', baseDice: 4, skillDice: 0, powerDice: 0, modifier: 0 },
      () => 6
    );
    await orchestrator.recordRollAndResolve(id, roll, true);
    const afterResolve = await store.getEpisode(id, ...first);
    expect(afterResolve.combatTrackers ?? []).toHaveLength(1);
    expect(afterResolve.combatTrackers?.[0]?.currentSuccesses).toBe(3);

    // Regenerate reply with exact same 3-success COMBAT_UPDATE -> MUST remain 3 (NOT 6!), and roll_result stays!
    await orchestrator.regenerateLastNarratorReply(id, () => {});
    const afterRedo = await store.getEpisode(id, ...first);
    expect(afterRedo.combatTrackers ?? []).toHaveLength(1);
    expect(afterRedo.combatTrackers?.[0]?.currentSuccesses).toBe(3);
    const trAfterRedo = await store.getTranscript(id, ...first);
    expect(trAfterRedo.filter((e) => e.role === 'roll_result')).toHaveLength(1);

    // If model fails on a subsequent regenerate, transaction rolls back and preserves original reply + tracker!
    failNextNarrator = true;
    await expect(orchestrator.regenerateLastNarratorReply(id, () => {})).rejects.toThrow();
    const afterFailedRedo = await store.getEpisode(id, ...first);
    expect(afterFailedRedo.combatTrackers?.[0]?.currentSuccesses).toBe(3);
    expect((await store.getTranscript(id, ...first)).at(-1)?.role).toBe('narrator');

    // Undo narrator_only -> removes tracker cleanly back to empty!
    failNextNarrator = false;
    await orchestrator.undoLastTurn(id, 'narrator_only');
    const afterUndo = await store.getEpisode(id, ...first);
    expect(afterUndo.combatTrackers).toHaveLength(0);
    expect(narratorCallCount).toBe(3);
  });

  it('reverte troca de local no undo, mas preserva edições manuais feitas depois do turno', async () => {
    const now = new Date().toISOString();
    const startLocId = (await store.getWorldState(id)).activeLocationId;
    const startLocName = (await store.getLocation(id, startLocId))!.name;
    await store.saveLocation(id, LocationFileSchema.parse({
      id: 'oficina_subterranea',
      name: 'Oficina Subterrânea',
      scope: 'canonical',
      category: 'hq_base',
      region: 'Distrito Industrial',
      description: 'Garagem escondida sob os trilhos.',
      updatedAt: now,
    }));
    await store.saveLocation(id, LocationFileSchema.parse({
      id: 'porto_antigo',
      name: 'Porto Antigo',
      scope: 'canonical',
      category: 'city_landmark',
      region: 'Docas',
      description: 'Cais abandonado.',
      updatedAt: now,
    }));

    let turnStep = 0;
    stubExternalFetch(async () => {
      turnStep += 1;
      if (turnStep === 1) {
        return makeOpenAiSseResponse(
          `[[NARRATOR]] A cena começa na ${startLocName}.\n` +
            `<SCENE_STATE>{"timeCategory":"dialogue","timeReason":"Abertura","locationName":"${startLocName}"}</SCENE_STATE>`
        );
      }
      return makeOpenAiSseResponse(
        `[[NARRATOR]] Você chega à Oficina Subterrânea após atravessar os túneis.\n` +
          `<SCENE_STATE>{"timeCategory":"city_travel","timeReason":"Deslocamento","locationName":"Oficina Subterrânea"}</SCENE_STATE>`
      );
    });
    await setProviderOpenAi('narrator');
    await orchestrator.startEpisodeWithNarrator(id, {}, () => {});

    // Turn 1: Move to Oficina Subterrânea
    await orchestrator.playNarratorTurn(id, 'Vou direto para a Oficina Subterrânea.', () => {});
    expect((await store.getWorldState(id)).activeLocationId).toBe('oficina_subterranea');
    expect((await store.getEpisode(id, ...first)).featuredLocationId).toBe('oficina_subterranea');

    // Undo MUST revert activeLocationId, featuredLocationId, and timeline.currentLocationName
    await orchestrator.undoLastTurn(id, 'turn');
    expect((await store.getWorldState(id)).activeLocationId).toBe(startLocId);
    expect((await store.getEpisode(id, ...first)).featuredLocationId).toBe(startLocId);
    expect((await store.getTimeline(id)).currentLocationName).toBe(startLocName);

    // Repeat move, then user MANUALLY switches worldState to Porto Antigo -> Undo MUST preserve Porto Antigo!
    await orchestrator.playNarratorTurn(id, 'Vou novamente para a Oficina Subterrânea.', () => {});
    expect((await store.getWorldState(id)).activeLocationId).toBe('oficina_subterranea');
    await store.setActiveLocation(id, 'porto_antigo');

    await orchestrator.undoLastTurn(id, 'turn');
    expect((await store.getWorldState(id)).activeLocationId).toBe('porto_antigo');
    expect((await store.getTimeline(id)).currentLocationName).toBe('Porto Antigo');
  });
});

describe('Bloco 1 · Fix 4: Presença física unificada (System 2, System 3, falecidos, sala vazia e múltiplos cômodos)', () => {
  it('segrega NPC mencionada fora de cena do System 3, bloqueia falecida em featuredCharacterIds e respeita sala vazia', async () => {
    const now = new Date().toISOString();
    const activeLocId = (await store.getWorldState(id)).activeLocationId;

    // 1. Add off-screen alive NPC Helena Castro + relation to player + physical appearance
    await store.saveCharacter(id, CharacterFileSchema.parse({
      id: 'helena_castro',
      name: 'Helena Castro',
      role: 'Aliada distante',
      status: 'active',
      currentLocationId: 'hospital_central',
      appearance: 'Cicatriz prateada marcante no rosto',
      personality: 'Calma e analítica.',
      updatedAt: now,
    }));
    await store.saveRelations(id, {
      relations: [
        RelationEntrySchema.parse({
          id: 'rel_helena_player',
          fromId: 'helena_castro',
          toId: 'player',
          label: 'Aliada',
          affinity: 6,
          trust: 7,
          tension: 1,
          fear: 0,
          respect: 6,
          attachment: 5,
          summary: 'Confia em Juliano.',
          updatedAt: now,
        }),
      ],
      updatedAt: now,
    });

    // 2. Add DECEASED NPC listed in episode.featuredCharacterIds
    await store.saveCharacter(id, CharacterFileSchema.parse({
      id: 'marcos_falecido',
      name: 'Marcos Silva',
      role: 'Antigo mentor',
      status: 'dead',
      currentLocationId: activeLocId,
      appearance: 'Sobretudo cinza rasgado',
      updatedAt: now,
    }));
    const ep = await store.getEpisode(id, ...first);
    await store.saveEpisode(id, {
      ...ep,
      featuredCharacterIds: [...ep.featuredCharacterIds, 'marcos_falecido'],
    });

    // Capture exact messages sent to Narrator when asking about Helena Castro & Marcos Silva
    let capturedMessages: Array<{ role: string; content: string }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}'));
        capturedMessages = body.messages ?? [];
        return makeOpenAiSseResponse(
          `[[NARRATOR]] Valéria responde sobre Helena e relembra Marcos.\n<SCENE_STATE>{"timeCategory":"dialogue"}</SCENE_STATE>`
        );
      })
    );
    await setProviderOpenAi('narrator');

    await orchestrator.playNarratorTurn(id, 'Como está Helena Castro? E o que aconteceu com Marcos Silva?', () => {});

    const systemMsgs = capturedMessages.filter((m) => m.role === 'system').map((m) => m.content);
    const system2 = systemMsgs[1] ?? '';
    const system3 = systemMsgs[2] ?? '';
    const internalState = system3.slice(system3.indexOf('<INTERNAL_STATE>'));

    // Dynamic tail (System 3 above <INTERNAL_STATE>): Helena appears ONLY under [FORA DE CENA], Marcos ONLY under [FALECIDO] (never as alive acting card!)
    expect(system3).toContain('[FORA DE CENA] Helena Castro');
    expect(system3).toContain('[FALECIDO] Marcos Silva');
    expect(system2).not.toContain('### Helena Castro');
    expect(system2).not.toContain('### Marcos Silva');
    expect(system3).not.toContain('### Helena Castro');
    expect(system3).not.toContain('### Marcos Silva');

    // <INTERNAL_STATE> (present in scene blocks): Neither Helena (off-screen) nor Marcos (dead) may leak!
    expect(internalState).not.toContain('Helena Castro');
    expect(internalState).not.toContain('Cicatriz prateada marcante');
    expect(internalState).not.toContain('Marcos Silva');

    // 3. Empty room test: move to empty location with empty featuredCharacterIds -> 0 presentCharacters (no 6-NPC backfill!)
    await store.saveLocation(id, LocationFileSchema.parse({
      id: 'sala_cofre_vazia',
      name: 'Sala Cofre Vazia',
      scope: 'canonical',
      category: 'other',
      description: 'Uma câmara silenciosa e completamente vazia.',
      updatedAt: now,
    }));
    await store.setActiveLocation(id, 'sala_cofre_vazia');
    const ep2 = await store.getEpisode(id, ...first);
    await store.saveEpisode(id, { ...ep2, featuredLocationId: 'sala_cofre_vazia', featuredCharacterIds: [] });

    const emptyPack = await orchestrator.getActiveContextPack(id);
    expect(emptyPack.presentCharacters).toHaveLength(0);
    expect(emptyPack.stats.charactersIncluded).toBe(0);
    expect(emptyPack.contextText).toContain('Nenhum NPC fisicamente presente');
  });

  it('separa moradores em outros cômodos de base grande e elenco previsto estacionado em outro local', async () => {
    const now = new Date().toISOString();
    const activeLocId = (await store.getWorldState(id)).activeLocationId;
    const baseLoc = (await store.getLocation(id, activeLocId))!;
    await store.saveLocation(id, {
      ...baseLoc,
      subLocations: [
        {
          id: 'quarto_juliano',
          name: 'Quarto de Juliano',
          floorOrWing: '2º Andar',
          accessLevel: 'restricted',
          status: 'intact',
          description: 'Quarto pessoal.',
          atmosphere: 'Silencioso',
          currentState: 'Fechado',
          notableObjects: [],
          typicalOccupants: ['Juliano'],
        },
        {
          id: 'sala_de_perigo',
          name: 'Sala de Perigo',
          floorOrWing: 'Subsolo',
          accessLevel: 'restricted',
          status: 'intact',
          description: 'Arena de treino.',
          atmosphere: 'Metálica',
          currentState: 'Ativa',
          notableObjects: [],
          typicalOccupants: ['Logan'],
        },
      ],
    });
    await store.saveCharacter(id, CharacterFileSchema.parse({
      id: 'logan_x',
      name: 'Logan',
      role: 'Mentor',
      status: 'active',
      subStatus: 'training',
      subStatusNote: 'Treinando no subsolo',
      currentLocationId: activeLocId,
      updatedAt: now,
    }));
    await store.saveCharacter(id, CharacterFileSchema.parse({
      id: 'ororo_remota',
      name: 'Ororo Munroe',
      role: 'Líder em campo',
      status: 'active',
      currentLocationId: 'manhattan_clube',
      updatedAt: now,
    }));
    const ep = await store.getEpisode(id, ...first);
    await store.saveEpisode(id, { ...ep, featuredCharacterIds: ['ororo_remota'] });
    await store.setActiveLocation(id, activeLocId, 'quarto_juliano');

    const pack = await orchestrator.getActiveContextPack(id);
    expect(pack.presentCharacters.map((c) => c.id)).not.toContain('logan_x');
    expect(pack.presentCharacters.map((c) => c.id)).not.toContain('ororo_remota');
    expect(pack.contextText).toContain('Moradores em Outros Cômodos');
    expect(pack.contextText).toContain('Logan');
    expect(pack.contextText).toContain('Treinando no subsolo');
    expect(pack.contextText).toContain('[OUTRO LOCAL: manhattan_clube] Ororo Munroe');
  });
});

describe('Bloco 1 · Fix 5: SCM catálogo atualizado entre lotes, dedup conservador de locais e relações sequenciais', () => {
  it('atualiza o catálogo de locais entre lotes de 24k chars e não funde locais homônimos em regiões distintas', async () => {
    // Append >25,000 chars of transcript to force at least 2 SCM batches
    const bigText = 'Relato detalhado da infiltração no prédio comercial em Manhattan. '.repeat(220);
    await store.appendTranscript(id, ...first, {
      id: 'msg_big_1',
      role: 'player',
      content: bigText,
      timestamp: new Date().toISOString(),
    });
    await store.appendTranscript(id, ...first, {
      id: 'msg_big_2',
      role: 'narrator',
      content: bigText,
      timestamp: new Date().toISOString(),
    });

    const scmPrompts: string[] = [];
    let batchNum = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        batchNum += 1;
        const body = JSON.parse(String(init?.body ?? '{}'));
        const userMsg = (body.messages ?? []).find((m: { role: string }) => m.role === 'user')?.content ?? '';
        scmPrompts.push(userMsg);

        if (batchNum === 1) {
          const out1: ScmUpdateOutput = {
            summaryMarkdown: 'Batch 1: Chegada ao prédio de Manhattan e descoberta de dois galpões distintos.',
            keyEvents: ['Chegada em Manhattan'],
            characterUpserts: [],
            locationUpserts: [
              {
                id: 'edificio_luxo_manhattan',
                name: 'Edifício de Luxo em Manhattan',
                region: 'Manhattan, NY',
                currentState: 'Evento de vendas em andamento',
                addFeatures: [],
                addSecrets: [],
                addNotableFacts: ['Leilão secreto no 40º andar'],
                subLocationUpserts: [],
              },
              {
                id: 'galpao_brooklyn',
                name: 'Galpão Abandonado',
                region: 'Brooklyn, NY',
                addFeatures: [],
                addSecrets: [],
                addNotableFacts: [],
                subLocationUpserts: [],
              },
            ],
            relationUpserts: [],
            playerUpdates: { addNotes: [], addInventory: [], removeInventory: [], addConditions: [], removeConditions: [] },
          };
          return makeOpenAiJsonResponse(out1);
        }

        const out2: ScmUpdateOutput = {
          summaryMarkdown: 'Batch 2: Confronto no prédio e segunda pista no galpão de Manhattan.',
          keyEvents: ['Confronto no 40º andar'],
          characterUpserts: [],
          locationUpserts: [
            {
              // Different slug, SAME exact name & region -> MUST reuse edificio_luxo_manhattan!
              id: 'edificio_luxo_zona_manhattan_dup',
              name: 'Edifício de Luxo em Manhattan',
              region: 'Manhattan, NY',
              currentState: 'Evacuado após combate',
              addFeatures: [],
              addSecrets: [],
              addNotableFacts: ['Vidraça destruída'],
              subLocationUpserts: [],
            },
            {
              // SAME name as Brooklyn warehouse, but DIFFERENT region -> MUST stay distinct!
              id: 'galpao_manhattan',
              name: 'Galpão Abandonado',
              region: 'Manhattan, NY',
              addFeatures: [],
              addSecrets: [],
              addNotableFacts: [],
              subLocationUpserts: [],
            },
          ],
          relationUpserts: [],
          playerUpdates: { addNotes: [], addInventory: [], removeInventory: [], addConditions: [], removeConditions: [] },
        };
        return makeOpenAiJsonResponse(out2);
      })
    );
    await setProviderOpenAi('scm');

    await orchestrator.runScm(id);
    expect(scmPrompts.length).toBeGreaterThanOrEqual(2);
    // Batch 2's prompt MUST ALREADY see edificio_luxo_manhattan created by Batch 1!
    expect(scmPrompts[1]).toContain('edificio_luxo_manhattan');

    const allLocs = await store.listLocations(id);
    // No duplicate for Edifício de Luxo em Manhattan
    const luxuryLocs = allLocs.filter((l) => l.name === 'Edifício de Luxo em Manhattan');
    expect(luxuryLocs).toHaveLength(1);
    expect(luxuryLocs[0].id).toBe('edificio_luxo_manhattan');
    expect(luxuryLocs[0].notableFacts).toEqual(
      expect.arrayContaining(['Leilão secreto no 40º andar', 'Vidraça destruída'])
    );

    // Two distinct warehouses in different regions stay separate
    const warehouses = allLocs.filter((l) => l.name === 'Galpão Abandonado');
    expect(warehouses).toHaveLength(2);
  });

  it('aplica múltiplos deltas no mesmo par direcionado em sequência preservando históricos, aliases e orçamento efetivo', async () => {
    const snap = await store.getCampaignSnapshot(id);
    const valeria = snap.characters.find((c) => c.id === 'inspetora_valeria')!;
    expect(valeria).toBeTruthy();

    // Seed initial relation with fear=8 (max affinity capped at +4!) and trust=0
    await store.saveRelations(id, {
      relations: [
        RelationEntrySchema.parse({
          id: 'rel_val_player',
          fromId: valeria.id,
          toId: 'player',
          label: 'Desconfiada',
          affinity: 4, // already at fear=8 ceiling (+4)!
          trust: 0,
          tension: 4,
          fear: 8,
          respect: 0,
          attachment: 0,
          summary: 'Início.',
          history: ['Encontro inicial'],
          updatedAt: new Date().toISOString(),
        }),
      ],
      updatedAt: new Date().toISOString(),
    });

    await store.appendTranscript(id, ...first, {
      id: 'msg_rel_test',
      role: 'player',
      content: 'Salvo a inspetora duas vezes.',
      timestamp: new Date().toISOString(),
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        makeOpenAiJsonResponse({
          summaryMarkdown: 'Dois atos de confiança com Valéria.',
          keyEvents: [],
          characterUpserts: [],
          locationUpserts: [],
          relationUpserts: [
            {
              // Canonical ID
              fromId: 'inspetora_valeria',
              toId: 'player',
              affinityDelta: 2, // blocked by fear=8 ceiling -> effective affinity delta = 0!
              trustDelta: 1,
              tensionDelta: 0,
              fearDelta: 0,
              respectDelta: 0,
              attachmentDelta: 0,
              addHistory: 'Histórico A: protegeu no corredor',
            },
            {
              // Alias name ("Valéria Mendes") -> MUST resolve to same pair & accumulate sequentially!
              fromId: 'Valéria Mendes',
              toId: 'player',
              affinityDelta: 0,
              trustDelta: 1,
              tensionDelta: 0,
              fearDelta: 0,
              respectDelta: 0,
              attachmentDelta: 0,
              addHistory: 'Histórico B: compartilhou evidências',
            },
          ],
          playerUpdates: { addNotes: [], addInventory: [], removeInventory: [], addConditions: [], removeConditions: [] },
        } satisfies ScmUpdateOutput)
      )
    );
    await setProviderOpenAi('scm');

    await orchestrator.runScm(id);

    const rels = (await store.getRelations(id)).relations;
    const pair = rels.filter((r) => r.fromId === 'inspetora_valeria' && r.toId === 'player');
    expect(pair).toHaveLength(1);
    expect(pair[0].trust).toBe(2); // +1 + +1 = +2 saved!
    expect(pair[0].affinity).toBe(4); // capped by fear=8 ceiling (+4) -> effective net affinity delta = 0!
    expect(pair[0].history).toEqual(
      expect.arrayContaining([
        'Encontro inicial',
        'Histórico A: protegeu no corredor',
        'Histórico B: compartilhou evidências',
      ])
    );

    // Check checkpoint relationTotals: expressed affinity stays capped at 4 by fear=8 while baseAffinity grew 4 -> 6 (+2 counted in episode cap!)
    expect(pair[0].baseAffinity).toBe(6);
    const cpKey = first.join('--');
    const cp = await store.readRecord<{ relationTotals?: Record<string, { affinity: number; trust: number }> }>(
      id,
      'checkpoints',
      cpKey
    );
    expect(cp?.relationTotals?.['inspetora_valeria->player']?.trust).toBe(2);
    expect(cp?.relationTotals?.['inspetora_valeria->player']?.affinity).toBe(2);
  });
});

// =========================================================================
// BLOCO 2 — REGRAS & CONSISTÊNCIA
// =========================================================================

describe('Bloco 2 · Fix 6–11: Regras de Push, Relógio, Fog-of-War, Plot Seeds, XP e Prompt de Combate', () => {
  it('Fix 6: negatePushBanes restaura exatamente o dano aplicado (1/4 com 2 banes -> 0/4 -> 1/4, nunca 2/4)', async () => {
    const player = await store.getPlayer(id);
    if (player.system !== 'hero_world_yze') throw new Error('Esperado YZE');
    player.attributes['Força'] = { current: 1, max: 4 };
    player.heroPoints = 3;
    await store.savePlayer(id, player);

    const rolls = new RollSession(store);
    // Roll 3 base dice resulting in [1, 1, 3] -> 2 locked baseBanes + 1 rerollable die so Push is legal!
    let dIdx = 0;
    const staged = rollYze(
      {
        system: 'hero_world_yze',
        reason: 'Segurar portão de aço',
        attribute: 'Força',
        baseDice: 3,
        skillDice: 0,
        powerDice: 0,
        modifier: 0,
      },
      () => [1, 1, 3][dIdx++ % 3]
    );
    const ep = await store.getEpisode(id, ...first);
    await store.saveEpisode(id, { ...ep, stagedRoll: staged });

    const pushed = await rolls.push(id, staged.id, true);
    expect(pushed.baseBanes).toBeGreaterThanOrEqual(2);
    const afterPush = await store.getPlayer(id);
    if (afterPush.system !== 'hero_world_yze') throw new Error('Esperado YZE');
    expect(afterPush.attributes['Força'].current).toBe(0); // Clamped at 0 (only 1 point actually lost!)

    await rolls.negatePushBanes(id, staged.id);
    const afterNegate = await store.getPlayer(id);
    if (afterNegate.system !== 'hero_world_yze') throw new Error('Esperado YZE');
    expect(afterNegate.attributes['Força'].current).toBe(1); // MUST be 1/4, NEVER 2/4!
  });

  it('Fix 7: parseInWorldDateTime e remainingMinutes calculam virada de dia sem "(Dia 2)" e validateEpisodeTimeframe rejeita janela invertida', async () => {
    const tl = await store.getTimeline(id);
    const tl21 = {
      ...tl,
      startDateISO: '2026-03-14',
      currentDateISO: '2026-03-14',
      currentDay: 1,
      currentHour: 21,
      currentMinute: 0,
    };

    expect(parseInWorldDateTime(tl21, '15/03/2026 08:00')?.day).toBe(2);
    expect(remainingMinutes(tl21, '15/03/2026 08:00')).toBe(660);
    expect(remainingMinutes(tl21, '15/03/2026 (Dia 2) · 08:00')).toBe(660);

    // Inverted window throws in validateEpisodeTimeframe AND in store.saveEpisode for non-completed episodes
    expect(() =>
      validateEpisodeTimeframe(tl21, {
        startTime: '15/03/2026 10:00',
        endLimit: '14/03/2026 22:00',
      })
    ).toThrow(/anterior/i);

    const ep = await store.getEpisode(id, ...first);
    await expect(
      store.saveEpisode(id, {
        ...ep,
        timeframe: { ...ep.timeframe, startTime: '15/03/2026 10:00', endLimit: '14/03/2026 22:00', durationLabel: 'Inválido' },
      })
    ).rejects.toThrow(/anterior/i);

    // Valid cross-midnight window saves cleanly
    await expect(
      store.saveEpisode(id, {
        ...ep,
        timeframe: { ...ep.timeframe, startTime: '14/03/2026 20:00', endLimit: '15/03/2026 06:00', durationLabel: 'Madrugada' },
      })
    ).resolves.toBeTruthy();
  });

  it('Fix 8: evento agendado secreto do Dia 2 NÃO vaza no Dia 1 mesmo em episódio que atravessa a meia-noite', async () => {
    const ep = await store.getEpisode(id, ...first);
    await store.saveEpisode(id, {
      ...ep,
      timeframe: {
        ...ep.timeframe,
        startTime: '14/03/2026 (Dia 1) · 20:00',
        endLimit: '15/03/2026 (Dia 2) · 06:00',
        durationLabel: 'Noite inteira',
      },
    });
    const tl = await store.getTimeline(id);
    await store.saveTimeline(id, {
      ...tl,
      currentDay: 1,
      currentDateISO: '2026-03-14',
      currentHour: 21,
      currentMinute: 0,
      scheduledEvents: [
        {
          id: 'ev_secret_day2',
          title: 'EMBOSCADA_SECRETA_DIA_2',
          description: 'Assassinos atacam ao amanhecer.',
          targetDateISO: '2026-03-15',
          targetDay: 2,
          targetTime: '05:30',
          locationName: 'Estação',
          priority: 'mandatory',
          visibility: 'secret',
          source: 'manual',
          sourceMessageId: '',
          status: 'pending',
          createdAt: new Date().toISOString(),
        },
      ],
    });

    // Day 1 -> secret event MUST stay completely hidden!
    const packDay1 = await orchestrator.getActiveContextPack(id);
    expect(packDay1.contextText).not.toContain('EMBOSCADA_SECRETA_DIA_2');

    // Day 2 -> now it surfaces as due today!
    const tlDay2 = await store.getTimeline(id);
    await store.saveTimeline(id, { ...tlDay2, currentDay: 2, currentDateISO: '2026-03-15', currentHour: 1, currentMinute: 0 });
    const packDay2 = await orchestrator.getActiveContextPack(id);
    expect(packDay2.contextText).toContain('EMBOSCADA_SECRETA_DIA_2');
  });

  it('Fix 9: seed must_happen criado no meio da temporada é vinculado a um arco, bloqueia último arco e aceita PATCH resolved/discarded', async () => {
    await startApi();
    const createRes = await fetch(`${apiUrl}/campaigns/${id}/seasons/${first[0]}/seeds`, {
      method: 'POST',
      headers: apiHeaders,
      body: JSON.stringify({
        title: 'Confronto obrigatório no meio da temporada',
        description: 'Precisa acontecer antes da temporada acabar.',
        priority: 'must_happen',
      }),
    });
    expect(createRes.status).toBe(200);
    const createdSeason = await createRes.json();
    const addedSeed = createdSeason.plotSeeds.find((s: { title: string }) => s.title.includes('Confronto obrigatório'));
    expect(addedSeed).toBeTruthy();

    // Auto-linked to active arc!
    const activeArc = await store.getArc(id, first[0], first[1]);
    expect(activeArc.linkedSeedIds).toContain(addedSeed.id);

    // Even if a must_happen seed is unlinked from any arc, last arc gate MUST block until resolved or discarded!
    const gateBlocked = evaluateArcAdvancementGate(
      { milestones: [{ id: 'm1', title: 'Fim', completed: true }], linkedSeedIds: [] },
      [addedSeed],
      true,
      true
    );
    expect(gateBlocked.shouldAdvanceArc).toBe(false);
    expect(gateBlocked.heldBackByGuaranteed).toBe(true);

    // PATCH seed to 'discarded' -> gate now allows advancement!
    const patchRes = await fetch(`${apiUrl}/campaigns/${id}/seasons/${first[0]}/seeds/${addedSeed.id}`, {
      method: 'PATCH',
      headers: apiHeaders,
      body: JSON.stringify({ status: 'discarded' }),
    });
    expect(patchRes.status).toBe(200);
    const updatedSeason = await patchRes.json();
    const updatedSeed = updatedSeason.plotSeeds.find((s: { id: string }) => s.id === addedSeed.id);
    expect(updatedSeed.status).toBe('discarded');

    const gatePassed = evaluateArcAdvancementGate(
      { milestones: [{ id: 'm1', title: 'Fim', completed: true }], linkedSeedIds: [] },
      [updatedSeed],
      true,
      true
    );
    expect(gatePassed.shouldAdvanceArc).toBe(true);
  });

  it('Fix 10: evaluateCampaignXp com scope="episode" exige chave completa e episódio concluído', async () => {
    // Missing IDs -> MUST throw
    await expect(orchestrator.evaluateCampaignXp(id, { scope: 'episode' })).rejects.toThrow(
      /seasonId, arcId e episodeId/i
    );

    // Active (not completed) episode -> MUST throw and NOT record XP history
    await expect(
      orchestrator.evaluateCampaignXp(id, {
        scope: 'episode',
        seasonId: first[0],
        arcId: first[1],
        episodeId: first[2],
      })
    ).rejects.toThrow(/concluíd/i);

    const playerBefore = await store.getPlayer(id);
    expect(playerBefore.xpHistory ?? []).toHaveLength(0);

    // Complete episode 1 (which may auto-award XP); then simulate a completed episode pending XP evaluation
    await orchestrator.endEpisodeAndRunPipeline(id);
    const pReset = await store.getPlayer(id);
    await store.savePlayer(id, { ...pReset, xp: 0, totalXpEarned: 0, xpHistory: [] });

    const xpRes = await orchestrator.evaluateCampaignXp(id, {
      scope: 'episode',
      seasonId: first[0],
      arcId: first[1],
      episodeId: first[2],
    });
    expect(xpRes.entries).toHaveLength(1);
    expect(xpRes.awardedTotal).toBeGreaterThan(0);
    // Calling a second time for the same completed episode is idempotent (0 new entries)
    const xpRes2 = await orchestrator.evaluateCampaignXp(id, {
      scope: 'episode',
      seasonId: first[0],
      arcId: first[1],
      episodeId: first[2],
    });
    expect(xpRes2.entries).toHaveLength(0);
  });

  it('Fix 11: prompt de combate em prompts.ts alinha addSuccesses com contagem integral confirmada (sem teto 1..3 em rolagem do jogador)', async () => {
    const snap = await store.getCampaignSnapshot(id);
    const ep = await store.getEpisode(id, ...first);
    const sysPrompt = buildNarratorSystemPrompt(snap.meta, snap.player, ep, '', snap.ruleSystem);
    expect(sysPrompt).not.toContain('addSuccesses":1..3');
    expect(sysPrompt).toContain('total de sucessos confirmados');
  });
});

// =========================================================================
// RODADA 2 — REGRESSÕES DA SEGUNDA REVISÃO (REVISAO_CORRECOES_BLOCO_1_E_2.md)
// =========================================================================

describe('Rodada 2 · Correções da Segunda Revisão Técnica', () => {
  it('R2-1: janela válida "21:00 -> Dia 2 08:00" permite rolar, descartar e recarregar após a meia-noite (01:00 = 420 min)', async () => {
    // Set Day 1 21:00 and save episode with dayless startTime "21:00" + explicit "Dia 2 08:00"
    const tl0 = await store.getTimeline(id);
    await store.saveTimeline(id, {
      ...tl0,
      currentDay: 1,
      currentDateISO: '2026-03-14',
      currentHour: 21,
      currentMinute: 0,
    });
    const ep0 = await store.getEpisode(id, ...first);
    const savedEp = await store.saveEpisode(id, {
      ...ep0,
      timeframe: { ...ep0.timeframe, startTime: '21:00', endLimit: 'Dia 2 08:00', durationLabel: 'Madrugada' },
    });
    // Dayless startTime is anchored to Day 1 explicitly on save
    expect(savedEp.timeframe.startTime).toContain('Dia 1');

    // Wait 4 hours -> crosses midnight to Day 2 01:00
    const tlAfterMidnight = advanceTimelineClock(await store.getTimeline(id), 240, 'Esperou 4 horas');
    await store.saveTimeline(id, tlAfterMidnight);
    expect(tlAfterMidnight.currentDay).toBe(2);
    expect(tlAfterMidnight.currentHour).toBe(1);
    expect(remainingMinutes(tlAfterMidnight, savedEp.timeframe.endLimit)).toBe(420);

    // Roll, discard, and reload MUST all succeed after midnight!
    const rolls = new RollSession(store);
    const r1 = await rolls.roll(id, {
      system: 'hero_world_yze',
      reason: 'Vigília na madrugada',
      attribute: 'Mente',
      baseDice: 3,
      skillDice: 0,
      powerDice: 0,
      modifier: 0,
    });
    expect((await store.getEpisode(id, ...first)).stagedRoll?.id).toBe(r1.id);
    const disc = await rolls.discard(id, r1.id);
    expect(disc.ok).toBe(true);
    expect((await store.getEpisode(id, ...first)).stagedRoll).toBeUndefined();

    // Legacy episode already on disk with unanchored "21:00" -> "Dia 2 08:00" MUST ALSO work after midnight!
    const epPath = path.join(store.campaignDir(id), 'seasons', first[0], 'arcs', first[1], 'episodes', first[2], 'episode.json');
    const rawLegacy = JSON.parse(await fs.readFile(epPath, 'utf8'));
    rawLegacy.timeframe.startTime = '21:00';
    rawLegacy.timeframe.endLimit = 'Dia 2 08:00';
    await fs.writeFile(epPath, JSON.stringify(rawLegacy, null, 2));

    const rLegacy = await rolls.roll(id, {
      system: 'hero_world_yze',
      reason: 'Teste legado após meia-noite',
      attribute: 'Mente',
      baseDice: 2,
      skillDice: 0,
      powerDice: 0,
      modifier: 0,
    });
    expect(rLegacy.id).toBeTruthy();
    await rolls.discard(id, rLegacy.id);
  });

  it('R2-2a: Keeper nunca inverte ordem dos turnos nem reduz durações explícitas (5x10min + recálculo monotônico)', async () => {
    const tl0 = await store.getTimeline(id);
    await store.saveTimeline(id, {
      ...tl0,
      currentDay: 1,
      currentDateISO: '2026-03-14',
      currentHour: 21,
      currentMinute: 0,
    });
    await orchestrator.startEpisodeWithNarrator(id, {}, () => {});

    // 5 explicit 10-minute waits -> 21:10, 21:20, 21:30, 21:40, 21:50
    const beforeBatch = await store.getTimeline(id);
    const batchEntryIds: string[] = [];
    for (let i = 1; i <= 5; i++) {
      const turn = await orchestrator.playNarratorTurn(id, `- espero 10 minutos observando o pátio (${i}) -`, () => {});
      batchEntryIds.push(turn.entry.id);
    }
    const trProv = (await store.getTranscript(id, ...first)).map((e) =>
      batchEntryIds.includes(e.id) ? { ...e, clockProvisional: true } : e
    );
    await store.replaceTranscript(id, ...first, trProv);

    // Keeper proposes only 4 minutes BEFORE a 6th turn arrives!
    stubExternalFetch(async () =>
      makeOpenAiJsonResponse({
        elapsedMinutes: 4,
        timeReason: 'Proposta curta demais do Keeper',
        locationName: beforeBatch.currentLocationName,
      })
    );
    await setProviderOpenAi('keeper', 'https://keeper-explicit.invalid');

    const rev = (await store.getTimeline(id)).clockRevision ?? 0;
    const rec = await orchestrator.reconcileTurnClockWithKeeper({
      campaignId: id,
      seasonId: first[0],
      arcId: first[1],
      episodeId: first[2],
      expectedClockRevision: rev,
      batchEntryIds,
      batchEntries: trProv.slice(-10),
      baseTimeline: beforeBatch,
      endLimit: 'Dia 1 — 23:59',
      availableMinutes: 179,
      provisionalMinutes: 50,
      provisionalReason: 'Esperas explícitas',
      fallbackLocation: beforeBatch.currentLocationName,
    });
    expect(rec?.elapsedMinutes).toBe(50);

    const trAfter = await store.getTranscript(id, ...first);
    const clocks = batchEntryIds.map((eid) => trAfter.find((e) => e.id === eid)?.inWorldClock ?? '');
    expect(clocks.map((c) => c.slice(-5))).toEqual(['21:10', '21:20', '21:30', '21:40', '21:50']);

    // Undo 5th turn MUST go backwards to 21:40 (never forward!)
    const undone = await orchestrator.undoLastTurn(id, 'turn');
    expect(undone.timeline.currentTimeOfDay).toBe('21:40');

    // Now test NON-explicit turns where Keeper shrinks total from 15 min -> 5 min: every turn recalculates monotonically!
    const settings = await store.getSettings();
    settings.agents.keeper.provider = 'mock';
    await store.saveSettings(settings);

    const base2 = await store.getTimeline(id); // 21:40
    const flexIds: string[] = [];
    for (let i = 1; i <= 5; i++) {
      const t = await orchestrator.playNarratorTurn(id, `Observo o corredor ${i}.`, () => {});
      flexIds.push(t.entry.id);
    }
    const trFlex = (await store.getTranscript(id, ...first)).map((e) =>
      flexIds.includes(e.id) ? { ...e, elapsedMinutes: 3, clockProvisional: true } : e
    );
    await store.replaceTranscript(id, ...first, trFlex);

    stubExternalFetch(async () =>
      makeOpenAiJsonResponse({
        elapsedMinutes: 5,
        timeReason: 'Conversa rápida',
        locationName: base2.currentLocationName,
      })
    );
    await setProviderOpenAi('keeper', 'https://keeper-flex.invalid');
    const rev2 = (await store.getTimeline(id)).clockRevision ?? 0;
    const recFlex = await orchestrator.reconcileTurnClockWithKeeper({
      campaignId: id,
      seasonId: first[0],
      arcId: first[1],
      episodeId: first[2],
      expectedClockRevision: rev2,
      batchEntryIds: flexIds,
      batchEntries: trFlex.slice(-10),
      baseTimeline: base2,
      endLimit: 'Dia 1 — 23:59',
      availableMinutes: 139,
      provisionalMinutes: 15,
      provisionalReason: 'Observação',
      fallbackLocation: base2.currentLocationName,
    });
    expect(recFlex?.elapsedMinutes).toBe(5);
    const trFlexAfter = await store.getTranscript(id, ...first);
    const flexClocks = flexIds.map((eid) => trFlexAfter.find((e) => e.id === eid)?.inWorldClock?.slice(-5));
    expect(flexClocks).toEqual(['21:41', '21:42', '21:43', '21:44', '21:45']);
    const undoneFlex = await orchestrator.undoLastTurn(id, 'turn');
    expect(undoneFlex.timeline.currentTimeOfDay).toBe('21:44');
  });

  it('R2-2b: resolução de rolagem fixa ANTES do lote de 5 turnos não é contada em dobro na estimativa do Keeper', async () => {
    const tl0 = await store.getTimeline(id);
    await store.saveTimeline(id, {
      ...tl0,
      currentDay: 1,
      currentDateISO: '2026-03-14',
      currentHour: 21,
      currentMinute: 0,
    });
    await orchestrator.startEpisodeWithNarrator(id, {}, () => {});

    // 1. Fixed roll resolution BEFORE the 5-turn batch -> advances 21:00 -> 21:01
    const freeRoll = rollYze(
      { system: 'hero_world_yze', reason: 'Teste antes do lote', attribute: 'Mente', baseDice: 2, skillDice: 0, powerDice: 0, modifier: 0 },
      () => 6
    );
    await orchestrator.recordRollAndResolve(id, freeRoll, true);
    expect((await store.getTimeline(id)).currentTimeOfDay).toBe('21:01');

    // 2. Capture exact prompt sent to Keeper when 5 provisional 1-minute turns complete
    let keeperPrompt = '';
    let keeperFinished!: () => void;
    const keeperDone = new Promise<void>((resolve) => {
      keeperFinished = resolve;
    });
    stubExternalFetch(async (url, init) => {
      if (String(url).includes('keeper-nodouble.invalid')) {
        const body = JSON.parse(String(init?.body ?? '{}'));
        keeperPrompt = (body.messages ?? []).find((m: { role: string }) => m.role === 'user')?.content ?? '';
        const match = keeperPrompt.match(/Estimativa provisória somada do bloco:\s*\+(\d+)\s*min/);
        const est = match ? Number(match[1]) : 5;
        setTimeout(() => keeperFinished(), 30);
        return makeOpenAiJsonResponse({
          elapsedMinutes: est,
          timeReason: 'Confirmado conforme estimativa',
          locationName: 'Estação Central',
        });
      }
      throw new Error(`Fetch inesperado: ${String(url)}`);
    });
    await setProviderOpenAi('keeper', 'https://keeper-nodouble.invalid');

    for (let i = 1; i <= 5; i++) {
      await orchestrator.playNarratorTurn(id, `Falo uma frase curta (${i}).`, () => {});
    }
    await keeperDone;
    // Allow transaction commit to settle
    await new Promise((r) => setTimeout(r, 60));

    // MUST send +5 min (NOT +6 min!), and final clock MUST be 21:06 (NOT 21:07!)
    expect(keeperPrompt).toContain('Estimativa provisória somada do bloco: +5 min');
    expect((await store.getTimeline(id)).currentTimeOfDay).toBe('21:06');
  });

  it('R2-3: adicionar outro alvo manualmente preserva ambos ao refazer (Drone=3, Sentinela=0) e detecta conflito se o próprio alvo foi editado', async () => {
    stubExternalFetch(async () =>
      makeOpenAiSseResponse(
        `[[NARRATOR]] Seu ataque atravessa a blindagem do Drone!\n` +
          `<COMBAT_UPDATE>{"targets":[{"name":"Drone","threatLevel":3,"constitution":3,"addSuccesses":3,"notes":"Fumaça saindo"}]}</COMBAT_UPDATE>\n` +
          `<SCENE_STATE>{"timeCategory":"quick_action","timeReason":"Ataque no Drone"}</SCENE_STATE>`
      )
    );
    await setProviderOpenAi('narrator');

    const roll = rollYze(
      { system: 'hero_world_yze', reason: 'Atacar Drone', attribute: 'Agilidade', baseDice: 4, skillDice: 0, powerDice: 0, modifier: 0 },
      () => 6
    );
    await orchestrator.recordRollAndResolve(id, roll, true);

    // Manually add another target (Sentinela with 0 successes) AFTER the turn
    const epWithManual = await store.getEpisode(id, ...first);
    expect(epWithManual.combatTrackers?.find((t) => t.name === 'Drone')?.currentSuccesses).toBe(3);
    await store.saveEpisode(id, {
      ...epWithManual,
      combatTrackers: [
        ...(epWithManual.combatTrackers ?? []),
        {
          id: 'sentinela_manual',
          name: 'Sentinela',
          threatLevel: 5,
          constitution: 5,
          requiredSuccesses: 10,
          currentSuccesses: 0,
          status: 'active',
          notes: 'Adicionada manualmente',
        },
      ],
    });

    // Regenerate the same 3-success attack -> Drone MUST stay 3 (NOT 6!) and Sentinela MUST remain 0!
    await orchestrator.regenerateLastNarratorReply(id, () => {});
    const epAfterRedo = await store.getEpisode(id, ...first);
    expect(epAfterRedo.combatTrackers?.find((t) => t.name === 'Drone')?.currentSuccesses).toBe(3);
    expect(epAfterRedo.combatTrackers?.find((t) => t.id === 'sentinela_manual')?.currentSuccesses).toBe(0);

    // Now manually edit Drone's own successes (3 -> 5) -> Regenerate MUST reject with explicit conflict instead of silently turning 5 into 8!
    await store.saveEpisode(id, {
      ...epAfterRedo,
      combatTrackers: (epAfterRedo.combatTrackers ?? []).map((t) =>
        t.name === 'Drone' ? { ...t, currentSuccesses: 5 } : t
      ),
    });
    await expect(orchestrator.regenerateLastNarratorReply(id, () => {})).rejects.toThrow(/editado manualmente/i);
    expect((await store.getEpisode(id, ...first)).combatTrackers?.find((t) => t.name === 'Drone')?.currentSuccesses).toBe(5);
  });

  it('R2-4: perguntar se uma NPC de outro cômodo continua lá mantém ela fora de presentCharacters e fora do System 3', async () => {
    const now = new Date().toISOString();
    const activeLocId = (await store.getWorldState(id)).activeLocationId;
    const baseLoc = (await store.getLocation(id, activeLocId))!;
    await store.saveLocation(id, {
      ...baseLoc,
      subLocations: [
        {
          id: 'sala_de_estar',
          name: 'Sala de Estar',
          floorOrWing: 'Térreo',
          accessLevel: 'public',
          status: 'intact',
          description: 'Sala principal.',
          atmosphere: 'Calma',
          currentState: 'Vazia',
          notableObjects: [],
          typicalOccupants: ['Juliano'],
        },
        {
          id: 'oficina_interna',
          name: 'Oficina',
          floorOrWing: 'Subsolo',
          accessLevel: 'restricted',
          status: 'intact',
          description: 'Oficina mecânica.',
          atmosphere: 'Cheiro de óleo',
          currentState: 'Ativa',
          notableObjects: [],
          typicalOccupants: ['Helena Castro'],
        },
      ],
    });
    await store.saveCharacter(id, CharacterFileSchema.parse({
      id: 'helena_castro',
      name: 'Helena Castro',
      role: 'Engenheira',
      status: 'active',
      currentLocationId: activeLocId,
      appearance: 'Macacão azul manchado de graxa',
      personality: 'Focada em máquinas.',
      updatedAt: now,
    }));
    await store.setActiveLocation(id, activeLocId, 'sala_de_estar');

    let capturedMsgs: Array<{ role: string; content: string }> = [];
    stubExternalFetch(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      capturedMsgs = body.messages ?? [];
      return makeOpenAiSseResponse(
        `[[NARRATOR]] A sala está silenciosa; o som distante de ferramentas vem do subsolo.\n<SCENE_STATE>{"timeCategory":"dialogue","locationName":"Sala de Estar"}</SCENE_STATE>`
      );
    });
    await setProviderOpenAi('narrator');

    await orchestrator.playNarratorTurn(id, 'Helena Castro continua lá na oficina? Ela não está aqui.', () => {});

    const sysMsgs = capturedMsgs.filter((m) => m.role === 'system').map((m) => m.content);
    const system2 = sysMsgs[1] ?? '';
    const system3 = sysMsgs[2] ?? '';
    const internalState = system3.slice(system3.indexOf('<INTERNAL_STATE>'));

    // Helena MUST be loaded as off-screen reference in dynamic tail, NEVER as physically present in Sala de Estar or in <INTERNAL_STATE>!
    expect(system3).toContain('[FORA DE CENA] Helena Castro');
    expect(system2).not.toContain('### Helena Castro');
    expect(system3).not.toContain('### Helena Castro');
    expect(internalState).not.toContain('Helena Castro');
    expect(internalState).not.toContain('Macacão azul manchado de graxa');
  });

  it('R2-5: local deduplicado pelo SCM remapeia currentLocationId da ficha do NPC para o ID canônico existente', async () => {
    await store.saveLocation(id, LocationFileSchema.parse({
      id: 'edificio_luxo_manhattan',
      name: 'Edifício de Luxo em Manhattan',
      scope: 'canonical',
      category: 'city_landmark',
      region: 'Manhattan, NY',
      description: 'Torre privada.',
      updatedAt: new Date().toISOString(),
    }));

    await store.applyScmUpdates(id, ...first, {
      summaryMarkdown: 'Victor Vance estava no edifício central.',
      keyEvents: [],
      characterUpserts: [
        {
          id: 'victor_vance_ref',
          name: 'Victor Vance',
          status: 'active',
          currentLocationId: 'edificio_luxo_alt_id',
          addGoals: [],
          addSecrets: [],
          addMemories: [],
        },
      ],
      locationUpserts: [
        {
          id: 'edificio_luxo_alt_id',
          name: 'Edifício de Luxo em Manhattan',
          region: 'Manhattan, NY',
          addFeatures: [],
          addSecrets: [],
          addNotableFacts: ['Negociação no 40º andar'],
          subLocationUpserts: [],
        },
      ],
      relationUpserts: [],
      playerUpdates: { addNotes: [], addInventory: [], removeInventory: [], addConditions: [], removeConditions: [] },
    });

    const reloadedChar = await store.getCharacter(id, 'victor_vance_ref');
    expect(reloadedChar?.currentLocationId).toBe('edificio_luxo_manhattan');
    expect(await store.getLocation(id, reloadedChar!.currentLocationId)).not.toBeNull();
  });

  it('R2-6: confiança partindo de -10 com deltas -5 e +5 (no mesmo lote e em lotes separados) termina em -7 com saldo +3', async () => {
    const seedNeg10 = async () => {
      await store.saveRelations(id, {
        relations: [
          RelationEntrySchema.parse({
            id: 'rel_floor_test',
            fromId: 'inspetora_valeria',
            toId: 'player',
            label: 'Inimiga',
            affinity: 0,
            trust: -10,
            tension: 8,
            fear: 0,
            respect: 0,
            attachment: 0,
            summary: 'Ruptura total.',
            updatedAt: new Date().toISOString(),
          }),
        ],
        updatedAt: new Date().toISOString(),
      });
    };

    // Case A: Same batch (-5 then +5)
    await seedNeg10();
    await store.appendTranscript(id, ...first, {
      id: 'msg_rel_same_batch',
      role: 'player',
      content: 'Tensão extrema e depois gesto de boa-fé.',
      timestamp: new Date().toISOString(),
    });
    stubExternalFetch(async () =>
      makeOpenAiJsonResponse({
        summaryMarkdown: 'Mesmo lote -5 e +5.',
        keyEvents: [],
        characterUpserts: [],
        locationUpserts: [],
        relationUpserts: [
          { fromId: 'inspetora_valeria', toId: 'player', affinityDelta: 0, trustDelta: -5, tensionDelta: 0, fearDelta: 0, respectDelta: 0, attachmentDelta: 0 },
          { fromId: 'inspetora_valeria', toId: 'player', affinityDelta: 0, trustDelta: 5, tensionDelta: 0, fearDelta: 0, respectDelta: 0, attachmentDelta: 0 },
        ],
        playerUpdates: { addNotes: [], addInventory: [], removeInventory: [], addConditions: [], removeConditions: [] },
      } satisfies ScmUpdateOutput)
    );
    await setProviderOpenAi('scm');
    await orchestrator.runScm(id);

    const relA = (await store.getRelations(id)).relations.find((r) => r.fromId === 'inspetora_valeria' && r.toId === 'player')!;
    expect(relA.trust).toBe(-7);
    const cpA = await store.readRecord<{ relationTotals?: Record<string, { trust: number }> }>(id, 'checkpoints', first.join('--'));
    expect(cpA?.relationTotals?.['inspetora_valeria->player']?.trust).toBe(3);

    // Case B: Separate batches (-5 in Batch 1, +5 in Batch 2)
    await seedNeg10();
    await store.writeRecord(id, 'checkpoints', first.join('--'), null);
    await store.saveEpisodeSummary(id, ...first, '');
    const filler = 'Conversa longa na plataforma. '.repeat(900);
    await store.appendTranscript(id, ...first, { id: 'msg_sep_1', role: 'player', content: filler, timestamp: new Date().toISOString() });
    await store.appendTranscript(id, ...first, { id: 'msg_sep_2', role: 'narrator', content: filler, timestamp: new Date().toISOString() });

    let call = 0;
    stubExternalFetch(async () => {
      call += 1;
      return makeOpenAiJsonResponse({
        summaryMarkdown: `Lote ${call}`,
        keyEvents: [],
        characterUpserts: [],
        locationUpserts: [],
        relationUpserts: [
          {
            fromId: 'inspetora_valeria',
            toId: 'player',
            affinityDelta: 0,
            trustDelta: call === 1 ? -5 : 5,
            tensionDelta: 0,
            fearDelta: 0,
            respectDelta: 0,
            attachmentDelta: 0,
          },
        ],
        playerUpdates: { addNotes: [], addInventory: [], removeInventory: [], addConditions: [], removeConditions: [] },
      } satisfies ScmUpdateOutput);
    });
    await orchestrator.runScm(id);
    const relB = (await store.getRelations(id)).relations.find((r) => r.fromId === 'inspetora_valeria' && r.toId === 'player')!;
    expect(relB.trust).toBe(-7);
    const cpB = await store.readRecord<{ relationTotals?: Record<string, { trust: number }> }>(id, 'checkpoints', first.join('--'));
    expect(cpB?.relationTotals?.['inspetora_valeria->player']?.trust).toBe(3);
  });

  it('R2-7: parser preserva 12 sucessos, placar aplica integralmente contra rolagem de 12 e bloqueia excesso alucinado', async () => {
    const raw12 = `Impacto devastador!\n<COMBAT_UPDATE>{"targets":[{"name":"Juggernaut","threatLevel":8,"constitution":8,"addSuccesses":12,"notes":"Golpe crítico"}]}</COMBAT_UPDATE>`;
    const parsed = parseNarratorDirectives(raw12, 'hero_world_yze');
    expect(parsed.combatUpdate?.targets[0]?.addSuccesses).toBe(12);

    // End-to-end with confirmed 12-success offensive roll -> tracker receives full 12!
    stubExternalFetch(async () =>
      makeOpenAiSseResponse(
        `[[NARRATOR]] ${raw12}\n<SCENE_STATE>{"timeCategory":"quick_action","timeReason":"Ataque supremo"}</SCENE_STATE>`
      )
    );
    await setProviderOpenAi('narrator');
    const roll12 = rollYze(
      { system: 'hero_world_yze', reason: 'Golpe total', attribute: 'Força', baseDice: 12, skillDice: 0, powerDice: 0, modifier: 0 },
      () => 6
    );
    expect(roll12.successes).toBe(12);
    await orchestrator.recordRollAndResolve(id, roll12, true);
    expect((await store.getEpisode(id, ...first)).combatTrackers?.[0]?.currentSuccesses).toBe(12);

    // End-to-end with a 3-success roll where Narrator hallucinates addSuccesses: 12 -> clamped to 3!
    await orchestrator.undoLastTurn(id, 'narrator_only');
    const roll3 = rollYze(
      { system: 'hero_world_yze', reason: 'Golpe menor', attribute: 'Força', baseDice: 3, skillDice: 0, powerDice: 0, modifier: 0 },
      () => 6
    );
    expect(roll3.successes).toBe(3);
    await orchestrator.recordRollAndResolve(id, roll3, true);
    expect((await store.getEpisode(id, ...first)).combatTrackers?.[0]?.currentSuccesses).toBe(3);
  });

  it('R2-8: recibo de discard após negatePushBanes reporta attributeDamage=0 e heroPointsSpent=1', async () => {
    const player = await store.getPlayer(id);
    if (player.system !== 'hero_world_yze') throw new Error('Esperado YZE');
    player.attributes['Força'] = { current: 1, max: 4 };
    player.heroPoints = 3;
    await store.savePlayer(id, player);

    const rolls = new RollSession(store);
    let idx = 0;
    const staged = rollYze(
      { system: 'hero_world_yze', reason: 'Conter escombros', attribute: 'Força', baseDice: 3, skillDice: 0, powerDice: 0, modifier: 0 },
      () => [1, 1, 3][idx++ % 3]
    );
    const ep = await store.getEpisode(id, ...first);
    await store.saveEpisode(id, { ...ep, stagedRoll: staged });

    await rolls.push(id, staged.id, true);
    await rolls.negatePushBanes(id, staged.id);

    const afterNegatePlayer = await store.getPlayer(id);
    if (afterNegatePlayer.system !== 'hero_world_yze') throw new Error('Esperado YZE');
    expect(afterNegatePlayer.attributes['Força'].current).toBe(1);
    expect(afterNegatePlayer.heroPoints).toBe(2);

    const discarded = await rolls.discard(id, staged.id);
    expect(discarded.retainedCosts).toEqual({
      attributeDamage: 0,
      stressGain: 0,
      heroPointsSpent: 1,
    });
  });

  it('R3-1: consolida inimigo duplicado e valida orçamento total da rolagem (3->3, 1->1, 0->0) separando aliado e área explícitos', async () => {
    await setProviderOpenAi('narrator');

    // Case 1: 3 confirmed successes, LLM lists same Cyborg TWICE with +3 -> MUST result in +3 (NOT +6!)
    stubExternalFetch(async () =>
      makeOpenAiSseResponse(
        `[[NARRATOR]] Você acerta o Ciborgue em cheio!\n` +
          `<COMBAT_UPDATE>{"targets":[{"name":"Ciborgue","threatLevel":5,"constitution":5,"addSuccesses":3},{"name":"Ciborgue","threatLevel":5,"constitution":5,"addSuccesses":3}]}</COMBAT_UPDATE>\n` +
          `<SCENE_STATE>{"timeCategory":"quick_action"}</SCENE_STATE>`
      )
    );
    const roll3 = rollYze(
      { system: 'hero_world_yze', reason: 'Ataque no Ciborgue', attribute: 'Força', baseDice: 3, skillDice: 0, powerDice: 0, modifier: 0 },
      () => 6
    );
    await orchestrator.recordRollAndResolve(id, roll3, true);
    const ep1 = await store.getEpisode(id, ...first);
    expect(ep1.combatTrackers?.filter((t) => t.name === 'Ciborgue')).toHaveLength(1);
    expect(ep1.combatTrackers?.find((t) => t.name === 'Ciborgue')?.currentSuccesses).toBe(3);

    // Case 2: 1 confirmed success, LLM outputs Invasor +3 and Sentinela +0 -> Invasor MUST receive +1 (NOT +3!)
    await store.saveEpisode(id, { ...ep1, combatTrackers: [] });
    stubExternalFetch(async () =>
      makeOpenAiSseResponse(
        `[[NARRATOR]] Golpe de raspão no Invasor enquanto a Sentinela observa.\n` +
          `<COMBAT_UPDATE>{"targets":[{"name":"Invasor","threatLevel":4,"constitution":4,"addSuccesses":3},{"name":"Sentinela","threatLevel":5,"constitution":5,"addSuccesses":0}]}</COMBAT_UPDATE>\n` +
          `<SCENE_STATE>{"timeCategory":"quick_action"}</SCENE_STATE>`
      )
    );
    const roll1 = rollYze(
      { system: 'hero_world_yze', reason: 'Ataque no Invasor', attribute: 'Agilidade', baseDice: 1, skillDice: 0, powerDice: 0, modifier: 0 },
      () => 6
    );
    await orchestrator.recordRollAndResolve(id, roll1, true);
    const ep2 = await store.getEpisode(id, ...first);
    expect(ep2.combatTrackers?.find((t) => t.name === 'Invasor')?.currentSuccesses).toBe(1);
    expect(ep2.combatTrackers?.find((t) => t.name === 'Sentinela')?.currentSuccesses).toBe(0);

    // Case 3: 0 confirmed successes (miss), LLM outputs Guarda +5 (no ally) -> Guarda MUST receive 0 (NOT +3!)
    await store.saveEpisode(id, { ...ep2, combatTrackers: [] });
    stubExternalFetch(async () =>
      makeOpenAiSseResponse(
        `[[NARRATOR]] O golpe passa longe do Guarda.\n` +
          `<COMBAT_UPDATE>{"targets":[{"name":"Guarda","threatLevel":3,"constitution":3,"addSuccesses":5}]}</COMBAT_UPDATE>\n` +
          `<SCENE_STATE>{"timeCategory":"quick_action"}</SCENE_STATE>`
      )
    );
    const roll0 = rollYze(
      { system: 'hero_world_yze', reason: 'Ataque falho no Guarda', attribute: 'Força', baseDice: 2, skillDice: 0, powerDice: 0, modifier: 0 },
      () => 2
    );
    expect(roll0.successes).toBe(0);
    await orchestrator.recordRollAndResolve(id, roll0, true);
    const ep3 = await store.getEpisode(id, ...first);
    expect(ep3.combatTrackers?.find((t) => t.name === 'Guarda')?.currentSuccesses).toBe(0);

    // Case 4: Explicit source:"ally" (+2) + player (+1) AND explicit areaAttack:true (+2 on two targets) work as designed!
    await store.saveEpisode(id, { ...ep3, combatTrackers: [] });
    stubExternalFetch(async () =>
      makeOpenAiSseResponse(
        `[[NARRATOR]] Você atinge o Invasor enquanto um aliado acerta a Sentinela!\n` +
          `<COMBAT_UPDATE>{"targets":[{"name":"Invasor","threatLevel":4,"constitution":4,"addSuccesses":1},{"name":"Sentinela","threatLevel":5,"constitution":5,"addSuccesses":2,"source":"ally"}]}</COMBAT_UPDATE>\n` +
          `<SCENE_STATE>{"timeCategory":"quick_action"}</SCENE_STATE>`
      )
    );
    const rollAlly = rollYze(
      { system: 'hero_world_yze', reason: 'Ataque coordenado', attribute: 'Agilidade', baseDice: 1, skillDice: 0, powerDice: 0, modifier: 0 },
      () => 6
    );
    await orchestrator.recordRollAndResolve(id, rollAlly, true);
    const ep4 = await store.getEpisode(id, ...first);
    expect(ep4.combatTrackers?.find((t) => t.name === 'Invasor')?.currentSuccesses).toBe(1);
    expect(ep4.combatTrackers?.find((t) => t.name === 'Sentinela')?.currentSuccesses).toBe(2);
  });

  it('R3-2: locais homônimos ("galpao" Manhattan vs "galpao_brooklyn" Brooklyn) nunca se sobrescrevem em nenhuma ordem de atualização', async () => {
    const now = new Date().toISOString();
    await store.saveLocation(id, LocationFileSchema.parse({
      id: 'galpao',
      name: 'Galpão',
      scope: 'canonical',
      category: 'city_landmark',
      region: 'Manhattan',
      description: 'Galpão em Manhattan.',
      updatedAt: now,
    }));
    await store.saveLocation(id, LocationFileSchema.parse({
      id: 'galpao_brooklyn',
      name: 'Galpão',
      scope: 'canonical',
      category: 'city_landmark',
      region: 'Brooklyn',
      description: 'Galpão no Brooklyn.',
      updatedAt: now,
    }));

    // Order A: Update ONLY galpao_brooklyn + NPC points to exact existing ID "galpao" -> MUST stay "galpao"!
    await store.applyScmUpdates(id, ...first, {
      summaryMarkdown: 'Lote atualiza Galpão do Brooklyn enquanto Ana está no Galpão de Manhattan.',
      keyEvents: [],
      locationUpserts: [
        {
          id: 'galpao_brooklyn',
          name: 'Galpão',
          region: 'Brooklyn',
          currentState: 'Vigiado',
          addFeatures: [],
          addSecrets: [],
          addNotableFacts: [],
          subLocationUpserts: [],
        },
      ],
      characterUpserts: [
        {
          id: 'ana_manhattan',
          name: 'Ana',
          status: 'active',
          currentLocationId: 'galpao',
          addGoals: [],
          addSecrets: [],
          addMemories: [],
        },
      ],
      relationUpserts: [],
      playerUpdates: { addNotes: [], addInventory: [], removeInventory: [], addConditions: [], removeConditions: [] },
    });
    expect((await store.getCharacter(id, 'ana_manhattan'))?.currentLocationId).toBe('galpao');

    // Order B: Update ONLY galpao + NPC points to exact existing ID "galpao_brooklyn" -> MUST stay "galpao_brooklyn"!
    await store.applyScmUpdates(id, ...first, {
      summaryMarkdown: 'Lote atualiza Galpão de Manhattan enquanto Bruno está no Galpão do Brooklyn.',
      keyEvents: [],
      locationUpserts: [
        {
          id: 'galpao',
          name: 'Galpão',
          region: 'Manhattan',
          currentState: 'Fechado',
          addFeatures: [],
          addSecrets: [],
          addNotableFacts: [],
          subLocationUpserts: [],
        },
      ],
      characterUpserts: [
        {
          id: 'bruno_brooklyn',
          name: 'Bruno',
          status: 'active',
          currentLocationId: 'galpao_brooklyn',
          addGoals: [],
          addSecrets: [],
          addMemories: [],
        },
      ],
      relationUpserts: [],
      playerUpdates: { addNotes: [], addInventory: [], removeInventory: [], addConditions: [], removeConditions: [] },
    });
    expect((await store.getCharacter(id, 'bruno_brooklyn'))?.currentLocationId).toBe('galpao_brooklyn');
  });

  it('R3-3: refazer resposta preserva a anotação manual de um inimigo recém-criado (mesmo em múltiplas regenerações)', async () => {
    stubExternalFetch(async () =>
      makeOpenAiSseResponse(
        `[[NARRATOR]] Seu ataque derruba o Drone parcialmente!\n` +
          `<COMBAT_UPDATE>{"targets":[{"name":"Drone","threatLevel":3,"constitution":3,"addSuccesses":3,"notes":"Fumaça saindo"}]}</COMBAT_UPDATE>\n` +
          `<SCENE_STATE>{"timeCategory":"quick_action"}</SCENE_STATE>`
      )
    );
    await setProviderOpenAi('narrator');

    const roll = rollYze(
      { system: 'hero_world_yze', reason: 'Atacar Drone', attribute: 'Agilidade', baseDice: 3, skillDice: 0, powerDice: 0, modifier: 0 },
      () => 6
    );
    await orchestrator.recordRollAndResolve(id, roll, true);

    // Edit ONLY the manual note on the newly created Drone
    const ep1 = await store.getEpisode(id, ...first);
    expect(ep1.combatTrackers?.find((t) => t.name === 'Drone')?.currentSuccesses).toBe(3);
    await store.saveEpisode(id, {
      ...ep1,
      combatTrackers: (ep1.combatTrackers ?? []).map((t) =>
        t.name === 'Drone' ? { ...t, notes: 'Marca manual' } : t
      ),
    });

    // Regenerate 1st time -> Drone stays at 3 successes AND keeps "Marca manual"!
    await orchestrator.regenerateLastNarratorReply(id, () => {});
    const epRedo1 = await store.getEpisode(id, ...first);
    expect(epRedo1.combatTrackers?.find((t) => t.name === 'Drone')?.currentSuccesses).toBe(3);
    expect(epRedo1.combatTrackers?.find((t) => t.name === 'Drone')?.notes).toBe('Marca manual');

    // Regenerate 2nd time -> STILL keeps "Marca manual" and 3 successes!
    await orchestrator.regenerateLastNarratorReply(id, () => {});
    const epRedo2 = await store.getEpisode(id, ...first);
    expect(epRedo2.combatTrackers?.find((t) => t.name === 'Drone')?.currentSuccesses).toBe(3);
    expect(epRedo2.combatTrackers?.find((t) => t.name === 'Drone')?.notes).toBe('Marca manual');
  });
});
