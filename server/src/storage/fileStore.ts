import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  AppSettingsSchema,
  validateRuleSystem,
  BUILTIN_RULE_SYSTEMS,
  BUILT_IN_AGNOSTIC_LOCATIONS,
  DEFAULT_APP_SETTINGS,
  CampaignMetaSchema,
  PlayerSheetSchema,
  RuleSystemDefinitionSchema,
  WorldStateSchema,
  TimelineSchema,
  CharacterFileSchema,
  LocationFileSchema,
  LoreDocumentSchema,
  RelationEntrySchema,
  RelationsFileSchema,
  SeasonSchema,
  ArcSchema,
  EpisodeSchema,
  TranscriptEntrySchema,
  clampAffinityByFear,
  clampAttachment,
  createDefaultPlayerSheet,
  createPlayerSheetFromRuleSystem,
  computeTrackerCapacity,
  type AppSettings,
  type CampaignSnapshot,
  type CampaignMeta,
  type CampaignSystem,
  type PlayerSheet,
  type RuleSystemDefinition,
  type WorldState,
  type WorldHistoryEvent,
  type Timeline,
  type CharacterFile,
  type LocationFile,
  type LoreDocument,
  type RelationEntry,
  type RelationsFile,
  type Season,
  type Arc,
  type Episode,
  type TranscriptEntry,
  type ScmUpdateOutput,
  type KeeperUpdateOutput,
  type WorldRegenerationOutput,
  type WorldTurnReport,
  type WorldTurnTrigger,
} from '@rps/shared';
import { decodeSettings, encodeSettings, hasUnprotectedKey } from './secrets.js';
import { transaction, recover, inside, atomicWriteFile, readText, removeFile, appendLine, names, exists } from './campaignTransaction.js';
import { matchExistingCharacter } from './characterMatcher.js';
import { advanceTimelineClock, anchorEpisodeTimeframe, formatInWorldDate, applyKeeperTime, resolveScheduledEventTiming } from '../rules/timeEngine.js';

export function slugifyId(input: string, fallbackPrefix = 'item'): string {
  const normalized = input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  if (!normalized) {
    return `${fallbackPrefix}_${crypto.randomUUID().slice(0, 6)}`;
  }
  return normalized;
}

function assertSafeSegment(segment: string): string {
  if (!segment || !/^[a-zA-Z0-9_-]+$/.test(segment)) {
    throw new Error(`Identificador de disco inválido: "${segment}"`);
  }
  return segment;
}

async function ensureDir(dirPath: string): Promise<void> {
  await fs.mkdir(dirPath, { recursive: true });
}

async function readJsonFile<T>(filePath: string, parser: { parse: (v: unknown) => T }): Promise<T> {
  const raw = await readText(filePath);
  return parser.parse(JSON.parse(raw));
}

export type { CampaignSnapshot } from '@rps/shared';

export class FileMemoryStore {
  public readonly dataDir: string;

  constructor(dataDir: string) {
    this.dataDir = path.resolve(dataDir);
  }

  async init(): Promise<void> {
    await ensureDir(this.dataDir);
    await ensureDir(path.join(this.dataDir, 'campaigns'));
    const campaigns = path.join(this.dataDir, 'campaigns');
    for (const entry of await fs.readdir(campaigns, { withFileTypes: true })) {
      if (entry.isDirectory()) await recover(path.join(campaigns, entry.name));
    }
    await ensureDir(this.systemsDir());
    const settingsPath = this.settingsPath();
    if (!(await exists(settingsPath))) {
      await atomicWriteFile(settingsPath, JSON.stringify(DEFAULT_APP_SETTINGS, null, 2));
    }
    if (process.platform === 'win32') {
      const existing = await readJsonFile(settingsPath, AppSettingsSchema);
      if (hasUnprotectedKey(existing)) await this.saveSettings(await decodeSettings(existing));
    }
    for (const sys of BUILTIN_RULE_SYSTEMS) {
      const p = path.join(this.systemsDir(), `${sys.id}.json`);
      if (!(await exists(p))) {
        await atomicWriteFile(p, JSON.stringify(sys, null, 2));
      }
    }
    await ensureDir(this.globalLocationsDir());
    const now = new Date().toISOString();
    for (const loc of BUILT_IN_AGNOSTIC_LOCATIONS) {
      const p = path.join(this.globalLocationsDir(), `${loc.id}.json`);
      if (!(await exists(p))) {
        await atomicWriteFile(p, JSON.stringify(LocationFileSchema.parse({ ...loc, updatedAt: now }), null, 2));
      }
    }
  }

  // ====================
  // Path Helpers
  // ====================
  transact<T>(id: string, fn: () => Promise<T>): Promise<T> {
    return transaction(this.campaignDir(id), fn);
  }

  async readRecord<T>(id: string, group: string, key: string): Promise<T | undefined> {
    const file = path.join(this.campaignDir(id), '.rps', assertSafeSegment(group), assertSafeSegment(key) + '.json');
    return (await exists(file)) ? JSON.parse(await readText(file)) as T : undefined;
  }

  async writeRecord(id: string, group: string, key: string, value: unknown) {
    const file = path.join(this.campaignDir(id), '.rps', assertSafeSegment(group), assertSafeSegment(key) + '.json');
    await atomicWriteFile(file, JSON.stringify(value, null, 2));
  }

  private settingsPath() {
    return path.join(this.dataDir, 'settings.json');
  }

  private systemsDir() {
    return path.join(this.dataDir, 'systems');
  }

  private globalLocationsDir() {
    return path.join(this.dataDir, 'locations');
  }

  campaignDir(campaignId: string) {
    return path.join(this.dataDir, 'campaigns', assertSafeSegment(campaignId));
  }

  private worldDir(campaignId: string) {
    return path.join(this.campaignDir(campaignId), 'world');
  }

  private charactersDir(campaignId: string) {
    return path.join(this.worldDir(campaignId), 'characters');
  }

  private locationsDir(campaignId: string) {
    return path.join(this.worldDir(campaignId), 'locations');
  }

  private loreDir(campaignId: string) {
    return path.join(this.worldDir(campaignId), 'lore');
  }

  portraitsDir(campaignId: string) {
    return path.join(this.worldDir(campaignId), 'portraits');
  }

  async savePortraitFile(campaignId: string, baseName: string, buffer: Buffer, ext: string): Promise<string> {
    const dir = this.portraitsDir(campaignId);
    await ensureDir(dir);
    const safeBase = slugifyId(baseName, 'portrait');
    const safeExt = ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'png';
    const filename = `${safeBase}_${crypto.randomUUID().slice(0, 6)}.${safeExt}`;
    await fs.writeFile(path.join(dir, filename), buffer);
    return `/api/campaigns/${assertSafeSegment(campaignId)}/portraits/${filename}`;
  }

  getPortraitFilePath(campaignId: string, filename: string): string {
    if (!filename || !/^[a-zA-Z0-9._-]+$/.test(filename) || filename.includes('..')) {
      throw new Error('Nome de arquivo de retrato inválido.');
    }
    return path.join(this.portraitsDir(campaignId), filename);
  }

  private relationsDir(campaignId: string) {
    return path.join(this.worldDir(campaignId), 'relations');
  }

  private relationsByEntityDir(campaignId: string) {
    return path.join(this.relationsDir(campaignId), 'by_entity');
  }

  private relationsPath(campaignId: string) {
    return path.join(this.relationsDir(campaignId), 'relations.json');
  }

  private seasonDir(campaignId: string, seasonId: string) {
    return path.join(this.campaignDir(campaignId), 'seasons', assertSafeSegment(seasonId));
  }

  private arcDir(campaignId: string, seasonId: string, arcId: string) {
    return path.join(this.seasonDir(campaignId, seasonId), 'arcs', assertSafeSegment(arcId));
  }

  private episodeDir(campaignId: string, seasonId: string, arcId: string, episodeId: string) {
    return path.join(this.arcDir(campaignId, seasonId, arcId), 'episodes', assertSafeSegment(episodeId));
  }

  // ====================
  // Global Settings
  // ====================
  async getSettings(): Promise<AppSettings> {
    const p = this.settingsPath();
    if (!(await exists(p))) {
      await this.init();
    }
    return decodeSettings(await readJsonFile(p, AppSettingsSchema));
  }

  async saveSettings(settings: AppSettings): Promise<AppSettings> {
    const parsed = AppSettingsSchema.parse(settings);
    const disk = await encodeSettings(parsed);
    await atomicWriteFile(this.settingsPath(), JSON.stringify(disk, null, 2));
    return decodeSettings(disk);
  }

  // ====================
  // Custom & Built-in Rule Systems
  // ====================
  async listRuleSystems(): Promise<RuleSystemDefinition[]> {
    await ensureDir(this.systemsDir());
    const files = await fs.readdir(this.systemsDir());
    const map = new Map<string, RuleSystemDefinition>();
    for (const builtin of BUILTIN_RULE_SYSTEMS) {
      map.set(builtin.id, builtin);
    }
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      try {
        const parsed = await readJsonFile(path.join(this.systemsDir(), file), RuleSystemDefinitionSchema);
        map.set(parsed.id, parsed);
      } catch {
        // skip invalid system file
      }
    }
    return Array.from(map.values()).sort((a, b) => {
      if (a.isBuiltIn !== b.isBuiltIn) return a.isBuiltIn ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }

  async getRuleSystem(systemId: string): Promise<RuleSystemDefinition> {
    const safeId = assertSafeSegment(systemId);
    const p = path.join(this.systemsDir(), `${safeId}.json`);
    if (await exists(p)) {
      return readJsonFile(p, RuleSystemDefinitionSchema);
    }
    const builtin = BUILTIN_RULE_SYSTEMS.find((s) => s.id === safeId);
    if (builtin) return builtin;
    throw new Error(`Sistema de regras não encontrado: "${systemId}"`);
  }

  async saveRuleSystem(def: Omit<RuleSystemDefinition, 'updatedAt'> & { updatedAt?: string }): Promise<RuleSystemDefinition> {
    const safeId = slugifyId(def.id || def.name, 'sys');
    const parsed = RuleSystemDefinitionSchema.parse({
      ...def,
      id: safeId,
      updatedAt: new Date().toISOString(),
    });
    validateRuleSystem(parsed);
    await atomicWriteFile(path.join(this.systemsDir(), `${safeId}.json`), JSON.stringify(parsed, null, 2));
    return parsed;
  }

  async cloneRuleSystem(sourceId: string, newName: string): Promise<RuleSystemDefinition> {
    const source = await this.getRuleSystem(sourceId);
    let newId = slugifyId(newName, 'sys');
    if (await exists(path.join(this.systemsDir(), `${newId}.json`))) {
      newId = `${newId}_${crypto.randomUUID().slice(0, 4)}`;
    }
    return this.saveRuleSystem({
      ...source,
      id: newId,
      name: newName.trim(),
      isBuiltIn: false,
      parentSystemId: source.id,
      description: source.description
        ? `Derivado de ${source.name}. ${source.description}`
        : `Derivado de ${source.name}.`,
    });
  }

  async deleteRuleSystem(systemId: string): Promise<void> {
    const safeId = assertSafeSegment(systemId);
    if (BUILTIN_RULE_SYSTEMS.some((b) => b.id === safeId)) {
      throw new Error('Sistemas base (LiteDnD e Hero World) não podem ser excluídos — clone-os para customizar!');
    }
    if ((await this.listCampaigns()).some(c => c.ruleSystemId === safeId)) {
      throw new Error('Sistema em uso por uma campanha. Migre a ficha antes de excluir.');
    }
    const p = path.join(this.systemsDir(), `${safeId}.json`);
    if (await exists(p)) await fs.unlink(p);
  }

  // ====================
  // Campaigns
  // ====================
  async listCampaigns(): Promise<CampaignMeta[]> {
    const base = path.join(this.dataDir, 'campaigns');
    await ensureDir(base);
    const entries = await fs.readdir(base, { withFileTypes: true });
    const campaigns: CampaignMeta[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const metaPath = path.join(base, entry.name, 'campaign.json');
      if (await exists(metaPath)) {
        try {
          campaigns.push(await readJsonFile(metaPath, CampaignMetaSchema));
        } catch {
          // skip corrupted folder
        }
      }
    }
    return campaigns.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async createCampaign(params: {
    name: string;
    system?: CampaignSystem;
    ruleSystemId?: string;
    universe?: string;
    genre?: string;
    tone?: string;
    premise?: string;
    startEraLabel?: string;
    startDateISO?: string;
    startTimeOfDay?: string;
    worldHistory?: WorldHistoryEvent[];
    noPullingPunches?: boolean;
    playerName: string;
    playerSheet?: PlayerSheet;
  }): Promise<CampaignSnapshot> {
    const now = new Date().toISOString();
    let id = slugifyId(params.name, 'campanha');
    if (await exists(this.campaignDir(id))) {
      id = `${id}_${crypto.randomUUID().slice(0, 4)}`;
    }

    const resolvedRuleSystem = params.ruleSystemId
      ? await this.getRuleSystem(params.ruleSystemId)
      : await this.getRuleSystem(params.system ?? 'hero_world_yze');
    const coreSystem: CampaignSystem =
      resolvedRuleSystem.baseEngine === 'd20_lite' ? 'lite_dnd' : 'hero_world_yze';

    const startDateISO = params.startDateISO?.trim() || '2026-03-14';
    const startTimeOfDay = params.startTimeOfDay?.trim() || '09:00';
    const startEraLabel = params.startEraLabel?.trim() || '';
    const hm = startTimeOfDay.match(/^(\d{1,2}):(\d{2})$/);
    const startHour = hm ? Math.min(23, Number(hm[1])) : 9;
    const startMinute = hm ? Math.min(59, Number(hm[2])) : 0;
    const worldHistory = params.worldHistory ?? [];

    const meta = CampaignMetaSchema.parse({
      id,
      name: params.name.trim(),
      system: coreSystem,
      ruleSystemId: resolvedRuleSystem.id,
      universe: params.universe?.trim() || 'Original',
      genre: params.genre?.trim() || (coreSystem === 'hero_world_yze' ? 'Super-Heróis Urbano / Noir' : 'Fantasia Clássica'),
      tone: params.tone?.trim() || 'Cinematográfico, tenso e focado em escolhas do jogador',
      premise: params.premise?.trim() || '',
      startEraLabel,
      startDateISO,
      startTimeOfDay,
      worldHistory,
      noPullingPunches: params.noPullingPunches ?? true,
      activeSeasonId: null,
      activeArcId: null,
      activeEpisodeId: null,
      createdAt: now,
      updatedAt: now,
    });

    const player = params.playerSheet
      ? PlayerSheetSchema.parse({ ...params.playerSheet, ruleSystemId: resolvedRuleSystem.id })
      : createPlayerSheetFromRuleSystem(resolvedRuleSystem, params.playerName.trim() || 'Protagonista');

    const worldState = WorldStateSchema.parse({
      summary: meta.premise || 'Campanha recém-criada. Crie a Season 1 para o GMD estruturar os Arcos e o Episódio 1.',
      activeLocationId: '',
      activeFacts: worldHistory.map((h) => `[História: ${h.dateLabel}] ${h.title}`),
      clocks: [],
      factions: [],
      continuityBrief: 'Início de campanha. Nenhuma contradição registrada.',
      continuityAlerts: [],
      updatedAt: now,
    });

    const preEvents = worldHistory.map((h, idx) => ({
      id: `hist_${idx + 1}_${crypto.randomUUID().slice(0, 5)}`,
      inWorldTime: h.dateLabel,
      day: 0,
      isPreCampaign: true,
      title: h.title,
      description: h.relationshipImpact ? `${h.description} (Impacto nas relações: ${h.relationshipImpact})` : h.description,
      involvedIds: h.involvedNames.map((n) => slugifyId(n, 'ent')),
      createdAt: now,
    }));

    const formattedStart = `${startEraLabel ? `${startEraLabel} · ` : ''}${formatInWorldDate(startDateISO, 1, startHour, startMinute)}`;
    const timeline = TimelineSchema.parse({
      calendarLabel: 'Dia 1',
      eraLabel: startEraLabel,
      startDateISO,
      currentDateISO: startDateISO,
      currentDay: 1,
      currentHour: startHour,
      currentMinute: startMinute,
      currentTimeOfDay: startTimeOfDay,
      currentInWorldDate: formattedStart,
      currentLocationName: 'Local Inicial',
      lastTimeDeltaMinutes: 0,
      lastTimeReason: 'Início da campanha',
      events: preEvents,
      updatedAt: now,
    });

    const relations = RelationsFileSchema.parse({
      relations: [],
      updatedAt: now,
    });

    await ensureDir(this.charactersDir(id));
    await ensureDir(this.locationsDir(id));
    await ensureDir(this.loreDir(id));
    await ensureDir(path.join(this.campaignDir(id), 'seasons'));

    await this.saveCampaignMeta(meta);
    await this.savePlayer(id, player);
    await this.saveWorldState(id, worldState);
    await this.saveTimeline(id, timeline);
    await this.saveRelations(id, relations);

    return this.getCampaignSnapshot(id);
  }

  async switchCampaignRuleSystem(campaignId: string, ruleSystemId: string): Promise<CampaignSnapshot> {
    if (!inside(this.campaignDir(campaignId))) {
      return this.transact(campaignId, () => this.switchCampaignRuleSystem(campaignId, ruleSystemId));
    }
    const [meta, player, newRuleSystem] = await Promise.all([
      this.getCampaignMeta(campaignId),
      this.getPlayer(campaignId),
      this.getRuleSystem(ruleSystemId),
    ]);

    validateRuleSystem(newRuleSystem);
    const saved = await this.readRecord<PlayerSheet>(campaignId, 'sheets', newRuleSystem.id);
    const origin = saved && newRuleSystem.id !== player.ruleSystemId ? PlayerSheetSchema.parse(saved) : player;
    const migrated = createPlayerSheetFromRuleSystem(newRuleSystem, player.name, origin);
    const next = PlayerSheetSchema.parse({
      ...migrated, name: player.name, archetype: player.archetype, portraitUrl: player.portraitUrl,
      biography: player.biography, notes: player.notes, inventory: player.inventory, conditions: player.conditions,
      xp: player.xp ?? 0, totalXpEarned: player.totalXpEarned ?? 0, xpHistory: player.xpHistory ?? [],
    });
    await this.writeRecord(campaignId, 'sheets', player.ruleSystemId, player);
    await this.writeRecord(campaignId, 'sheet_history', crypto.randomUUID(), player);
    meta.ruleSystemId = next.ruleSystemId;
    meta.system = next.system;
    if (meta.activeSeasonId && meta.activeArcId && meta.activeEpisodeId) {
      const ep = await this.getEpisode(campaignId, meta.activeSeasonId, meta.activeArcId, meta.activeEpisodeId);
      if (ep.stagedRoll) throw new Error('Confirme ou descarte a rolagem antes de trocar de sistema.');
      const combatTrackers =
        next.system === player.system
          ? ep.combatTrackers
          : ep.combatTrackers?.map((t) => {
              const capacity = computeTrackerCapacity(next.system, t.threatLevel, t.constitution);
              return {
                ...t,
                currentSuccesses: Math.round((Math.min(t.currentSuccesses, t.requiredSuccesses) / t.requiredSuccesses) * capacity),
                requiredSuccesses: capacity,
              };
            });
      if (ep.pendingRollRequest || combatTrackers?.length) {
        await this.saveEpisode(campaignId, { ...ep, combatTrackers, pendingRollRequest: null });
      }
    }
    await this.savePlayer(campaignId, next);
    await this.saveCampaignMeta(meta);
    return this.getCampaignSnapshot(campaignId);
  }

  async deleteCampaign(campaignId: string): Promise<void> {
    this.rosters.delete(campaignId);
    this.locationRosters.delete(campaignId);
    const dir = this.campaignDir(campaignId);
    if (await exists(dir)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }

  async getCampaignMeta(campaignId: string): Promise<CampaignMeta> {
    return readJsonFile(path.join(this.campaignDir(campaignId), 'campaign.json'), CampaignMetaSchema);
  }

  async saveCampaignMeta(meta: CampaignMeta): Promise<CampaignMeta> {
    const parsed = CampaignMetaSchema.parse({ ...meta, updatedAt: new Date().toISOString() });
    await atomicWriteFile(path.join(this.campaignDir(meta.id), 'campaign.json'), JSON.stringify(parsed, null, 2));
    return parsed;
  }

  // ====================
  // World Vault Files
  // ====================
  async getPlayer(campaignId: string): Promise<PlayerSheet> {
    return readJsonFile(path.join(this.worldDir(campaignId), 'player.json'), PlayerSheetSchema);
  }

  async savePlayer(campaignId: string, player: PlayerSheet): Promise<PlayerSheet> {
    const parsed = PlayerSheetSchema.parse(player);
    await atomicWriteFile(path.join(this.worldDir(campaignId), 'player.json'), JSON.stringify(parsed, null, 2));
    return parsed;
  }

  async getWorldState(campaignId: string): Promise<WorldState> {
    return readJsonFile(path.join(this.worldDir(campaignId), 'world_state.json'), WorldStateSchema);
  }

  async saveWorldState(campaignId: string, state: WorldState): Promise<WorldState> {
    const parsed = WorldStateSchema.parse({ ...state, updatedAt: new Date().toISOString() });
    await atomicWriteFile(path.join(this.worldDir(campaignId), 'world_state.json'), JSON.stringify(parsed, null, 2));
    return parsed;
  }

  async getTimeline(campaignId: string): Promise<Timeline> {
    return readJsonFile(path.join(this.worldDir(campaignId), 'timeline.json'), TimelineSchema);
  }

  async saveTimeline(campaignId: string, timeline: Timeline): Promise<Timeline> {
    const currentTimeOfDay = `${String(timeline.currentHour).padStart(2,'0')}:${String(timeline.currentMinute).padStart(2,'0')}`;
    const parsed = TimelineSchema.parse({
      ...timeline, currentTimeOfDay, calendarLabel: `Dia ${timeline.currentDay}`,
      currentInWorldDate: formatInWorldDate(timeline.currentDateISO, timeline.currentDay, timeline.currentHour, timeline.currentMinute),
      updatedAt: new Date().toISOString(),
    });
    await atomicWriteFile(path.join(this.worldDir(campaignId), 'timeline.json'), JSON.stringify(parsed, null, 2));
    return parsed;
  }

  private readonly rosters = new Map<string, Array<Pick<CharacterFile, 'id' | 'name' | 'currentLocationId' | 'status'>>>();
  async roster(id: string) {
    const cached = this.rosters.get(id);
    if (cached) return cached;
    const rows = (await this.listCharacters(id)).map(({ id, name, currentLocationId, status }) => ({ id, name, currentLocationId, status }));
    this.rosters.set(id, rows);
    return rows;
  }

  async listCharacters(campaignId: string): Promise<CharacterFile[]> {
    const dir = this.charactersDir(campaignId);
    await ensureDir(dir);
    const files = await names(dir);
    const results: CharacterFile[] = [];
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      results.push(await readJsonFile(path.join(dir, file), CharacterFileSchema));
    }
    results.sort((a, b) => a.name.localeCompare(b.name));
    if (!inside(this.campaignDir(campaignId))) {
      this.rosters.set(campaignId, results.map(({ id, name, currentLocationId, status }) => ({ id, name, currentLocationId, status })));
    }
    return results;
  }

  async getCharacter(campaignId: string, charId: string): Promise<CharacterFile | null> {
    const p = path.join(this.charactersDir(campaignId), `${assertSafeSegment(charId)}.json`);
    if (!(await exists(p))) return null;
    return readJsonFile(p, CharacterFileSchema);
  }

  async saveCharacter(campaignId: string, character: CharacterFile): Promise<CharacterFile> {
    this.rosters.delete(campaignId);
    const safeId = assertSafeSegment(character.id);
    const parsed = CharacterFileSchema.parse({ ...character, id: safeId, updatedAt: new Date().toISOString() });
    await atomicWriteFile(path.join(this.charactersDir(campaignId), `${safeId}.json`), JSON.stringify(parsed, null, 2));
    return parsed;
  }

  async deleteCharacter(campaignId: string, charId: string): Promise<void> {
    this.rosters.delete(campaignId);
    const p = path.join(this.charactersDir(campaignId), `${assertSafeSegment(charId)}.json`);
    if (await exists(p)) await fs.unlink(p);
  }

  private readonly locationRosters = new Map<string, Array<Pick<LocationFile, 'id' | 'name' | 'region'>>>();
  async locationRoster(id: string) {
    const cached = this.locationRosters.get(id);
    if (cached) return cached;
    const rows = (await this.listLocations(id)).map(({ id, name, region }) => ({ id, name, region }));
    this.locationRosters.set(id, rows);
    return rows;
  }

  async listLocations(campaignId: string): Promise<LocationFile[]> {
    const dir = this.locationsDir(campaignId);
    await ensureDir(dir);
    const files = await names(dir);
    const results: LocationFile[] = [];
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      results.push(await readJsonFile(path.join(dir, file), LocationFileSchema));
    }
    results.sort((a, b) => a.name.localeCompare(b.name));
    if (!inside(this.campaignDir(campaignId))) {
      this.locationRosters.set(
        campaignId,
        results.map(({ id, name, region }) => ({ id, name, region }))
      );
    }
    return results;
  }

  async getLocation(campaignId: string, locId: string): Promise<LocationFile | null> {
    const p = path.join(this.locationsDir(campaignId), `${assertSafeSegment(locId)}.json`);
    if (!(await exists(p))) return null;
    return readJsonFile(p, LocationFileSchema);
  }

  async saveLocation(campaignId: string, location: LocationFile): Promise<LocationFile> {
    this.locationRosters.delete(campaignId);
    const safeId = assertSafeSegment(location.id);
    const parsed = LocationFileSchema.parse({ ...location, id: safeId, updatedAt: new Date().toISOString() });
    await atomicWriteFile(path.join(this.locationsDir(campaignId), `${safeId}.json`), JSON.stringify(parsed, null, 2));
    return parsed;
  }

  async listLoreDocuments(campaignId: string): Promise<LoreDocument[]> {
    const dir = this.loreDir(campaignId);
    await ensureDir(dir);
    const files = await names(dir);
    const results: LoreDocument[] = [];
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      results.push(await readJsonFile(path.join(dir, file), LoreDocumentSchema));
    }
    return results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async saveLoreDocument(
    campaignId: string,
    doc: Omit<LoreDocument, 'id' | 'createdAt' | 'updatedAt'> & { id?: string; createdAt?: string }
  ): Promise<LoreDocument> {
    const now = new Date().toISOString();
    const safeId = doc.id ? assertSafeSegment(doc.id) : `${slugifyId(doc.title, 'lore')}_${crypto.randomUUID().slice(0, 4)}`;
    const parsed = LoreDocumentSchema.parse({
      ...doc,
      id: safeId,
      createdAt: doc.createdAt ?? now,
      updatedAt: now,
    });
    await atomicWriteFile(path.join(this.loreDir(campaignId), `${safeId}.json`), JSON.stringify(parsed, null, 2));
    return parsed;
  }

  async deleteLoreDocument(campaignId: string, docId: string): Promise<void> {
    const p = path.join(this.loreDir(campaignId), `${assertSafeSegment(docId)}.json`);
    if (await exists(p)) await fs.unlink(p);
  }

  // ====================
  // Global Agnostic Locations Library (`data/locations/`)
  // ====================
  async listGlobalLocations(): Promise<LocationFile[]> {
    const dir = this.globalLocationsDir();
    await ensureDir(dir);
    const files = await fs.readdir(dir);
    const out: LocationFile[] = [];
    for (const f of files) {
      if (!f.endsWith('.json')) continue;
      out.push(await readJsonFile(path.join(dir, f), LocationFileSchema));
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  async getGlobalLocation(locId: string): Promise<LocationFile | null> {
    const p = path.join(this.globalLocationsDir(), `${assertSafeSegment(locId)}.json`);
    if (!(await exists(p))) return null;
    return readJsonFile(p, LocationFileSchema);
  }

  async saveGlobalLocation(loc: LocationFile): Promise<LocationFile> {
    const safeId = assertSafeSegment(loc.id);
    const parsed = LocationFileSchema.parse({
      ...loc,
      id: safeId,
      scope: 'agnostic',
      updatedAt: new Date().toISOString(),
    });
    await ensureDir(this.globalLocationsDir());
    await atomicWriteFile(
      path.join(this.globalLocationsDir(), `${safeId}.json`),
      JSON.stringify(parsed, null, 2)
    );
    return parsed;
  }

  async deleteGlobalLocation(locId: string): Promise<void> {
    const safeId = assertSafeSegment(locId);
    if (BUILT_IN_AGNOSTIC_LOCATIONS.some((b) => b.id === safeId)) {
      throw new Error('Locais agnósticos padrão da biblioteca não podem ser excluídos.');
    }
    const p = path.join(this.globalLocationsDir(), `${safeId}.json`);
    if (await exists(p)) await fs.unlink(p);
  }

  async importGlobalLocationToCampaign(campaignId: string, globalLocId: string): Promise<LocationFile> {
    const preset = await this.getGlobalLocation(globalLocId);
    if (!preset) {
      throw new Error(`Local da biblioteca não encontrado: ${globalLocId}`);
    }
    return this.saveLocation(campaignId, {
      ...preset,
      updatedAt: new Date().toISOString(),
    });
  }

  async setActiveLocation(
    campaignId: string,
    locationId: string,
    subLocationId?: string
  ): Promise<{ worldState: WorldState; timeline: Timeline }> {
    if (!inside(this.campaignDir(campaignId))) {
      return this.transact(campaignId, () => this.setActiveLocation(campaignId, locationId, subLocationId));
    }
    const loc = await this.getLocation(campaignId, locationId);
    if (!loc) {
      throw new Error(`Local não encontrado na campanha: ${locationId}`);
    }
    const [meta, worldState, timeline] = await Promise.all([
      this.getCampaignMeta(campaignId),
      this.getWorldState(campaignId),
      this.getTimeline(campaignId),
    ]);
    const matchedSub = subLocationId
      ? (loc.subLocations ?? []).find((s) => s.id === subLocationId)
      : undefined;
    worldState.activeLocationId = loc.id;
    worldState.activeSubLocationId = matchedSub ? matchedSub.id : '';
    timeline.currentLocationName = matchedSub ? `${loc.name} — ${matchedSub.name}` : loc.name;
    await this.saveWorldState(campaignId, worldState);
    await this.saveTimeline(campaignId, timeline);
    if (meta.activeSeasonId && meta.activeArcId && meta.activeEpisodeId) {
      const ep = await this.getEpisode(campaignId, meta.activeSeasonId, meta.activeArcId, meta.activeEpisodeId);
      ep.featuredLocationId = loc.id;
      await this.saveEpisode(campaignId, ep);
    }
    return { worldState, timeline };
  }

  /**
   * Sharded Sparse Relations Store:
   * Stores 1 lightweight shard per entity under `world/relations/by_entity/<entityId>.json`
   * so campaigns with hundreds of NPCs load only the actors active in the current episode in O(k).
   */
  async getRelationsForEntities(campaignId: string, entityIds: string[]): Promise<RelationEntry[]> {
    const byEntityDir = this.relationsByEntityDir(campaignId);
    if (!(await exists(byEntityDir))) {
      const legacy = await this.getRelations(campaignId);
      const set = new Set(entityIds);
      return legacy.relations.filter((r) => set.has(r.fromId) || set.has(r.toId));
    }

    const dedup = new Map<string, RelationEntry>();
    for (const rawId of entityIds) {
      const safeId = rawId === 'player' ? 'player' : slugifyId(rawId, 'npc');
      const shardPath = path.join(byEntityDir, `${safeId}.json`);
      if (!(await exists(shardPath))) continue;
      try {
        const shard = await readJsonFile(shardPath, RelationsFileSchema);
        for (const rel of shard.relations) {
          const key = `${rel.fromId}__${rel.toId}`;
          const prev = dedup.get(key);
          if (!prev || rel.updatedAt >= prev.updatedAt) {
            dedup.set(key, rel);
          }
        }
      } catch {
        throw new Error('Arquivo de relações inválido para ' + safeId);
      }
    }
    return Array.from(dedup.values());
  }

  async getRelations(campaignId: string): Promise<RelationsFile> {
    const byEntityDir = this.relationsByEntityDir(campaignId);
    if (await exists(byEntityDir)) {
      const files = await names(byEntityDir);
      const dedup = new Map<string, RelationEntry>();
      let latest = new Date(0).toISOString();
      for (const file of files) {
        if (!file.endsWith('.json')) continue;
        try {
          const shard = await readJsonFile(path.join(byEntityDir, file), RelationsFileSchema);
          if (shard.updatedAt > latest) latest = shard.updatedAt;
          for (const rel of shard.relations) {
            const key = `${rel.fromId}__${rel.toId}`;
            const prev = dedup.get(key);
            if (!prev || rel.updatedAt >= prev.updatedAt) {
              dedup.set(key, rel);
            }
          }
        } catch {
          throw new Error('Arquivo de relações inválido: ' + file);
        }
      }
      return RelationsFileSchema.parse({
        relations: Array.from(dedup.values()),
        updatedAt: latest === new Date(0).toISOString() ? new Date().toISOString() : latest,
      });
    }

    // Legacy fallback & automatic migration into sharded storage
    const p = this.relationsPath(campaignId);
    if (!(await exists(p))) {
      const empty = RelationsFileSchema.parse({ relations: [], updatedAt: new Date().toISOString() });
      await this.saveRelations(campaignId, empty);
      return empty;
    }
    const legacy = await readJsonFile(p, RelationsFileSchema);
    await this.saveRelations(campaignId, legacy);
    return legacy;
  }

  async saveRelations(campaignId: string, relations: RelationsFile): Promise<RelationsFile> {
    if (!inside(this.campaignDir(campaignId))) return this.transact(campaignId, () => this.saveRelations(campaignId, relations));
    const now = new Date().toISOString();
    const parsed = RelationsFileSchema.parse({
      relations: relations.relations.map((r) => {
        const fear = clamp(r.fear ?? 0, 0, 10);
        const baseAffinity = clamp(r.baseAffinity ?? r.affinity ?? 0, -10, 10);
        return {
          ...r,
          fear,
          baseAffinity,
          affinity: clampAffinityByFear(baseAffinity, fear),
          attachment: clampAttachment(r.attachment ?? 0, Boolean(r.isRomantic) || (r.attachment ?? 0) > 10),
          isRomantic: Boolean(r.isRomantic) || (r.attachment ?? 0) > 10,
        };
      }),
      updatedAt: now,
    });

    const byEntityDir = this.relationsByEntityDir(campaignId);
    await ensureDir(byEntityDir);

    // Group sparse relations by entity shard (both fromId and toId get fast O(1) lookup)
    const buckets = new Map<string, RelationEntry[]>();
    const addToBucket = (entityId: string, rel: RelationEntry) => {
      const safe = entityId === 'player' ? 'player' : slugifyId(entityId, 'npc');
      const arr = buckets.get(safe) ?? [];
      arr.push(rel);
      buckets.set(safe, arr);
    };
    for (const rel of parsed.relations) {
      addToBucket(rel.fromId, rel);
      if (rel.toId !== rel.fromId) addToBucket(rel.toId, rel);
    }

    // Write active shards
    const writtenFiles = new Set<string>();
    for (const [entityId, list] of buckets.entries()) {
      const filename = `${entityId}.json`;
      writtenFiles.add(filename);
      await atomicWriteFile(
        path.join(byEntityDir, filename),
        JSON.stringify({ relations: list, updatedAt: now }, null, 2)
      );
    }

    // Remove stale shards that no longer have any relations
    const existingFiles = await names(byEntityDir);
    for (const f of existingFiles) {
      if (f.endsWith('.json') && !writtenFiles.has(f)) {
        await removeFile(path.join(byEntityDir, f));
      }
    }

    // Write lightweight index metadata (never duplicates full graph)
    await atomicWriteFile(
      path.join(this.relationsDir(campaignId), 'index.json'),
      JSON.stringify(
        {
          version: 2,
          totalRelations: parsed.relations.length,
          entityShards: Array.from(buckets.entries()).map(([id, list]) => ({ id, count: list.length })),
          updatedAt: now,
        },
        null,
        2
      )
    );

    return parsed;
  }

  async upsertRelationsIncremental(campaignId: string, upserts: RelationEntry[]): Promise<void> {
    if (upserts.length === 0) return;
    if (!inside(this.campaignDir(campaignId))) return this.transact(campaignId, () => this.upsertRelationsIncremental(campaignId, upserts));
    const indexPath = path.join(this.relationsDir(campaignId), 'index.json');
    type Index = { version?: number; totalRelations: number; entityShards: {id: string; count: number}[] };
    let index: Index | undefined = await exists(indexPath) ? JSON.parse(await readText(indexPath)) : undefined;
    if (index?.version !== 2) {
      await this.saveRelations(campaignId, await this.getRelations(campaignId));
      index = JSON.parse(await readText(indexPath)) as Index;
    }
    const counts = new Map(index.entityShards.map(row => [row.id, row.count]));
    let total = index.totalRelations;
    const now = new Date().toISOString();
    const byEntityDir = this.relationsByEntityDir(campaignId);
    await ensureDir(byEntityDir);

    const touchedEntityIds = new Set<string>();
    for (const r of upserts) {
      touchedEntityIds.add(r.fromId === 'player' ? 'player' : slugifyId(r.fromId, 'npc'));
      touchedEntityIds.add(r.toId === 'player' ? 'player' : slugifyId(r.toId, 'npc'));
    }

    for (const entityId of touchedEntityIds) {
      const shardPath = path.join(byEntityDir, `${entityId}.json`);
      const existing = (await exists(shardPath))
        ? (await readJsonFile(shardPath, RelationsFileSchema)).relations
        : [];
      const map = new Map<string, RelationEntry>(existing.map((r) => [`${r.fromId}__${r.toId}`, r]));
      for (const rel of upserts) {
        const fromSafe = rel.fromId === 'player' ? 'player' : slugifyId(rel.fromId, 'npc');
        const toSafe = rel.toId === 'player' ? 'player' : slugifyId(rel.toId, 'npc');
        if (fromSafe === entityId || toSafe === entityId) {
          if (fromSafe === entityId && !map.has(`${fromSafe}__${toSafe}`)) total++;
          map.set(`${fromSafe}__${toSafe}`, RelationEntrySchema.parse({ ...rel, fromId: fromSafe, toId: toSafe }));
        }
      }
      counts.set(entityId, map.size);
      await atomicWriteFile(
        shardPath,
        JSON.stringify({ relations: Array.from(map.values()), updatedAt: now }, null, 2)
      );
    }
    await atomicWriteFile(indexPath, JSON.stringify({
      version: 2, totalRelations: total, updatedAt: now,
      entityShards: Array.from(counts, ([id, count]) => ({ id, count })),
    }, null, 2));
  }

  // ====================
  // Seasons / Arcs / Episodes
  // ====================
  async listSeasons(campaignId: string): Promise<Season[]> {
    const base = path.join(this.campaignDir(campaignId), 'seasons');
    await ensureDir(base);
    const entries = await fs.readdir(base, { withFileTypes: true });
    const seasons: Season[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const p = path.join(base, entry.name, 'season.json');
      if (await exists(p)) {
        seasons.push(await readJsonFile(p, SeasonSchema));
      }
    }
    return seasons.sort((a, b) => a.number - b.number);
  }

  async getSeason(campaignId: string, seasonId: string): Promise<Season> {
    return readJsonFile(path.join(this.seasonDir(campaignId, seasonId), 'season.json'), SeasonSchema);
  }

  async saveSeason(campaignId: string, season: Season): Promise<Season> {
    const parsed = SeasonSchema.parse({ ...season, updatedAt: new Date().toISOString() });
    await atomicWriteFile(path.join(this.seasonDir(campaignId, parsed.id), 'season.json'), JSON.stringify(parsed, null, 2));
    return parsed;
  }

  async listArcs(campaignId: string, seasonId: string): Promise<Arc[]> {
    const base = path.join(this.seasonDir(campaignId, seasonId), 'arcs');
    if (!(await exists(base))) return [];
    const entries = await fs.readdir(base, { withFileTypes: true });
    const arcs: Arc[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const p = path.join(base, entry.name, 'arc.json');
      if (await exists(p)) {
        arcs.push(await readJsonFile(p, ArcSchema));
      }
    }
    return arcs.sort((a, b) => a.number - b.number);
  }

  async getArc(campaignId: string, seasonId: string, arcId: string): Promise<Arc> {
    return readJsonFile(path.join(this.arcDir(campaignId, seasonId, arcId), 'arc.json'), ArcSchema);
  }

  async saveArc(campaignId: string, arc: Arc): Promise<Arc> {
    const parsed = ArcSchema.parse({ ...arc, updatedAt: new Date().toISOString() });
    await atomicWriteFile(
      path.join(this.arcDir(campaignId, parsed.seasonId, parsed.id), 'arc.json'),
      JSON.stringify(parsed, null, 2)
    );
    return parsed;
  }

  async listEpisodes(campaignId: string, seasonId: string, arcId: string): Promise<Episode[]> {
    const base = path.join(this.arcDir(campaignId, seasonId, arcId), 'episodes');
    if (!(await exists(base))) return [];
    const entries = await fs.readdir(base, { withFileTypes: true });
    const episodes: Episode[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const p = path.join(base, entry.name, 'episode.json');
      if (await exists(p)) {
        episodes.push(await readJsonFile(p, EpisodeSchema));
      }
    }
    return episodes.sort((a, b) => a.number - b.number);
  }

  async getEpisode(campaignId: string, seasonId: string, arcId: string, episodeId: string): Promise<Episode> {
    return readJsonFile(path.join(this.episodeDir(campaignId, seasonId, arcId, episodeId), 'episode.json'), EpisodeSchema);
  }

  async saveEpisode(campaignId: string, episode: Episode): Promise<Episode> {
    const parsed = EpisodeSchema.parse({ ...episode, updatedAt: new Date().toISOString() });
    const epPath = path.join(this.episodeDir(campaignId, parsed.seasonId, parsed.arcId, parsed.id), 'episode.json');
    if (parsed.status !== 'completed') {
      const existingEp = (await exists(epPath)) ? await readJsonFile(epPath, EpisodeSchema) : null;
      const timeframeChanged =
        !existingEp ||
        existingEp.timeframe.startTime !== parsed.timeframe.startTime ||
        existingEp.timeframe.endLimit !== parsed.timeframe.endLimit;
      if (timeframeChanged) {
        const tlPath = path.join(this.worldDir(campaignId), 'timeline.json');
        if (await exists(tlPath)) {
          const tl = await this.getTimeline(campaignId);
          parsed.timeframe = anchorEpisodeTimeframe(tl, parsed.timeframe);
        }
      }
    }
    await atomicWriteFile(epPath, JSON.stringify(parsed, null, 2));
    return parsed;
  }

  async getTranscript(campaignId: string, seasonId: string, arcId: string, episodeId: string, lastLines?: number): Promise<TranscriptEntry[]> {
    const p = path.join(this.episodeDir(campaignId, seasonId, arcId, episodeId), 'transcript.jsonl');
    if (!(await exists(p))) return [];
    const raw = await readText(p, lastLines);
    const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
    return lines.slice(lastLines ? -lastLines : 0).map((line) => {
      try { return TranscriptEntrySchema.parse(JSON.parse(line)); }
      catch { throw new Error(`Transcrição inválida em ${episodeId}. Preserve o arquivo e confira a última gravação antes de continuar.`); }
    });
  }

  async appendTranscript(
    campaignId: string,
    seasonId: string,
    arcId: string,
    episodeId: string,
    entry: TranscriptEntry
  ): Promise<TranscriptEntry> {
    const parsed = TranscriptEntrySchema.parse(entry);
    const dir = this.episodeDir(campaignId, seasonId, arcId, episodeId);
    await ensureDir(dir);
    const p = path.join(dir, 'transcript.jsonl');
    await appendLine(p, `${JSON.stringify(parsed)}\n`);
    return parsed;
  }

  async replaceTranscript(
    campaignId: string,
    seasonId: string,
    arcId: string,
    episodeId: string,
    entries: TranscriptEntry[]
  ): Promise<TranscriptEntry[]> {
    const parsed = entries.map((e) => TranscriptEntrySchema.parse(e));
    const dir = this.episodeDir(campaignId, seasonId, arcId, episodeId);
    await ensureDir(dir);
    const p = path.join(dir, 'transcript.jsonl');
    const content = parsed.length > 0 ? `${parsed.map((e) => JSON.stringify(e)).join('\n')}\n` : '';
    await atomicWriteFile(p, content);
    return parsed;
  }

  async clearTurnReceipts(campaignId: string): Promise<void> {
    const dir = path.join(this.campaignDir(campaignId), '.rps', 'turns');
    if (!(await exists(dir))) return;
    const files = await names(dir);
    for (const file of files) {
      await removeFile(path.join(dir, file)).catch(() => {});
    }
  }

  async saveEpisodeSummary(
    campaignId: string,
    seasonId: string,
    arcId: string,
    episodeId: string,
    summaryMarkdown: string
  ): Promise<void> {
    const p = path.join(this.episodeDir(campaignId, seasonId, arcId, episodeId), 'summary.md');
    await atomicWriteFile(p, summaryMarkdown);
  }

  async getEpisodeSummary(
    campaignId: string,
    seasonId: string,
    arcId: string,
    episodeId: string
  ): Promise<string> {
    const p = path.join(this.episodeDir(campaignId, seasonId, arcId, episodeId), 'summary.md');
    if (!(await exists(p))) return '';
    return readText(p);
  }

  async saveEpisodeContext(
    campaignId: string,
    seasonId: string,
    arcId: string,
    episodeId: string,
    contextMarkdown: string
  ): Promise<void> {
    const p = path.join(this.episodeDir(campaignId, seasonId, arcId, episodeId), 'context.md');
    await atomicWriteFile(p, contextMarkdown);
  }

  async getEpisodeContext(
    campaignId: string,
    seasonId: string,
    arcId: string,
    episodeId: string
  ): Promise<string> {
    const p = path.join(this.episodeDir(campaignId, seasonId, arcId, episodeId), 'context.md');
    if (!(await exists(p))) return '';
    return readText(p);
  }

  async saveArcSummary(
    campaignId: string,
    seasonId: string,
    arcId: string,
    summaryMarkdown: string
  ): Promise<void> {
    const p = path.join(this.arcDir(campaignId, seasonId, arcId), 'summary.md');
    await atomicWriteFile(p, summaryMarkdown);
  }

  async getArcSummary(
    campaignId: string,
    seasonId: string,
    arcId: string
  ): Promise<string> {
    const p = path.join(this.arcDir(campaignId, seasonId, arcId), 'summary.md');
    if (!(await exists(p))) return '';
    return readText(p);
  }

  async saveArcCompactSummary(
    campaignId: string,
    seasonId: string,
    arcId: string,
    summaryMarkdown: string
  ): Promise<void> {
    const p = path.join(this.arcDir(campaignId, seasonId, arcId), 'summary_compact.md');
    await atomicWriteFile(p, summaryMarkdown);
  }

  async getArcCompactSummary(
    campaignId: string,
    seasonId: string,
    arcId: string
  ): Promise<string> {
    const p = path.join(this.arcDir(campaignId, seasonId, arcId), 'summary_compact.md');
    if (!(await exists(p))) return '';
    return readText(p);
  }

  async saveSeasonSummary(
    campaignId: string,
    seasonId: string,
    summaryMarkdown: string
  ): Promise<void> {
    const p = path.join(this.seasonDir(campaignId, seasonId), 'summary.md');
    await atomicWriteFile(p, summaryMarkdown);
  }

  async getSeasonSummary(
    campaignId: string,
    seasonId: string
  ): Promise<string> {
    const p = path.join(this.seasonDir(campaignId, seasonId), 'summary.md');
    if (!(await exists(p))) return '';
    return readText(p);
  }

  // ====================
  // Snapshot & Patch Applicators
  // ====================
  async getCampaignSnapshot(campaignId: string): Promise<CampaignSnapshot> {
    const [meta, player, worldState, timeline, characters, locations, lore, relations, seasonsRaw] = await Promise.all([
      this.getCampaignMeta(campaignId),
      this.getPlayer(campaignId),
      this.getWorldState(campaignId),
      this.getTimeline(campaignId),
      this.listCharacters(campaignId),
      this.listLocations(campaignId),
      this.listLoreDocuments(campaignId),
      this.getRelations(campaignId),
      this.listSeasons(campaignId),
    ]);

    const ruleSystem = await this.getRuleSystem(meta.ruleSystemId || meta.system);

    const seasons = await Promise.all(
      seasonsRaw.map(async (season) => {
        const arcsRaw = await this.listArcs(campaignId, season.id);
        const arcs = await Promise.all(
          arcsRaw.map(async (arc) => ({
            arc,
            episodes: await this.listEpisodes(campaignId, season.id, arc.id),
          }))
        );
        return { season, arcs };
      })
    );

    const { activeSeasonId: s, activeArcId: a, activeEpisodeId: e } = meta;
    // Original checkpoints wrote summary.md without a cursor. File dates can change when copied.
    const legacyCheckpoint = s && a && e && !(await this.readRecord(campaignId, 'checkpoints', [s, a, e].join('--')))
      ? (await this.getEpisodeSummary(campaignId, s, a, e)).trim() || undefined
      : undefined;
    return { meta, ruleSystem, player, worldState, timeline, characters, locations, lore, relations, seasons, legacyCheckpoint };
  }

  async applyScmUpdates(
    campaignId: string,
    seasonId: string,
    arcId: string,
    episodeId: string,
    scm: ScmUpdateOutput,
    episodeRelationTotals?: Record<
      string,
      { affinity: number; trust: number; tension: number; fear: number; respect: number; attachment: number }
    >
  ): Promise<{
    updatedCharacters: number;
    updatedLocations: number;
    updatedRelations: number;
    touchedMemoryCharIds: string[];
    appliedRelationDeltas: Record<
      string,
      { affinity: number; trust: number; tension: number; fear: number; respect: number; attachment: number }
    >;
  }> {
    const now = new Date().toISOString();
    await this.saveEpisodeSummary(campaignId, seasonId, arcId, episodeId, scm.summaryMarkdown);

    // Derive canonical in-world date stamp (e.g. "Dia 5 · 18/05/1996") so SCM memories never become dateless ("ontem" bug)
    let currentDayNum = 1;
    let currentDateLabel = '';
    let memoryDateTag = '';
    try {
      const tl = await this.getTimeline(campaignId);
      currentDayNum = tl.currentDay;
      const isoMatch = tl.currentDateISO.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      const brDate = isoMatch ? `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}` : tl.currentDateISO;
      currentDateLabel = `Dia ${tl.currentDay} · ${brDate}`;
      memoryDateTag = `[${currentDateLabel}]`;
    } catch {
      memoryDateTag = '';
    }
    const stampMemory = (entry: string): string => {
      const clean = entry.trim();
      if (!clean || !memoryDateTag) return clean;
      // Preserve entries that already start with an explicit bracketed date/era tag (e.g. "[Dia 3 · 16/05/1996]" or "[7-8 meses antes]")
      if (/^\[[^\]]+\]/.test(clean)) return clean;
      return `${memoryDateTag} ${clean}`;
    };

    // 1. Upsert locations FIRST so deduplicated/canonical location IDs are known before saving character currentLocationId!
    // Keep exact persisted IDs strictly separate from explicit alias IDs and unambiguous name lookups so
    // homonymous locations in different regions (e.g. "galpao" in Manhattan vs "galpao_brooklyn" in Brooklyn)
    // can NEVER shadow each other!
    const existingLocs = await this.listLocations(campaignId);
    const explicitLocationIdAliasMap = new Map<string, string>();
    const normLocName = (raw: string) =>
      raw
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
    const matchExistingLocation = (candId?: string, candName?: string, candRegionRaw?: string): LocationFile | undefined => {
      const slugCand = candId ? slugifyId(candId, 'loc') : '';
      if (slugCand) {
        // Priority 1: Exact persisted ID ALWAYS wins over any alias!
        const byId = existingLocs.find((loc) => loc.id === slugCand);
        if (byId) return byId;
        // Priority 2: Explicit non-existent ID alias resolved earlier in this batch
        const mapped = explicitLocationIdAliasMap.get(slugCand);
        if (mapped) {
          const byAlias = existingLocs.find((loc) => loc.id === mapped);
          if (byAlias) return byAlias;
        }
      }
      // Priority 3: Exact normalized name ONLY when unambiguous (unique match) and region doesn't conflict
      const normName = candName ? normLocName(candName) : '';
      if (normName.length >= 4) {
        const byExactName = existingLocs.filter((loc) => normLocName(loc.name) === normName);
        if (byExactName.length === 1) {
          const hit = byExactName[0];
          const candRegion = candRegionRaw ? normLocName(candRegionRaw) : '';
          const hitRegion = hit.region ? normLocName(hit.region) : '';
          if (
            !candRegion ||
            !hitRegion ||
            candRegion === hitRegion ||
            candRegion.includes(hitRegion) ||
            hitRegion.includes(candRegion)
          ) {
            return hit;
          }
        }
      }
      return undefined;
    };
    for (const l of scm.locationUpserts) {
      const rawLocSlug = l.id ? slugifyId(l.id, 'loc') : '';
      const matchedLoc = matchExistingLocation(l.id, l.name, l.region);
      const safeId = matchedLoc?.id ?? slugifyId(l.id || l.name, 'loc');
      // Only record explicit ID alias when l.id was deduplicated to a DIFFERENT canonical ID AND does not collide with any persisted location ID!
      if (rawLocSlug && rawLocSlug !== safeId && !existingLocs.some((loc) => loc.id === rawLocSlug)) {
        explicitLocationIdAliasMap.set(rawLocSlug, safeId);
      }
      const existing = matchedLoc ?? (await this.getLocation(campaignId, safeId));
      const nextSubLocations = [...(existing?.subLocations ?? [])];
      for (const subUp of l.subLocationUpserts ?? []) {
        const subId = slugifyId(subUp.id || subUp.name, 'sub');
        const subIdx = nextSubLocations.findIndex(
          (s) => s.id === subId || s.name.trim().toLowerCase() === subUp.name.trim().toLowerCase()
        );
        const prevSub = subIdx >= 0 ? nextSubLocations[subIdx] : undefined;
        const normKey = (s: string) => s.trim().toLowerCase().replace(/[.。;,\s]+$/g, '');
        const remObj = new Set((subUp.removeNotableObjects ?? []).map(normKey));
        const remOcc = new Set((subUp.removeTypicalOccupants ?? []).map(normKey));
        const mergedSub = {
          id: prevSub?.id ?? subId,
          name: subUp.name || prevSub?.name || subId,
          floorOrWing: subUp.floorOrWing ?? prevSub?.floorOrWing ?? '',
          accessLevel: subUp.accessLevel ?? prevSub?.accessLevel ?? 'public',
          status: subUp.status ?? prevSub?.status ?? 'intact',
          description: subUp.description ?? prevSub?.description ?? '',
          atmosphere: subUp.atmosphere ?? prevSub?.atmosphere ?? '',
          currentState: subUp.currentState ?? prevSub?.currentState ?? '',
          notableObjects: dedupeStrings([
            ...(prevSub?.notableObjects ?? []).filter((o) => !remObj.has(normKey(o))),
            ...(subUp.addNotableObjects ?? []),
          ]),
          typicalOccupants: dedupeStrings([
            ...(prevSub?.typicalOccupants ?? []).filter((o) => !remOcc.has(normKey(o))),
            ...(subUp.addTypicalOccupants ?? []),
          ]),
        };
        if (subIdx >= 0) {
          nextSubLocations[subIdx] = mergedSub;
        } else {
          nextSubLocations.push(mergedSub);
        }
      }
      const merged: LocationFile = {
        id: safeId,
        name: existing?.name || l.name || safeId,
        scope: l.scope ?? existing?.scope ?? 'canonical',
        category: l.category ?? existing?.category ?? 'other',
        region: l.region ?? existing?.region ?? '',
        controlledBy: l.controlledBy ?? existing?.controlledBy ?? '',
        accessLevel: l.accessLevel ?? existing?.accessLevel ?? 'public',
        status: l.status ?? existing?.status ?? 'intact',
        description: l.description ?? existing?.description ?? '',
        atmosphere: l.atmosphere ?? existing?.atmosphere ?? '',
        currentState: l.currentState ?? existing?.currentState ?? 'Ativo',
        features: dedupeStrings([...(existing?.features ?? []), ...(l.addFeatures ?? [])]),
        subLocations: nextSubLocations,
        hiddenCues: l.hiddenCues ?? existing?.hiddenCues ?? '',
        secrets: dedupeStrings([...(existing?.secrets ?? []), ...(l.addSecrets ?? [])]),
        connectedLocationIds: existing?.connectedLocationIds ?? [],
        notableFacts: dedupeStrings([...(existing?.notableFacts ?? []), ...l.addNotableFacts]),
        tags: existing?.tags ?? [],
        updatedAt: now,
      };
      const savedLoc = await this.saveLocation(campaignId, merged);
      const locIdx = existingLocs.findIndex((loc) => loc.id === savedLoc.id);
      if (locIdx >= 0) {
        existingLocs[locIdx] = savedLoc;
      } else {
        existingLocs.push(savedLoc);
      }
    }
    const resolveCharacterLocationId = (rawLocId?: string): string => {
      const trimmed = rawLocId?.trim() ?? '';
      if (!trimmed) return '';
      const slug = slugifyId(trimmed, 'loc');
      // Priority 1: Exact persisted location ID ALWAYS wins!
      const exactId = existingLocs.find((loc) => loc.id === slug || loc.id === trimmed);
      if (exactId) return exactId.id;
      // Priority 2: Explicit deduplicated alias ID from this batch
      const mapped = explicitLocationIdAliasMap.get(slug);
      if (mapped) return mapped;
      // Priority 3: Unambiguous name match ONLY (never guess between two homonymous locations!)
      const normRaw = normLocName(trimmed);
      if (normRaw.length >= 4) {
        const byExactName = existingLocs.filter((loc) => normLocName(loc.name) === normRaw);
        if (byExactName.length === 1) return byExactName[0].id;
      }
      return trimmed;
    };

    // 2. Upsert characters (match against existing roster first & resolve deduplicated currentLocationId!)
    const existingChars = await this.listCharacters(campaignId);
    const idAliasMap = new Map<string, string>();
    const touchedMemoryCharIds: string[] = [];
    for (const c of scm.characterUpserts) {
      const rawSlug = slugifyId(c.id || c.name, 'npc');
      const matched = matchExistingCharacter(existingChars, c.id, c.name);
      const safeId = matched?.id ?? rawSlug;
      if (rawSlug !== safeId) {
        idAliasMap.set(rawSlug, safeId);
      }
      const existing = matched ?? (await this.getCharacter(campaignId, safeId));
      const stampedMemories = c.addMemories.map(stampMemory).filter(Boolean);
      const resolvedLocId =
        c.currentLocationId !== undefined
          ? resolveCharacterLocationId(c.currentLocationId)
          : (existing?.currentLocationId ?? '');
      const merged: CharacterFile = {
        id: safeId,
        name: existing?.name || c.name || safeId,
        role: c.role ?? existing?.role ?? 'NPC',
        tier: existing?.tier ?? 'secondary',
        origin: existing?.origin ?? 'ai_original',
        sourceUrl: existing?.sourceUrl ?? '',
        portraitUrl: existing?.portraitUrl ?? '',
        powersOrTraits: existing?.powersOrTraits ?? '',
        weaknesses: existing?.weaknesses ?? '',
        status: c.status ?? existing?.status ?? 'active',
        subStatus: c.subStatus ?? existing?.subStatus ?? 'available',
        subStatusNote: c.subStatusNote ?? existing?.subStatusNote ?? '',
        currentLocationId: resolvedLocId,
        // Protect permanent physical appearance & core personality of existing characters from transient scene overwrites
        appearance: existing?.appearance?.trim() ? existing.appearance : (c.appearance?.trim() ?? ''),
        personality: existing?.personality?.trim() ? existing.personality : (c.personality?.trim() ?? ''),
        speechStyle: existing?.speechStyle ?? '',
        exampleDialogue: existing?.exampleDialogue ?? '',
        backstory: existing?.backstory ?? '',
        actingSubtext: c.actingSubtext ?? existing?.actingSubtext ?? '',
        goals: dedupeStrings([...(existing?.goals ?? []), ...c.addGoals]),
        secrets: dedupeStrings([...(existing?.secrets ?? []), ...c.addSecrets]),
        memories: dedupeStrings([...(existing?.memories ?? []), ...stampedMemories]),
        mediumTermMemorySummary: existing?.mediumTermMemorySummary,
        longTermMemorySummary: existing?.longTermMemorySummary,
        memoryDigestCount: existing?.memoryDigestCount,
        tags: existing?.tags ?? [],
        updatedAt: now,
      };
      const savedChar = await this.saveCharacter(campaignId, merged);
      const existingIdx = existingChars.findIndex((ch) => ch.id === savedChar.id);
      if (existingIdx >= 0) {
        existingChars[existingIdx] = savedChar;
      } else {
        existingChars.push(savedChar);
      }
      if (stampedMemories.length > 0 && !touchedMemoryCharIds.includes(savedChar.id)) {
        touchedMemoryCharIds.push(savedChar.id);
      }
    }

    // 3. Upsert relations sequentially per directed pair, enforcing episode caps against LIVE clamped state per step!
    const MAX_POS_EPISODE_GAIN = 3;
    const MAX_NEG_EPISODE_RELIEF = -3;
    const capStepPositive = (curEpTotal: number, rawDelta: number): number => {
      if (rawDelta <= 0) return rawDelta;
      return Math.min(rawDelta, Math.max(0, MAX_POS_EPISODE_GAIN - curEpTotal));
    };
    const capStepRelief = (curEpTotal: number, rawDelta: number): number => {
      if (rawDelta >= 0) return rawDelta;
      return Math.max(rawDelta, Math.min(0, MAX_NEG_EPISODE_RELIEF - curEpTotal));
    };
    const resolveRelEntityId = (rawId: string): string => {
      if (rawId === 'player') return 'player';
      const slug = slugifyId(rawId, 'npc');
      const mapped = idAliasMap.get(slug);
      if (mapped) return mapped;
      const matched = matchExistingCharacter(existingChars, rawId);
      return matched?.id ?? slug;
    };
    const appliedRelationDeltas: Record<
      string,
      { affinity: number; trust: number; tension: number; fear: number; respect: number; attachment: number }
    > = {};
    let updatedRelationsCount = 0;
    if (scm.relationUpserts.length > 0) {
      const involvedIds = new Set<string>();
      for (const r of scm.relationUpserts) {
        involvedIds.add(resolveRelEntityId(r.fromId));
        involvedIds.add(resolveRelEntityId(r.toId));
      }
      const existingSubset = await this.getRelationsForEntities(campaignId, Array.from(involvedIds));
      const initialByPair = new Map<string, RelationEntry>();
      const runningByPair = new Map<string, RelationEntry>();
      for (const rel of existingSubset) {
        const pairKey = `${rel.fromId}__${rel.toId}`;
        initialByPair.set(pairKey, rel);
        runningByPair.set(pairKey, rel);
      }
      const touchedPairKeys = new Set<string>();

      for (const r of scm.relationUpserts) {
        const fromId = resolveRelEntityId(r.fromId);
        const toId = resolveRelEntityId(r.toId);
        const pairKey = `${fromId}__${toId}`;
        const deltaKey = `${fromId.toLowerCase()}->${toId.toLowerCase()}`;
        const prev = runningByPair.get(pairKey);

        const epBudget = episodeRelationTotals
          ? (episodeRelationTotals[deltaKey] ??= {
              affinity: 0,
              trust: 0,
              tension: 0,
              fear: 0,
              respect: 0,
              attachment: 0,
            })
          : null;

        const affStep = epBudget ? capStepPositive(epBudget.affinity, r.affinityDelta ?? 0) : (r.affinityDelta ?? 0);
        const truStep = epBudget ? capStepPositive(epBudget.trust, r.trustDelta) : r.trustDelta;
        const resStep = epBudget ? capStepPositive(epBudget.respect, r.respectDelta ?? 0) : (r.respectDelta ?? 0);
        const attStep = epBudget ? capStepPositive(epBudget.attachment, r.attachmentDelta ?? 0) : (r.attachmentDelta ?? 0);
        const tenStep = epBudget ? capStepRelief(epBudget.tension, r.tensionDelta) : r.tensionDelta;
        const feaStep = epBudget ? capStepRelief(epBudget.fear, r.fearDelta ?? 0) : (r.fearDelta ?? 0);

        const prevBaseAff = prev?.baseAffinity ?? prev?.affinity ?? 0;
        const prevTru = prev?.trust ?? 0;
        const prevTen = prev?.tension ?? 0;
        const prevFea = prev?.fear ?? 0;
        const prevRes = prev?.respect ?? 0;
        const prevAtt = prev?.attachment ?? 0;

        const isRomantic = prev ? (r.isRomantic ?? prev.isRomantic ?? false) : Boolean(r.isRomantic);
        const nextFear = clamp(prevFea + feaStep, 0, 10);
        const nextAttachment = clampAttachment(prevAtt + attStep, isRomantic);
        const nextBaseAffinity = clamp(prevBaseAff + affStep, -10, 10);
        const nextAffinity = clampAffinityByFear(nextBaseAffinity, nextFear);
        const nextTrust = clamp(prevTru + truStep, -10, 10);
        const nextTension = clamp(prevTen + tenStep, 0, 10);
        const nextRespect = clamp(prevRes + resStep, -10, 10);

        if (epBudget) {
          epBudget.affinity += nextBaseAffinity - prevBaseAff;
          epBudget.trust += nextTrust - prevTru;
          epBudget.tension += nextTension - prevTen;
          epBudget.fear += nextFear - prevFea;
          epBudget.respect += nextRespect - prevRes;
          epBudget.attachment += nextAttachment - prevAtt;
        }

        if (prev) {
          runningByPair.set(pairKey, {
            ...prev,
            label: r.label ?? prev.label,
            baseAffinity: nextBaseAffinity,
            affinity: nextAffinity,
            trust: nextTrust,
            tension: nextTension,
            fear: nextFear,
            respect: nextRespect,
            attachment: nextAttachment,
            isRomantic: isRomantic || nextAttachment > 10,
            summary: r.summary ?? prev.summary,
            history: r.addHistory ? dedupeStrings([...prev.history, r.addHistory]) : prev.history,
            updatedAt: now,
          });
        } else {
          runningByPair.set(pairKey, {
            id: `rel_${crypto.randomUUID().slice(0, 6)}`,
            fromId,
            toId,
            label: r.label ?? 'Conhecido',
            baseAffinity: nextBaseAffinity,
            affinity: nextAffinity,
            trust: nextTrust,
            tension: nextTension,
            fear: nextFear,
            respect: nextRespect,
            attachment: nextAttachment,
            isRomantic: isRomantic || nextAttachment > 10,
            summary: r.summary ?? '',
            history: r.addHistory ? [r.addHistory] : [],
            updatedAt: now,
          });
        }
        touchedPairKeys.add(pairKey);
      }

      const finalEntries: RelationEntry[] = [];
      for (const pairKey of touchedPairKeys) {
        const finalRel = runningByPair.get(pairKey)!;
        const initRel = initialByPair.get(pairKey);
        finalEntries.push(finalRel);
        const deltaKey = `${finalRel.fromId.toLowerCase()}->${finalRel.toId.toLowerCase()}`;
        appliedRelationDeltas[deltaKey] = {
          affinity: (finalRel.affinity ?? 0) - (initRel?.affinity ?? 0),
          trust: finalRel.trust - (initRel?.trust ?? 0),
          tension: finalRel.tension - (initRel?.tension ?? 0),
          fear: (finalRel.fear ?? 0) - (initRel?.fear ?? 0),
          respect: (finalRel.respect ?? 0) - (initRel?.respect ?? 0),
          attachment: (finalRel.attachment ?? 0) - (initRel?.attachment ?? 0),
        };
      }
      updatedRelationsCount = finalEntries.length;
      await this.upsertRelationsIncremental(campaignId, finalEntries);
    }

    // 4. Apply non-destructive narrative player updates (+ structured Latest Day direct memories & fuzzy condition cleanup)
    const player = await this.getPlayer(campaignId);
    const pu = scm.playerUpdates;
    if (pu) {
      if (pu.addNotes.length > 0) {
        const cleanNotes = pu.addNotes.map((n) => n.trim()).filter(Boolean);
        if (cleanNotes.length > 0) {
          player.latestDayNumber = player.latestDayNumber ?? currentDayNum;
          player.latestDayDateLabel = player.latestDayDateLabel || currentDateLabel || `Dia ${currentDayNum}`;
          player.latestDayMemories = dedupeStrings([...(player.latestDayMemories ?? []), ...cleanNotes]);
        }
      }
      if (pu.addInventory.length > 0) {
        player.inventory = dedupeStrings([...player.inventory, ...pu.addInventory]);
      }
      if (pu.removeInventory.length > 0) {
        const remList = pu.removeInventory.map((s) => s.trim().toLowerCase()).filter(Boolean);
        player.inventory = player.inventory.filter((item) => {
          const low = item.trim().toLowerCase();
          return !remList.some((r) => low === r || (r.length >= 6 && low.includes(r)));
        });
      }
      if (pu.addConditions.length > 0) {
        player.conditions = dedupeStrings([...player.conditions, ...pu.addConditions]);
      }
      if (pu.removeConditions.length > 0) {
        const remList = pu.removeConditions.map((s) => s.trim().toLowerCase()).filter(Boolean);
        player.conditions = player.conditions.filter((c) => {
          const low = c.trim().toLowerCase();
          return !remList.some((r) => low === r || (r.length >= 8 && (low.includes(r) || r.includes(low))));
        });
      }
      await this.savePlayer(campaignId, player);
    }

    return {
      updatedCharacters: scm.characterUpserts.length,
      updatedLocations: scm.locationUpserts.length,
      updatedRelations: updatedRelationsCount,
      touchedMemoryCharIds,
      appliedRelationDeltas,
    };
  }

  async applyKeeperUpdates(
    campaignId: string,
    seasonId: string,
    arcId: string,
    episodeId: string,
    keeper: KeeperUpdateOutput
  ): Promise<{ timeline: Timeline; worldState: WorldState }> {
    const now = new Date().toISOString();
    const [timeline, worldState] = await Promise.all([
      this.getTimeline(campaignId),
      this.getWorldState(campaignId),
    ]);

    Object.assign(timeline, applyKeeperTime(timeline, keeper.newDay, keeper.newTimeOfDay));

    for (const ev of keeper.timelineEvents) {
      timeline.events.push({
        id: `evt_${crypto.randomUUID().slice(0, 8)}`,
        inWorldTime: ev.inWorldTime,
        day: ev.day,
        isPreCampaign: false,
        title: ev.title,
        description: ev.description,
        episodeId,
        arcId,
        seasonId,
        involvedIds: ev.involvedIds,
        createdAt: now,
      });
    }

    // Mark scheduled events that occurred during the episode as completed
    if (keeper.completedScheduledEventIds?.length) {
      const doneSet = new Set(keeper.completedScheduledEventIds.map((id) => id.trim()));
      for (const se of timeline.scheduledEvents) {
        if (doneSet.has(se.id)) {
          se.status = 'completed';
        }
      }
    }

    // Auto-register any new dated commitments/events captured by the Keeper (deduplicated)
    for (const incoming of keeper.scheduledEventsToAdd ?? []) {
      const resolved = resolveScheduledEventTiming(timeline, incoming);
      const normTitle = incoming.title.trim().toLowerCase();
      const duplicate = timeline.scheduledEvents.some(
        (existing) =>
          existing.status === 'pending' &&
          (existing.title.trim().toLowerCase() === normTitle ||
            (existing.targetDay === resolved.targetDay &&
              (existing.title.trim().toLowerCase().includes(normTitle) ||
                normTitle.includes(existing.title.trim().toLowerCase()))))
      );
      if (!duplicate) {
        timeline.scheduledEvents.push({
          id: `sched_${crypto.randomUUID().slice(0, 8)}`,
          title: incoming.title.trim(),
          description: incoming.description.trim(),
          targetDateISO: resolved.targetDateISO,
          targetDay: resolved.targetDay,
          targetTime: incoming.targetTime.trim(),
          locationName: incoming.locationName.trim(),
          priority: incoming.priority ?? 'mandatory',
          visibility: 'public',
          source: 'keeper_auto',
          sourceMessageId: '',
          status: 'pending',
          createdAt: now,
        });
      }
    }

    if (keeper.worldSummary) worldState.summary = keeper.worldSummary;
    if (keeper.activeLocationId) worldState.activeLocationId = slugifyId(keeper.activeLocationId, 'loc');

    const removeSet = new Set(keeper.removeActiveFacts.map((s) => s.toLowerCase()));
    worldState.activeFacts = dedupeStrings([
      ...worldState.activeFacts.filter((f) => !removeSet.has(f.toLowerCase())),
      ...keeper.addActiveFacts,
    ]);

    for (const cu of keeper.clockUpdates) {
      const safeClockId = slugifyId(cu.id, 'clock');
      const existing = worldState.clocks.find((c) => c.id === safeClockId);
      if (existing) {
        existing.current = clamp(existing.current + cu.delta, 0, existing.max);
        if (existing.current >= existing.max) {
          existing.status = 'triggered';
        }
        if (cu.description) existing.description = cu.description;
        if (cu.consequence) existing.consequence = cu.consequence;
      } else if (cu.name) {
        const maxVal = cu.max ?? 6;
        const currVal = clamp(cu.delta, 0, maxVal);
        worldState.clocks.push({
          id: safeClockId,
          name: cu.name,
          current: currVal,
          max: maxVal,
          description: cu.description ?? '',
          consequence: cu.consequence ?? '',
          status: currVal >= maxVal ? 'triggered' : 'active',
        });
      }
    }

    worldState.continuityBrief = keeper.continuityBrief;
    worldState.continuityAlerts = keeper.continuityAlerts;

    const [savedTimeline, savedWorldState] = await Promise.all([
      this.saveTimeline(campaignId, timeline),
      this.saveWorldState(campaignId, worldState),
    ]);
    return { timeline: savedTimeline, worldState: savedWorldState };
  }

  async applyWorldRegeneration(
    campaignId: string,
    trigger: WorldTurnTrigger,
    triggerContext: string,
    regen: WorldRegenerationOutput,
    opts?: { preserveContinuityBrief?: boolean }
  ): Promise<{ report: WorldTurnReport; worldState: WorldState; timeline: Timeline }> {
    const now = new Date().toISOString();
    const [worldState, currentTimeline] = await Promise.all([
      this.getWorldState(campaignId),
      this.getTimeline(campaignId),
    ]);

    // 1. Advance timeline by timePassedDays if > 0
    let timeline = currentTimeline;
    if (regen.timePassedDays > 0) {
      timeline = advanceTimelineClock(
        currentTimeline,
        regen.timePassedDays * 24 * 60,
        `World Turn (${regen.timePassedLabel})`
      );
    }

    // 2. Build & append WorldTurnReport
    const report: WorldTurnReport = {
      id: `wturn_${crypto.randomUUID().slice(0, 8)}`,
      trigger,
      headline: regen.headline,
      timePassedLabel: regen.timePassedLabel,
      timePassedDays: regen.timePassedDays,
      triggerContext,
      events: regen.events.map((ev, idx) => ({
        id: `wevt_${idx + 1}_${crypto.randomUUID().slice(0, 6)}`,
        factionId: ev.factionId ? slugifyId(ev.factionId, 'fac') : '',
        actorName: ev.actorName,
        impactLevel: ev.impactLevel,
        scope: ev.scope,
        title: ev.title,
        description: ev.description,
        howTheyViewPlayer: ev.howTheyViewPlayer,
      })),
      createdAt: now,
    };

    worldState.worldTurns = [report, ...worldState.worldTurns].slice(0, 30);

    // 3. Apply Faction updates
    for (const fu of regen.factionUpdates) {
      const targetId = slugifyId(fu.factionId, 'fac');
      const existing = worldState.factions.find(
        (f) => f.id === targetId || f.name.toLowerCase() === fu.factionId.toLowerCase()
      );
      if (existing) {
        existing.power = clamp(existing.power + fu.powerDelta, 1, 10);
        existing.influence = clamp(existing.influence + fu.influenceDelta, 0, 10);
        if (fu.newStanceTowardPlayer) existing.stanceTowardPlayer = fu.newStanceTowardPlayer;
        if (fu.newLeader?.trim()) existing.leader = fu.newLeader.trim();
        if (fu.newGoal) existing.currentGoal = fu.newGoal;
        if (fu.newActivity) existing.currentActivity = fu.newActivity;
        if (fu.reactionToPlayer) existing.reactionToPlayer = fu.reactionToPlayer;
        if (fu.addRecentEvent) {
          existing.recentEvents = dedupeStrings([fu.addRecentEvent, ...existing.recentEvents]).slice(0, 12);
        }
      }
    }

    // 4. Update NPC memories & goals on disk
    for (const cm of regen.characterMemoryUpdates) {
      const safeId = slugifyId(cm.characterId, 'npc');
      const ch = await this.getCharacter(campaignId, safeId);
      if (ch) {
        ch.memories = dedupeStrings([...ch.memories, cm.addMemory]);
        if (cm.newGoal) ch.goals = dedupeStrings([cm.newGoal, ...ch.goals]);
        await this.saveCharacter(campaignId, ch);
      }
    }

    // 5. Record major events into canonical Timeline
    for (const ev of report.events.filter((e) => e.scope !== 'personal')) {
      timeline.events.push({
        id: `evt_${crypto.randomUUID().slice(0, 8)}`,
        inWorldTime: timeline.currentInWorldDate,
        day: timeline.currentDay,
        isPreCampaign: false,
        title: `[Mundo] ${ev.actorName}: ${ev.title}`,
        description: ev.description,
        involvedIds: ev.factionId ? [ev.factionId] : [],
        createdAt: now,
      });
    }

    if (regen.updatedWorldSummary) worldState.summary = regen.updatedWorldSummary;
    if (!opts?.preserveContinuityBrief || !worldState.continuityBrief.trim()) {
      worldState.continuityBrief = regen.updatedContinuityBrief;
    }
    worldState.activeFacts = dedupeStrings([...worldState.activeFacts, ...regen.addPublicFacts]).slice(-25);

    const [savedWorldState, savedTimeline] = await Promise.all([
      this.saveWorldState(campaignId, worldState),
      this.saveTimeline(campaignId, timeline),
    ]);

    return { report, worldState: savedWorldState, timeline: savedTimeline };
  }
}

function dedupeStrings(arr: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of arr) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase().replace(/[.。;,\s]+$/g, '');
    if (!seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
    }
  }
  return out;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}
