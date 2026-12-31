import type {
  AgentModelConfig,
  CampaignSnapshot,
  ContextPackResponse,
  EpisodeVersion,
  TurnUpdate,
  AgentRole,
  AiCastGenerationOutput,
  AppSettings,
  Arc,
  BestiaryEntry,
  CampaignMeta,
  CampaignSystem,
  CharacterFile,
  CharacterTier,
  CombatTargetTracker,
  Episode,
  FactionState,
  GmdNetworkProposalOutput,
  ImportedConnectionDraft,
  LiteDnDRollInput,
  LiteDnDRollResult,
  LocationFile,
  LoreDocument,
  PipelineStepResult,
  PlayerSheet,
  ProgressionMode,
  RelationsFile,
  RollRequest,
  RollResult,
  RuleSystemDefinition,
  SceneMode,
  ScheduledEvent,
  Season,
  SubLocation,
  ThreatTier,
  Timeline,
  TranscriptEntry,
  WorldHistoryEvent,
  WorldState,
  WorldTurnReport,
  WorldTurnTrigger,
  XpAwardEntry,
  YzeRollInput,
  YzeRollResult,
} from '@rps/shared';

export type { CampaignSnapshot, ContextPackResponse } from '@rps/shared';

let token: Promise<string> | undefined;
async function localRequest(url: string, options: RequestInit, retry = true): Promise<Response> {
  token ??= fetch('/api/session', { cache: 'no-store' }).then(async response => {
    if (!response.ok) throw new Error('Falha ao iniciar sessão local.');
    return (await response.json()).token as string;
  }).catch(error => { token = undefined; throw error; });
  const headers = new Headers(options.headers);
  headers.set('x-rps-session', await token);
  const response = await fetch(url, { ...options, headers });
  if (retry && response.status === 401) {
    token = undefined;
    return localRequest(url, options, false);
  }
  return response;
}

async function jsonReq<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await localRequest(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `Erro HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

async function readSseStream<T>(
  url: string,
  body: unknown,
  onToken: (token: string) => void
): Promise<T> {
  const res = await localRequest(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok || !res.body) {
    const detail = await res.json().catch(() => ({}));
    throw new Error(detail.error ?? 'Falha no fluxo do narrador.');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let currentEvent = 'message';
  let finalData: T | null = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';

    for (const line of lines) {
      if (line.startsWith('event:')) {
        currentEvent = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        const raw = line.slice(5).trim();
        if (!raw) continue;
        const parsed = JSON.parse(raw);
        if (currentEvent === 'token') {
          onToken(parsed.token ?? '');
        } else if (currentEvent === 'done') {
          finalData = parsed as T;
        } else if (currentEvent === 'error') {
          throw new Error(parsed.message || 'Erro durante o streaming');
        }
      }
    }
  }

  if (!finalData) {
    throw new Error('Stream encerrado sem resposta final.');
  }
  return finalData;
}

export const api = {
  // Health & Settings
  getHealth: () =>
    fetch('/api/health', { cache: 'no-store' }).then(async (res) => {
      if (!res.ok) throw new Error(`Erro HTTP ${res.status}`);
      return res.json() as Promise<{
        ok: boolean;
        timestamp: string;
        cliAvailability?: { agy: boolean; codex: boolean; claude: boolean };
      }>;
    }),
  getSettings: () => jsonReq<AppSettings>('/api/settings'),
  saveSettings: (settings: AppSettings) =>
    jsonReq<AppSettings>('/api/settings', { method: 'PUT', body: JSON.stringify(settings) }),
  testAgent: (role: AgentRole, config: AgentModelConfig) =>
    jsonReq<{ ok: boolean; latencyMs: number; message: string }>('/api/settings/test-agent', {
      method: 'POST',
      body: JSON.stringify({ ...config, role }),
    }),

  // Rule Systems
  listRuleSystems: () => jsonReq<RuleSystemDefinition[]>('/api/rule-systems'),
  saveRuleSystem: (def: Omit<RuleSystemDefinition, 'updatedAt'>) =>
    jsonReq<RuleSystemDefinition>('/api/rule-systems', { method: 'POST', body: JSON.stringify(def) }),
  cloneRuleSystem: (id: string, name: string) =>
    jsonReq<RuleSystemDefinition>(`/api/rule-systems/${id}/clone`, {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),
  deleteRuleSystem: (id: string) =>
    jsonReq<{ ok: boolean }>(`/api/rule-systems/${id}`, { method: 'DELETE' }),
  switchCampaignRuleSystem: (campaignId: string, ruleSystemId: string) =>
    jsonReq<CampaignSnapshot>(`/api/campaigns/${campaignId}/rule-system`, {
      method: 'PUT',
      body: JSON.stringify({ ruleSystemId }),
    }),

  // Context Ingest & AI Cast Generator
  ingestUrl: (url: string) =>
    jsonReq<{ title: string; content: string; url: string }>('/api/ingest/url', {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),
  ingestFile: (filename: string, content: string) =>
    jsonReq<
      | { kind: 'character'; character: Partial<CharacterFile> & { name: string } }
      | {
          kind: 'characters_batch';
          characters: Array<Partial<CharacterFile> & { name: string }>;
          factions?: FactionState[];
          relations?: ImportedConnectionDraft[];
          bestiary?: BestiaryEntry[];
          locations?: Array<Omit<LocationFile, 'updatedAt'>>;
        }
      | { kind: 'bestiary_batch'; bestiary: BestiaryEntry[] }
      | { kind: 'locations_batch'; locations: Array<Omit<LocationFile, 'updatedAt'>> }
      | { kind: 'lore'; lore: Omit<LoreDocument, 'id' | 'createdAt' | 'updatedAt'> }
    >('/api/ingest/file', {
      method: 'POST',
      body: JSON.stringify({ filename, content }),
    }),
  generateOriginalCast: (payload: {
    universe: string;
    genre: string;
    premise: string;
    existingNames?: string[];
    loreSnippets?: string[];
    counts: Partial<Record<CharacterTier, number>>;
    directive?: string;
  }) =>
    jsonReq<AiCastGenerationOutput>('/api/ai/generate-cast', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  proposeFactionsAndNetwork: (payload: {
    universe: string;
    genre: string;
    premise: string;
    playerName: string;
    startEraLabel?: string;
    startDateISO?: string;
    worldHistory?: WorldHistoryEvent[];
    cast: Array<{ name: string; role: string; tier: CharacterTier; personality?: string }>;
    loreSnippets?: string[];
    existingFactionNames?: string[];
  }) =>
    jsonReq<GmdNetworkProposalOutput>('/api/ai/propose-network', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  regenerateWorldState: (
    campaignId: string,
    payload: {
      trigger: WorldTurnTrigger;
      recentOutcomeSummary?: string;
      timePassedHint?: string;
      playerNote?: string;
      maxTimePassedDays?: number;
      preserveContinuityBrief?: boolean;
    }
  ) =>
    jsonReq<{ report: WorldTurnReport; snapshot: CampaignSnapshot }>(
      `/api/campaigns/${campaignId}/world/regenerate`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  saveFaction: (campaignId: string, faction: Partial<FactionState> & { name: string }) =>
    jsonReq<FactionState>(`/api/campaigns/${campaignId}/factions`, {
      method: 'POST',
      body: JSON.stringify(faction),
    }),
  deleteFaction: (campaignId: string, factionId: string) =>
    jsonReq<{ ok: boolean }>(`/api/campaigns/${campaignId}/factions/${factionId}`, {
      method: 'DELETE',
    }),

  // Portraits & Live Clock
  uploadPortrait: (
    campaignId: string,
    payload: { targetType: 'player' | 'character'; targetId?: string; name: string; dataUrl: string }
  ) =>
    jsonReq<{ portraitUrl: string }>(`/api/campaigns/${campaignId}/portraits/upload`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  generatePortraitsBatch: (payload: {
    campaignId?: string;
    mode: 'auto' | 'agy_cli' | 'stylized_svg';
    subjects: Array<{
      id?: string;
      targetType?: 'player' | 'character';
      name: string;
      role?: string;
      tier?: CharacterTier | 'player';
      universe?: string;
      appearance?: string;
      powersOrTraits?: string;
    }>;
  }) =>
    jsonReq<{
      results: Array<{
        id?: string;
        name: string;
        portraitUrl: string;
        engineUsed: string;
        prompt: string;
      }>;
    }>('/api/portraits/generate-batch', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  advanceClock: (
    campaignId: string,
    payload: {
      deltaMinutes?: number;
      reason?: string;
      locationName?: string;
      setDateISO?: string;
      setHour?: number;
      setMinute?: number;
    }
  ) =>
    jsonReq<Timeline>(`/api/campaigns/${campaignId}/clock/advance`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Campaigns
  listCampaigns: () => jsonReq<CampaignMeta[]>('/api/campaigns'),
  createFullCampaign: (payload: {
    name: string;
    ruleSystemId: string;
    universe: string;
    genre: string;
    tone: string;
    premise: string;
    startEraLabel?: string;
    startDateISO?: string;
    startTimeOfDay?: string;
    worldHistory?: WorldHistoryEvent[];
    noPullingPunches: boolean;
    playerName: string;
    playerSheet?: PlayerSheet;
    lore: Array<{
      title: string;
      category: LoreDocument['category'];
      sourceType: LoreDocument['sourceType'];
      sourceRef: string;
      content: string;
      includeInNarrator: boolean;
    }>;
    characters: Array<{
      name: string;
      role: string;
      tier: CharacterTier;
      threatTier?: ThreatTier;
      threatLevel?: number;
      stats?: Record<string, number>;
      status?: CharacterFile['status'];
      subStatus?: CharacterFile['subStatus'];
      subStatusNote?: string;
      currentLocationId?: string;
      origin: 'user' | 'ai_original' | 'imported';
      sourceUrl: string;
      portraitUrl?: string;
      powersOrTraits?: string;
      weaknesses?: string;
      appearance: string;
      personality: string;
      speechStyle?: string;
      exampleDialogue?: string;
      backstory?: string;
      actingSubtext?: string;
      goals: string[];
      secrets: string[];
      tags: string[];
    }>;
    locations?: Array<Partial<LocationFile> & { name: string }>;
    factions?: FactionState[];
    bestiary?: BestiaryEntry[];
    characterConnections?: Array<{
      fromName: string;
      toName: string;
      label: string;
      affinity?: number;
      trust: number;
      tension: number;
      fear?: number;
      respect?: number;
      attachment?: number;
      isRomantic?: boolean;
      summary: string;
      historyBasis?: string;
    }>;
    seasonsPlan: Array<{
      title?: string;
      premise: string;
      aiDirective?: string;
      plotSeeds: Array<{ title: string; description?: string; priority: 'must_happen' | 'may_happen' }>;
    }>;
  }) =>
    jsonReq<CampaignSnapshot>('/api/campaigns/create-full', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  saveLoreDocument: (
    campaignId: string,
    doc: Omit<LoreDocument, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }
  ) =>
    jsonReq<LoreDocument>(`/api/campaigns/${campaignId}/lore`, {
      method: 'POST',
      body: JSON.stringify(doc),
    }),
  deleteLoreDocument: (campaignId: string, docId: string) =>
    jsonReq<{ ok: boolean }>(`/api/campaigns/${campaignId}/lore/${docId}`, { method: 'DELETE' }),
  createCampaign: (payload: {
    name: string;
    system: CampaignSystem;
    genre?: string;
    tone?: string;
    premise?: string;
    playerName: string;
  }) => jsonReq<CampaignSnapshot>('/api/campaigns', { method: 'POST', body: JSON.stringify(payload) }),
  getCampaign: (id: string) => jsonReq<CampaignSnapshot>(`/api/campaigns/${id}`),
  deleteCampaign: (id: string) => jsonReq<{ ok: boolean }>(`/api/campaigns/${id}`, { method: 'DELETE' }),
  updateCampaignMeta: (id: string, patch: { noPullingPunches?: boolean; tone?: string }) =>
    jsonReq<CampaignMeta>(`/api/campaigns/${id}/meta`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  setActiveEpisode: (id: string, seasonId: string, arcId: string, episodeId: string) =>
    jsonReq<CampaignSnapshot>(`/api/campaigns/${id}/active-episode`, {
      method: 'PUT',
      body: JSON.stringify({ seasonId, arcId, episodeId }),
    }),
  setSceneMode: (id: string, sceneMode: SceneMode) =>
    jsonReq<{ sceneMode: SceneMode; episode: Episode }>(`/api/campaigns/${id}/scene-mode`, {
      method: 'PUT',
      body: JSON.stringify({ sceneMode }),
    }),

  // Vault Disk Persistence
  savePlayer: (id: string, player: PlayerSheet) =>
    jsonReq<PlayerSheet>(`/api/campaigns/${id}/player`, { method: 'PUT', body: JSON.stringify(player) }),
  saveWorldState: (id: string, worldState: WorldState) =>
    jsonReq<WorldState>(`/api/campaigns/${id}/world-state`, { method: 'PUT', body: JSON.stringify(worldState) }),
  saveTimeline: (id: string, timeline: Timeline) =>
    jsonReq<Timeline>(`/api/campaigns/${id}/timeline`, { method: 'PUT', body: JSON.stringify(timeline) }),
  getClockSync: (id: string) =>
    jsonReq<{ timeline: Omit<Timeline, 'events'>; latestEntries: TranscriptEntry[] }>(
      `/api/campaigns/${id}/clock-sync`
    ),
  saveScheduledEvent: (
    id: string,
    event: Partial<ScheduledEvent> & { title: string }
  ) =>
    jsonReq<{ event: ScheduledEvent; timeline: Timeline }>(`/api/campaigns/${id}/scheduled-events`, {
      method: 'POST',
      body: JSON.stringify(event),
    }),
  updateScheduledEvent: (
    id: string,
    eventId: string,
    patch: Partial<ScheduledEvent>
  ) =>
    jsonReq<{ event: ScheduledEvent; timeline: Timeline }>(
      `/api/campaigns/${id}/scheduled-events/${eventId}`,
      { method: 'PATCH', body: JSON.stringify(patch) }
    ),
  deleteScheduledEvent: (id: string, eventId: string) =>
    jsonReq<{ ok: boolean; timeline: Timeline }>(
      `/api/campaigns/${id}/scheduled-events/${eventId}`,
      { method: 'DELETE' }
    ),
  saveCharacter: (id: string, character: Partial<CharacterFile> & { name: string }) =>
    jsonReq<CharacterFile>(`/api/campaigns/${id}/characters`, { method: 'POST', body: JSON.stringify(character) }),
  deleteCharacter: (id: string, charId: string) =>
    jsonReq<{ ok: boolean }>(`/api/campaigns/${id}/characters/${charId}`, { method: 'DELETE' }),
  saveLocation: (id: string, location: Partial<LocationFile> & { name: string }) =>
    jsonReq<LocationFile>(`/api/campaigns/${id}/locations`, { method: 'POST', body: JSON.stringify(location) }),
  listGlobalLocations: () => jsonReq<LocationFile[]>('/api/locations/library'),
  saveGlobalLocation: (location: Partial<LocationFile> & { name: string }) =>
    jsonReq<LocationFile>('/api/locations/library', { method: 'POST', body: JSON.stringify(location) }),
  deleteGlobalLocation: (locId: string) =>
    jsonReq<{ ok: boolean }>(`/api/locations/library/${locId}`, { method: 'DELETE' }),
  importGlobalLocation: (campaignId: string, globalLocationId: string) =>
    jsonReq<LocationFile>(`/api/campaigns/${campaignId}/locations/import`, {
      method: 'POST',
      body: JSON.stringify({ globalLocationId }),
    }),
  setActiveLocation: (campaignId: string, locationId: string, subLocationId?: string) =>
    jsonReq<{ worldState: WorldState; timeline: Timeline }>(`/api/campaigns/${campaignId}/active-location`, {
      method: 'PUT',
      body: JSON.stringify({ locationId, ...(subLocationId !== undefined ? { subLocationId } : {}) }),
    }),
  saveSubLocation: (
    campaignId: string,
    locId: string,
    sub: Partial<SubLocation> & { name: string }
  ) =>
    jsonReq<LocationFile>(`/api/campaigns/${campaignId}/locations/${locId}/sublocations`, {
      method: 'POST',
      body: JSON.stringify(sub),
    }),
  deleteSubLocation: (campaignId: string, locId: string, subId: string) =>
    jsonReq<LocationFile>(`/api/campaigns/${campaignId}/locations/${locId}/sublocations/${subId}`, {
      method: 'DELETE',
    }),
  saveRelations: (id: string, relations: RelationsFile) =>
    jsonReq<RelationsFile>(`/api/campaigns/${id}/relations`, { method: 'PUT', body: JSON.stringify(relations) }),

  // Seasons / Episodes
  planSeason: (
    id: string,
    payload: {
      title?: string;
      premise: string;
      plotSeeds: Array<{ title: string; description?: string; priority: 'must_happen' | 'may_happen' }>;
    }
  ) =>
    jsonReq<{ snapshot: CampaignSnapshot; seasonId: string; arcId: string; episodeId: string }>(
      `/api/campaigns/${id}/seasons/plan`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  addPlotSeed: (
    id: string,
    seasonId: string,
    seed: { title: string; description: string; priority: 'must_happen' | 'may_happen'; arcId?: string }
  ) =>
    jsonReq<Season>(`/api/campaigns/${id}/seasons/${seasonId}/seeds`, {
      method: 'POST',
      body: JSON.stringify(seed),
    }),
  updatePlotSeed: (
    id: string,
    seasonId: string,
    seedId: string,
    patch: { status?: 'pending' | 'in_progress' | 'resolved' | 'discarded'; priority?: 'must_happen' | 'may_happen' }
  ) =>
    jsonReq<Season>(`/api/campaigns/${id}/seasons/${seasonId}/seeds/${seedId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  getTranscript: (id: string, seasonId: string, arcId: string, episodeId: string) =>
    jsonReq<TranscriptEntry[]>(
      `/api/campaigns/${id}/seasons/${seasonId}/arcs/${arcId}/episodes/${episodeId}/transcript`
    ),
  getEpisodeSummary: (id: string, seasonId: string, arcId: string, episodeId: string) =>
    jsonReq<{ summary: string }>(
      `/api/campaigns/${id}/seasons/${seasonId}/arcs/${arcId}/episodes/${episodeId}/summary`
    ),
  getEpisodeContext: (id: string, seasonId: string, arcId: string, episodeId: string) =>
    jsonReq<{ context: string }>(
      `/api/campaigns/${id}/seasons/${seasonId}/arcs/${arcId}/episodes/${episodeId}/context`
    ),
  generateEpisodeContext: (id: string, seasonId: string, arcId: string, episodeId: string) =>
    jsonReq<{ context: string }>(
      `/api/campaigns/${id}/seasons/${seasonId}/arcs/${arcId}/episodes/${episodeId}/context/generate`,
      { method: 'POST' }
    ),
  saveEpisodeContext: (id: string, seasonId: string, arcId: string, episodeId: string, context: string) =>
    jsonReq<{ context: string }>(
      `/api/campaigns/${id}/seasons/${seasonId}/arcs/${arcId}/episodes/${episodeId}/context`,
      { method: 'PUT', body: JSON.stringify({ context }) }
    ),
  getContextPack: (id: string) => jsonReq<ContextPackResponse>(`/api/campaigns/${id}/context-pack`),

  // Play & Dice
  startEpisodeStream: (
    id: string,
    payload: { centralThemeOverride?: string; customDirective?: string; expected: EpisodeVersion },
    onToken: (tok: string) => void
  ) =>
    readSseStream<{ entry: TranscriptEntry; episode: Episode; update: TurnUpdate }>(
      `/api/campaigns/${id}/play/start-episode/stream`,
      payload,
      onToken
    ),
  playTurnStream: (id: string, message: string, expected: EpisodeVersion, onToken: (tok: string) => void) =>
    readSseStream<{ entry: TranscriptEntry; rollRequest: RollRequest | null; update: TurnUpdate }>(
      `/api/campaigns/${id}/play/stream`,
      { message, expected },
      onToken
    ),
  undoLastTurn: (id: string, expected: EpisodeVersion, mode: 'turn' | 'narrator_only' = 'turn') =>
    jsonReq<{
      transcript: TranscriptEntry[];
      episode: Episode;
      timeline: TurnUpdate['timeline'];
      removedPlayerMessage: string;
    }>(`/api/campaigns/${id}/play/undo`, {
      method: 'POST',
      body: JSON.stringify({ mode, expected }),
    }),
  regenerateLastReplyStream: (
    id: string,
    expected: EpisodeVersion,
    onToken: (tok: string) => void,
    instruction?: string
  ) =>
    readSseStream<{
      entry: TranscriptEntry;
      rollRequest: RollRequest | null;
      transcript: TranscriptEntry[];
      episode: Episode;
      timeline: TurnUpdate['timeline'];
    }>(
      `/api/campaigns/${id}/play/regenerate/stream`,
      { expected, ...(instruction?.trim() ? { instruction: instruction.trim() } : {}) },
      onToken
    ),
  rollDice: (id: string, input: LiteDnDRollInput | YzeRollInput) =>
    jsonReq<LiteDnDRollResult | YzeRollResult>(`/api/campaigns/${id}/dice/roll`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  pushYzeRoll: (id: string, roll: YzeRollResult, applyTraumaToSheet = true) =>
    jsonReq<YzeRollResult>(`/api/campaigns/${id}/dice/push`, {
      method: 'POST',
      body: JSON.stringify({ rollId: roll.id, applyTraumaToSheet }),
    }),
  spendHeroPoint: (id: string, rollId: string, count = 1) =>
    jsonReq<YzeRollResult>(`/api/campaigns/${id}/dice/hero-point`, {
      method: 'POST',
      body: JSON.stringify({ rollId, count }),
    }),
  negatePushBanes: (id: string, rollId: string) =>
    jsonReq<YzeRollResult>(`/api/campaigns/${id}/dice/negate-banes`, {
      method: 'POST',
      body: JSON.stringify({ rollId }),
    }),
  discardRoll: (id: string, rollId: string) =>
    jsonReq<{
      ok: boolean;
      discardedRollId?: string;
      wasOrphaned?: boolean;
      retainedCosts?: { attributeDamage: number; stressGain: number; heroPointsSpent: number };
    }>(`/api/campaigns/${id}/dice/discard`, { method: 'POST', body: JSON.stringify({ rollId }) }),
  commitRollStream: (
    id: string,
    rollResult: RollResult,
    resolveWithNarrator: boolean,
    expected: EpisodeVersion,
    onToken: (tok: string) => void
  ) =>
    readSseStream<{
      update: TurnUpdate;
      rollEntry: TranscriptEntry;
      narratorEntry?: TranscriptEntry;
      rollRequest?: RollRequest | null;
    }>(
      `/api/campaigns/${id}/dice/commit/stream`,
      {
        rollId: rollResult.id,
        resolveWithNarrator,
        ...(rollResult.system === 'hero_world_yze' && rollResult.selectedStunts?.length
          ? { selectedStunts: rollResult.selectedStunts }
          : {}),
        expected,
      },
      onToken
    ),

  // Combat Target Success Trackers & Combat Vitality State
  saveCombatTrackers: (id: string, trackers: CombatTargetTracker[]) =>
    jsonReq<Episode>(`/api/campaigns/${id}/episode/combat-trackers`, {
      method: 'PUT',
      body: JSON.stringify({ trackers }),
    }),
  saveCombatState: (
    id: string,
    payload: { playerCombatHp?: number | null; combatAdvantageDice?: number | null }
  ) =>
    jsonReq<Episode>(`/api/campaigns/${id}/episode/combat-state`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  // Episode Emergency Notes (3rd-level temporary memory, cleared on episode end)
  saveEmergencyNotes: (id: string, notes: string) =>
    jsonReq<Episode>(`/api/campaigns/${id}/episode/emergency-notes`, {
      method: 'PUT',
      body: JSON.stringify({ notes }),
    }),

  // XP & Progression
  evaluateXp: (
    id: string,
    payload?: {
      scope?: 'pending_completed' | 'arc' | 'episode';
      seasonId?: string;
      arcId?: string;
      episodeId?: string;
      useAi?: boolean;
    }
  ) =>
    jsonReq<{
      mode: ProgressionMode;
      awardedTotal: number;
      entries: XpAwardEntry[];
      player: PlayerSheet;
      snapshot: CampaignSnapshot;
    }>(`/api/campaigns/${id}/xp/evaluate`, {
      method: 'POST',
      body: JSON.stringify(payload ?? { scope: 'pending_completed' }),
    }),
  spendXp: (
    id: string,
    action:
      | { kind: 'skill'; key: string }
      | { kind: 'power'; powerId: string }
      | { kind: 'attribute_max'; key: string }
      | { kind: 'level_up'; hpGain?: number }
  ) =>
    jsonReq<{
      player: PlayerSheet;
      entry: XpAwardEntry;
      snapshot: CampaignSnapshot;
    }>(`/api/campaigns/${id}/xp/spend`, {
      method: 'POST',
      body: JSON.stringify(action),
    }),

  // Background Agents
  runScmCheckpoint: (id: string, expected: EpisodeVersion, throughEntryId?: string) =>
    jsonReq<{
      stats: { updatedCharacters: number; updatedLocations: number; updatedRelations: number };
      snapshot: CampaignSnapshot;
    }>(`/api/campaigns/${id}/agents/scm-checkpoint`, { method: 'POST', body: JSON.stringify({ expected, throughEntryId }) }),
  endEpisode: (id: string, expected: EpisodeVersion, playerDirectionNote = '') =>
    jsonReq<{
      steps: PipelineStepResult[];
      snapshot: CampaignSnapshot;
      nextEpisodeId: string;
      nextArcId: string;
    }>(`/api/campaigns/${id}/agents/end-episode`, {
      method: 'POST',
      body: JSON.stringify({ playerDirectionNote, expected }),
    }),
};
