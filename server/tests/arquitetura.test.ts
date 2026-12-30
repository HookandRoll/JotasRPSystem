/**
 * Testes complementares da revisão de arquitetura, para server/tests/.
 * Comando na raiz do projeto
 *   npm run test -w server -- tests/arquitetura.test.ts
 *
 * Cada caso usa um diretório temporário próprio e provedores simulados.
 * Os testes descrevem o comportamento desejado e devem apontar as falhas
 * até que as respectivas correções sejam feitas. Não usam a pasta data/.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CharacterFileSchema, RelationEntrySchema, WorldRegenerationOutputSchema } from '@rps/shared';
import { FileMemoryStore } from '../src/storage/fileStore.js';
import { AgentOrchestrator } from '../src/agents/orchestrator.js';
import { rollYze } from '../src/rules/diceEngine.js';
import { advanceTimelineClock } from '../src/rules/timeEngine.js';

const marker = 'SEGREDO_TITULO_7351';
const setup = {
  premise: 'Restaurar a luz na estação.',
  plotSeeds: [{ title: marker, priority: 'must_happen' as const }],
};

let root: string;
let store: FileMemoryStore;
let agents: AgentOrchestrator;
let id: string;
let first: [string, string, string, string];

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'rps-arquitetura-'));
  store = new FileMemoryStore(root);
  await store.init();
  // Evita qualquer acesso à rede, mesmo se os padrões de configuração mudarem.
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Rede desativada nos testes')));
  const settings = await store.getSettings();
  for (const a of Object.values(settings.agents)) {
    a.provider = 'mock';
    a.apiKey = '';
  }
  await store.saveSettings(settings);
  agents = new AgentOrchestrator(store);
  const initial = await store.createCampaign({
    name: 'Teste isolado', system: 'hero_world_yze', playerName: 'Nina', startDateISO: '2026-03-14',
  });
  id = initial.meta.id;
  const p = await agents.planNewSeason(id, setup);
  first = [id, p.seasonId, p.arcId, p.episodeId];
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (root && path.dirname(root) === os.tmpdir() && path.basename(root).startsWith('rps-arquitetura-')) {
    await fs.rm(root, { recursive: true, force: true });
  }
});

async function simulateProvider(
  role: 'gmd' | 'narrator',
  reply: (url: unknown, init?: RequestInit) => Promise<Response>,
) {
  vi.stubGlobal('fetch', vi.fn(reply));
  const settings = await store.getSettings();
  settings.agents[role].provider = 'openai_compatible';
  settings.agents[role].baseUrl = 'https://exemplo.invalid';
  await store.saveSettings(settings);
}

describe('Memória do episódio', () => {
  it('A1 · um checkpoint seguido de encerramento sem novas ações aplica os efeitos uma vez', async () => {
    await agents.playNarratorTurn(id, 'Eu cumprimento a inspetora.', () => {});
    await agents.runScm(id);
    const afterCheckpoint = await store.getCampaignSnapshot(id);
    const { snapshot } = await agents.endEpisodeAndRunPipeline(id);
    expect(afterCheckpoint.relations.relations[0].trust).toBe(1);
    expect({
      trust: snapshot.relations.relations[0].trust,
      notes: snapshot.player.notes.split('\n').length,
    }).toEqual({ trust: 1, notes: 1 });
  });

  it('A2 · retomar após falha do GMD gera um único desfecho', async () => {
    await agents.playNarratorTurn(id, 'Eu cumprimento a inspetora.', () => {});
    const clean = await store.getSettings();
    await simulateProvider('gmd', async () => new Response('Indisponível', { status: 503 }));
    await expect(agents.endEpisodeAndRunPipeline(id)).rejects.toThrow(/503/);
    const partial = await store.getCampaignSnapshot(id);
    console.info('A2 · após a falha', {
      active: partial.meta.activeEpisodeId, status: (await store.getEpisode(...first)).status,
      events: partial.timeline.events.length, day: partial.timeline.currentDay,
    });
    await store.saveSettings(clean);
    // Um novo processo não pode depender de variáveis em memória para deduplicar.
    const restarted = new AgentOrchestrator(new FileMemoryStore(root));
    const { snapshot } = await restarted.endEpisodeAndRunPipeline(id);
    expect({
      events: snapshot.timeline.events.filter(e => e.episodeId === first[3]).length,
      day: snapshot.timeline.currentDay,
      clock: snapshot.worldState.clocks[0].current,
      trust: snapshot.relations.relations[0].trust,
    }).toEqual({ events: 1, day: 2, clock: 1, trust: 1 });
  });

  it('A3 · confirmar novamente uma rolagem não cria outra entrada', async () => {
    const { rollRequest } = await agents.playNarratorTurn(id, 'Eu investigo a porta.', () => {});
    expect(rollRequest).toBeTruthy();
    const result = rollYze({
      system: 'hero_world_yze', reason: rollRequest!.reason, requestId: rollRequest!.id,
      attribute: 'Mente', baseDice: 3, skillDice: 0, powerDice: 0, modifier: 0,
    }, () => 4);
    await agents.recordRollAndResolve(id, result, false);
    // Aceita tanto a resposta anterior quanto a recusa explícita da repetição.
    await agents.recordRollAndResolve(id, result, false).catch(() => undefined);
    const log = await store.getTranscript(...first);
    expect(log.filter(e => e.role === 'roll_result' && e.rollResult?.id === result.id).length).toBe(1);
  });

  it('A4 · alternar YZE → LiteDnD → YZE conserva os campos próprios da ficha', async () => {
    const player = await store.getPlayer(id);
    if (player.system !== 'hero_world_yze') throw new Error('O cenário requer YZE');
    player.stress = 5;
    player.heroPoints = 8;
    player.powers = [{ id: 'eco', name: 'Eco', dice: 4, description: 'Localiza objetos.' }];
    await store.savePlayer(id, player);
    await store.switchCampaignRuleSystem(id, 'lite_dnd');
    const { player: restored } = await store.switchCampaignRuleSystem(id, 'hero_world_yze');
    expect(restored).toMatchObject({ stress: 5, heroPoints: 8, powers: player.powers });
  });

  it('A5 · uma migração inválida preserva a consistência entre campanha e ficha', async () => {
    await store.switchCampaignRuleSystem(id, 'lite_dnd');
    const def = await store.cloneRuleSystem('hero_world_yze', 'YZE com Sorte');
    def.attributes.push({ key: 'Sorte', label: 'Sorte', defaultValue: 20, maxValue: 20, description: '' });
    // É seguro impedir tanto a criação da definição quanto a migração incompatível.
    try {
      await store.saveRuleSystem(def);
      await store.switchCampaignRuleSystem(id, def.id);
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
    }
    const { player, meta } = await store.getCampaignSnapshot(id);
    expect([meta.system, meta.ruleSystemId]).toEqual([player.system, player.ruleSystemId]);
  });

  it('A6 · uma resposta atrasada não altera a transcrição depois do encerramento', async () => {
    let release!: () => void;
    let started!: () => void;
    const waiting = new Promise<void>(resolve => { started = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    await simulateProvider('narrator', async () => {
      started();
      await gate;
      const frame = { choices: [{ delta: { content: 'O último trem partiu.' }, finish_reason: 'stop' }] };
      return new Response('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n', {
        headers: { 'Content-Type': 'text/event-stream' },
      });
    });
    const turn = agents.playNarratorTurn(id, 'Observo o trem.', () => {});
    await waiting;
    // Uma fila pode adiar o encerramento até a resposta. A temporização só libera
    // o provedor nesse caso, sem exigir uma ordem específica do processador.
    const fallback = setTimeout(release, 2500);
    let atClose: string[] | undefined;
    try {
      await agents.endEpisodeAndRunPipeline(id);
      atClose = (await store.getTranscript(...first)).map(e => e.id);
    } catch (error) {
      // Também é válido recusar o encerramento enquanto há um turno pendente.
      expect((await store.getEpisode(...first)).status, String(error)).toBe('active');
    } finally {
      clearTimeout(fallback);
      release();
    }
    await turn.catch(() => undefined);
    if (atClose) {
      const log = await store.getTranscript(...first);
      expect(log.map(e => e.id)).toEqual(atClose);
    }
  }, 12000);
});

describe('Tempo e temporadas', () => {
  it('B1 · o primeiro avanço depois do Keeper usa o instante que o Keeper gravou', async () => {
    const { snapshot } = await agents.endEpisodeAndRunPipeline(id);
    const t = snapshot.timeline;
    expect(t.currentTimeOfDay).toBe('08:30');
    expect(t.currentDay).toBe(2);
    const next = advanceTimelineClock(t, 1, 'Diálogo');
    expect({
      date: t.currentDateISO, hour: t.currentHour, minute: t.currentMinute,
      next: next.currentTimeOfDay,
    }).toEqual({ date: '2026-03-15', hour: 8, minute: 30, next: '08:31' });
  });

  it('B2 · a simulação de 90 dias e o boletim avançam o mesmo intervalo', async () => {
    const before = await store.getTimeline(id);
    const data = WorldRegenerationOutputSchema.parse({
      headline: 'Mudança de estação', timePassedLabel: '90 dias', timePassedDays: 90,
      events: [{ actorName: 'Estação', title: 'Reabertura', description: 'As linhas voltaram.' }],
      updatedContinuityBrief: 'Serviço normalizado.',
    });
    const { report, timeline } = await store.applyWorldRegeneration(id, 'between_seasons', '', data);
    expect(timeline.currentDay - before.currentDay).toBe(report.timePassedDays);
  });

  it('B3 · uma ação longa respeita o limite de tempo do episódio em andamento', async () => {
    const ep = await store.getEpisode(...first);
    expect(ep.timeframe.endLimit).toBe('Dia 1 — 23:59');
    const result = await agents.playNarratorTurn(id, 'Vou dormir por 8 horas.', () => {});
    const t = await store.getTimeline(id);
    console.info('B3 · após a ação', { clock: t.currentInWorldDate, elapsed: result.entry.elapsedMinutes });
    expect(t.currentDay).toBe(1);
  });

  it('B4 · planejar uma temporada inativa não sobrescreve o local atual', async () => {
    const world = await store.getWorldState(id);
    const loc = await store.getLocation(id, world.activeLocationId);
    if (!loc) throw new Error('Falta o local inicial');
    await store.saveLocation(id, { ...loc, currentState: 'Reaberta pelo jogador' });
    const plan = await agents.planNewSeason(id, { ...setup, activate: false });
    const s2 = plan.snapshot.seasons[1];
    const state = await store.getLocation(id, world.activeLocationId);
    expect({
      current: state?.currentState,
      season: s2.season.status,
      arc: s2.arcs[0].arc.status,
      episode: s2.arcs[0].episodes[0].status,
    }).toEqual({ current: 'Reaberta pelo jogador', season: 'planned', arc: 'planned', episode: 'planned' });
  });
});

// A requisição é capturada em memória, sem abrir servidor ou usar provedores reais.
async function narratorBody() {
  let body = '';
  const responder = async (_url: unknown, init?: RequestInit) => {
    body = String(init?.body);
    const frame = { choices: [{ delta: { content: 'O trem passou.' }, finish_reason: 'stop' }] };
    return new Response('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n', {
      headers: { 'Content-Type': 'text/event-stream' },
    });
  };
  await simulateProvider('narrator', responder);
  await agents.playNarratorTurn(id, 'Eu aguardo.', () => {});
  expect(body).toContain('Eu aguardo.');
  return body;
}

describe('Contexto entregue ao narrador', () => {
  it('injeta a variação só no INTERNAL_STATE e não a grava no histórico', async () => {
    const marker = 'Variação narrativa só neste turno';
    expect(await narratorBody()).not.toContain(marker);
    expect(await narratorBody()).not.toContain(marker);
    const { messages } = JSON.parse(await narratorBody()) as { messages: Array<{ role: string; content: string }> };
    const guidance = messages.filter(m => m.content.includes(marker));
    expect(guidance).toHaveLength(1);
    expect(guidance[0]).toBe(messages.at(-2));
    expect(guidance[0].role).toBe('system');
    expect(guidance[0].content).toMatch(/<INTERNAL_STATE>[\s\S]*“o trem passou”[\s\S]*<\/INTERNAL_STATE>/);
    expect(JSON.stringify(await store.getTranscript(...first))).not.toContain(marker);
    await agents.undoLastTurn(id);
    await agents.undoLastTurn(id);
    expect(await narratorBody()).not.toContain(marker);
  });

  it('C1 · controle positivo do filtro direto de notas privadas', async () => {
    const ep = await store.getEpisode(...first);
    await store.saveEpisode(id, { ...ep, directorSecretNotes: 'NOTA_EXCLUSIVA_9214' });
    const body = await narratorBody();
    expect(body).toContain(ep.centralTheme);
    expect(body).not.toContain('NOTA_EXCLUSIVA_9214');
  });

  it('C2 · o plano futuro também deve ficar fora de títulos e fichas compartilhados', async () => {
    const body = await narratorBody();
    const messages = JSON.parse(body).messages as Array<{ content: string }>;
    const hits = messages.flatMap(m => m.content.split('\n')).filter(s => s.includes(marker));
    console.info('C2 · linhas com o marcador', hits);
    expect(hits.length).toBe(0);
  });

  it('C3 · ao reativar o episódio 1, um resumo do episódio 2 não vira passado', async () => {
    const next = await agents.endEpisodeAndRunPipeline(id);
    await agents.endEpisodeAndRunPipeline(id);
    await store.saveEpisodeSummary(id, first[1], next.nextArcId, next.nextEpisodeId, 'FUTURO_5813');
    const meta = await store.getCampaignMeta(id);
    // Mesma alteração dos ponteiros feita pela rota active-episode.
    await store.saveCampaignMeta({
      ...meta, activeSeasonId: first[1], activeArcId: first[2], activeEpisodeId: first[3],
    });
    const body = await narratorBody();
    expect(body.includes('FUTURO_5813')).toBe(false);
  });

  it('C4 · um stream que termina no meio da resposta não vira fala definitiva', async () => {
    const partial = 'A porta se abre e do outro lado está';
    const frame = { choices: [{ delta: { content: partial }, finish_reason: null }] };
    await simulateProvider('narrator', async () => new Response('data: ' + JSON.stringify(frame) + '\n\n', {
      headers: { 'Content-Type': 'text/event-stream' },
    }));
    const before = await store.getTimeline(id);
    await agents.playNarratorTurn(id, 'Observo a porta.', () => {}).catch(() => undefined);
    const after = await store.getTimeline(id);
    const log = await store.getTranscript(...first);
    expect({
      committed: log.some(e => e.role === 'narrator' && e.content === partial),
      changedClock: before.currentInWorldDate !== after.currentInWorldDate,
    }).toEqual({ committed: false, changedClock: false });
  });
});

describe('Leituras e índice de relações', () => {
  it('D1 · o índice publicado acompanha as gravações incrementais do SCM', async () => {
    await agents.playNarratorTurn(id, 'Cumprimento a inspetora.', () => {});
    await agents.runScm(id);
    const indexPath = path.join(store.campaignDir(id), 'world', 'relations', 'index.json');
    const index = JSON.parse(await fs.readFile(indexPath, 'utf8'));
    const actual = await store.getRelations(id);
    expect(actual.relations.length).toBe(1);
    expect(index.totalRelations).toBe(actual.relations.length);
  });

  it('D2 · a leitura de um turno não varre todos os NPCs e relações fora de cena', async () => {
    const scene = await store.getCampaignSnapshot(id);
    const updatedAt = new Date().toISOString();
    const ids = scene.characters.map(c => c.id);
    const samples = [];
    for (const count of [5, 50, 500]) {
      for (let i = ids.length; i < count; i++) {
        const key = 'visitante_' + i;
        ids.push(key);
        await store.saveCharacter(id, CharacterFileSchema.parse({
          id: key, name: 'Visitante ' + i, currentLocationId: 'outro_bairro', updatedAt,
        }));
      }
      // Anel de relações dirigidas. Todos os NPCs têm exatamente dois vizinhos.
      const relations = ids.map((fromId, i) => RelationEntrySchema.parse({
        id: 'elo_' + i, fromId, toId: ids[(i + 1) % ids.length], trust: 1, updatedAt,
      }));
      await store.saveRelations(id, { relations, updatedAt });
      const pack = await agents.getActiveContextPack(id);
      expect(pack.stats.charactersIncluded).toBe(2);
      const reads = vi.spyOn(fs, 'readFile');
      await agents.playNarratorTurn(id, 'Eu aguardo.', () => {});
      const paths = reads.mock.calls.map(([p]) => String(p).replaceAll('\\', '/'));
      reads.mockRestore();
      samples.push({
        totalNPCs: ids.length, present: pack.stats.charactersIncluded,
        cards: paths.filter(p => p.includes('/world/characters/')).length,
        shards: paths.filter(p => p.includes('/relations/by_entity/')).length,
        reads: paths.length,
      });
    }
    console.info('D2 · leituras de um turno sem a atualização da interface', samples);
    const largest = samples[samples.length - 1];
    expect(largest.cards).toBeLessThan(largest.totalNPCs);
    expect(largest.shards).toBeLessThan(largest.totalNPCs);
  }, 45000);
});
