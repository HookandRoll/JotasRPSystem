import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import { once } from 'node:events';
import type { Server } from 'node:http';
import { FileMemoryStore } from '../src/storage/fileStore.js';
import { createApp } from '../src/app.js';
import { AgentOrchestrator } from '../src/agents/orchestrator.js';
import { activateEpisode } from '../src/agents/seasonLifecycle.js';
import { RollSession } from '../src/rules/rollSession.js';
import { rollYze } from '../src/rules/diceEngine.js';
import { atomicWriteFile, appendLine, transaction } from '../src/storage/campaignTransaction.js';

let root: string;
let store: FileMemoryStore;
let agents: AgentOrchestrator;
let id: string;
let server: Server | undefined;
let url: string;
let headers: Record<string, string>;
const first = ['season_01', 'arc_01', 'ep_01'] as const;
const plan = { premise: 'Um trem desaparecido', plotSeeds: [] };

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'rps-integridade-'));
  store = new FileMemoryStore(root);
  await store.init();
  agents = new AgentOrchestrator(store);
  id = (await store.createCampaign({ name: 'Cenário', playerName: 'Lu' })).meta.id;
  await agents.planNewSeason(id, plan);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  if (server) {
    server.closeAllConnections();
    await new Promise<void>(resolve => server!.close(() => resolve()));
    server = undefined;
  }
  if (path.dirname(root) === os.tmpdir() && path.basename(root).startsWith('rps-integridade-')) {
    await fs.rm(root, { recursive: true, force: true });
  }
});

async function api() {
  server = createApp(store).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Servidor de teste não iniciou.');
  url = 'http://127.0.0.1:' + addr.port + '/api';
  const { token } = await (await fetch(url + '/session')).json();
  headers = { 'x-rps-session': token, 'content-type': 'application/json' };
}

it('bloqueia sessão ausente e origem externa', async () => {
  await api();
  expect((await fetch(url + '/settings')).status).toBe(401);
  expect((await fetch(url + '/session', { headers: { origin: 'https://exemplo.invalid' } })).status).toBe(403);
  const settings = await (await fetch(url + '/settings', { headers })).json();
  expect(settings.agents.gmd).not.toHaveProperty('apiKey');
});

it.runIf(process.platform === 'win32')('protege a chave do usuário e preserva o segredo ao editar o modelo', async () => {
  await api();
  const value = 'chave-ficticia-' + Date.now();
  const data = await (await fetch(url + '/settings', { headers })).json();
  data.agents.gmd.apiKey = value;
  const put = async (body: unknown) => {
    const response = await fetch(url + '/settings', { headers, method: 'PUT', body: JSON.stringify(body) });
    const result = await response.json();
    expect(response.status, result.error).toBe(200);
    expect(JSON.stringify(result)).not.toContain(value);
    return result;
  };
  const saved = await put(data);
  expect(saved.agents.gmd.hasApiKey).toBe(true);
  expect(await fs.readFile(path.join(root, 'settings.json'), 'utf8')).not.toContain(value);
  saved.agents.gmd.temperature = 1;
  await put(saved);
  expect((await new FileMemoryStore(root).getSettings()).agents.gmd.apiKey).toBe(value);
  saved.agents.gmd.removeApiKey = true;
  expect((await put(saved)).agents.gmd.hasApiKey).toBe(false);
}, 30000);

it('recupera uma publicação interrompida sem repetir bytes da transcrição', async () => {
  const dir = store.campaignDir(id);
  const log = path.join(dir, 'log.jsonl');
  await fs.writeFile(log, 'um\n');
  const rename = fs.rename.bind(fs);
  vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (String(to).endsWith('alvo.json')) throw new Error('Interrupção simulada');
    return rename(from, to);
  });
  await expect(transaction(dir, async () => {
    await appendLine(log, 'dois\n');
    await atomicWriteFile(path.join(dir, 'alvo.json'), '{}');
  })).rejects.toThrow('Interrupção simulada');
  vi.restoreAllMocks();
  await new FileMemoryStore(root).init();
  expect(await fs.readFile(log, 'utf8')).toBe('um\ndois\n');
  expect(await fs.readFile(path.join(dir, 'alvo.json'), 'utf8')).toBe('{}');
  expect(await fs.readdir(dir)).not.toContain('.rps-pending.json');
});

it('não modifica a campanha quando uma operação falha antes de publicar', async () => {
  const origin = await store.getPlayer(id);
  await expect(store.transact(id, async () => {
    await store.savePlayer(id, { ...origin, name: 'Mudança temporária' });
    throw new Error('Problema de simulação');
  })).rejects.toThrow();
  expect(await store.getPlayer(id)).toEqual(origin);
});

it('ativa o rascunho uma vez sem sobrescrever o local do jogador', async () => {
  const loc = await store.getLocation(id, (await store.getWorldState(id)).activeLocationId);
  await store.saveLocation(id, { ...loc!, currentState: 'Restaurada' });
  const p = await agents.planNewSeason(id, { ...plan, activate: false });
  const snap = await activateEpisode(store, id, p.seasonId, p.arcId, p.episodeId);
  expect(snap.locations[0].currentState).toBe('Restaurada');
  expect(snap.seasons.flatMap(s => s.arcs.flatMap(a => a.episodes)).filter(e => e.status === 'active')).toHaveLength(1);
  expect(snap.meta.activeSeasonId).toBe(p.seasonId);
  await agents.endEpisodeAndRunPipeline(id);
  await expect(activateEpisode(store, id, p.seasonId, p.arcId, p.episodeId)).rejects.toThrow(/concluído/);
});

it('Push repetido só cobra trauma uma vez e pode ser recuperado ao recarregar', async () => {
  const game = new RollSession(store);
  let n = 0;
  const roll = rollYze({ system: 'hero_world_yze', reason: 'Inspeção', attribute: 'Mente',
    baseDice: 2, skillDice: 0, powerDice: 0, modifier: 0 }, () => ++n === 1 ? 1 : 4);
  await store.saveEpisode(id, { ...await store.getEpisode(id, ...first), stagedRoll: roll });
  const result = await game.push(id, roll.id, true);
  const player = await store.getPlayer(id);
  if (player.system !== 'hero_world_yze') throw new Error('Ficha incompatível.');
  expect(player.attributes.Mente.current).toBe(3 - result.baseBanes);
  expect(await new RollSession(new FileMemoryStore(root)).push(id, roll.id, true)).toEqual(result);
  expect(await store.getPlayer(id)).toEqual(player);
});

it('uma rolagem livre preserva o pedido do narrador', async () => {
  const { rollRequest } = await agents.playNarratorTurn(id, 'Investigo o local.', () => {});
  const game = new RollSession(store);
  const roll = await game.roll(id, { system: 'hero_world_yze', reason: 'Livre', baseDice: 2 });
  await agents.recordRollAndResolve(id, roll, false);
  expect((await store.getEpisode(id, ...first)).pendingRollRequest?.id).toBe(rollRequest!.id);
});

it('bloqueia a exclusão do sistema da campanha', async () => {
  const def = await store.cloneRuleSystem('hero_world_yze', 'Edição');
  await store.switchCampaignRuleSystem(id, def.id);
  await expect(store.deleteRuleSystem(def.id)).rejects.toThrow(/em uso/);
});

it('a API repete o resultado após perda de conexão e rejeita uma aba desatualizada', async () => {
  await api();
  const base = url + '/campaigns/' + id;
  const stamp = async () => ({
    seasonId: first[0], arcId: first[1], episodeId: first[2],
    lastEntryId: (await store.getTranscript(id, ...first)).at(-1)!.id,
  });
  const post = async (route: string, body: unknown) => {
    const res = await fetch(base + route, { method: 'POST', headers, body: JSON.stringify(body) });
    const value = await res.text();
    expect(res.ok, value).toBe(true);
    return value;
  };
  const command = { message: 'Examino o trem.', expected: await stamp() };
  const original = await post('/play/stream', command);
  expect(original).toContain('event: done');
  const replay = await post('/play/stream', command);
  expect(original.split('event: done')[1]).toEqual(replay.split('event: done')[1]);
  expect(await post('/play/stream', { ...command, message: 'Ação diferente' })).toContain('event: error');
  const transcript = await store.getTranscript(id, ...first);
  expect(transcript.filter(e => e.role === 'player')).toHaveLength(1);
  const rollId = JSON.parse(await post('/dice/roll', {
    system: 'hero_world_yze', reason: 'Teste', baseDice: 3, requestId: transcript.at(-1)!.rollRequest!.id,
  })).id;
  const commit = { rollId, resolveWithNarrator: true, expected: await stamp() };
  expect(await post('/dice/commit/stream', commit)).toContain('event: done');
  expect(await post('/dice/commit/stream', commit)).toContain('event: done');
  expect((await store.getTranscript(id, ...first)).filter(e => e.role === 'roll_result')).toHaveLength(1);
  const close = { expected: await stamp() };
  expect(JSON.parse(await post('/agents/end-episode', close)).nextEpisodeId).toBe('ep_02');
  expect(JSON.parse(await post('/agents/end-episode', close)).nextEpisodeId).toBe('ep_02');
  expect((await store.getTimeline(id)).currentDay).toBe(2);
});

it('não aceita um resultado fabricado na API nem expõe as notas do diretor na inspeção', async () => {
  await api();
  const base = url + '/campaigns/' + id;
  const pack = await (await fetch(base + '/context-pack', { headers })).json();
  expect(Object.keys(pack).sort()).toEqual(['contextText', 'stats']);
  const expected = { seasonId: first[0], arcId: first[1], episodeId: first[2],
    lastEntryId: (await store.getTranscript(id, ...first)).at(-1)!.id };
  const res = await fetch(base + '/dice/commit/stream', { method: 'POST', headers,
    body: JSON.stringify({ expected, rollId: 'inexistente' }) });
  expect(await res.text()).toContain('event: error');
  expect((await store.getTranscript(id, ...first)).filter(e => e.role === 'roll_result')).toHaveLength(0);
});

it('encerra a temporada no último arco e ativa o primeiro episódio do plano seguinte', async () => {
  const second = await agents.planNewSeason(id, { ...plan, activate: false });
  let state = await store.getCampaignSnapshot(id);
  for (let n = 0; n < 10 && state.meta.activeSeasonId === first[0]; n++) {
    state = (await agents.endEpisodeAndRunPipeline(id)).snapshot;
  }
  expect(state.seasons[0].season.status).toBe('completed');
  expect(state.seasons[0].arcs.every(a => a.arc.milestones.every(m => m.completed))).toBe(true);
  expect(state.meta.activeSeasonId).toBe(second.seasonId);
  expect(state.meta.activeEpisodeId).toBe('ep_01');
  expect(state.worldState.worldTurns.filter(t => t.trigger === 'between_seasons')).toHaveLength(1);
  const ep = state.seasons[1].arcs[0].episodes[0];
  expect(ep.timeframe.startTime).toBe(state.timeline.currentInWorldDate);
}, 20000);

it('recupera uma publicação parcial antes de responder à consulta seguinte', async () => {
  await api();
  const rename = fs.rename.bind(fs);
  const player = await store.getPlayer(id);
  const campaign = await store.getCampaignMeta(id);
  const fail = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (String(to).endsWith('player.json')) throw new Error('Falha localizada');
    return rename(from, to);
  });
  await expect(store.transact(id, async () => {
    await store.saveCampaignMeta({ ...campaign, name: 'Atualizada' });
    await store.savePlayer(id, { ...player, name: 'Atualizado' });
  })).rejects.toThrow('Falha localizada');
  const resource = url + '/campaigns/' + id;
  expect((await fetch(resource, { headers })).status).toBe(500);
  fail.mockRestore();
  const snapshot = await (await fetch(resource, { headers })).json();
  expect(snapshot.meta.name).toBe('Atualizada');
  expect(snapshot.player.name).toBe('Atualizado');
  expect(await fs.readdir(store.campaignDir(id))).not.toContain('.rps-pending.json');
});

it('uma ação nova não apaga o resultado à espera de confirmação', async () => {
  const game = new RollSession(store);
  const roll = await game.roll(id, { system: 'hero_world_yze', reason: 'Teste', baseDice: 2 });
  await expect(agents.playNarratorTurn(id, 'Entro na estação.', () => {})).rejects.toThrow(/descarte/);
  expect((await game.pending(id, roll.id)).roll).toEqual(roll);
  await game.discard(id, roll.id);
  await agents.playNarratorTurn(id, 'Entro na estação.', () => {});
  expect((await store.getEpisode(id, ...first)).stagedRoll).toBeUndefined();
});

it('recusa a ficha de outra regra antes de substituir a atual', async () => {
  await api();
  const old = await store.getPlayer(id);
  const current = await store.switchCampaignRuleSystem(id, 'lite_dnd');
  const res = await fetch(url + '/campaigns/' + id + '/player', { headers, method: 'PUT', body: JSON.stringify(old) });
  expect(res.status).toBe(409);
  expect(await store.getPlayer(id)).toEqual(current.player);
});

it('mantém o conteúdo privado dos erros HTTP fora da mensagem de falha', async () => {
  const data = await store.getSettings();
  data.agents.narrator.provider = 'openai_compatible';
  await store.saveSettings(data);
  vi.stubGlobal('fetch', vi.fn(async () => new Response('texto confidencial', { status: 503 })));
  await expect(agents.playNarratorTurn(id, 'Investigo.', () => {})).rejects.toThrow(/^OpenAI-compatible stream error \(503\)\.$/);
  expect((await store.getTranscript(id, ...first)).some(t => t.role === 'player')).toBe(false);
});

it('vincula um resumo antigo sem reaplicar as alterações anteriores', async () => {
  await agents.playNarratorTurn(id, 'Aguardo na estação.', () => {});
  const before = await store.getPlayer(id);
  const throughEntryId = (await store.getTranscript(id, ...first)).at(-1)!.id;
  await store.saveEpisodeSummary(id, ...first, 'Resumo da versão anterior');
  await expect(agents.endEpisodeAndRunPipeline(id)).rejects.toThrow(/resumo antigo/);
  expect((await store.getCampaignSnapshot(id)).legacyCheckpoint).toBe('Resumo da versão anterior');
  await agents.playNarratorTurn(id, 'Converso com a inspetora.', () => {});
  await api();
  const expected = { seasonId: first[0], arcId: first[1], episodeId: first[2],
    lastEntryId: (await store.getTranscript(id, ...first)).at(-1)!.id };
  const response = await fetch(url + '/campaigns/' + id + '/agents/scm-checkpoint', {
    method: 'POST', headers, body: JSON.stringify({ expected, throughEntryId }),
  });
  expect(response.status).toBe(200);
  expect((await response.json()).snapshot.legacyCheckpoint).toBeUndefined();
  expect(await store.getPlayer(id)).toEqual(before);
  const next = await agents.runScm(id);
  expect(next.output.summaryMarkdown).toContain('Resumo da versão anterior');
  expect(next.stats.updatedRelations).toBe(1);
  expect((await agents.runScm(id)).stats.updatedRelations).toBe(0);
});

it('o atalho do relógio também respeita a hora limite do episódio', async () => {
  await api();
  const res = await fetch(url + '/campaigns/' + id + '/clock/advance', {
    method: 'POST', headers, body: JSON.stringify({ deltaMinutes: 480 }),
  });
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ currentDay: 1, currentHour: 23, currentMinute: 59, lastTimeDeltaMinutes: 179 });
});

it('a abertura não envia a pista do diretor nem a exibe na faixa do episódio', async () => {
  const marker = 'PISTA_PRIVADA_870';
  const second = await agents.planNewSeason(id, { ...plan, activate: true, plotSeeds: [
    { title: marker, description: 'Segredo do diretor', priority: 'must_happen' },
  ] });
  const data = await store.getSettings();
  data.agents.narrator.provider = 'openai_compatible';
  await store.saveSettings(data);
  const frame = { choices: [{ delta: { content: 'A estação desperta.' }, finish_reason: 'stop' }] };
  const request = vi.fn(async (_url: unknown, init?: RequestInit) => {
    expect(String(init?.body)).not.toContain(marker);
    return new Response('data: ' + JSON.stringify(frame) + '\n\n');
  });
  vi.stubGlobal('fetch', request);
  await agents.startEpisodeWithNarrator(id, {}, () => {});
  expect(request).toHaveBeenCalledOnce();
  expect(JSON.stringify(await store.getTranscript(id, second.seasonId, second.arcId, second.episodeId))).not.toContain(marker);
});
