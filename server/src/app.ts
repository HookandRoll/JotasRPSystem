import express, { type Request, type Response } from 'express';
import { checkpointCommand, closeCommand, EpisodeVersionSchema, playCommand } from './agents/gameCommands.js';
import { CampaignBusy } from './storage/campaignTransaction.js';
import { localAccess, campaignAccess } from './localAccess.js';
import { publicSettings, mergeSettings, mergeAgent } from './storage/secrets.js';
import { activateEpisode } from './agents/seasonLifecycle.js';
import crypto from 'node:crypto';
import { z } from 'zod';
import {
  AgentModelConfigSchema,
  AgentRoleSchema,
  AppSettingsSchema,
  BestiaryEntrySchema,
  CampaignSystemSchema,
  CharacterFileSchema,
  CharacterStatusSchema,
  CharacterSubStatusSchema,
  CharacterTierSchema,
  CombatTargetTrackerSchema,
  FactionStateSchema,
  LocationFileSchema,
  LoreDocumentSchema,
  PlayerSheetSchema,
  PlotSeedSchema,
  RelationsFileSchema,
  RuleSystemDefinitionSchema,
  SceneModeSchema,
  ScheduledEventSchema,
  SubLocationSchema,
  ThreatTierSchema,
  TimelineSchema,
  WorldHistoryEventSchema,
  WorldStateSchema,
  WorldTurnTriggerSchema,
} from '@rps/shared';
import fs from 'node:fs/promises';
import { FileMemoryStore, slugifyId } from './storage/fileStore.js';
import { fetchUrlAsContext, parseUploadedFile } from './storage/contextIngest.js';
import {
  generatePortraitImage,
  parseDataUrlImage,
  type PortraitSubject,
} from './storage/portraitEngine.js';
import { advanceTimelineClock, diffDaysIso, formatInWorldDate, remainingMinutes, resolveScheduledEventTiming, shiftTimelineClock } from './rules/timeEngine.js';
import { AgentOrchestrator } from './agents/orchestrator.js';
import { RollSession } from './rules/rollSession.js';
import { SpendXpActionSchema, spendPlayerXp } from './rules/xpEngine.js';
import { getCliAvailability, testAgentConnection } from './llm/llmClient.js';

function sendSse(res: Response, event: string, data: unknown) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function getParam(req: Request, key: string): string {
  const val = req.params[key];
  return Array.isArray(val) ? val[0] : val;
}

export function createApp(store: FileMemoryStore) {
  const app = express();
  const rolls = new RollSession(store);
  const orchestrator = new AgentOrchestrator(store);

  localAccess(app);
  app.use(express.json({ limit: '50mb' }));
  campaignAccess(app, store);

  app.get('/api/health', async (_req, res) => {
    const cliAvailability = await getCliAvailability();
    res.json({ ok: true, timestamp: new Date().toISOString(), cliAvailability });
  });

  // ========================
  // Settings (4 Agents)
  // ========================
  app.get('/api/settings', async (_req, res, next) => {
    try {
      res.json(publicSettings(await store.getSettings()));
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/settings', async (req, res, next) => {
    try {
      const parsed = AppSettingsSchema.parse(req.body);
      res.json(publicSettings(await store.saveSettings(mergeSettings(parsed, await store.getSettings()))));
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/settings/test-agent', async (req, res, next) => {
    try {
      const role = AgentRoleSchema.parse(req.body.role);
      const cfg = mergeAgent(AgentModelConfigSchema.parse(req.body), (await store.getSettings()).agents[role], role);
      const result = await testAgentConnection(cfg);
      res.json({ ...result, message: result.ok ? 'Conexão confirmada.' : 'Falha de conexão. Verifique o modelo, o endereço e a credencial.' });
    } catch (err) {
      next(err);
    }
  });

  // ========================
  // Custom & Built-in Rule Systems
  // ========================
  app.get('/api/rule-systems', async (_req, res, next) => {
    try {
      res.json(await store.listRuleSystems());
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/rule-systems', async (req, res, next) => {
    try {
      const raw = req.body as Record<string, unknown>;
      const id = raw.id ? slugifyId(String(raw.id), 'sys') : slugifyId(String(raw.name ?? 'sistema'), 'sys');
      const parsed = RuleSystemDefinitionSchema.parse({
        ...raw,
        id,
        updatedAt: new Date().toISOString(),
      });
      res.status(201).json(await store.saveRuleSystem(parsed));
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/rule-systems/:id/clone', async (req, res, next) => {
    try {
      const { name } = z.object({ name: z.string().min(1) }).parse(req.body);
      res.status(201).json(await store.cloneRuleSystem(getParam(req, 'id'), name));
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/rule-systems/:id', async (req, res, next) => {
    try {
      await store.deleteRuleSystem(getParam(req, 'id'));
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  // ========================
  // Global Agnostic Locations Library (`data/locations/`)
  // ========================
  app.get('/api/locations/library', async (_req, res, next) => {
    try {
      res.json(await store.listGlobalLocations());
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/locations/library', async (req, res, next) => {
    try {
      const raw = req.body as Record<string, unknown>;
      const id = raw.id
        ? slugifyId(String(raw.id), 'agnostic')
        : slugifyId(`agnostic_${String(raw.name ?? 'local')}`, 'agnostic');
      const parsed = LocationFileSchema.parse({
        ...raw,
        id,
        scope: 'agnostic',
        updatedAt: new Date().toISOString(),
      });
      res.status(201).json(await store.saveGlobalLocation(parsed));
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/locations/library/:locId', async (req, res, next) => {
    try {
      await store.deleteGlobalLocation(getParam(req, 'locId'));
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  // ========================
  // Context Ingest (URL / File) & AI Cast Generator
  // ========================
  app.post('/api/ingest/url', async (req, res, next) => {
    try {
      const { url } = z.object({ url: z.string().min(4) }).parse(req.body);
      res.json(await fetchUrlAsContext(url));
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/ingest/file', async (req, res, next) => {
    try {
      const { filename, content } = z
        .object({ filename: z.string().min(1), content: z.string().min(1) })
        .parse(req.body);
      res.json(parseUploadedFile(filename, content));
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/ai/generate-cast', async (req, res, next) => {
    try {
      const body = z
        .object({
          universe: z.string().default('Original'),
          genre: z.string().default('Ação / Aventura'),
          premise: z.string().default(''),
          existingNames: z.array(z.string()).default([]),
          loreSnippets: z.array(z.string()).default([]),
          counts: z.record(CharacterTierSchema, z.number().int().min(0).max(8)).default({}),
          directive: z.string().optional(),
        })
        .parse(req.body);
      res.json(await orchestrator.generateOriginalCast(body));
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/ai/propose-network', async (req, res, next) => {
    try {
      const body = z
        .object({
          universe: z.string().default('Original'),
          genre: z.string().default('Ação / Aventura'),
          premise: z.string().default(''),
          playerName: z.string().default('Protagonista'),
          startEraLabel: z.string().optional(),
          startDateISO: z.string().optional(),
          worldHistory: z.array(WorldHistoryEventSchema).default([]),
          cast: z
            .array(
              z.object({
                name: z.string().min(1),
                role: z.string().default('NPC'),
                tier: CharacterTierSchema.default('secondary'),
                personality: z.string().optional(),
              })
            )
            .default([]),
          loreSnippets: z.array(z.string()).default([]),
          existingFactionNames: z.array(z.string()).default([]),
        })
        .parse(req.body);
      res.json(await orchestrator.proposeFactionsAndNetwork(body));
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/campaigns/:id/world/regenerate', async (req, res, next) => {
    try {
      const body = z
        .object({
          trigger: WorldTurnTriggerSchema.default('manual'),
          recentOutcomeSummary: z.string().optional(),
          timePassedHint: z.string().optional(),
          playerNote: z.string().optional(),
          maxTimePassedDays: z.number().int().min(0).max(365).optional(),
          preserveContinuityBrief: z.boolean().optional(),
        })
        .parse(req.body ?? {});
      res.json(await orchestrator.runWorldStateRegenerator(getParam(req, 'id'), body));
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/campaigns/:id/factions', async (req, res, next) => {
    try {
      const campaignId = getParam(req, 'id');
      const raw = req.body as Record<string, unknown>;
      const id = raw.id ? slugifyId(String(raw.id), 'fac') : slugifyId(String(raw.name ?? 'faccao'), 'fac');
      const parsed = FactionStateSchema.parse({ ...raw, id });
      const ws = await store.getWorldState(campaignId);
      const idx = ws.factions.findIndex((f) => f.id === parsed.id);
      if (idx >= 0) {
        ws.factions[idx] = parsed;
      } else {
        ws.factions.push(parsed);
      }
      await store.saveWorldState(campaignId, ws);
      res.status(201).json(parsed);
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/campaigns/:id/factions/:factionId', async (req, res, next) => {
    try {
      const campaignId = getParam(req, 'id');
      const factionId = getParam(req, 'factionId');
      const ws = await store.getWorldState(campaignId);
      ws.factions = ws.factions.filter((f) => f.id !== factionId);
      await store.saveWorldState(campaignId, ws);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  // ========================
  // Portraits ("Cabeças"): Upload, Static Serve & Batch Generation (CLI / Stylized)
  // ========================
  app.get('/api/campaigns/:id/portraits/:filename', async (req, res, next) => {
    try {
      const filePath = store.getPortraitFilePath(getParam(req, 'id'), getParam(req, 'filename'));
      const data = await fs.readFile(filePath);
      const lower = filePath.toLowerCase();
      const mime = lower.endsWith('.svg')
        ? 'image/svg+xml'
        : lower.endsWith('.jpg') || lower.endsWith('.jpeg')
          ? 'image/jpeg'
          : lower.endsWith('.webp')
            ? 'image/webp'
            : 'image/png';
      res.setHeader('Content-Type', mime);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.send(data);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/campaigns/:id/portraits/upload', async (req, res, next) => {
    try {
      const campaignId = getParam(req, 'id');
      const body = z
        .object({
          targetType: z.enum(['player', 'character']),
          targetId: z.string().optional(),
          name: z.string().default('portrait'),
          dataUrl: z.string().min(10),
        })
        .parse(req.body);

      const { buffer, ext } = parseDataUrlImage(body.dataUrl);
      const portraitUrl = await store.savePortraitFile(campaignId, body.name, buffer, ext);

      if (body.targetType === 'player') {
        const player = await store.getPlayer(campaignId);
        player.portraitUrl = portraitUrl;
        await store.savePlayer(campaignId, player);
      } else if (body.targetId) {
        const ch = await store.getCharacter(campaignId, body.targetId);
        if (ch) {
          ch.portraitUrl = portraitUrl;
          await store.saveCharacter(campaignId, ch);
        }
      }

      res.status(201).json({ portraitUrl });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/portraits/generate-batch', async (req, res, next) => {
    try {
      const body = z
        .object({
          campaignId: z.string().optional(),
          mode: z.enum(['auto', 'agy_cli', 'stylized_svg']).default('stylized_svg'),
          subjects: z
            .array(
              z.object({
                id: z.string().optional(),
                targetType: z.enum(['player', 'character']).default('character'),
                name: z.string().min(1),
                role: z.string().optional(),
                tier: z.enum(['secondary', 'tertiary', 'villain', 'ally', 'neutral', 'player']).optional(),
                universe: z.string().optional(),
                appearance: z.string().optional(),
                powersOrTraits: z.string().optional(),
              })
            )
            .min(1),
        })
        .parse(req.body);

      const agyBin = process.env.RPS_AGY_PATH || 'agy';

      const results: Array<{
        id?: string;
        name: string;
        portraitUrl: string;
        engineUsed: string;
        prompt: string;
      }> = [];

      for (const subj of body.subjects) {
        const generated = await generatePortraitImage(subj as PortraitSubject, body.mode, agyBin);
        let portraitUrl: string;

        if (body.campaignId) {
          portraitUrl = await store.savePortraitFile(
            body.campaignId,
            subj.name,
            generated.buffer,
            generated.ext
          );
          if (subj.targetType === 'player') {
            const player = await store.getPlayer(body.campaignId);
            player.portraitUrl = portraitUrl;
            await store.savePlayer(body.campaignId, player);
          } else if (subj.id) {
            const ch = await store.getCharacter(body.campaignId, subj.id);
            if (ch) {
              ch.portraitUrl = portraitUrl;
              await store.saveCharacter(body.campaignId, ch);
            }
          }
        } else {
          portraitUrl = `data:${generated.mimeType};base64,${generated.buffer.toString('base64')}`;
        }

        results.push({
          id: subj.id,
          name: subj.name,
          portraitUrl,
          engineUsed: generated.engineUsed,
          prompt: generated.prompt,
        });
      }

      res.json({ results });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/campaigns/:id/clock/advance', async (req, res, next) => {
    try {
      const campaignId = getParam(req, 'id');
      const body = z
        .object({
          deltaMinutes: z.number().int().min(-43200).max(43200).optional(),
          reason: z.string().default('Ajuste manual'),
          locationName: z.string().optional(),
          setDateISO: z.string().date().optional(),
          setHour: z.number().int().min(0).max(23).optional(),
          setMinute: z.number().int().min(0).max(59).optional(),
        })
        .parse(req.body ?? {});

      const saved = await store.transact(campaignId, async () => {
        let timeline = await store.getTimeline(campaignId);
        const { activeSeasonId: s, activeArcId: a, activeEpisodeId: e } = await store.getCampaignMeta(campaignId);

        if (body.setDateISO || body.setHour !== undefined || body.setMinute !== undefined) {
          const dateISO = body.setDateISO ?? timeline.currentDateISO;
          const diff = diffDaysIso(timeline.startDateISO, dateISO);
          const nextDay = diff !== null ? Math.max(1, 1 + diff) : timeline.currentDay;
          const hour = body.setHour ?? timeline.currentHour;
          const minute = body.setMinute ?? timeline.currentMinute;
          const hh = String(hour).padStart(2, '0');
          const mm = String(minute).padStart(2, '0');
          timeline = {
            ...timeline,
            calendarLabel: `Dia ${nextDay}`,
            currentDay: nextDay,
            currentDateISO: dateISO,
            currentHour: hour,
            currentMinute: minute,
            currentTimeOfDay: `${hh}:${mm}`,
            currentInWorldDate: formatInWorldDate(dateISO, nextDay, hour, minute),
            currentLocationName: body.locationName?.trim() || timeline.currentLocationName,
            lastTimeDeltaMinutes: 0,
            lastTimeReason: body.reason || 'Ajuste manual do relógio',
            clockProvisional: false,
            updatedAt: new Date().toISOString(),
          };
        } else {
          const requested = body.deltaMinutes ?? 0;
          if (requested < 0) {
            timeline = shiftTimelineClock(timeline, requested, body.reason || 'Ajuste manual (voltar)', body.locationName);
          } else {
            const available = s && a && e
              ? remainingMinutes(timeline, (await store.getEpisode(campaignId, s, a, e)).timeframe.endLimit)
              : requested;
            timeline = advanceTimelineClock(timeline, Math.min(requested, available),
              requested > available ? 'Limite do episódio atingido. Encerre para continuar.' : body.reason, body.locationName);
          }
        }

        // Clear any stranded provisional flags in the active episode transcript so the manual time becomes the confirmed anchor
        if (s && a && e) {
          const tr = await store.getTranscript(campaignId, s, a, e);
          let changed = false;
          for (let i = tr.length - 1; i >= 0; i--) {
            if (tr[i].clockProvisional) {
              tr[i] = { ...tr[i], clockProvisional: false };
              changed = true;
            }
          }
          const lastNarrIdx = (() => {
            for (let i = tr.length - 1; i >= 0; i--) {
              if (tr[i].role === 'narrator') return i;
            }
            return -1;
          })();
          if (lastNarrIdx >= 0) {
            tr[lastNarrIdx] = {
              ...tr[lastNarrIdx],
              inWorldClock: timeline.currentInWorldDate,
              clockProvisional: false,
              clockReason: timeline.lastTimeReason,
            };
            changed = true;
          }
          if (changed) {
            await store.replaceTranscript(campaignId, s, a, e, tr);
          }
        }

        timeline = {
          ...timeline,
          clockRevision: (timeline.clockRevision ?? 0) + 1,
        };
        return store.saveTimeline(campaignId, timeline);
      });

      res.json(saved);
    } catch (err) {
      next(err);
    }
  });

  // ========================
  // Campaigns
  // ========================
  app.get('/api/campaigns', async (_req, res, next) => {
    try {
      res.json(await store.listCampaigns());
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/campaigns', async (req, res, next) => {
    try {
      const body = z
        .object({
          name: z.string().min(1),
          system: CampaignSystemSchema.optional(),
          ruleSystemId: z.string().optional(),
          universe: z.string().optional(),
          genre: z.string().optional(),
          tone: z.string().optional(),
          premise: z.string().optional(),
          noPullingPunches: z.boolean().optional(),
          playerName: z.string().min(1),
          playerSheet: PlayerSheetSchema.optional(),
        })
        .parse(req.body);

      const snapshot = await store.createCampaign(body);
      res.status(201).json(snapshot);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/campaigns/create-full', async (req, res, next) => {
    try {
      const body = z
        .object({
          name: z.string().min(1),
          ruleSystemId: z.string().min(1),
          universe: z.string().default('Original'),
          genre: z.string().default(''),
          tone: z.string().default(''),
          premise: z.string().default(''),
          startEraLabel: z.string().default(''),
          startDateISO: z.string().default('2026-03-14'),
          startTimeOfDay: z.string().default('09:00'),
          worldHistory: z.array(WorldHistoryEventSchema).default([]),
          noPullingPunches: z.boolean().default(true),
          playerName: z.string().min(1),
          playerSheet: PlayerSheetSchema.optional(),
          lore: z
            .array(
              z.object({
                title: z.string().min(1),
                category: z.enum(['world', 'character_ref', 'faction', 'location', 'rules', 'other']).default('world'),
                sourceType: z.enum(['manual', 'file', 'url']).default('manual'),
                sourceRef: z.string().default(''),
                content: z.string().min(1),
                includeInNarrator: z.boolean().default(true),
              })
            )
            .default([]),
          characters: z
            .array(
              z.object({
                name: z.string().min(1),
                role: z.string().default('NPC'),
                tier: CharacterTierSchema.default('secondary'),
                threatTier: ThreatTierSchema.optional(),
                threatLevel: z.number().int().min(1).max(10).optional(),
                stats: z.record(z.string(), z.number().int().min(1).max(10)).optional(),
                status: CharacterStatusSchema.optional(),
                subStatus: CharacterSubStatusSchema.optional(),
                subStatusNote: z.string().default(''),
                currentLocationId: z.string().default(''),
                origin: z.enum(['user', 'ai_original', 'imported']).default('user'),
                sourceUrl: z.string().default(''),
                portraitUrl: z.string().default(''),
                powersOrTraits: z.string().default(''),
                weaknesses: z.string().default(''),
                appearance: z.string().default(''),
                personality: z.string().default(''),
                speechStyle: z.string().default(''),
                exampleDialogue: z.string().default(''),
                backstory: z.string().default(''),
                actingSubtext: z.string().default(''),
                goals: z.array(z.string()).default([]),
                secrets: z.array(z.string()).default([]),
                tags: z.array(z.string()).default([]),
              })
            )
            .default([]),
          locations: z
            .array(
              LocationFileSchema.omit({ id: true, updatedAt: true }).extend({
                id: z.string().optional(),
              })
            )
            .default([]),
          factions: z.array(FactionStateSchema).default([]),
          bestiary: z.array(BestiaryEntrySchema).default([]),
          characterConnections: z
            .array(
              z.object({
                fromName: z.string().min(1),
                toName: z.string().min(1),
                label: z.string().default('Conexão'),
                affinity: z.number().int().min(-10).max(10).default(0),
                trust: z.number().int().min(-10).max(10).default(0),
                tension: z.number().int().min(0).max(10).default(0),
                fear: z.number().int().min(0).max(10).default(0),
                respect: z.number().int().min(-10).max(10).default(0),
                attachment: z.number().int().min(0).max(20).default(0),
                isRomantic: z.boolean().default(false),
                summary: z.string().default(''),
                historyBasis: z.string().default(''),
              })
            )
            .default([]),
          seasonsPlan: z
            .array(
              z.object({
                title: z.string().optional(),
                premise: z.string().min(1),
                aiDirective: z.string().optional(),
                plotSeeds: z
                  .array(
                    z.object({
                      title: z.string().min(1),
                      description: z.string().optional(),
                      priority: z.enum(['must_happen', 'may_happen']).default('must_happen'),
                    })
                  )
                  .default([]),
              })
            )
            .default([]),
        })
        .parse(req.body);

      const created = await store.createCampaign({
        name: body.name,
        ruleSystemId: body.ruleSystemId,
        universe: body.universe,
        genre: body.genre,
        tone: body.tone,
        premise: body.premise,
        startEraLabel: body.startEraLabel,
        startDateISO: body.startDateISO,
        startTimeOfDay: body.startTimeOfDay,
        worldHistory: body.worldHistory,
        noPullingPunches: body.noPullingPunches,
        playerName: body.playerName,
        playerSheet: body.playerSheet,
      });

      const cid = created.meta.id;
      const now = new Date().toISOString();

      // Persist player data-URI portrait as real file on disk if provided
      if (created.player.portraitUrl && created.player.portraitUrl.startsWith('data:image/')) {
        try {
          const { buffer, ext } = parseDataUrlImage(created.player.portraitUrl);
          created.player.portraitUrl = await store.savePortraitFile(cid, created.player.name, buffer, ext);
          await store.savePlayer(cid, created.player);
        } catch {
          // keep as-is on parse failure
        }
      }

      // Save all Lore docs (uploaded files, URLs, manual lore)
      for (const doc of body.lore) {
        await store.saveLoreDocument(cid, doc);
      }

      // Save all initial campaign Locations (Canonical HQs & Agnostic Field Locations)
      for (const loc of body.locations) {
        await store.saveLocation(
          cid,
          LocationFileSchema.parse({
            ...loc,
            id: loc.id ? slugifyId(loc.id, 'loc') : slugifyId(loc.name, 'loc'),
            updatedAt: now,
          })
        );
      }

      // Save all Cast (secondary, tertiary, villains, allies, neutral) + persist any uploaded/generated portraits to disk
      for (const ch of body.characters) {
        let finalPortraitUrl = ch.portraitUrl;
        if (finalPortraitUrl && finalPortraitUrl.startsWith('data:image/')) {
          try {
            const { buffer, ext } = parseDataUrlImage(finalPortraitUrl);
            finalPortraitUrl = await store.savePortraitFile(cid, ch.name, buffer, ext);
          } catch {
            // keep original
          }
        }
        const charHistMemories = body.worldHistory
          .filter((h) => h.involvedNames.some((n) => n.toLowerCase().includes(ch.name.toLowerCase()) || ch.name.toLowerCase().includes(n.toLowerCase())))
          .map((h) => `[${h.dateLabel}] ${h.title}: ${h.relationshipImpact || h.description.slice(0, 120)}`);
        await store.saveCharacter(cid, {
          id: slugifyId(ch.name, 'npc'),
          name: ch.name,
          role: ch.role,
          tier: ch.tier,
          ...(ch.threatTier ? { threatTier: ch.threatTier } : {}),
          ...(ch.threatLevel ? { threatLevel: ch.threatLevel } : {}),
          ...(ch.stats ? { stats: ch.stats } : {}),
          origin: ch.origin,
          sourceUrl: ch.sourceUrl,
          portraitUrl: finalPortraitUrl,
          powersOrTraits: ch.powersOrTraits,
          weaknesses: ch.weaknesses,
          status: ch.status ?? 'active',
          subStatus: ch.subStatus ?? 'available',
          subStatusNote: ch.subStatusNote ?? '',
          currentLocationId: ch.currentLocationId ? slugifyId(ch.currentLocationId, 'loc') : '',
          appearance: ch.appearance,
          personality: ch.personality,
          speechStyle: ch.speechStyle,
          exampleDialogue: ch.exampleDialogue,
          backstory: ch.backstory,
          actingSubtext: ch.actingSubtext,
          goals: ch.goals,
          secrets: ch.secrets,
          memories: charHistMemories,
          tags: ch.tags,
          updatedAt: now,
        });
      }

      // Save confirmed Factions / Solo Actors / Personal Circles & Bestiary into WorldState
      if (body.factions.length > 0 || body.bestiary.length > 0) {
        const ws = await store.getWorldState(cid);
        const normalizedBestiary = body.bestiary.map((b) => ({
          ...b,
          id: slugifyId(b.id || b.name, 'mook'),
          factionId: b.factionId ? slugifyId(b.factionId, 'fac') : '',
        }));
        const normalizedFactions = body.factions.map((f) => ({
          ...f,
          id: slugifyId(f.id || f.name, 'fac'),
          minionIds: (f.minionIds ?? []).map((m) => slugifyId(m, 'mook')),
        }));
        // Ensure any bestiary entry referencing factionId is linked in faction.minionIds
        const facMap = new Map(normalizedFactions.map((f) => [f.id, f]));
        for (const entry of normalizedBestiary) {
          if (entry.factionId) {
            const fac = facMap.get(entry.factionId);
            if (fac && !fac.minionIds.includes(entry.id)) {
              fac.minionIds.push(entry.id);
            }
          }
        }
        if (normalizedFactions.length > 0) ws.factions = normalizedFactions;
        if (normalizedBestiary.length > 0) ws.bestiary = normalizedBestiary;
        await store.saveWorldState(cid, ws);
      }

      // Save confirmed Character Connection Network into relations.json
      if (body.characterConnections.length > 0) {
        const relFile = await store.getRelations(cid);
        const resolveEntityId = (n: string) => {
          const low = n.trim().toLowerCase();
          if (low === 'player' || low === body.playerName.trim().toLowerCase()) return 'player';
          return slugifyId(n, 'npc');
        };
        for (const conn of body.characterConnections) {
          relFile.relations.push({
            id: `rel_${crypto.randomUUID().slice(0, 6)}`,
            fromId: resolveEntityId(conn.fromName),
            toId: resolveEntityId(conn.toName),
            label: conn.label,
            affinity: conn.affinity,
            trust: conn.trust,
            tension: conn.tension,
            fear: conn.fear,
            respect: conn.respect,
            attachment: conn.attachment,
            isRomantic: conn.isRomantic || conn.attachment > 10,
            summary: conn.summary,
            history: [conn.historyBasis || 'Conexão confirmada na criação da campanha.'],
            updatedAt: now,
          });
        }
        await store.saveRelations(cid, relFile);
      }

      // Plan 1..N Seasons sequentially with GMD (activating Season 1!)
      for (let i = 0; i < body.seasonsPlan.length; i++) {
        const sp = body.seasonsPlan[i];
        await orchestrator.planNewSeason(cid, {
          title: sp.title,
          premise: sp.premise,
          aiDirective: sp.aiDirective,
          plotSeeds: sp.plotSeeds,
          activate: i === 0,
        });
      }

      res.status(201).json(await store.getCampaignSnapshot(cid));
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/campaigns/:id/rule-system', async (req, res, next) => {
    try {
      const { ruleSystemId } = z.object({ ruleSystemId: z.string().min(1) }).parse(req.body);
      res.json(await store.switchCampaignRuleSystem(getParam(req, 'id'), ruleSystemId));
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/campaigns/:id/lore', async (req, res, next) => {
    try {
      const parsed = LoreDocumentSchema.omit({ id: true, createdAt: true, updatedAt: true })
        .extend({ id: z.string().optional() })
        .parse(req.body);
      res.status(201).json(await store.saveLoreDocument(getParam(req, 'id'), parsed));
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/campaigns/:id/lore/:docId', async (req, res, next) => {
    try {
      await store.deleteLoreDocument(getParam(req, 'id'), getParam(req, 'docId'));
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/campaigns/:id', async (req, res, next) => {
    try {
      res.json(await store.getCampaignSnapshot(getParam(req, 'id')));
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/campaigns/:id', async (req, res, next) => {
    try {
      await store.deleteCampaign(getParam(req, 'id'));
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/campaigns/:id/meta', async (req, res, next) => {
    try {
      const campaignId = getParam(req, 'id');
      const patch = z
        .object({
          noPullingPunches: z.boolean().optional(),
          tone: z.string().optional(),
        })
        .parse(req.body ?? {});
      const meta = await store.getCampaignMeta(campaignId);
      if (patch.noPullingPunches !== undefined) meta.noPullingPunches = patch.noPullingPunches;
      if (patch.tone !== undefined) meta.tone = patch.tone;
      res.json(await store.saveCampaignMeta(meta));
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/campaigns/:id/active-episode', async (req, res, next) => {
    try {
      const campaignId = getParam(req, 'id');
      const { seasonId, arcId, episodeId } = z
        .object({
          seasonId: z.string().min(1),
          arcId: z.string().min(1),
          episodeId: z.string().min(1),
        })
        .parse(req.body);
      res.json(await activateEpisode(store, campaignId, seasonId, arcId, episodeId));
    } catch (err) {
      next(err);
    }
  });

  // ========================
  // World Vault Direct Disk Editing
  // ========================
  app.put('/api/campaigns/:id/player', async (req, res, next) => {
    try {
      const parsed = PlayerSheetSchema.parse(req.body);
      const id = getParam(req, 'id');
      const meta = await store.getCampaignMeta(id);
      if (parsed.system !== meta.system || parsed.ruleSystemId !== (meta.ruleSystemId || meta.system)) {
        throw new CampaignBusy('A ficha usa regras diferentes da campanha. Recarregue a ficha.');
      }
      res.json(await store.savePlayer(id, parsed));
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/campaigns/:id/world-state', async (req, res, next) => {
    try {
      const parsed = WorldStateSchema.parse(req.body);
      res.json(await store.saveWorldState(getParam(req, 'id'), parsed));
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/campaigns/:id/clock-sync', async (req, res, next) => {
    try {
      const campaignId = getParam(req, 'id');
      const [meta, timeline] = await Promise.all([
        store.getCampaignMeta(campaignId),
        store.getTimeline(campaignId),
      ]);
      const { activeSeasonId: s, activeArcId: a, activeEpisodeId: e } = meta;
      const latestEntries =
        s && a && e ? await store.getTranscript(campaignId, s, a, e, 8) : [];
      const { events: _events, ...clockTimeline } = timeline;
      res.json({ timeline: clockTimeline, latestEntries });
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/campaigns/:id/timeline', async (req, res, next) => {
    try {
      const campaignId = getParam(req, 'id');
      const parsed = TimelineSchema.parse(req.body);
      const saved = await store.transact(campaignId, async () => {
        const current = await store.getTimeline(campaignId);
        return store.saveTimeline(campaignId, {
          ...parsed,
          clockRevision: Math.max(current.clockRevision ?? 0, parsed.clockRevision ?? 0) + 1,
        });
      });
      res.json(saved);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/campaigns/:id/scheduled-events', async (req, res, next) => {
    try {
      const campaignId = getParam(req, 'id');
      const result = await store.transact(campaignId, async () => {
        const timeline = await store.getTimeline(campaignId);
        const raw = (req.body ?? {}) as Record<string, unknown>;
        const resolved = resolveScheduledEventTiming(timeline, {
          targetDateISO: typeof raw.targetDateISO === 'string' ? raw.targetDateISO : undefined,
          targetDay: typeof raw.targetDay === 'number' ? raw.targetDay : undefined,
        });
        const id =
          typeof raw.id === 'string' && raw.id.trim()
            ? slugifyId(raw.id, 'sched')
            : `sched_${crypto.randomUUID().slice(0, 8)}`;
        const parsed = ScheduledEventSchema.parse({
          ...raw,
          id,
          targetDateISO: resolved.targetDateISO,
          targetDay: resolved.targetDay,
          createdAt: typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt : new Date().toISOString(),
        });
        const list = [...(timeline.scheduledEvents ?? [])];
        const idx = list.findIndex((e) => e.id === parsed.id);
        if (idx >= 0) {
          list[idx] = parsed;
        } else {
          list.push(parsed);
        }
        const saved = await store.saveTimeline(campaignId, { ...timeline, scheduledEvents: list });
        return { event: parsed, timeline: saved };
      });
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/campaigns/:id/scheduled-events/:eventId', async (req, res, next) => {
    try {
      const campaignId = getParam(req, 'id');
      const eventId = getParam(req, 'eventId');
      const result = await store.transact(campaignId, async () => {
        const timeline = await store.getTimeline(campaignId);
        const list = [...(timeline.scheduledEvents ?? [])];
        const idx = list.findIndex((e) => e.id === eventId);
        if (idx < 0) throw new Error('Evento agendado não encontrado.');
        const raw = (req.body ?? {}) as Record<string, unknown>;
        const merged = { ...list[idx], ...raw, id: eventId };
        const resolved = resolveScheduledEventTiming(timeline, {
          targetDateISO: typeof merged.targetDateISO === 'string' ? merged.targetDateISO : undefined,
          targetDay: typeof merged.targetDay === 'number' ? merged.targetDay : undefined,
        });
        const parsed = ScheduledEventSchema.parse({
          ...merged,
          targetDateISO: resolved.targetDateISO,
          targetDay: resolved.targetDay,
        });
        list[idx] = parsed;
        const saved = await store.saveTimeline(campaignId, { ...timeline, scheduledEvents: list });
        return { event: parsed, timeline: saved };
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/campaigns/:id/scheduled-events/:eventId', async (req, res, next) => {
    try {
      const campaignId = getParam(req, 'id');
      const eventId = getParam(req, 'eventId');
      const timeline = await store.transact(campaignId, async () => {
        const current = await store.getTimeline(campaignId);
        const list = (current.scheduledEvents ?? []).filter((e) => e.id !== eventId);
        return store.saveTimeline(campaignId, { ...current, scheduledEvents: list });
      });
      res.json({ ok: true, timeline });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/campaigns/:id/characters', async (req, res, next) => {
    try {
      const raw = req.body as Record<string, unknown>;
      const id = raw.id ? slugifyId(String(raw.id), 'npc') : slugifyId(String(raw.name ?? 'npc'), 'npc');
      const parsed = CharacterFileSchema.parse({
        ...raw,
        id,
        updatedAt: new Date().toISOString(),
      });
      res.json(await store.saveCharacter(getParam(req, 'id'), parsed));
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/campaigns/:id/characters/:charId', async (req, res, next) => {
    try {
      await store.deleteCharacter(getParam(req, 'id'), getParam(req, 'charId'));
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/campaigns/:id/locations', async (req, res, next) => {
    try {
      const raw = req.body as Record<string, unknown>;
      const id = raw.id ? slugifyId(String(raw.id), 'loc') : slugifyId(String(raw.name ?? 'loc'), 'loc');
      const parsed = LocationFileSchema.parse({
        ...raw,
        id,
        updatedAt: new Date().toISOString(),
      });
      res.json(await store.saveLocation(getParam(req, 'id'), parsed));
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/campaigns/:id/locations/import', async (req, res, next) => {
    try {
      const { globalLocationId } = z.object({ globalLocationId: z.string().min(1) }).parse(req.body);
      res.status(201).json(await store.importGlobalLocationToCampaign(getParam(req, 'id'), globalLocationId));
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/campaigns/:id/active-location', async (req, res, next) => {
    try {
      const { locationId, subLocationId } = z
        .object({ locationId: z.string().min(1), subLocationId: z.string().optional() })
        .parse(req.body);
      res.json(await store.setActiveLocation(getParam(req, 'id'), locationId, subLocationId));
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/campaigns/:id/scene-mode', async (req, res, next) => {
    try {
      const campaignId = getParam(req, 'id');
      const { sceneMode } = z.object({ sceneMode: SceneModeSchema }).parse(req.body);
      const updatedEpisode = await store.transact(campaignId, async () => {
        const meta = await store.getCampaignMeta(campaignId);
        if (!meta.activeSeasonId || !meta.activeArcId || !meta.activeEpisodeId) {
          throw new Error('Nenhum episódio ativo para alterar o status de cena.');
        }
        const episode = await store.getEpisode(
          campaignId,
          meta.activeSeasonId,
          meta.activeArcId,
          meta.activeEpisodeId
        );
        episode.sceneMode = sceneMode;
        return store.saveEpisode(campaignId, episode);
      });
      res.json({ sceneMode: updatedEpisode.sceneMode, episode: updatedEpisode });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/campaigns/:id/locations/:locId/sublocations', async (req, res, next) => {
    try {
      const campaignId = getParam(req, 'id');
      const locId = getParam(req, 'locId');
      const saved = await store.transact(campaignId, async () => {
        const loc = await store.getLocation(campaignId, locId);
        if (!loc) throw new Error('Local não encontrado.');
        const raw = (req.body ?? {}) as Record<string, unknown>;
        const id =
          typeof raw.id === 'string' && raw.id.trim()
            ? slugifyId(raw.id, 'sub')
            : slugifyId(String(raw.name ?? 'sala'), 'sub');
        const parsed = SubLocationSchema.parse({ ...raw, id });
        const list = [...(loc.subLocations ?? [])];
        const idx = list.findIndex((s) => s.id === parsed.id);
        if (idx >= 0) {
          list[idx] = parsed;
        } else {
          list.push(parsed);
        }
        return store.saveLocation(campaignId, { ...loc, subLocations: list, updatedAt: new Date().toISOString() });
      });
      res.status(201).json(saved);
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/campaigns/:id/locations/:locId/sublocations/:subId', async (req, res, next) => {
    try {
      const campaignId = getParam(req, 'id');
      const locId = getParam(req, 'locId');
      const subId = getParam(req, 'subId');
      const saved = await store.transact(campaignId, async () => {
        const loc = await store.getLocation(campaignId, locId);
        if (!loc) throw new Error('Local não encontrado.');
        const list = (loc.subLocations ?? []).filter((s) => s.id !== subId);
        return store.saveLocation(campaignId, { ...loc, subLocations: list, updatedAt: new Date().toISOString() });
      });
      res.json(saved);
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/campaigns/:id/relations', async (req, res, next) => {
    try {
      const parsed = RelationsFileSchema.parse({
        ...req.body,
        updatedAt: new Date().toISOString(),
      });
      res.json(await store.saveRelations(getParam(req, 'id'), parsed));
    } catch (err) {
      next(err);
    }
  });

  // ========================
  // Seasons / Plot Seeds / Episodes
  // ========================
  app.post('/api/campaigns/:id/seasons/plan', async (req, res, next) => {
    try {
      const body = z
        .object({
          title: z.string().optional(),
          premise: z.string().min(1),
          aiDirective: z.string().optional(),
          activate: z.boolean().optional(),
          plotSeeds: z
            .array(
              z.object({
                title: z.string().min(1),
                description: z.string().optional(),
                priority: z.enum(['must_happen', 'may_happen']).default('must_happen'),
              })
            )
            .default([]),
        })
        .parse(req.body);

      const result = await orchestrator.planNewSeason(getParam(req, 'id'), body);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/campaigns/:id/seasons/:seasonId/seeds', async (req, res, next) => {
    try {
      const campaignId = getParam(req, 'id');
      const seasonId = getParam(req, 'seasonId');
      const seedBody = z
        .object({
          title: z.string().min(1),
          description: z.string().default(''),
          priority: z.enum(['must_happen', 'may_happen']).default('must_happen'),
          arcId: z.string().min(1).optional(),
        })
        .parse(req.body);
      const savedSeason = await store.transact(campaignId, async () => {
        const [meta, season] = await Promise.all([
          store.getCampaignMeta(campaignId),
          store.getSeason(campaignId, seasonId),
        ]);
        const newSeed = PlotSeedSchema.parse({
          id: `seed_${crypto.randomUUID().slice(0, 6)}`,
          title: seedBody.title,
          description: seedBody.description,
          priority: seedBody.priority,
          status: 'pending',
          addedBy: 'player',
        });
        season.plotSeeds.push(newSeed);
        const saved = await store.saveSeason(campaignId, season);

        // Link seed to target arc (or active/latest open arc for must_happen) so mid-season guaranteed seeds are never orphaned!
        const targetArcId =
          seedBody.arcId && season.arcOrder.includes(seedBody.arcId)
            ? seedBody.arcId
            : seedBody.priority === 'must_happen'
              ? meta.activeSeasonId === seasonId && meta.activeArcId && season.arcOrder.includes(meta.activeArcId)
                ? meta.activeArcId
                : season.arcOrder[season.arcOrder.length - 1]
              : undefined;
        if (targetArcId) {
          const targetArc = await store.getArc(campaignId, seasonId, targetArcId);
          if (!targetArc.linkedSeedIds.includes(newSeed.id)) {
            targetArc.linkedSeedIds = [...targetArc.linkedSeedIds, newSeed.id];
            await store.saveArc(campaignId, targetArc);
          }
        }
        return saved;
      });
      res.json(savedSeason);
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/campaigns/:id/seasons/:seasonId/seeds/:seedId', async (req, res, next) => {
    try {
      const campaignId = getParam(req, 'id');
      const seasonId = getParam(req, 'seasonId');
      const seedId = getParam(req, 'seedId');
      const patch = z
        .object({
          status: z.enum(['pending', 'in_progress', 'resolved', 'discarded']).optional(),
          priority: z.enum(['must_happen', 'may_happen']).optional(),
          arcId: z.string().min(1).optional(),
        })
        .parse(req.body ?? {});
      const savedSeason = await store.transact(campaignId, async () => {
        const season = await store.getSeason(campaignId, seasonId);
        const seed = season.plotSeeds.find((s) => s.id === seedId);
        if (!seed) throw new Error('Plot Seed não encontrada.');
        if (patch.status) seed.status = patch.status;
        if (patch.priority) seed.priority = patch.priority;
        const saved = await store.saveSeason(campaignId, season);
        if (patch.arcId && season.arcOrder.includes(patch.arcId)) {
          const arc = await store.getArc(campaignId, seasonId, patch.arcId);
          if (!arc.linkedSeedIds.includes(seedId)) {
            arc.linkedSeedIds = [...arc.linkedSeedIds, seedId];
            await store.saveArc(campaignId, arc);
          }
        }
        return saved;
      });
      res.json(savedSeason);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/campaigns/:id/seasons/:seasonId/arcs/:arcId/episodes/:episodeId/transcript', async (req, res, next) => {
    try {
      const transcript = await store.getTranscript(
        getParam(req, 'id'),
        getParam(req, 'seasonId'),
        getParam(req, 'arcId'),
        getParam(req, 'episodeId')
      );
      res.json(transcript);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/campaigns/:id/seasons/:seasonId/arcs/:arcId/episodes/:episodeId/summary', async (req, res, next) => {
    try {
      const summary = await store.getEpisodeSummary(
        getParam(req, 'id'),
        getParam(req, 'seasonId'),
        getParam(req, 'arcId'),
        getParam(req, 'episodeId')
      );
      res.json({ summary });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/campaigns/:id/seasons/:seasonId/arcs/:arcId/episodes/:episodeId/context', async (req, res, next) => {
    try {
      const context = await store.getEpisodeContext(
        getParam(req, 'id'),
        getParam(req, 'seasonId'),
        getParam(req, 'arcId'),
        getParam(req, 'episodeId')
      );
      res.json({ context });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/campaigns/:id/seasons/:seasonId/arcs/:arcId/episodes/:episodeId/context/generate', async (req, res, next) => {
    try {
      const context = await orchestrator.generateEpisodeContextSummary(
        getParam(req, 'id'),
        getParam(req, 'seasonId'),
        getParam(req, 'arcId'),
        getParam(req, 'episodeId')
      );
      res.json({ context });
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/campaigns/:id/seasons/:seasonId/arcs/:arcId/episodes/:episodeId/context', async (req, res, next) => {
    try {
      const { context } = z.object({ context: z.string().max(12000) }).parse(req.body);
      const cleaned = context.trim();
      await store.saveEpisodeContext(
        getParam(req, 'id'),
        getParam(req, 'seasonId'),
        getParam(req, 'arcId'),
        getParam(req, 'episodeId'),
        cleaned
      );
      res.json({ context: cleaned });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/campaigns/:id/context-pack', async (req, res, next) => {
    try {
      const { contextText, stats } = await orchestrator.getActiveContextPack(getParam(req, 'id'));
      res.json({ contextText, stats });
    } catch (err) {
      next(err);
    }
  });

  // ========================
  // Real-Time Play (SSE Streaming)
  // ========================
  app.post('/api/campaigns/:id/play/start-episode/stream', async (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    try {
      const body = z
        .object({
          centralThemeOverride: z.string().optional(),
          customDirective: z.string().optional(),
        })
        .parse(req.body ?? {});

      const id = getParam(req, 'id');
      const result = await playCommand(store, id, 'opening', req.body, () =>
        orchestrator.startEpisodeWithNarrator(id, body, token => sendSse(res, 'token', { token })));
      sendSse(res, 'done', result);
    } catch (err) {
      sendSse(res, 'error', { message: err instanceof Error ? err.message : String(err) });
    } finally {
      res.end();
    }
  });

  app.post('/api/campaigns/:id/play/stream', async (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    try {
      const { message } = z.object({ message: z.string().min(1) }).parse(req.body);
      const id = getParam(req, 'id');
      const result = await playCommand(store, id, 'turn', req.body, () =>
        orchestrator.playNarratorTurn(id, message, token => sendSse(res, 'token', { token })));
      sendSse(res, 'done', result);
    } catch (err) {
      sendSse(res, 'error', { message: err instanceof Error ? err.message : String(err) });
    } finally {
      res.end();
    }
  });

  app.post('/api/campaigns/:id/play/undo', async (req, res, next) => {
    try {
      const { mode, expected } = z
        .object({
          mode: z.enum(['turn', 'narrator_only']).default('turn'),
          expected: EpisodeVersionSchema,
        })
        .parse(req.body ?? {});
      const id = getParam(req, 'id');
      const result = await orchestrator.undoLastTurn(id, mode, expected);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/campaigns/:id/play/regenerate/stream', async (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    try {
      const id = getParam(req, 'id');
      const { instruction, expected } = z
        .object({
          instruction: z.string().max(8000).optional(),
          expected: EpisodeVersionSchema,
        })
        .parse(req.body ?? {});
      const result = await orchestrator.regenerateLastNarratorReply(
        id,
        (token) => sendSse(res, 'token', { token }),
        instruction?.trim() || undefined,
        expected
      );
      sendSse(res, 'done', result);
    } catch (err) {
      sendSse(res, 'error', { message: err instanceof Error ? err.message : String(err) });
    } finally {
      res.end();
    }
  });

  // ========================
  // Integrated Dice Roller (LiteDnD & Year Zero Engine)
  // ========================
  app.post('/api/campaigns/:id/dice/roll', async (req, res, next) => {
    try {
      res.json(await rolls.roll(getParam(req, 'id'), req.body));
    } catch (error) { next(error); }
  });

  app.post('/api/campaigns/:id/dice/push', async (req, res, next) => {
    try {
      const data = z.object({ rollId: z.string().min(1), applyTraumaToSheet: z.boolean().default(true) }).parse(req.body);
      res.json(await rolls.push(getParam(req, 'id'), data.rollId, data.applyTraumaToSheet));
    } catch (error) { next(error); }
  });

  app.post('/api/campaigns/:id/dice/hero-point', async (req, res, next) => {
    try {
      const data = z.object({ rollId: z.string().min(1), count: z.number().int().min(1).max(5).default(1) }).parse(req.body);
      res.json(await rolls.spendHeroPoint(getParam(req, 'id'), data.rollId, data.count));
    } catch (error) { next(error); }
  });

  app.post('/api/campaigns/:id/dice/negate-banes', async (req, res, next) => {
    try {
      const { rollId } = z.object({ rollId: z.string().min(1) }).parse(req.body);
      res.json(await rolls.negatePushBanes(getParam(req, 'id'), rollId));
    } catch (error) { next(error); }
  });

  app.post('/api/campaigns/:id/dice/discard', async (req, res, next) => {
    try {
      const { rollId } = z.object({ rollId: z.string().min(1) }).parse(req.body);
      res.json(await rolls.discard(getParam(req, 'id'), rollId));
    } catch (error) { next(error); }
  });

  app.post('/api/campaigns/:id/dice/commit/stream', async (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    try {
      const { rollId, resolveWithNarrator, selectedStunts } = z.object({
        rollId: z.string().min(1),
        resolveWithNarrator: z.boolean().default(true),
        selectedStunts: z.array(z.string()).max(10).optional(),
      }).parse(req.body);
      const id = getParam(req, 'id');
      const result = await playCommand(store, id, 'roll', req.body, async () => {
        const roll = selectedStunts && selectedStunts.length > 0
          ? await rolls.applySelectedStunts(id, rollId, selectedStunts)
          : (await rolls.pending(id, rollId)).roll;
        return orchestrator.recordRollAndResolve(id, roll, resolveWithNarrator,
          (token) => sendSse(res, 'token', { token }));
      });
      sendSse(res, 'done', result);
    } catch (err) {
      sendSse(res, 'error', { message: err instanceof Error ? err.message : String(err) });
    } finally {
      res.end();
    }
  });

  // ========================
  // Combat Target Success Trackers (Active Episode)
  // ========================
  app.put('/api/campaigns/:id/episode/combat-trackers', async (req, res, next) => {
    try {
      const campaignId = getParam(req, 'id');
      const { trackers } = z.object({ trackers: z.array(CombatTargetTrackerSchema).max(20) }).parse(req.body);
      const updatedEpisode = await store.transact(campaignId, async () => {
        const meta = await store.getCampaignMeta(campaignId);
        const { activeSeasonId: s, activeArcId: a, activeEpisodeId: e } = meta;
        if (!s || !a || !e) throw new Error('Nenhum episódio ativo.');
        const ep = await store.getEpisode(campaignId, s, a, e);
        return store.saveEpisode(campaignId, { ...ep, combatTrackers: trackers });
      });
      res.json(updatedEpisode);
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/campaigns/:id/episode/combat-state', async (req, res, next) => {
    try {
      const campaignId = getParam(req, 'id');
      const data = z
        .object({
          playerCombatHp: z.number().int().min(0).max(999).nullable().optional(),
          combatAdvantageDice: z.number().int().min(0).max(6).nullable().optional(),
        })
        .parse(req.body);
      const updatedEpisode = await store.transact(campaignId, async () => {
        const meta = await store.getCampaignMeta(campaignId);
        const { activeSeasonId: s, activeArcId: a, activeEpisodeId: e } = meta;
        if (!s || !a || !e) throw new Error('Nenhum episódio ativo.');
        const ep = await store.getEpisode(campaignId, s, a, e);
        const nextEp = { ...ep };
        const player = await store.getPlayer(campaignId);
        if (player.system === 'lite_dnd' && data.playerCombatHp !== undefined) {
          const current = Math.min(player.hp.max, data.playerCombatHp ?? player.hp.max);
          await store.savePlayer(campaignId, { ...player, hp: { ...player.hp, current } });
        } else if (data.playerCombatHp !== undefined) {
          nextEp.playerCombatHp = data.playerCombatHp === null ? undefined : data.playerCombatHp;
        }
        if (data.combatAdvantageDice !== undefined) {
          nextEp.combatAdvantageDice = data.combatAdvantageDice === null ? undefined : data.combatAdvantageDice;
        }
        return store.saveEpisode(campaignId, nextEp);
      });
      res.json(updatedEpisode);
    } catch (err) {
      next(err);
    }
  });

  // ========================
  // Episode Emergency Notes (3rd-Level Live Context — auto-cleared on episode end)
  // ========================
  app.put('/api/campaigns/:id/episode/emergency-notes', async (req, res, next) => {
    try {
      const campaignId = getParam(req, 'id');
      const { notes } = z.object({ notes: z.string().max(6000) }).parse(req.body);
      const updatedEpisode = await store.transact(campaignId, async () => {
        const meta = await store.getCampaignMeta(campaignId);
        const { activeSeasonId: s, activeArcId: a, activeEpisodeId: e } = meta;
        if (!s || !a || !e) throw new Error('Nenhum episódio ativo.');
        const ep = await store.getEpisode(campaignId, s, a, e);
        return store.saveEpisode(campaignId, { ...ep, emergencyNotes: notes.trim() });
      });
      res.json(updatedEpisode);
    } catch (err) {
      next(err);
    }
  });

  // ========================
  // XP & Progression (Tag-based: yze_questions vs dnd_xp)
  // ========================
  app.post('/api/campaigns/:id/xp/evaluate', async (req, res, next) => {
    try {
      const body = z
        .object({
          scope: z.enum(['pending_completed', 'arc', 'episode']).default('pending_completed'),
          seasonId: z.string().optional(),
          arcId: z.string().optional(),
          episodeId: z.string().optional(),
          useAi: z.boolean().optional(),
        })
        .parse(req.body ?? {});
      res.json(await orchestrator.evaluateCampaignXp(getParam(req, 'id'), body));
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/campaigns/:id/xp/spend', async (req, res, next) => {
    try {
      const campaignId = getParam(req, 'id');
      const action = SpendXpActionSchema.parse(req.body);
      const result = await store.transact(campaignId, async () => {
        const [meta, player] = await Promise.all([
          store.getCampaignMeta(campaignId),
          store.getPlayer(campaignId),
        ]);
        const ruleSystem = await store.getRuleSystem(meta.ruleSystemId);
        const { player: updatedPlayer, entry } = spendPlayerXp(player, ruleSystem, action);
        await store.savePlayer(campaignId, updatedPlayer);
        return {
          player: updatedPlayer,
          entry,
          snapshot: await store.getCampaignSnapshot(campaignId),
        };
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // ========================
  // Background Agents (SCM, Keeper, GMD)
  // ========================
  app.post('/api/campaigns/:id/agents/scm-checkpoint', async (req, res, next) => {
    try {
      const campaignId = getParam(req, 'id');
      res.json(await checkpointCommand(store, orchestrator, campaignId, req.body));
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/campaigns/:id/agents/end-episode', async (req, res, next) => {
    try {
      const result = await closeCommand(store, orchestrator, getParam(req, 'id'), req.body);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // Global error handler
  app.use((err: unknown, _req: Request, res: Response, _next: express.NextFunction) => {
    const message = err instanceof Error ? err.message : 'Erro interno inesperado';
    const status = err instanceof CampaignBusy ? 409 : err instanceof z.ZodError ? 400 : 500;
    res.status(status).json({ error: message });
  });

  return app;
}
