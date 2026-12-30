import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Calendar,
  Camera,
  CheckCircle2,
  Clock,
  EyeOff,
  FileUp,
  Globe,
  HeartHandshake,
  Link2,
  Loader2,
  MapPin,
  Newspaper,
  Pin,
  Plus,
  RefreshCw,
  Save,
  Shield,
  Sparkles,
  Trash2,
  Users,
} from 'lucide-react';
import {
  CANONICAL_LOCATION_EXAMPLES,
  CHARACTER_STATUS_LABELS,
  CHARACTER_SUBSTATUS_LABELS,
  clampAffinityByFear,
  clampAttachment,
  computeRelationProfile,
  computeRequiredSuccesses,
  getAttributeScaleLabel,
  getNextDnDLevelThreshold,
  getYzeAttributeUpgradeCost,
  getYzePowerUpgradeCost,
  getYzeSkillUpgradeCost,
  liteDnDModifier,
  LOCATION_ACCESS_LABELS,
  LOCATION_CATEGORY_LABELS,
  LOCATION_SCOPE_LABELS,
  LOCATION_STATUS_LABELS,
  resolveProgressionMode,
  resolveThreatLevel,
  THREAT_LEVEL_META,
  type CharacterStatus,
  type CharacterSubStatus,
  type CharacterTier,
  type FactionKind,
  type FactionStance,
  type LocationAccessLevel,
  type LocationCategory,
  type LocationFile,
  type LocationScope,
  type LocationStatus,
  type PlayerSheet,
} from '@rps/shared';
import { api, type CampaignSnapshot } from '../api';

interface WorldVaultViewProps {
  snapshot: CampaignSnapshot;
  onRefresh: () => Promise<void>;
}

type VaultTab = 'player' | 'characters' | 'factions' | 'locations' | 'lore' | 'relations' | 'keeper';

export function WorldVaultView({ snapshot, onRefresh }: WorldVaultViewProps) {
  const [tab, setTab] = useState<VaultTab>('player');
  const [playerDraft, setPlayerDraft] = useState<PlayerSheet>(snapshot.player);
  const [savingPlayer, setSavingPlayer] = useState(false);
  const [savedFlag, setSavedFlag] = useState(false);

  // XP evaluation & spending state
  const [xpBusy, setXpBusy] = useState(false);
  const [xpFeedback, setXpFeedback] = useState<string | null>(null);
  const [xpError, setXpError] = useState<string | null>(null);
  const [xpSkillKey, setXpSkillKey] = useState<string>('');
  const [xpPowerId, setXpPowerId] = useState<string>('');
  const [xpAttrKey, setXpAttrKey] = useState<string>('');

  const progressionMode = resolveProgressionMode(snapshot.ruleSystem);
  const completedUnscoredCount = snapshot.seasons.reduce((acc, s) => {
    const scored = new Set(
      (playerDraft.xpHistory ?? [])
        .filter((h) => h.episodeId && h.mode !== 'spend')
        .map((h) => `${h.seasonId ?? ''}::${h.arcId ?? ''}::${h.episodeId}`)
    );
    for (const a of s.arcs) {
      for (const ep of a.episodes) {
        if (ep.status === 'completed' && !scored.has(`${s.season.id}::${a.arc.id}::${ep.id}`)) {
          acc += 1;
        }
      }
    }
    return acc;
  }, 0);

  async function handleEvaluateXp() {
    setXpBusy(true);
    setXpError(null);
    setXpFeedback(null);
    try {
      const res = await api.evaluateXp(snapshot.meta.id, { scope: 'pending_completed' });
      setPlayerDraft(res.player);
      await onRefresh();
      setXpFeedback(
        res.entries.length > 0
          ? `+${res.awardedTotal} XP calculados em ${res.entries.length} episódio(s) concluído(s)!`
          : 'Todos os episódios concluídos já tiveram seu XP calculado.'
      );
    } catch (err) {
      setXpError(err instanceof Error ? err.message : 'Erro ao calcular XP');
    } finally {
      setXpBusy(false);
    }
  }

  async function handleSpendXp(
    action:
      | { kind: 'skill'; key: string }
      | { kind: 'power'; powerId: string }
      | { kind: 'attribute_max'; key: string }
      | { kind: 'level_up' }
  ) {
    setXpBusy(true);
    setXpError(null);
    setXpFeedback(null);
    try {
      const res = await api.spendXp(snapshot.meta.id, action);
      setPlayerDraft(res.player);
      await onRefresh();
      setXpFeedback(res.entry.title);
    } catch (err) {
      setXpError(err instanceof Error ? err.message : 'Erro ao evoluir personagem');
    } finally {
      setXpBusy(false);
    }
  }

  // Quick add NPC
  const [newNpcName, setNewNpcName] = useState('');
  const [newNpcRole, setNewNpcRole] = useState('');
  const [newNpcTier, setNewNpcTier] = useState<CharacterTier>('secondary');
  const [newNpcPersonality, setNewNpcPersonality] = useState('');
  const [newNpcSubtext, setNewNpcSubtext] = useState('');

  // Quick add Location (Canonical / Agnostic + features, secrets, status)
  const [newLocName, setNewLocName] = useState('');
  const [newLocScope, setNewLocScope] = useState<LocationScope>('canonical');
  const [newLocCategory, setNewLocCategory] = useState<LocationCategory>('hq_base');
  const [newLocRegion, setNewLocRegion] = useState('');
  const [newLocControlledBy, setNewLocControlledBy] = useState('');
  const [newLocAccess, setNewLocAccess] = useState<LocationAccessLevel>('public');
  const [newLocStatus, setNewLocStatus] = useState<LocationStatus>('intact');
  const [newLocDesc, setNewLocDesc] = useState('');
  const [newLocAtmosphere, setNewLocAtmosphere] = useState('');
  const [newLocFeatures, setNewLocFeatures] = useState('');
  const [newLocHiddenCues, setNewLocHiddenCues] = useState('');
  const [newLocSecrets, setNewLocSecrets] = useState('');
  const [globalLocations, setGlobalLocations] = useState<LocationFile[]>([]);
  const [locBusy, setLocBusy] = useState(false);

  // Sub-location quick add & expand state per parent location
  const [expandedSubLocs, setExpandedSubLocs] = useState<Record<string, boolean>>({});
  const [addingSubForLocId, setAddingSubForLocId] = useState<string | null>(null);
  const [newSubName, setNewSubName] = useState('');
  const [newSubWing, setNewSubWing] = useState('');
  const [newSubAccess, setNewSubAccess] = useState<LocationAccessLevel>('public');
  const [newSubDesc, setNewSubDesc] = useState('');
  const [newSubAtmo, setNewSubAtmo] = useState('');
  const [newSubObjects, setNewSubObjects] = useState('');

  // Inline character subStatusNote drafts
  const [charNoteDrafts, setCharNoteDrafts] = useState<Record<string, string>>({});
  const [subObjDrafts, setSubObjDrafts] = useState<Record<string, string>>({});

  async function handleAddSubLocation(locId: string) {
    if (!newSubName.trim() || locBusy) return;
    setLocBusy(true);
    try {
      await api.saveSubLocation(snapshot.meta.id, locId, {
        name: newSubName.trim(),
        floorOrWing: newSubWing.trim(),
        accessLevel: newSubAccess,
        status: 'intact',
        description: newSubDesc.trim(),
        atmosphere: newSubAtmo.trim(),
        currentState: '',
        notableObjects: newSubObjects
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        typicalOccupants: [],
      });
      setNewSubName('');
      setNewSubWing('');
      setNewSubDesc('');
      setNewSubAtmo('');
      setNewSubObjects('');
      setAddingSubForLocId(null);
      setExpandedSubLocs((prev) => ({ ...prev, [locId]: true }));
      await onRefresh();
    } finally {
      setLocBusy(false);
    }
  }

  useEffect(() => {
    if (tab === 'locations' && globalLocations.length === 0) {
      void api
        .listGlobalLocations()
        .then((list) => setGlobalLocations(list))
        .catch(() => {});
    }
  }, [tab, globalLocations.length]);

  // Mid-campaign Lore / URL upload
  const [loreUrl, setLoreUrl] = useState('');
  const [loreBusy, setLoreBusy] = useState(false);

  // Manual Scheduled Events (Calendar)
  const [schedTitle, setSchedTitle] = useState('');
  const [schedDateISO, setSchedDateISO] = useState(snapshot.timeline.currentDateISO || '');
  const [schedDay, setSchedDay] = useState<string>(String(snapshot.timeline.currentDay + 1));
  const [schedTime, setSchedTime] = useState('');
  const [schedLocation, setSchedLocation] = useState('');
  const [schedDesc, setSchedDesc] = useState('');
  const [schedPriority, setSchedPriority] = useState<'mandatory' | 'optional'>('mandatory');
  const [schedVisibility, setSchedVisibility] = useState<'public' | 'secret'>('public');
  const [schedBusy, setSchedBusy] = useState(false);

  function calcIsoFromDay(dayNum: number): string {
    const m = snapshot.timeline.startDateISO.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m || !Number.isFinite(dayNum) || dayNum < 1) return snapshot.timeline.currentDateISO;
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    d.setUTCDate(d.getUTCDate() + Math.round(dayNum) - 1);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  }

  function calcDayFromIso(iso: string): number {
    const a = snapshot.timeline.startDateISO.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const b = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!a || !b) return snapshot.timeline.currentDay;
    const diff = Math.round(
      (Date.UTC(Number(b[1]), Number(b[2]) - 1, Number(b[3])) -
        Date.UTC(Number(a[1]), Number(a[2]) - 1, Number(a[3]))) /
        86_400_000
    );
    return Math.max(1, 1 + diff);
  }

  function formatIsoBr(iso: string): string {
    const p = iso.split('-');
    return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : iso;
  }

  async function handleAddScheduledEvent() {
    if (!schedTitle.trim() || schedBusy) return;
    setSchedBusy(true);
    try {
      const parsedDay = Number(schedDay);
      await api.saveScheduledEvent(snapshot.meta.id, {
        title: schedTitle.trim(),
        description: schedDesc.trim(),
        targetDateISO: schedDateISO.trim(),
        targetDay: Number.isFinite(parsedDay) && parsedDay >= 1 ? parsedDay : undefined,
        targetTime: schedTime.trim(),
        locationName: schedLocation.trim(),
        priority: schedPriority,
        visibility: schedVisibility,
        source: 'manual',
        status: 'pending',
      });
      setSchedTitle('');
      setSchedDesc('');
      setSchedTime('');
      setSchedLocation('');
      await onRefresh();
    } finally {
      setSchedBusy(false);
    }
  }
  const [portraitBusy, setPortraitBusy] = useState(false);

  // Factions & World State Regenerator state
  const [regenTrigger, setRegenTrigger] = useState<'between_arcs' | 'between_seasons' | 'manual'>('between_arcs');
  const [regenSummary, setRegenSummary] = useState('');
  const [regenTimeHint, setRegenTimeHint] = useState('2 semanas');
  const [regenBusy, setRegenBusy] = useState(false);
  const [newFacName, setNewFacName] = useState('');
  const [newFacKind, setNewFacKind] = useState<FactionKind>('faction');
  const [newFacLeader, setNewFacLeader] = useState('');
  const [newFacTerritory, setNewFacTerritory] = useState('');
  const [newFacGoal, setNewFacGoal] = useState('');

  async function handleRunWorldRegenerator() {
    setRegenBusy(true);
    try {
      await api.regenerateWorldState(snapshot.meta.id, {
        trigger: regenTrigger,
        recentOutcomeSummary: regenSummary.trim() || undefined,
        timePassedHint: regenTimeHint.trim() || undefined,
      });
      setRegenSummary('');
      await onRefresh();
    } finally {
      setRegenBusy(false);
    }
  }

  async function handleCreateFaction(e: React.FormEvent) {
    e.preventDefault();
    if (!newFacName.trim()) return;
    await api.saveFaction(snapshot.meta.id, {
      name: newFacName.trim(),
      kind: newFacKind,
      leader: newFacLeader.trim(),
      territory: newFacTerritory.trim(),
      currentGoal: newFacGoal.trim(),
      currentActivity: newFacGoal.trim(),
      memberIds: newFacLeader.trim() ? [newFacLeader.trim()] : [],
      power: newFacKind === 'personal_circle' ? 2 : 6,
      influence: newFacKind === 'personal_circle' ? 2 : 6,
      stanceTowardPlayer: 'neutral',
    });
    setNewFacName('');
    setNewFacLeader('');
    setNewFacTerritory('');
    setNewFacGoal('');
    await onRefresh();
  }

  async function handleUploadPortraitFile(
    targetType: 'player' | 'character',
    targetId: string | undefined,
    name: string,
    file: File | null
  ) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      if (typeof reader.result !== 'string') return;
      await api.uploadPortrait(snapshot.meta.id, {
        targetType,
        targetId,
        name,
        dataUrl: reader.result,
      });
      await onRefresh();
    };
    reader.readAsDataURL(file);
  }

  async function handleBatchGenerateNpcPortraits(mode: 'stylized_svg' | 'agy_cli') {
    const missing = snapshot.characters.filter((c) => !c.portraitUrl);
    const list = missing.length > 0 ? missing : snapshot.characters;
    if (list.length === 0) return;
    setPortraitBusy(true);
    try {
      await api.generatePortraitsBatch({
        campaignId: snapshot.meta.id,
        mode,
        subjects: list.map((c) => ({
          id: c.id,
          targetType: 'character',
          name: c.name,
          role: c.role,
          tier: c.tier,
          universe: snapshot.meta.universe,
          appearance: c.appearance || c.personality,
          powersOrTraits: c.powersOrTraits || c.tags.join(', '),
        })),
      });
      await onRefresh();
    } finally {
      setPortraitBusy(false);
    }
  }

  useEffect(() => {
    setPlayerDraft(snapshot.player);
  }, [snapshot.player]);

  async function handleSavePlayer() {
    setSavingPlayer(true);
    try {
      await api.savePlayer(snapshot.meta.id, playerDraft);
      await onRefresh();
      setSavedFlag(true);
      setTimeout(() => setSavedFlag(false), 2500);
    } finally {
      setSavingPlayer(false);
    }
  }

  async function handleAddNpc(e: React.FormEvent) {
    e.preventDefault();
    if (!newNpcName.trim()) return;
    await api.saveCharacter(snapshot.meta.id, {
      name: newNpcName.trim(),
      role: newNpcRole.trim() || 'NPC',
      tier: newNpcTier,
      personality: newNpcPersonality.trim(),
      actingSubtext: newNpcSubtext.trim(),
      currentLocationId: snapshot.worldState.activeLocationId,
    });
    setNewNpcName('');
    setNewNpcRole('');
    setNewNpcPersonality('');
    setNewNpcSubtext('');
    await onRefresh();
  }

  async function handleAddLoreUrl() {
    if (!loreUrl.trim()) return;
    setLoreBusy(true);
    try {
      const fetched = await api.ingestUrl(loreUrl.trim());
      await api.saveLoreDocument(snapshot.meta.id, {
        title: fetched.title,
        category: 'world',
        sourceType: 'url',
        sourceRef: fetched.url,
        content: fetched.content,
        includeInNarrator: true,
      });
      setLoreUrl('');
      await onRefresh();
    } finally {
      setLoreBusy(false);
    }
  }

  async function handleUploadLoreFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    setLoreBusy(true);
    try {
      const nameToId = new Map<string, string>(
        snapshot.characters.map((c) => [c.name.trim().toLowerCase(), c.id])
      );
      const nextFactions = new Map(
        (snapshot.worldState.factions ?? []).map((f) => [f.id.toLowerCase(), { ...f, minionIds: [...(f.minionIds ?? [])] }])
      );
      const nextBestiary = new Map(
        (snapshot.worldState.bestiary ?? []).map((b) => [b.id.toLowerCase(), b])
      );
      let worldChanged = false;
      const nextRelations = [...(snapshot.relations.relations ?? [])];
      let relationsChanged = false;

      const mergeBestiaryEntries = (entries: typeof snapshot.worldState.bestiary) => {
        for (const entry of entries) {
          nextBestiary.set(entry.id.toLowerCase(), entry);
          if (entry.factionId) {
            const fac = nextFactions.get(entry.factionId.toLowerCase());
            if (fac && !fac.minionIds.includes(entry.id)) {
              fac.minionIds.push(entry.id);
            }
          }
        }
        worldChanged = true;
      };

      const toFallbackSlug = (s: string) =>
        s
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '_')
          .replace(/^_+|_+$/g, '') || 'npc';

      const resolveEntityId = (rawName: string) => {
        const low = rawName.trim().toLowerCase();
        if (low === 'player' || low === snapshot.player.name.trim().toLowerCase()) return 'player';
        return nameToId.get(low) ?? toFallbackSlug(rawName);
      };

      for (const file of Array.from(files)) {
        const text = await file.text();
        const parsed = await api.ingestFile(file.name, text);
        if (parsed.kind === 'characters_batch') {
          for (const ch of parsed.characters) {
            const saved = await api.saveCharacter(snapshot.meta.id, ch);
            nameToId.set(saved.name.trim().toLowerCase(), saved.id);
          }
          if (parsed.factions && parsed.factions.length > 0) {
            for (const fac of parsed.factions) {
              nextFactions.set(fac.id.toLowerCase(), { ...fac, minionIds: [...(fac.minionIds ?? [])] });
            }
            worldChanged = true;
          }
          if (parsed.bestiary && parsed.bestiary.length > 0) {
            mergeBestiaryEntries(parsed.bestiary);
          }
          if (parsed.locations && parsed.locations.length > 0) {
            for (const loc of parsed.locations) {
              await api.saveLocation(snapshot.meta.id, loc);
            }
          }
          if (parsed.relations && parsed.relations.length > 0) {
            const now = new Date().toISOString();
            const pairKey = (a: string, b: string) => [a, b].sort().join('::');
            const existingByPair = new Map(
              nextRelations.map((r, i) => [pairKey(r.fromId, r.toId), i])
            );
            for (const rel of parsed.relations) {
              const fromId = resolveEntityId(rel.fromName);
              const toId = resolveEntityId(rel.toName);
              if (fromId === toId) continue;
              const entry = {
                id: `rel_${Math.random().toString(36).slice(2, 10)}`,
                fromId,
                toId,
                label: rel.label,
                affinity: rel.affinity,
                trust: rel.trust,
                tension: rel.tension,
                fear: rel.fear,
                respect: rel.respect,
                attachment: rel.attachment,
                isRomantic: rel.isRomantic,
                summary: rel.summary,
                history: rel.historyBasis ? [rel.historyBasis] : ['Importado via template de elenco.'],
                updatedAt: now,
              };
              const idx = existingByPair.get(pairKey(fromId, toId));
              if (idx !== undefined) {
                nextRelations[idx] = { ...entry, id: nextRelations[idx].id };
              } else {
                existingByPair.set(pairKey(fromId, toId), nextRelations.length);
                nextRelations.push(entry);
              }
            }
            relationsChanged = true;
          }
        } else if (parsed.kind === 'bestiary_batch') {
          mergeBestiaryEntries(parsed.bestiary);
        } else if (parsed.kind === 'locations_batch') {
          for (const loc of parsed.locations) {
            await api.saveLocation(snapshot.meta.id, loc);
          }
        } else if (parsed.kind === 'character') {
          const saved = await api.saveCharacter(snapshot.meta.id, parsed.character);
          nameToId.set(saved.name.trim().toLowerCase(), saved.id);
        } else {
          await api.saveLoreDocument(snapshot.meta.id, parsed.lore);
        }
      }

      if (worldChanged) {
        await api.saveWorldState(snapshot.meta.id, {
          ...snapshot.worldState,
          factions: Array.from(nextFactions.values()),
          bestiary: Array.from(nextBestiary.values()),
        });
      }
      if (relationsChanged) {
        await api.saveRelations(snapshot.meta.id, {
          relations: nextRelations,
          updatedAt: new Date().toISOString(),
        });
      }
      await onRefresh();
    } finally {
      setLoreBusy(false);
    }
  }

  async function handleAddLocation(e: React.FormEvent) {
    e.preventDefault();
    if (!newLocName.trim()) return;
    const splitItems = (raw: string) =>
      raw
        .split(/[;\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);
    await api.saveLocation(snapshot.meta.id, {
      name: newLocName.trim(),
      scope: newLocScope,
      category: newLocCategory,
      region: newLocRegion.trim(),
      controlledBy: newLocControlledBy.trim(),
      accessLevel: newLocAccess,
      status: newLocStatus,
      description: newLocDesc.trim(),
      atmosphere: newLocAtmosphere.trim(),
      currentState: LOCATION_STATUS_LABELS[newLocStatus],
      features: splitItems(newLocFeatures),
      hiddenCues: newLocHiddenCues.trim(),
      secrets: splitItems(newLocSecrets),
    });
    setNewLocName('');
    setNewLocRegion('');
    setNewLocControlledBy('');
    setNewLocDesc('');
    setNewLocAtmosphere('');
    setNewLocFeatures('');
    setNewLocHiddenCues('');
    setNewLocSecrets('');
    await onRefresh();
  }

  async function handleImportGlobalLocation(globalLocId: string) {
    setLocBusy(true);
    try {
      await api.importGlobalLocation(snapshot.meta.id, globalLocId);
      await onRefresh();
    } finally {
      setLocBusy(false);
    }
  }

  async function handleAddCanonicalExample(presetId: string) {
    const preset = CANONICAL_LOCATION_EXAMPLES.find((p) => p.id === presetId);
    if (!preset) return;
    setLocBusy(true);
    try {
      await api.saveLocation(snapshot.meta.id, preset);
      await onRefresh();
    } finally {
      setLocBusy(false);
    }
  }

  async function handleSaveToGlobalLibrary(loc: LocationFile) {
    setLocBusy(true);
    try {
      await api.saveGlobalLocation({ ...loc, scope: 'agnostic' });
      const updated = await api.listGlobalLocations();
      setGlobalLocations(updated);
    } finally {
      setLocBusy(false);
    }
  }

  async function handleSetActiveLocation(locationId: string) {
    setLocBusy(true);
    try {
      await api.setActiveLocation(snapshot.meta.id, locationId);
      await onRefresh();
    } finally {
      setLocBusy(false);
    }
  }

  async function handleQuickLocationStatus(loc: LocationFile, status: LocationStatus) {
    setLocBusy(true);
    try {
      await api.saveLocation(snapshot.meta.id, {
        ...loc,
        status,
        currentState: LOCATION_STATUS_LABELS[status],
      });
      await onRefresh();
    } finally {
      setLocBusy(false);
    }
  }

  const tabs: Array<{ id: VaultTab; label: string; count?: number; icon: typeof Shield }> = [
    { id: 'player', label: 'Protagonista', icon: Shield },
    { id: 'characters', label: 'Elenco / NPCs', count: snapshot.characters.length, icon: Users },
    { id: 'factions', label: 'Facções & Mundo Vivo', count: snapshot.worldState.factions.length, icon: Newspaper },
    { id: 'locations', label: 'Locais', count: snapshot.locations.length, icon: MapPin },
    { id: 'lore', label: 'Lore & Links', count: snapshot.lore.length, icon: BookOpen },
    { id: 'relations', label: 'Relações', count: snapshot.relations.relations.length, icon: HeartHandshake },
    { id: 'keeper', label: 'Timeline & World State (Keeper)', count: snapshot.timeline.events.length, icon: Globe },
  ];

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 bg-[#0e121b] px-6 py-3">
        {tabs.map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                active
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-800/70 text-slate-300 hover:bg-slate-800'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {t.label}
              {t.count !== undefined && (
                <span className="rounded-full bg-black/30 px-1.5 py-0.5 text-[10px]">{t.count}</span>
              )}
            </button>
          );
        })}
      </div>

      <div className="flex-1 overflow-y-auto p-6">
        <div className="mx-auto max-w-5xl space-y-6">
          {/* PLAYER SHEET TAB */}
          {tab === 'player' && (
            <div className="rounded-2xl border border-slate-800 bg-[#111522] p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
                <div>
                  <h2 className="text-lg font-bold text-slate-100">
                    Ficha do Protagonista ({playerDraft.system === 'hero_world_yze' ? 'Hero World — Year Zero' : 'RPG Clássico — LiteDnD'})
                  </h2>
                  <p className="text-xs text-slate-400">
                    Persistida em <code className="text-slate-300">world/player.json</code> — usada automaticamente pelo Dice Roller e pelo Narrator.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={savingPlayer}
                  onClick={handleSavePlayer}
                  className="flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  {savingPlayer ? 'Salvando...' : savedFlag ? 'Salvo em Disco!' : 'Salvar Ficha'}
                </button>
              </div>

              <div className="grid gap-4 md:grid-cols-3">
                <div>
                  <label className="text-xs text-slate-400">Nome</label>
                  <input
                    value={playerDraft.name}
                    onChange={(e) => setPlayerDraft({ ...playerDraft, name: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-sm text-slate-100"
                  />
                </div>
                <div>
                  <label className="text-xs text-slate-400">
                    {playerDraft.system === 'hero_world_yze' ? 'Codinome' : 'Título'}
                  </label>
                  <input
                    value={playerDraft.system === 'hero_world_yze' ? playerDraft.codename : playerDraft.title}
                    onChange={(e) =>
                      playerDraft.system === 'hero_world_yze'
                        ? setPlayerDraft({ ...playerDraft, codename: e.target.value })
                        : setPlayerDraft({ ...playerDraft, title: e.target.value })
                    }
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-sm text-slate-100"
                  />
                </div>
                <div>
                  <label className="text-xs text-slate-400">Arquétipo / Classe</label>
                  <input
                    value={playerDraft.archetype}
                    onChange={(e) => setPlayerDraft({ ...playerDraft, archetype: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-sm text-slate-100"
                  />
                </div>
              </div>

              {/* LiteDnD stats */}
              {playerDraft.system === 'lite_dnd' && (
                <>
                  <div className="grid grid-cols-3 gap-3">
                    <div className="rounded-xl border border-slate-800 bg-[#0b0f18] p-3">
                      <label className="text-[11px] text-slate-400">PV Atual / Máx</label>
                      <div className="mt-1 flex items-center gap-2">
                        <input
                          type="number"
                          value={playerDraft.hp.current}
                          onChange={(e) =>
                            setPlayerDraft({
                              ...playerDraft,
                              hp: { ...playerDraft.hp, current: Number(e.target.value) || 0 },
                            })
                          }
                          className="w-16 rounded border border-slate-700 bg-[#141926] px-2 py-1 text-sm font-mono text-emerald-300"
                        />
                        <span className="text-slate-500">/</span>
                        <input
                          type="number"
                          value={playerDraft.hp.max}
                          onChange={(e) =>
                            setPlayerDraft({
                              ...playerDraft,
                              hp: { ...playerDraft.hp, max: Math.max(1, Number(e.target.value) || 1) },
                            })
                          }
                          className="w-16 rounded border border-slate-700 bg-[#141926] px-2 py-1 text-sm font-mono text-slate-200"
                        />
                      </div>
                    </div>
                    <div className="rounded-xl border border-slate-800 bg-[#0b0f18] p-3">
                      <label className="text-[11px] text-slate-400">Classe de Armadura (CA)</label>
                      <input
                        type="number"
                        value={playerDraft.ac}
                        onChange={(e) =>
                          setPlayerDraft({ ...playerDraft, ac: Math.max(1, Number(e.target.value) || 10) })
                        }
                        className="mt-1 w-20 rounded border border-slate-700 bg-[#141926] px-2 py-1 text-sm font-mono text-amber-300"
                      />
                    </div>
                    <div className="rounded-xl border border-slate-800 bg-[#0b0f18] p-3">
                      <label className="text-[11px] text-slate-400">Nível</label>
                      <input
                        type="number"
                        min={1}
                        value={playerDraft.level}
                        onChange={(e) =>
                          setPlayerDraft({ ...playerDraft, level: Math.max(1, Number(e.target.value) || 1) })
                        }
                        className="mt-1 w-20 rounded border border-slate-700 bg-[#141926] px-2 py-1 text-sm font-mono text-indigo-300"
                      />
                    </div>
                    <div className="rounded-xl border border-emerald-500/30 bg-[#0b0f18] p-3">
                      <label className="text-[11px] text-emerald-300">XP (Recurso)</label>
                      <input
                        type="number"
                        min={0}
                        value={playerDraft.xp ?? 0}
                        onChange={(e) => {
                          const v = Math.max(0, Number(e.target.value) || 0);
                          setPlayerDraft({ ...playerDraft, xp: v, totalXpEarned: Math.max(playerDraft.totalXpEarned ?? 0, v) });
                        }}
                        className="mt-1 w-24 rounded border border-slate-700 bg-[#141926] px-2 py-1 text-sm font-mono text-emerald-300"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-3 sm:grid-cols-6">
                    {Object.entries(playerDraft.attributes).map(([key, val]) => {
                      const mod = liteDnDModifier(val);
                      return (
                        <div key={key} className="rounded-xl border border-slate-800 bg-[#0b0f18] p-3 text-center">
                          <div className="text-xs font-bold text-amber-400">{key}</div>
                          <input
                            type="number"
                            min={1}
                            max={30}
                            value={val}
                            onChange={(e) =>
                              setPlayerDraft({
                                ...playerDraft,
                                attributes: {
                                  ...playerDraft.attributes,
                                  [key]: Math.max(1, Number(e.target.value) || 10),
                                },
                              })
                            }
                            className="mt-1 w-14 rounded border border-slate-700 bg-[#141926] py-1 text-center font-mono text-sm text-slate-100"
                          />
                          <div className="mt-1 text-xs font-mono text-slate-400">
                            {mod >= 0 ? `+${mod}` : mod}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}

              {/* Hero World YZE stats */}
              {playerDraft.system === 'hero_world_yze' && (
                <>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    {Object.entries(playerDraft.attributes).map(([key, attr]) => (
                      <div key={key} className="rounded-xl border border-slate-800 bg-[#0b0f18] p-3">
                        <div className="text-xs font-bold text-amber-300">{key} (Base d6)</div>
                        <div className="mt-1.5 flex items-center gap-1.5">
                          <input
                            type="number"
                            min={0}
                            max={15}
                            value={attr.current}
                            onChange={(e) =>
                              setPlayerDraft({
                                ...playerDraft,
                                attributes: {
                                  ...playerDraft.attributes,
                                  [key]: { ...attr, current: Math.max(0, Number(e.target.value) || 0) },
                                },
                              })
                            }
                            className="w-12 rounded border border-slate-700 bg-[#141926] px-1.5 py-1 text-center font-mono text-sm text-emerald-300"
                          />
                          <span className="text-slate-500">/</span>
                          <input
                            type="number"
                            min={1}
                            max={15}
                            value={attr.max}
                            onChange={(e) =>
                              setPlayerDraft({
                                ...playerDraft,
                                attributes: {
                                  ...playerDraft.attributes,
                                  [key]: { ...attr, max: Math.max(1, Number(e.target.value) || 1) },
                                },
                              })
                            }
                            className="w-12 rounded border border-slate-700 bg-[#141926] px-1.5 py-1 text-center font-mono text-sm text-slate-200"
                          />
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="grid grid-cols-3 gap-3">
                    <div className="rounded-xl border border-slate-800 bg-[#0b0f18] p-3">
                      <label className="text-xs text-cyan-300">Pontos Heroicos</label>
                      <input
                        type="number"
                        min={0}
                        value={playerDraft.heroPoints}
                        onChange={(e) =>
                          setPlayerDraft({ ...playerDraft, heroPoints: Math.max(0, Number(e.target.value) || 0) })
                        }
                        className="mt-1 w-20 rounded border border-slate-700 bg-[#141926] px-2 py-1 font-mono text-sm text-slate-100"
                      />
                    </div>
                    <div className="rounded-xl border border-slate-800 bg-[#0b0f18] p-3">
                      <label className="text-xs text-rose-300">Stress / Desgaste</label>
                      <input
                        type="number"
                        min={0}
                        value={playerDraft.stress}
                        onChange={(e) =>
                          setPlayerDraft({ ...playerDraft, stress: Math.max(0, Number(e.target.value) || 0) })
                        }
                        className="mt-1 w-20 rounded border border-slate-700 bg-[#141926] px-2 py-1 font-mono text-sm text-slate-100"
                      />
                    </div>
                    <div className="rounded-xl border border-emerald-500/30 bg-[#0b0f18] p-3">
                      <label className="text-xs text-emerald-300">XP (Recurso)</label>
                      <input
                        type="number"
                        min={0}
                        value={playerDraft.xp ?? 0}
                        onChange={(e) =>
                          setPlayerDraft({ ...playerDraft, xp: Math.max(0, Number(e.target.value) || 0) })
                        }
                        className="mt-1 w-20 rounded border border-slate-700 bg-[#141926] px-2 py-1 font-mono text-sm text-emerald-300"
                      />
                    </div>
                  </div>

                  {/* Powers */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-violet-300">Poderes / Equipamentos (Power Dice)</span>
                      <button
                        type="button"
                        onClick={() =>
                          setPlayerDraft({
                            ...playerDraft,
                            powers: [
                              ...playerDraft.powers,
                              {
                                id: `pwr_${Date.now()}`,
                                name: 'Novo Poder',
                                dice: 2,
                                description: '',
                              },
                            ],
                          })
                        }
                        className="flex items-center gap-1 rounded-lg bg-violet-600/20 px-2.5 py-1 text-xs text-violet-300 hover:bg-violet-600/30"
                      >
                        <Plus className="h-3 w-3" /> Adicionar Poder
                      </button>
                    </div>
                    <div className="grid gap-2 md:grid-cols-2">
                      {playerDraft.powers.map((pwr, idx) => (
                        <div key={pwr.id} className="rounded-xl border border-violet-500/30 bg-[#0b0f18] p-3 space-y-2">
                          <div className="flex items-center gap-2">
                            <input
                              value={pwr.name}
                              onChange={(e) =>
                                setPlayerDraft({
                                  ...playerDraft,
                                  powers: playerDraft.powers.map((p, i) =>
                                    i === idx ? { ...p, name: e.target.value } : p
                                  ),
                                })
                              }
                              className="flex-1 rounded border border-slate-700 bg-[#141926] px-2 py-1 text-xs font-semibold text-slate-100"
                            />
                            <input
                              type="number"
                              min={0}
                              max={8}
                              value={pwr.dice}
                              onChange={(e) =>
                                setPlayerDraft({
                                  ...playerDraft,
                                  powers: playerDraft.powers.map((p, i) =>
                                    i === idx ? { ...p, dice: Math.max(0, Number(e.target.value) || 0) } : p
                                  ),
                                })
                              }
                              className="w-14 rounded border border-slate-700 bg-[#141926] px-2 py-1 text-center font-mono text-xs text-violet-300"
                            />
                            <span className="text-[11px] text-slate-400">d6</span>
                          </div>
                          <input
                            value={pwr.description}
                            onChange={(e) =>
                              setPlayerDraft({
                                ...playerDraft,
                                powers: playerDraft.powers.map((p, i) =>
                                  i === idx ? { ...p, description: e.target.value } : p
                                ),
                              })
                            }
                            placeholder="Descrição do poder..."
                            className="w-full rounded border border-slate-800 bg-[#121622] px-2 py-1 text-xs text-slate-300"
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {/* XP & Progression Panel (Tag-based: yze_questions vs dnd_xp) */}
              <div className="space-y-3 rounded-2xl border border-emerald-500/30 bg-emerald-500/5 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <Sparkles className="h-4 w-4 text-emerald-400" />
                      <h3 className="text-sm font-bold text-emerald-200">XP &amp; Evolução do Personagem</h3>
                      <span className="rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
                        Tag: {progressionMode === 'yze_questions' ? 'yze_questions (5 Perguntas)' : 'dnd_xp (XP & Níveis)'}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-slate-400">
                      Disponível: <strong className="font-mono text-emerald-300">{playerDraft.xp ?? 0} XP</strong>
                      {' · '}Total acumulado na campanha:{' '}
                      <strong className="font-mono text-slate-200">{playerDraft.totalXpEarned ?? 0} XP</strong>
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={xpBusy}
                    onClick={handleEvaluateXp}
                    className="flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50"
                  >
                    {xpBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                    {completedUnscoredCount > 0
                      ? `Calcular XP (${completedUnscoredCount} ep. pendente${completedUnscoredCount > 1 ? 's' : ''})`
                      : 'Calcular XP de Episódios'}
                  </button>
                </div>

                {xpFeedback && (
                  <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
                    {xpFeedback}
                  </div>
                )}
                {xpError && (
                  <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                    {xpError}
                  </div>
                )}

                {/* Year Zero Engine Progressive XP Spend Controls */}
                {playerDraft.system === 'hero_world_yze' && (() => {
                  const selectedSkillVal = xpSkillKey ? (playerDraft.skills[xpSkillKey] ?? 0) : 0;
                  const skillCost = xpSkillKey ? getYzeSkillUpgradeCost(selectedSkillVal) : 5;
                  const selectedPower = playerDraft.powers.find((p) => p.id === xpPowerId);
                  const powerCost = selectedPower ? getYzePowerUpgradeCost(selectedPower.dice) : 5;
                  const selectedAttr = xpAttrKey ? playerDraft.attributes[xpAttrKey] : undefined;
                  const attrCost = selectedAttr ? getYzeAttributeUpgradeCost(selectedAttr.max) : 5;
                  return (
                    <div className="space-y-2">
                      <p className="text-[11px] text-slate-400">
                        Custo progressivo: <strong className="text-emerald-300">5 XP</strong> até nível 4 (Sobre-humano Básico) em Atributos/Poderes (e até 3 em Perícias), depois <strong className="text-amber-300">+5 XP por nível</strong>.
                      </p>
                      <div className="grid gap-2.5 md:grid-cols-3">
                        <div className="rounded-xl border border-slate-800 bg-[#0b0f18] p-3 space-y-2">
                          <div className="text-[11px] font-semibold text-cyan-300">
                            +1 Perícia ({xpSkillKey ? `${skillCost} XP` : '5–15 XP'})
                          </div>
                          <select
                            value={xpSkillKey}
                            onChange={(e) => setXpSkillKey(e.target.value)}
                            className="w-full rounded-lg border border-slate-700 bg-[#141926] px-2 py-1 text-xs text-slate-100"
                          >
                            <option value="">Escolher perícia...</option>
                            {Object.entries(playerDraft.skills)
                              .filter(([, v]) => v < 5)
                              .map(([k, v]) => (
                                <option key={k} value={k}>
                                  {k} ({v} → {v + 1} · {getYzeSkillUpgradeCost(v)} XP)
                                </option>
                              ))}
                          </select>
                          <button
                            type="button"
                            disabled={xpBusy || !xpSkillKey || (playerDraft.xp ?? 0) < skillCost}
                            onClick={() => handleSpendXp({ kind: 'skill', key: xpSkillKey })}
                            className="w-full rounded-lg bg-cyan-600/80 px-2.5 py-1 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-40"
                          >
                            Evoluir Perícia (-{skillCost} XP)
                          </button>
                        </div>

                        <div className="rounded-xl border border-slate-800 bg-[#0b0f18] p-3 space-y-2">
                          <div className="text-[11px] font-semibold text-violet-300">
                            +1d6 Poder ({selectedPower ? `${powerCost} XP` : '5+ XP'})
                          </div>
                          <select
                            value={xpPowerId}
                            onChange={(e) => setXpPowerId(e.target.value)}
                            className="w-full rounded-lg border border-slate-700 bg-[#141926] px-2 py-1 text-xs text-slate-100"
                          >
                            <option value="">Escolher poder...</option>
                            {playerDraft.powers
                              .filter((p) => p.dice < 10)
                              .map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.name} ({p.dice}d6 → {p.dice + 1}d6 · {getYzePowerUpgradeCost(p.dice)} XP)
                                </option>
                              ))}
                          </select>
                          <button
                            type="button"
                            disabled={xpBusy || !xpPowerId || (playerDraft.xp ?? 0) < powerCost}
                            onClick={() => handleSpendXp({ kind: 'power', powerId: xpPowerId })}
                            className="w-full rounded-lg bg-violet-600/80 px-2.5 py-1 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-40"
                          >
                            Evoluir Poder (-{powerCost} XP)
                          </button>
                        </div>

                        <div className="rounded-xl border border-slate-800 bg-[#0b0f18] p-3 space-y-2">
                          <div className="text-[11px] font-semibold text-amber-300">
                            +1 Atributo Máx ({selectedAttr ? `${attrCost} XP` : '5–35 XP'})
                          </div>
                          <select
                            value={xpAttrKey}
                            onChange={(e) => setXpAttrKey(e.target.value)}
                            className="w-full rounded-lg border border-slate-700 bg-[#141926] px-2 py-1 text-xs text-slate-100"
                          >
                            <option value="">Escolher atributo...</option>
                            {Object.entries(playerDraft.attributes).map(([k, a]) => (
                              <option key={k} value={k}>
                                {k} (máx {a.max} → {a.max + 1} · {getYzeAttributeUpgradeCost(a.max)} XP)
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={xpBusy || !xpAttrKey || (playerDraft.xp ?? 0) < attrCost}
                            onClick={() => handleSpendXp({ kind: 'attribute_max', key: xpAttrKey })}
                            className="w-full rounded-lg bg-amber-600/80 px-2.5 py-1 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-40"
                          >
                            Evoluir Atributo (-{attrCost} XP)
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })()}

                {/* LiteDnD Level-Up Progress Bar */}
                {playerDraft.system === 'lite_dnd' && (() => {
                  const nextThreshold = getNextDnDLevelThreshold(playerDraft.level);
                  const currentProgress = Math.max(playerDraft.totalXpEarned ?? 0, playerDraft.xp ?? 0);
                  const pct = nextThreshold ? Math.min(100, Math.round((currentProgress / nextThreshold) * 100)) : 100;
                  const canLevelUp = nextThreshold !== null && currentProgress >= nextThreshold;
                  return (
                    <div className="rounded-xl border border-slate-800 bg-[#0b0f18] p-3 space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-300">
                          {nextThreshold
                            ? `Progresso para Nível ${playerDraft.level + 1}: ${currentProgress} / ${nextThreshold} XP`
                            : 'Nível Máximo (20) atingido!'}
                        </span>
                        <span className="font-mono text-emerald-300">{pct}%</span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-emerald-400 transition-all"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      {nextThreshold && (
                        <button
                          type="button"
                          disabled={xpBusy || !canLevelUp}
                          onClick={() => handleSpendXp({ kind: 'level_up' })}
                          className="w-full rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-40"
                        >
                          {canLevelUp
                            ? `Subir para Nível ${playerDraft.level + 1} (+PV e Proficiência)`
                            : `Faltam ${Math.max(0, nextThreshold - currentProgress)} XP para Nível ${playerDraft.level + 1}`}
                        </button>
                      )}
                    </div>
                  );
                })()}

                {/* Recent XP History */}
                {(playerDraft.xpHistory ?? []).length > 0 && (
                  <div className="space-y-1.5 pt-1">
                    <div className="text-[11px] font-semibold text-slate-400">
                      Histórico de XP ({(playerDraft.xpHistory ?? []).length})
                    </div>
                    <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
                      {[...(playerDraft.xpHistory ?? [])].reverse().map((entry) => (
                        <div
                          key={entry.id}
                          className="rounded-lg border border-slate-800 bg-[#0b0f18] px-3 py-2 text-xs"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-slate-200">{entry.title}</span>
                            <span
                              className={`font-mono font-bold ${
                                entry.amount > 0
                                  ? 'text-emerald-400'
                                  : entry.amount < 0
                                    ? 'text-amber-300'
                                    : 'text-indigo-300'
                              }`}
                            >
                              {entry.amount > 0 ? `+${entry.amount} XP` : entry.amount < 0 ? `${entry.amount} XP` : 'LEVEL UP'}
                            </span>
                          </div>
                          {entry.breakdown.length > 0 && (
                            <ul className="mt-1 space-y-0.5 text-[11px] text-slate-400">
                              {entry.breakdown.map((line, i) => (
                                <li key={i}>• {line}</li>
                              ))}
                            </ul>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Custom Extra Resources from RuleSystem */}
              {Object.keys(playerDraft.customResources ?? {}).length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-cyan-300">
                    Recursos Extras ({snapshot.ruleSystem.name})
                  </div>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    {Object.entries(playerDraft.customResources).map(([resName, resVal]) => (
                      <div key={resName} className="rounded-xl border border-cyan-500/20 bg-[#0b0f18] p-3">
                        <div className="text-xs font-semibold text-cyan-200">{resName}</div>
                        <div className="mt-1 flex items-center gap-1.5">
                          <input
                            type="number"
                            value={resVal.current}
                            onChange={(e) =>
                              setPlayerDraft({
                                ...playerDraft,
                                customResources: {
                                  ...playerDraft.customResources,
                                  [resName]: { ...resVal, current: Number(e.target.value) || 0 },
                                },
                              })
                            }
                            className="w-14 rounded border border-slate-700 bg-[#141926] px-1.5 py-1 text-center font-mono text-xs text-cyan-300"
                          />
                          <span className="text-slate-500">/</span>
                          <span className="font-mono text-xs text-slate-400">{resVal.max}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Inventory & Notes */}
              <div className="grid gap-4 md:grid-cols-2">
                <div>
                  <label className="text-xs text-slate-400">Inventário (1 item por linha)</label>
                  <textarea
                    rows={4}
                    value={playerDraft.inventory.join('\n')}
                    onChange={(e) =>
                      setPlayerDraft({
                        ...playerDraft,
                        inventory: e.target.value.split('\n').map((s) => s.trim()).filter(Boolean),
                      })
                    }
                    className="mt-1 w-full rounded-xl border border-slate-700 bg-[#0b0f18] p-3 text-xs text-slate-200"
                  />
                </div>
                <div>
                  <label className="text-xs text-slate-400">Notas Manuais do Protagonista</label>
                  <textarea
                    rows={4}
                    value={playerDraft.notes}
                    onChange={(e) => setPlayerDraft({ ...playerDraft, notes: e.target.value })}
                    className="mt-1 w-full rounded-xl border border-slate-700 bg-[#0b0f18] p-3 text-xs text-slate-200"
                  />
                </div>
              </div>

              {/* Player Daily Diary & Latest Day Direct Memories */}
              {((playerDraft.diary && playerDraft.diary.length > 0) ||
                (playerDraft.latestDayMemories && playerDraft.latestDayMemories.length > 0)) && (
                <div className="space-y-3 rounded-2xl border border-indigo-500/25 bg-[#0c111d] p-4">
                  <div className="text-xs font-bold uppercase tracking-wider text-indigo-300">
                    Diário do Protagonista (Compactado por Dia pelo SCM)
                  </div>
                  {playerDraft.diary && playerDraft.diary.length > 0 && (
                    <div className="space-y-2">
                      {playerDraft.diary.map((entry) => (
                        <div
                          key={entry.day}
                          className="rounded-xl border border-slate-800 bg-[#101624] px-3 py-2 text-xs text-slate-300"
                        >
                          <span className="font-semibold text-amber-300">[{entry.dateLabel}]</span>{' '}
                          {entry.summary}
                        </div>
                      ))}
                    </div>
                  )}
                  {playerDraft.latestDayMemories && playerDraft.latestDayMemories.length > 0 && (
                    <div className="rounded-xl border border-cyan-500/25 bg-cyan-500/5 px-3 py-2.5 text-xs text-cyan-100 space-y-1">
                      <div className="font-semibold text-cyan-200">
                        Memórias Diretas do Último Dia ({playerDraft.latestDayDateLabel || `Dia ${playerDraft.latestDayNumber ?? '?'}`}):
                      </div>
                      {playerDraft.latestDayMemories.map((m, idx) => (
                        <div key={idx} className="text-[11px] text-slate-200">
                          • {m}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* CHARACTERS TAB */}
          {tab === 'characters' && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-cyan-500/30 bg-cyan-500/5 px-4 py-3">
                <div className="text-xs text-cyan-200">
                  <strong>Cabeças do Elenco:</strong> suba fotos individuais ou gere cabeças automaticamente para todos os NPCs (incluindo randômicos).
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={portraitBusy}
                    onClick={() => void handleBatchGenerateNpcPortraits('stylized_svg')}
                    className="flex items-center gap-1 rounded-lg bg-cyan-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
                  >
                    <Sparkles className="h-3.5 w-3.5" /> Gerar Cabeças (Rápido)
                  </button>
                  <button
                    type="button"
                    disabled={portraitBusy}
                    onClick={() => void handleBatchGenerateNpcPortraits('agy_cli')}
                    className="flex items-center gap-1 rounded-lg border border-violet-500/40 bg-violet-500/15 px-3 py-1.5 text-xs font-semibold text-violet-200 hover:bg-violet-500/25 disabled:opacity-50"
                  >
                    <Sparkles className="h-3.5 w-3.5" /> Gerar via AGY CLI
                  </button>
                </div>
              </div>

              <form
                onSubmit={handleAddNpc}
                className="flex flex-wrap gap-2 rounded-2xl border border-slate-800 bg-[#111522] p-4"
              >
                <input
                  value={newNpcName}
                  onChange={(e) => setNewNpcName(e.target.value)}
                  placeholder="Nome do NPC..."
                  className="flex-1 min-w-[160px] rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                />
                <input
                  value={newNpcRole}
                  onChange={(e) => setNewNpcRole(e.target.value)}
                  placeholder="Papel / Ocupação..."
                  className="flex-1 min-w-[160px] rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                />
                <select
                  value={newNpcTier}
                  onChange={(e) => setNewNpcTier(e.target.value as CharacterTier)}
                  className="rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                >
                  <option value="secondary">Secundário</option>
                  <option value="tertiary">Terciário</option>
                  <option value="villain">Vilão / Boss</option>
                  <option value="ally">Aliado</option>
                  <option value="neutral">Neutro</option>
                </select>
                <input
                  value={newNpcPersonality}
                  onChange={(e) => setNewNpcPersonality(e.target.value)}
                  placeholder="Personalidade..."
                  className="flex-[2] min-w-[200px] rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                />
                <input
                  value={newNpcSubtext}
                  onChange={(e) => setNewNpcSubtext(e.target.value)}
                  placeholder="Subtexto de atuação (tiques p/ Narrator sem spoiler)..."
                  className="flex-[2] min-w-[220px] rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                />
                <button
                  type="submit"
                  className="flex items-center gap-1 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
                >
                  <Plus className="h-3.5 w-3.5" /> Criar NPC
                </button>
              </form>

              <div className="grid gap-4 md:grid-cols-2">
                {snapshot.characters.map((c) => (
                  <div
                    key={c.id}
                    className="rounded-2xl border border-slate-800 bg-[#111522] p-5 space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <div className="relative h-12 w-12 shrink-0 overflow-hidden rounded-xl border border-slate-700 bg-[#0b0f18] flex items-center justify-center">
                          {c.portraitUrl ? (
                            <img src={c.portraitUrl} alt={c.name} className="h-full w-full object-cover" />
                          ) : (
                            <span className="text-xs font-bold text-slate-400">
                              {c.name.slice(0, 2).toUpperCase()}
                            </span>
                          )}
                          <label
                            title="Subir foto da cabeça"
                            className="absolute inset-0 flex cursor-pointer items-center justify-center bg-black/55 opacity-0 transition hover:opacity-100"
                          >
                            <Camera className="h-4 w-4 text-white" />
                            <input
                              type="file"
                              accept="image/*"
                              onChange={(e) =>
                                void handleUploadPortraitFile('character', c.id, c.name, e.target.files?.[0] ?? null)
                              }
                              className="hidden"
                            />
                          </label>
                        </div>
                        <div>
                          <div className="flex items-center gap-2">
                            <h3 className="font-bold text-slate-100">{c.name}</h3>
                            <span className="rounded bg-indigo-500/20 px-1.5 py-0.5 text-[10px] uppercase text-indigo-300">
                              {c.tier}
                            </span>
                          </div>
                          <p className="text-xs text-indigo-300">{c.role}</p>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center justify-end gap-1.5">
                        <select
                          value={c.status}
                          onChange={(e) =>
                            void api
                              .saveCharacter(snapshot.meta.id, {
                                ...c,
                                status: e.target.value as CharacterStatus,
                              })
                              .then(() => onRefresh())
                          }
                          title="Status principal do personagem"
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase ${
                            c.status === 'dead'
                              ? 'border-rose-500/40 bg-rose-500/15 text-rose-300'
                              : c.status === 'injured' || c.status === 'missing'
                                ? 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                                : c.status === 'retired'
                                  ? 'border-slate-600 bg-slate-800 text-slate-400'
                                  : 'border-emerald-500/30 bg-slate-800 text-emerald-300'
                          }`}
                        >
                          {(Object.keys(CHARACTER_STATUS_LABELS) as CharacterStatus[]).map((st) => (
                            <option key={st} value={st} className="bg-[#111522] text-slate-100">
                              {CHARACTER_STATUS_LABELS[st]}
                            </option>
                          ))}
                        </select>
                        <select
                          value={c.subStatus ?? 'available'}
                          onChange={(e) =>
                            void api
                              .saveCharacter(snapshot.meta.id, {
                                ...c,
                                subStatus: e.target.value as CharacterSubStatus,
                              })
                              .then(() => onRefresh())
                          }
                          title="Sub-status / atividade atual do personagem"
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                            c.subStatus === 'captured' || c.subStatus === 'unconscious'
                              ? 'border-rose-500/40 bg-rose-500/15 text-rose-200'
                              : c.subStatus === 'training' || c.subStatus === 'on_mission' || c.subStatus === 'patrolling'
                                ? 'border-cyan-500/40 bg-cyan-500/15 text-cyan-200'
                                : c.subStatus === 'recovering' || c.subStatus === 'in_hiding' || c.subStatus === 'busy'
                                  ? 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                                  : 'border-slate-700 bg-slate-800/80 text-slate-300'
                          }`}
                        >
                          {(Object.keys(CHARACTER_SUBSTATUS_LABELS) as CharacterSubStatus[]).map((sub) => (
                            <option key={sub} value={sub} className="bg-[#111522] text-slate-100">
                              {CHARACTER_SUBSTATUS_LABELS[sub]}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <input
                        value={charNoteDrafts[c.id] ?? c.subStatusNote ?? ''}
                        onChange={(e) =>
                          setCharNoteDrafts((prev) => ({ ...prev, [c.id]: e.target.value }))
                        }
                        onBlur={(e) => {
                          const nextVal = e.target.value.trim();
                          if (nextVal !== (c.subStatusNote ?? '').trim()) {
                            void api
                              .saveCharacter(snapshot.meta.id, { ...c, subStatusNote: nextVal })
                              .then(() => onRefresh());
                          }
                        }}
                        placeholder="Atividade atual / detalhe do sub-status (ex: Treinando na Sala de Perigo)..."
                        className="w-full rounded-lg border border-slate-800 bg-[#0b0f18] px-2.5 py-1 text-[11px] text-slate-200 placeholder-slate-500 focus:border-cyan-500/50 focus:outline-none"
                      />
                    </div>
                    {/* Threat Level (1-10) & Asymmetric Stats (1-10) */}
                    {(() => {
                      const tLvl = resolveThreatLevel(c) ?? 2;
                      const attrKeys = snapshot.ruleSystem.attributes.map((a) => a.key);
                      const conVal = c.stats
                        ? Object.entries(c.stats).find(([k]) => k.toLowerCase().includes('const') || k.toLowerCase().includes('vigor'))?.[1]
                        : undefined;
                      const reqSucc = computeRequiredSuccesses(tLvl, conVal);
                      return (
                        <div className="rounded-lg border border-slate-800/90 bg-[#0b0f18] p-2 space-y-1.5">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px]">
                            <div className="flex items-center gap-1.5">
                              <span className="font-semibold text-rose-300">Threat Tier (1–10):</span>
                              <select
                                value={c.threatLevel ?? tLvl}
                                onChange={(e) => {
                                  const nextLvl = Number(e.target.value);
                                  void api
                                    .saveCharacter(snapshot.meta.id, { ...c, threatLevel: nextLvl })
                                    .then(() => onRefresh());
                                }}
                                className="rounded border border-slate-700 bg-[#141926] px-1.5 py-0.5 text-[10px] font-semibold text-slate-200"
                              >
                                {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((lvl) => (
                                  <option key={lvl} value={lvl}>
                                    {THREAT_LEVEL_META[lvl].label}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <span className="rounded bg-rose-500/15 px-1.5 py-0.5 font-mono text-[10px] text-rose-200">
                              ~{reqSucc} sucesso{reqSucc > 1 ? 's' : ''} p/ derrubar
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {attrKeys.map((attrKey) => {
                              const currentVal = c.stats?.[attrKey];
                              return (
                                <label
                                  key={attrKey}
                                  title={currentVal ? `${attrKey} ${currentVal}: ${getAttributeScaleLabel(attrKey, currentVal)}` : `Padrão balanceado (Tier ${tLvl})`}
                                  className="flex items-center gap-1 rounded border border-slate-800 bg-[#121726] px-1.5 py-0.5 text-[10px] text-slate-300"
                                >
                                  <span>{attrKey.slice(0, 4)}</span>
                                  <input
                                    type="number"
                                    min={1}
                                    max={10}
                                    placeholder={String(tLvl)}
                                    defaultValue={currentVal ?? ''}
                                    onBlur={(e) => {
                                      const raw = e.target.value.trim();
                                      const nextStats = { ...(c.stats ?? {}) };
                                      if (!raw) {
                                        delete nextStats[attrKey];
                                      } else {
                                        const num = Math.max(1, Math.min(10, Math.round(Number(raw) || tLvl)));
                                        nextStats[attrKey] = num;
                                      }
                                      void api
                                        .saveCharacter(snapshot.meta.id, {
                                          ...c,
                                          stats: Object.keys(nextStats).length > 0 ? nextStats : undefined,
                                        })
                                        .then(() => onRefresh());
                                    }}
                                    className="w-8 rounded bg-[#0a0e17] px-1 text-center font-mono text-[10px] text-amber-300"
                                  />
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })()}
                    {c.appearance && (
                      <p className="text-xs text-slate-400">
                        <strong className="text-slate-300">Físico:</strong> {c.appearance}
                      </p>
                    )}
                    {c.personality && <p className="text-xs text-slate-300">{c.personality}</p>}
                    {c.speechStyle && (
                      <p className="text-xs text-cyan-300/90">
                        <strong>Jeito de Falar:</strong> {c.speechStyle}
                      </p>
                    )}
                    {c.exampleDialogue && (
                      <p className="text-[11px] italic text-slate-300">
                        &ldquo;{c.exampleDialogue}&rdquo;
                      </p>
                    )}
                    {c.powersOrTraits && (
                      <p className="text-xs text-violet-300">
                        <strong>Poderes:</strong> {c.powersOrTraits}
                      </p>
                    )}
                    {c.weaknesses && (
                      <p className="text-xs text-rose-300/90">
                        <strong>Fraquezas:</strong> {c.weaknesses}
                      </p>
                    )}
                    {c.goals.length > 0 && (
                      <div className="text-xs text-slate-400">
                        <strong className="text-slate-200">Objetivos:</strong> {c.goals.join(' · ')}
                      </div>
                    )}
                    {c.actingSubtext && (
                      <div className="rounded-lg bg-indigo-500/10 border border-indigo-500/20 px-2.5 py-1.5 text-xs text-indigo-200">
                        <strong>Subtexto de Atuação (Narrator — sem spoiler):</strong> {c.actingSubtext}
                      </div>
                    )}
                    {c.secrets.length > 0 && (
                      <div className="rounded-lg bg-amber-500/10 border border-amber-500/20 px-2.5 py-1.5 text-xs text-amber-200">
                        <strong>Segredos (GMD/Keeper — oculto do Narrator):</strong> {c.secrets.join(' · ')}
                      </div>
                    )}
                    {(c.longTermMemorySummary || c.mediumTermMemorySummary) && (
                      <div className="space-y-1.5 border-t border-slate-800 pt-2 text-[11px]">
                        {c.longTermMemorySummary && (
                          <div className="rounded-lg border border-slate-700/70 bg-slate-900/70 px-2.5 py-1.5 text-slate-300">
                            <strong className="text-slate-200">Memória de Longo Prazo (&gt;25 atrás):</strong>{' '}
                            {c.longTermMemorySummary}
                          </div>
                        )}
                        {c.mediumTermMemorySummary && (
                          <div className="rounded-lg border border-cyan-500/20 bg-cyan-500/10 px-2.5 py-1.5 text-cyan-100">
                            <strong className="text-cyan-200">Memória de Médio Prazo (20 anteriores):</strong>{' '}
                            {c.mediumTermMemorySummary}
                          </div>
                        )}
                      </div>
                    )}
                    {c.memories.length > 0 && (
                      <div className="border-t border-slate-800 pt-2 text-[11px] text-slate-400 space-y-0.5">
                        <div className="font-semibold text-slate-300">
                          Memórias (SCM · {c.memories.length} salvas; últimas {Math.min(5, c.memories.length)} literais no Narrator):
                        </div>
                        {c.memories.map((m, i) => (
                          <div key={i}>• {m}</div>
                        ))}
                      </div>
                    )}
                    <div className="text-[10px] font-mono text-slate-500">
                      world/characters/{c.id}.json
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* FACTIONS & WORLD STATE REGENERATOR TAB */}
          {tab === 'factions' && (
            <div className="space-y-6">
              {/* World State Regenerator Control Card */}
              <div className="rounded-2xl border border-amber-500/40 bg-[#121725] p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="flex items-center gap-2 text-base font-bold text-amber-300">
                      <RefreshCw className="h-4 w-4" /> World State Regenerator — Fazer o Mundo Girar
                    </h2>
                    <p className="mt-1 text-xs text-slate-300">
                      Simula <strong>reações diretas ao player</strong> (ex: vilões com medo evitando confronto), <strong>eventos independentes pelo universo</strong> e <strong>núcleos cotidianos que nem ligam</strong> e continuam vivendo a própria vida.
                    </p>
                  </div>
                </div>

                <div className="grid gap-3 md:grid-cols-12">
                  <select
                    value={regenTrigger}
                    onChange={(e) => {
                      const val = e.target.value as 'between_arcs' | 'between_seasons' | 'manual';
                      setRegenTrigger(val);
                      setRegenTimeHint(val === 'between_seasons' ? '2 meses' : val === 'between_arcs' ? '2 semanas' : '3 dias');
                    }}
                    className="md:col-span-3 rounded-xl border border-slate-700 bg-[#0b0f18] px-3 py-2 text-xs text-slate-100"
                  >
                    <option value="between_arcs">Entre Arcos</option>
                    <option value="between_seasons">Entre Seasons (Salto Maior)</option>
                    <option value="manual">Giro Manual do Mundo</option>
                  </select>
                  <input
                    value={regenTimeHint}
                    onChange={(e) => setRegenTimeHint(e.target.value)}
                    placeholder="Tempo passado (ex: 2 semanas, 3 meses)"
                    className="md:col-span-3 rounded-xl border border-slate-700 bg-[#0b0f18] px-3 py-2 text-xs text-slate-100"
                  />
                  <input
                    value={regenSummary}
                    onChange={(e) => setRegenSummary(e.target.value)}
                    placeholder="Feito recente (opcional — ex: O Player e os X-Men derrotaram o Apocalipse...)"
                    className="md:col-span-6 rounded-xl border border-slate-700 bg-[#0b0f18] px-3 py-2 text-xs text-slate-100"
                  />
                </div>

                <button
                  type="button"
                  disabled={regenBusy}
                  onClick={handleRunWorldRegenerator}
                  className="flex items-center gap-2 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 px-5 py-2.5 text-xs font-black text-slate-950 hover:from-amber-400 hover:to-orange-400 disabled:opacity-50"
                >
                  {regenBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                  {regenBusy ? 'Keeper girando o universo...' : 'Girar o Mundo Agora (Regenerate World State)'}
                </button>
              </div>

              {/* Add Faction / Solo Actor / Personal Circle */}
              <form
                onSubmit={handleCreateFaction}
                className="grid gap-2 rounded-2xl border border-slate-800 bg-[#111522] p-4 md:grid-cols-12"
              >
                <input
                  value={newFacName}
                  onChange={(e) => setNewFacName(e.target.value)}
                  placeholder="Nova Facção / Ator Solo / Círculo (ex: Núcleo Peter Parker NY)..."
                  className="md:col-span-3 rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                />
                <select
                  value={newFacKind}
                  onChange={(e) => setNewFacKind(e.target.value as FactionKind)}
                  className="md:col-span-2 rounded-lg border border-slate-700 bg-[#0b0f18] px-2 py-1.5 text-xs text-slate-100"
                >
                  <option value="faction">Facção / Grupo</option>
                  <option value="solo_actor">Ator Solo (1 NPC)</option>
                  <option value="personal_circle">Círculo Pessoal</option>
                </select>
                <input
                  value={newFacLeader}
                  onChange={(e) => setNewFacLeader(e.target.value)}
                  placeholder="Líder / NPC foco"
                  className="md:col-span-2 rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                />
                <input
                  value={newFacTerritory}
                  onChange={(e) => setNewFacTerritory(e.target.value)}
                  placeholder="Território / Cidade"
                  className="md:col-span-2 rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                />
                <input
                  value={newFacGoal}
                  onChange={(e) => setNewFacGoal(e.target.value)}
                  placeholder="Objetivo / Rotina atual"
                  className="md:col-span-2 rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                />
                <button
                  type="submit"
                  className="md:col-span-1 rounded-lg bg-indigo-600 px-2 py-1.5 text-xs font-bold text-white hover:bg-indigo-500"
                >
                  + Add
                </button>
              </form>

              {/* Factions Grid */}
              <div className="grid gap-4 md:grid-cols-2">
                {snapshot.worldState.factions.map((f) => {
                  const stanceColor: Record<FactionStance, string> = {
                    allied: 'bg-emerald-500/20 text-emerald-300',
                    friendly: 'bg-cyan-500/20 text-cyan-300',
                    neutral: 'bg-slate-700 text-slate-300',
                    wary: 'bg-amber-500/20 text-amber-300',
                    fearful: 'bg-orange-500/20 text-orange-300',
                    hostile: 'bg-rose-500/20 text-rose-300',
                  };
                  return (
                    <div key={f.id} className="rounded-2xl border border-slate-800 bg-[#111522] p-5 space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <h3 className="font-bold text-white">{f.name}</h3>
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-cyan-300">
                              {f.kind === 'faction' ? 'Facção' : f.kind === 'solo_actor' ? 'Ator Solo' : 'Círculo Pessoal'}
                            </span>
                            <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${stanceColor[f.stanceTowardPlayer]}`}>
                              {f.stanceTowardPlayer === 'fearful' ? 'Com Medo' : f.stanceTowardPlayer}
                            </span>
                          </div>
                          <div className="text-xs text-slate-400">
                            {f.leader ? `Líder/Foco: ${f.leader}` : ''}{' '}
                            {f.territory ? `· 📍 ${f.territory}` : ''}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            await api.deleteFaction(snapshot.meta.id, f.id);
                            await onRefresh();
                          }}
                          className="text-slate-500 hover:text-rose-400"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>

                      <div className="flex gap-3 text-[11px] font-mono text-slate-400">
                        <span>Poder: {f.power}/10</span>
                        <span>Influência: {f.influence}/10</span>
                      </div>
                      {f.currentGoal && (
                        <div className="text-xs text-slate-200">
                          <strong>Objetivo / Rotina:</strong> {f.currentGoal}
                        </div>
                      )}
                      {f.currentActivity && (
                        <div className="text-xs text-slate-400">
                          <strong>Fazendo agora:</strong> {f.currentActivity}
                        </div>
                      )}
                      {f.reactionToPlayer && (
                        <div className="rounded-lg border border-amber-500/20 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-200">
                          <strong>Reação ao Player:</strong> {f.reactionToPlayer}
                        </div>
                      )}
                      {f.memberIds.length > 0 && (
                        <div className="flex flex-wrap gap-1 pt-1">
                          {f.memberIds.map((m, i) => (
                            <span key={i} className="rounded bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300">
                              {m}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Boletim do Universo (World Turns Feed) */}
              <div className="space-y-4">
                <h3 className="flex items-center gap-2 text-sm font-bold text-slate-100">
                  <Newspaper className="h-4 w-4 text-amber-400" />
                  Boletim do Universo — &quot;Enquanto Isso no Mundo...&quot; ({snapshot.worldState.worldTurns.length})
                </h3>
                {snapshot.worldState.worldTurns.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-slate-700 p-8 text-center text-xs text-slate-400">
                    Nenhum giro do mundo registrado ainda. Clique em <strong>Girar o Mundo Agora</strong> acima ou avance de Arco!
                  </div>
                ) : (
                  snapshot.worldState.worldTurns.map((turn) => (
                    <div key={turn.id} className="rounded-2xl border border-slate-800 bg-[#111522] p-5 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
                        <div>
                          <span className="rounded bg-amber-500/20 px-2 py-0.5 text-[10px] font-bold uppercase text-amber-300">
                            {turn.trigger === 'between_seasons'
                              ? 'Entre Seasons'
                              : turn.trigger === 'between_arcs'
                                ? 'Entre Arcos'
                                : 'Giro Manual'}{' '}
                            · +{turn.timePassedLabel}
                          </span>
                          <h4 className="mt-1 text-base font-bold text-white">{turn.headline}</h4>
                        </div>
                      </div>
                      <div className="space-y-2.5">
                        {turn.events.map((ev) => {
                          const impactBadge =
                            ev.impactLevel === 'direct_reaction'
                              ? { label: 'Reação Direta ao Player', cls: 'bg-rose-500/20 text-rose-300 border-rose-500/30' }
                              : ev.impactLevel === 'indirect_ripple'
                                ? { label: 'Reflexo Indireto', cls: 'bg-amber-500/20 text-amber-300 border-amber-500/30' }
                                : { label: 'Vida Própria / Sem Efeito', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' };
                          return (
                            <div key={ev.id} className="rounded-xl border border-slate-800 bg-[#0b0f18] p-3.5 space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-xs font-bold text-indigo-300">{ev.actorName}</span>
                                <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${impactBadge.cls}`}>
                                  {impactBadge.label}
                                </span>
                                <span className="text-[10px] uppercase text-slate-500">{ev.scope}</span>
                              </div>
                              <div className="text-sm font-semibold text-slate-100">{ev.title}</div>
                              <p className="text-xs text-slate-300 leading-relaxed">{ev.description}</p>
                              {ev.howTheyViewPlayer && (
                                <p className="text-[11px] italic text-slate-400">
                                  Postura sobre o Player: {ev.howTheyViewPlayer}
                                </p>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* LOCATIONS TAB */}
          {tab === 'locations' && (
            <div className="space-y-6">
              {/* Quick Canonical Blueprints & Reusable Agnostic Library */}
              <div className="grid gap-4 md:grid-cols-2">
                <div className="rounded-2xl border border-indigo-500/30 bg-[#111522] p-4 space-y-2.5">
                  <div className="text-xs font-bold text-indigo-300">
                    Bases & Locais Canônicos (1 clique)
                  </div>
                  <p className="text-[11px] text-slate-400">
                    Adicione HQs icônicos com features, nível de acesso e segredos de GMD já estruturados:
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {CANONICAL_LOCATION_EXAMPLES.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        disabled={locBusy}
                        onClick={() => void handleAddCanonicalExample(preset.id)}
                        className="rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-1 text-[11px] font-medium text-indigo-200 hover:bg-indigo-500/20 disabled:opacity-50"
                      >
                        + {preset.name}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="rounded-2xl border border-cyan-500/30 bg-[#111522] p-4 space-y-2.5">
                  <div className="text-xs font-bold text-cyan-300">
                    Biblioteca Global de Locais Agnósticos (data/locations/)
                  </div>
                  <p className="text-[11px] text-slate-400">
                    Cenários reutilizáveis de missão/campo para qualquer campanha (importa cópia editável):
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {globalLocations.map((loc) => (
                      <button
                        key={loc.id}
                        type="button"
                        disabled={locBusy}
                        onClick={() => void handleImportGlobalLocation(loc.id)}
                        className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1 text-[11px] font-medium text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-50"
                      >
                        + {loc.name}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Create Custom Location Form */}
              <form
                onSubmit={handleAddLocation}
                className="rounded-2xl border border-slate-800 bg-[#111522] p-4 space-y-3"
              >
                <div className="text-xs font-bold text-slate-200">
                  Criar Novo Local na Campanha (Canônico ou Agnóstico)
                </div>
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                  <input
                    value={newLocName}
                    onChange={(e) => setNewLocName(e.target.value)}
                    placeholder="Nome (ex: Base Secreta da S.H.I.E.L.D., Floresta Russa)..."
                    className="sm:col-span-2 rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                  />
                  <select
                    value={newLocScope}
                    onChange={(e) => setNewLocScope(e.target.value as LocationScope)}
                    className="rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                  >
                    {(Object.entries(LOCATION_SCOPE_LABELS) as [LocationScope, string][]).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                  <select
                    value={newLocCategory}
                    onChange={(e) => setNewLocCategory(e.target.value as LocationCategory)}
                    className="rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                  >
                    {(Object.entries(LOCATION_CATEGORY_LABELS) as [LocationCategory, string][]).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                  <input
                    value={newLocRegion}
                    onChange={(e) => setNewLocRegion(e.target.value)}
                    placeholder="Região (ex: Sibéria, Manhattan)..."
                    className="rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                  />
                  <input
                    value={newLocControlledBy}
                    onChange={(e) => setNewLocControlledBy(e.target.value)}
                    placeholder="Controlado por (ex: S.H.I.E.L.D., Neutro)..."
                    className="rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                  />
                  <select
                    value={newLocAccess}
                    onChange={(e) => setNewLocAccess(e.target.value as LocationAccessLevel)}
                    className="rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                  >
                    {(Object.entries(LOCATION_ACCESS_LABELS) as [LocationAccessLevel, string][]).map(([k, v]) => (
                      <option key={k} value={k}>
                        Acesso: {v}
                      </option>
                    ))}
                  </select>
                  <select
                    value={newLocStatus}
                    onChange={(e) => setNewLocStatus(e.target.value as LocationStatus)}
                    className="rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                  >
                    {(Object.entries(LOCATION_STATUS_LABELS) as [LocationStatus, string][]).map(([k, v]) => (
                      <option key={k} value={k}>
                        Status: {v}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid gap-2 md:grid-cols-2">
                  <input
                    value={newLocDesc}
                    onChange={(e) => setNewLocDesc(e.target.value)}
                    placeholder="Descrição geral do local..."
                    className="rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                  />
                  <input
                    value={newLocAtmosphere}
                    onChange={(e) => setNewLocAtmosphere(e.target.value)}
                    placeholder="Atmosfera / clima (ex: neve densa, luz fria, cheiro de óleo)..."
                    className="rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                  />
                  <input
                    value={newLocFeatures}
                    onChange={(e) => setNewLocFeatures(e.target.value)}
                    placeholder="Features / perigos (separe por ';', ex: Heliporto; Sem sinal de rádio; Frio extremo)..."
                    className="rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                  />
                  <input
                    value={newLocHiddenCues}
                    onChange={(e) => setNewLocHiddenCues(e.target.value)}
                    placeholder="Pistas ambientais observáveis (Narrator atua sem dar spoiler)..."
                    className="rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    value={newLocSecrets}
                    onChange={(e) => setNewLocSecrets(e.target.value)}
                    placeholder="Segredos do local (exclusivo GMD/Keeper — oculto do Narrator pelo Fog-of-War; separe por ';')..."
                    className="flex-1 min-w-[260px] rounded-lg border border-amber-500/30 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                  />
                  <button
                    type="submit"
                    className="flex items-center gap-1 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
                  >
                    <Plus className="h-3.5 w-3.5" /> Criar Local
                  </button>
                </div>
              </form>

              {/* Existing Campaign Locations */}
              <div className="grid gap-4 md:grid-cols-2">
                {snapshot.locations.map((loc) => {
                  const isActive = snapshot.worldState.activeLocationId === loc.id;
                  return (
                    <div
                      key={loc.id}
                      className={`rounded-2xl border p-5 space-y-2.5 ${
                        isActive
                          ? 'border-emerald-500/50 bg-[#111926]'
                          : 'border-slate-800 bg-[#111522]'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <h3 className="font-bold text-slate-100">{loc.name}</h3>
                            {isActive && (
                              <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                                LOCAL ATIVO
                              </span>
                            )}
                          </div>
                          <div className="mt-1 flex flex-wrap gap-1.5 text-[10px]">
                            <span
                              className={`rounded px-1.5 py-0.5 font-semibold ${
                                loc.scope === 'agnostic'
                                  ? 'bg-cyan-500/20 text-cyan-200'
                                  : 'bg-indigo-500/20 text-indigo-200'
                              }`}
                            >
                              {LOCATION_SCOPE_LABELS[loc.scope ?? 'canonical']}
                            </span>
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">
                              {LOCATION_CATEGORY_LABELS[loc.category ?? 'other']}
                            </span>
                            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-200">
                              {LOCATION_ACCESS_LABELS[loc.accessLevel ?? 'public']}
                            </span>
                            {loc.region && <span className="text-slate-400">· {loc.region}</span>}
                          </div>
                        </div>

                        <select
                          value={loc.status ?? 'intact'}
                          disabled={locBusy}
                          onChange={(e) => void handleQuickLocationStatus(loc, e.target.value as LocationStatus)}
                          className="rounded-lg border border-slate-700 bg-[#0b0f18] px-2 py-1 text-[11px] text-slate-200"
                          title="Alterar status estrutural/tático do local"
                        >
                          {(Object.entries(LOCATION_STATUS_LABELS) as [LocationStatus, string][]).map(([k, v]) => (
                            <option key={k} value={k}>
                              {v}
                            </option>
                          ))}
                        </select>
                      </div>

                      {loc.controlledBy && (
                        <div className="text-xs text-slate-300">
                          <strong className="text-slate-200">Controle:</strong> {loc.controlledBy}
                        </div>
                      )}
                      {loc.description && <p className="text-xs text-slate-300">{loc.description}</p>}
                      {loc.atmosphere && (
                        <p className="text-xs italic text-slate-400">Atmosfera: {loc.atmosphere}</p>
                      )}
                      <div className="text-xs text-cyan-300">Estado: {loc.currentState}</div>

                      {loc.features && loc.features.length > 0 && (
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {loc.features.map((feat, i) => (
                            <span
                              key={i}
                              className="rounded-md border border-slate-700 bg-[#0b0f18] px-2 py-0.5 text-[11px] text-slate-200"
                            >
                              ✦ {feat}
                            </span>
                          ))}
                        </div>
                      )}

                      {loc.hiddenCues && (
                        <div className="rounded-lg border border-indigo-500/20 bg-indigo-500/10 px-2.5 py-1.5 text-xs text-indigo-200">
                          <strong>Pistas Observáveis (Narrator — sem spoiler):</strong> {loc.hiddenCues}
                        </div>
                      )}

                      {loc.secrets && loc.secrets.length > 0 && (
                        <div className="rounded-lg border border-amber-500/20 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-200">
                          <strong>Segredos do Local (GMD/Keeper — oculto do Narrator):</strong>{' '}
                          {loc.secrets.join(' · ')}
                        </div>
                      )}

                      {loc.notableFacts.length > 0 && (
                        <div className="border-t border-slate-800 pt-2 text-[11px] text-slate-400 space-y-0.5">
                          {loc.notableFacts.map((f, i) => (
                            <div key={i}>• {f}</div>
                          ))}
                        </div>
                      )}

                      {/* Sub-Locations (Rooms / Wings / Areas inside this Location) */}
                      <div className="rounded-xl border border-slate-800/90 bg-[#0b0f18] p-3 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedSubLocs((prev) => ({ ...prev, [loc.id]: !(prev[loc.id] ?? isActive) }))
                            }
                            className="text-[11px] font-semibold text-indigo-300 hover:text-indigo-200"
                          >
                            {(expandedSubLocs[loc.id] ?? isActive) ? '▾' : '▸'} Sub-Locais / Salas (
                            {(loc.subLocations ?? []).length})
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setAddingSubForLocId((prev) => (prev === loc.id ? null : loc.id))
                            }
                            className="inline-flex items-center gap-1 rounded-md border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 text-[10px] font-semibold text-indigo-200 hover:bg-indigo-500/20"
                          >
                            <Plus className="h-3 w-3" /> Nova Sala
                          </button>
                        </div>

                        {addingSubForLocId === loc.id && (
                          <div className="rounded-lg border border-indigo-500/30 bg-[#111622] p-2.5 space-y-2 text-xs">
                            <div className="grid gap-2 sm:grid-cols-3">
                              <input
                                value={newSubName}
                                onChange={(e) => setNewSubName(e.target.value)}
                                placeholder="Nome da sala (ex: Jardim de Inverno)"
                                className="rounded border border-slate-700 bg-[#0b0f18] px-2 py-1 text-slate-100"
                              />
                              <input
                                value={newSubWing}
                                onChange={(e) => setNewSubWing(e.target.value)}
                                placeholder="Andar / Ala (ex: 2º Andar — Ala Leste)"
                                className="rounded border border-slate-700 bg-[#0b0f18] px-2 py-1 text-slate-100"
                              />
                              <select
                                value={newSubAccess}
                                onChange={(e) => setNewSubAccess(e.target.value as LocationAccessLevel)}
                                className="rounded border border-slate-700 bg-[#0b0f18] px-2 py-1 text-slate-100"
                              >
                                <option value="public">Acesso: Público</option>
                                <option value="restricted">Acesso: Restrito</option>
                                <option value="secret">Acesso: Secreto</option>
                              </select>
                            </div>
                            <input
                              value={newSubDesc}
                              onChange={(e) => setNewSubDesc(e.target.value)}
                              placeholder="Descrição visual, móveis, layout, saídas..."
                              className="w-full rounded border border-slate-700 bg-[#0b0f18] px-2 py-1 text-slate-100"
                            />
                            <div className="grid gap-2 sm:grid-cols-2">
                              <input
                                value={newSubAtmo}
                                onChange={(e) => setNewSubAtmo(e.target.value)}
                                placeholder="Atmosfera / cheiro / iluminação..."
                                className="rounded border border-slate-700 bg-[#0b0f18] px-2 py-1 text-slate-100"
                              />
                              <input
                                value={newSubObjects}
                                onChange={(e) => setNewSubObjects(e.target.value)}
                                placeholder="Objetos notáveis (separados por vírgula)"
                                className="rounded border border-slate-700 bg-[#0b0f18] px-2 py-1 text-slate-100"
                              />
                            </div>
                            <div className="flex justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => setAddingSubForLocId(null)}
                                className="rounded border border-slate-700 px-2.5 py-1 text-[11px] text-slate-300"
                              >
                                Cancelar
                              </button>
                              <button
                                type="button"
                                disabled={locBusy || !newSubName.trim()}
                                onClick={() => void handleAddSubLocation(loc.id)}
                                className="rounded bg-indigo-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                              >
                                Salvar Sala
                              </button>
                            </div>
                          </div>
                        )}

                        {(expandedSubLocs[loc.id] ?? isActive) && (loc.subLocations ?? []).length > 0 && (
                          <div className="grid gap-2 md:grid-cols-2">
                            {(loc.subLocations ?? []).map((sub) => {
                              const isActiveSub =
                                isActive && snapshot.worldState.activeSubLocationId === sub.id;
                              return (
                                <div
                                  key={sub.id}
                                  className={`rounded-lg border p-2.5 space-y-1 text-[11px] ${
                                    isActiveSub
                                      ? 'border-emerald-500/50 bg-emerald-950/20'
                                      : 'border-slate-800 bg-[#111522]'
                                  }`}
                                >
                                  <div className="flex items-start justify-between gap-2">
                                    <div>
                                      <span className="font-bold text-slate-100">{sub.name}</span>
                                      {sub.floorOrWing && (
                                        <span className="ml-1.5 text-[10px] text-slate-400">
                                          · {sub.floorOrWing}
                                        </span>
                                      )}
                                    </div>
                                    <div className="flex items-center gap-1 shrink-0">
                                      <button
                                        type="button"
                                        disabled={locBusy}
                                        onClick={() =>
                                          void api
                                            .setActiveLocation(snapshot.meta.id, loc.id, sub.id)
                                            .then(() => onRefresh())
                                        }
                                        className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                          isActiveSub
                                            ? 'bg-emerald-500/25 text-emerald-200'
                                            : 'bg-slate-800 text-slate-300 hover:bg-emerald-500/20 hover:text-emerald-200'
                                        }`}
                                      >
                                        {isActiveSub ? 'Ativa' : 'Ir'}
                                      </button>
                                      <button
                                        type="button"
                                        disabled={locBusy}
                                        onClick={() =>
                                          void api
                                            .deleteSubLocation(snapshot.meta.id, loc.id, sub.id)
                                            .then(() => onRefresh())
                                        }
                                        className="rounded p-0.5 text-slate-500 hover:text-rose-300"
                                        title="Remover sala"
                                      >
                                        <Trash2 className="h-3 w-3" />
                                      </button>
                                    </div>
                                  </div>
                                  {sub.description && <p className="text-slate-300">{sub.description}</p>}
                                  {sub.atmosphere && (
                                    <p className="text-[10px] italic text-slate-400">{sub.atmosphere}</p>
                                  )}
                                  <div className="space-y-1">
                                    {sub.notableObjects.length > 0 && (
                                      <div className="flex flex-wrap items-center gap-1 text-[10px]">
                                        <strong className="text-cyan-300/90">Objetos:</strong>
                                        {sub.notableObjects.map((obj, oi) => (
                                          <span
                                            key={oi}
                                            className="inline-flex items-center gap-1 rounded bg-cyan-500/10 border border-cyan-500/20 px-1.5 py-0.5 text-cyan-200"
                                          >
                                            {obj}
                                            <button
                                              type="button"
                                              disabled={locBusy}
                                              onClick={() =>
                                                void api
                                                  .saveSubLocation(snapshot.meta.id, loc.id, {
                                                    ...sub,
                                                    notableObjects: sub.notableObjects.filter((_, i) => i !== oi),
                                                  })
                                                  .then(() => onRefresh())
                                              }
                                              title="Remover objeto desta sala"
                                              className="text-cyan-400/70 hover:text-rose-300"
                                            >
                                              ×
                                            </button>
                                          </span>
                                        ))}
                                      </div>
                                    )}
                                    <div className="flex items-center gap-1">
                                      <input
                                        value={subObjDrafts[`${loc.id}:${sub.id}`] ?? ''}
                                        onChange={(e) =>
                                          setSubObjDrafts((prev) => ({
                                            ...prev,
                                            [`${loc.id}:${sub.id}`]: e.target.value,
                                          }))
                                        }
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter') {
                                            const val = (subObjDrafts[`${loc.id}:${sub.id}`] ?? '').trim();
                                            if (!val) return;
                                            void api
                                              .saveSubLocation(snapshot.meta.id, loc.id, {
                                                ...sub,
                                                notableObjects: [...sub.notableObjects, val],
                                              })
                                              .then(() => {
                                                setSubObjDrafts((prev) => ({
                                                  ...prev,
                                                  [`${loc.id}:${sub.id}`]: '',
                                                }));
                                                return onRefresh();
                                              });
                                          }
                                        }}
                                        placeholder="+ Colocar objeto na sala (ex: TV de 30 polegadas)..."
                                        className="flex-1 rounded border border-slate-800 bg-[#0b0f18] px-1.5 py-0.5 text-[10px] text-slate-200 placeholder-slate-500"
                                      />
                                      <button
                                        type="button"
                                        disabled={locBusy || !(subObjDrafts[`${loc.id}:${sub.id}`] ?? '').trim()}
                                        onClick={() => {
                                          const val = (subObjDrafts[`${loc.id}:${sub.id}`] ?? '').trim();
                                          if (!val) return;
                                          void api
                                            .saveSubLocation(snapshot.meta.id, loc.id, {
                                              ...sub,
                                              notableObjects: [...sub.notableObjects, val],
                                            })
                                            .then(() => {
                                              setSubObjDrafts((prev) => ({
                                                ...prev,
                                                [`${loc.id}:${sub.id}`]: '',
                                              }));
                                              return onRefresh();
                                            });
                                        }}
                                        className="rounded bg-cyan-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-40"
                                      >
                                        +
                                      </button>
                                    </div>
                                  </div>
                                  {sub.typicalOccupants.length > 0 && (
                                    <p className="text-[10px] text-indigo-300/90">
                                      <strong>Frequente:</strong> {sub.typicalOccupants.join(', ')}
                                    </p>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-2">
                        <span className="text-[10px] font-mono text-slate-500">
                          world/locations/{loc.id}.json
                        </span>
                        <div className="flex items-center gap-1.5">
                          {!isActive && (
                            <button
                              type="button"
                              disabled={locBusy}
                              onClick={() => void handleSetActiveLocation(loc.id)}
                              className="rounded-md bg-emerald-600/20 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-600/30 disabled:opacity-50"
                            >
                              Definir como Local Ativo
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={locBusy}
                            onClick={() => void handleSaveToGlobalLibrary(loc)}
                            className="rounded-md border border-slate-700 bg-slate-800/80 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-700 disabled:opacity-50"
                            title="Salvar cópia reutilizável na biblioteca global (data/locations/)"
                          >
                            Salvar na Biblioteca
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* LORE & LINKS TAB */}
          {tab === 'lore' && (
            <div className="space-y-5">
              <div className="grid gap-4 md:grid-cols-2">
                <div className="rounded-2xl border border-slate-800 bg-[#111522] p-4 space-y-2.5">
                  <div className="flex items-center gap-2 text-xs font-bold text-cyan-300">
                    <Link2 className="h-4 w-4" /> Importar Link de Wiki / Contexto
                  </div>
                  <div className="flex gap-2">
                    <input
                      value={loreUrl}
                      onChange={(e) => setLoreUrl(e.target.value)}
                      placeholder="https://..."
                      className="flex-1 rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                    />
                    <button
                      type="button"
                      disabled={loreBusy || !loreUrl.trim()}
                      onClick={handleAddLoreUrl}
                      className="rounded-lg bg-cyan-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
                    >
                      Baixar
                    </button>
                  </div>
                </div>

                <div className="rounded-2xl border border-slate-800 bg-[#111522] p-4 space-y-2.5">
                  <div className="flex items-center gap-2 text-xs font-bold text-indigo-300">
                    <FileUp className="h-4 w-4" /> Subir Arquivos (.txt, .md, .json / SillyTavern Cards)
                  </div>
                  <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500">
                    <FileUp className="h-3.5 w-3.5" /> Selecionar Arquivos
                    <input
                      type="file"
                      multiple
                      accept=".txt,.md,.json"
                      onChange={(e) => void handleUploadLoreFiles(e.target.files)}
                      className="hidden"
                    />
                  </label>
                </div>
              </div>

              {snapshot.lore.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-700 p-8 text-center text-sm text-slate-400">
                  Nenhum documento de Lore em <code className="text-slate-300">world/lore/</code> ainda.
                </div>
              ) : (
                <div className="space-y-3">
                  {snapshot.lore.map((doc) => (
                    <div key={doc.id} className="rounded-2xl border border-slate-800 bg-[#111522] p-5 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <h3 className="font-bold text-slate-100">{doc.title}</h3>
                          <span className="rounded bg-slate-800 px-2 py-0.5 text-[10px] uppercase text-cyan-300">
                            {doc.sourceType}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            await api.deleteLoreDocument(snapshot.meta.id, doc.id);
                            await onRefresh();
                          }}
                          className="text-slate-500 hover:text-rose-400"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                      {doc.sourceRef && (
                        <div className="text-[11px] font-mono text-slate-500 truncate">{doc.sourceRef}</div>
                      )}
                      <p className="whitespace-pre-wrap text-xs text-slate-300 max-h-40 overflow-y-auto">
                        {doc.content}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* RELATIONS TAB — Visual 6-Axis Relationship Meter Board (Sharded Sparse Disk Graph) */}
          {tab === 'relations' && (
            <div className="space-y-4">
              <div className="rounded-2xl border border-indigo-500/30 bg-indigo-500/5 p-4 text-xs text-indigo-100 space-y-1">
                <div>
                  <strong className="text-indigo-300">Sistema de 6 Eixos + Arquétipos Únicos:</strong>{' '}
                  <span className="text-pink-300">Afinidade (-10..+10)</span> ·{' '}
                  <span className="text-emerald-300">Confiança (-10..+10)</span> ·{' '}
                  <span className="text-rose-300">Tensão (0..10)</span> ·{' '}
                  <span className="text-orange-300">Temor (0..10)</span> ·{' '}
                  <span className="text-cyan-300">Respeito (-10..+10)</span> ·{' '}
                  <span className="text-violet-300">Apego (0..10 ou até 20 em Romance)</span>.
                </div>
                <div className="text-[11px] text-slate-400">
                  Escalável para centenas de NPCs: salvo de forma esparsa em shards individuais (<code className="text-slate-300">world/relations/by_entity/&lt;id&gt;.json</code>) e recalculado automaticamente pelo <strong>SCM</strong> ao final de cada episódio.
                </div>
              </div>

              {snapshot.relations.relations.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-700 p-8 text-center text-sm text-slate-400">
                  Nenhuma relação registrada ainda. Jogue um episódio e rode o <strong>SCM</strong> ou crie no Campaign Creator!
                </div>
              ) : (
                snapshot.relations.relations.map((r, rIdx) => {
                  const profile = computeRelationProfile(r);
                  const affinityVal = r.affinity ?? 0;
                  const fearVal = r.fear ?? 0;
                  const respectVal = r.respect ?? 0;
                  const attachmentVal = r.attachment ?? 0;
                  const isRomantic = Boolean(r.isRomantic) || attachmentVal > 10;

                  const updateRel = async (patch: Record<string, unknown>) => {
                    const updatedList = snapshot.relations.relations.map((item, i) => {
                      if (i !== rIdx) return item;
                      const merged = { ...item, ...patch, updatedAt: new Date().toISOString() };
                      const nextFear = merged.fear ?? 0;
                      const nextBaseAffinity =
                        'affinity' in patch
                          ? Number(patch.affinity ?? 0)
                          : (merged.baseAffinity ?? merged.affinity ?? 0);
                      return {
                        ...merged,
                        baseAffinity: nextBaseAffinity,
                        affinity: clampAffinityByFear(nextBaseAffinity, nextFear),
                      };
                    });
                    await api.saveRelations(snapshot.meta.id, {
                      relations: updatedList,
                      updatedAt: new Date().toISOString(),
                    });
                    await onRefresh();
                  };

                  const meters: Array<{
                    key: string;
                    label: string;
                    val: number;
                    min: number;
                    max: number;
                    color: string;
                    barCls: string;
                    signed?: boolean;
                  }> = [
                    {
                      key: 'affinity',
                      label: profile.affinityCappedByFear
                        ? `Afinidade (base ${profile.baseAffinity >= 0 ? `+${profile.baseAffinity}` : profile.baseAffinity} · teto +${profile.affinityCap})`
                        : profile.affinityCap < 10
                          ? `Afinidade (teto +${profile.affinityCap})`
                          : 'Afinidade',
                      val: profile.expressedAffinity,
                      min: -10,
                      max: 10,
                      color: 'text-pink-300',
                      barCls: affinityVal >= 0 ? 'bg-pink-500' : 'bg-rose-600',
                      signed: true,
                    },
                    { key: 'trust', label: 'Confiança', val: r.trust, min: -10, max: 10, color: 'text-emerald-300', barCls: r.trust >= 0 ? 'bg-emerald-500' : 'bg-rose-600', signed: true },
                    { key: 'tension', label: 'Tensão', val: r.tension, min: 0, max: 10, color: 'text-rose-300', barCls: 'bg-rose-500' },
                    { key: 'fear', label: 'Temor', val: fearVal, min: 0, max: 10, color: 'text-orange-300', barCls: 'bg-orange-500' },
                    { key: 'respect', label: 'Respeito', val: respectVal, min: -10, max: 10, color: 'text-cyan-300', barCls: respectVal >= 0 ? 'bg-cyan-500' : 'bg-rose-600', signed: true },
                    { key: 'attachment', label: isRomantic ? 'Apego ♥ Romance' : 'Apego', val: attachmentVal, min: 0, max: profile.attachmentCap, color: 'text-violet-300', barCls: isRomantic ? 'bg-pink-500' : 'bg-violet-500' },
                  ];

                  return (
                    <div
                      key={r.id}
                      className="rounded-2xl border border-slate-800 bg-[#111522] p-5 space-y-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 text-sm font-bold text-slate-100">
                          <span>{r.fromId === 'player' ? snapshot.player.name : r.fromId}</span>
                          <span className="text-slate-500">→</span>
                          <span>{r.toId === 'player' ? snapshot.player.name : r.toId}</span>
                          <span className="rounded-full bg-indigo-500/20 px-2.5 py-0.5 text-xs text-indigo-300">
                            {r.label}
                          </span>
                          <span className="rounded-full bg-amber-500/15 border border-amber-500/30 px-2.5 py-0.5 text-[11px] font-bold text-amber-200">
                            {profile.archetype}
                          </span>
                          {profile.uniqueTags.map((t) => (
                            <span key={t} className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] text-cyan-300">
                              {t}
                            </span>
                          ))}
                        </div>

                        <label className="flex items-center gap-1.5 text-xs text-pink-300 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={isRomantic}
                            onChange={(e) => {
                              const nextRom = e.target.checked;
                              void updateRel({
                                isRomantic: nextRom,
                                attachment: clampAttachment(attachmentVal, nextRom),
                              });
                            }}
                            className="accent-pink-500"
                          />
                          Romance (Apego até 20)
                        </label>
                      </div>

                      {/* 6 Visual Meter Bars with Direct +/- Adjustment */}
                      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        {meters.map((m) => {
                          const pct = ((m.val - m.min) / (m.max - m.min)) * 100;
                          const display = m.signed
                            ? m.val >= 0
                              ? `+${m.val}`
                              : `${m.val}`
                            : `${m.val}/${m.max}`;
                          return (
                            <div key={m.key} className="rounded-xl border border-slate-800 bg-[#0b0f18] p-3 space-y-1.5">
                              <div className="flex items-center justify-between text-xs">
                                <span className="text-slate-400">{m.label}</span>
                                <div className={`flex items-center gap-1.5 font-mono font-bold ${m.color}`}>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void updateRel({ [m.key]: Math.max(m.min, m.val - 1) })
                                    }
                                    className="h-5 w-5 rounded bg-slate-800 text-slate-300 hover:bg-slate-700"
                                  >
                                    -
                                  </button>
                                  <span>{display}</span>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void updateRel({ [m.key]: Math.min(m.max, m.val + 1) })
                                    }
                                    className="h-5 w-5 rounded bg-slate-800 text-slate-300 hover:bg-slate-700"
                                  >
                                    +
                                  </button>
                                </div>
                              </div>
                              <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                                <div className={`h-full transition-all ${m.barCls}`} style={{ width: `${pct}%` }} />
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      {r.summary && <p className="text-xs text-slate-300">{r.summary}</p>}
                      {r.history.length > 0 && (
                        <div className="border-t border-slate-800 pt-2 text-[11px] text-slate-400 space-y-0.5">
                          <div className="font-semibold text-slate-300">Histórico da Relação:</div>
                          {r.history.map((h, i) => (
                            <div key={i}>• {h}</div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* KEEPER TIMELINE & WORLD STATE TAB */}
          {tab === 'keeper' && (
            <div className="space-y-6">
              <div className="rounded-2xl border border-emerald-500/30 bg-[#111622] p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-emerald-300">
                    <Clock className="h-5 w-5" />
                    <h2 className="font-bold">Relógio Canônico (Keeper): {snapshot.timeline.currentInWorldDate}</h2>
                  </div>
                  <span className="text-xs font-mono text-slate-400">world/timeline.json & world_state.json</span>
                </div>
                <p className="text-sm text-slate-200">{snapshot.worldState.summary}</p>
                {snapshot.worldState.continuityBrief && (
                  <div className="rounded-xl border border-slate-800 bg-[#0b0f18] p-3 text-xs text-slate-300">
                    <strong className="text-emerald-300">Continuity Brief:</strong> {snapshot.worldState.continuityBrief}
                  </div>
                )}
                {snapshot.worldState.continuityAlerts.length > 0 && (
                  <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200 space-y-1">
                    <div className="flex items-center gap-1.5 font-bold text-rose-300">
                      <AlertTriangle className="h-4 w-4" /> Alertas de Continuidade
                    </div>
                    {snapshot.worldState.continuityAlerts.map((a, i) => (
                      <div key={i}>• {a}</div>
                    ))}
                  </div>
                )}
              </div>

              {/* Threat / World Clocks */}
              <div className="space-y-3">
                <h3 className="text-sm font-bold text-slate-200">Relógios de Mundo & Ameaças</h3>
                {snapshot.worldState.clocks.length === 0 ? (
                  <p className="text-xs text-slate-500">Nenhum relógio ativo.</p>
                ) : (
                  <div className="grid gap-3 md:grid-cols-2">
                    {snapshot.worldState.clocks.map((clk) => (
                      <div key={clk.id} className="rounded-xl border border-slate-800 bg-[#111522] p-4 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-sm font-semibold text-slate-100">{clk.name}</span>
                          <span className="font-mono text-xs font-bold text-amber-300">
                            {clk.current} / {clk.max}
                          </span>
                        </div>
                        <div className="flex gap-1">
                          {Array.from({ length: clk.max }).map((_, i) => (
                            <div
                              key={i}
                              className={`h-2.5 flex-1 rounded-sm ${
                                i < clk.current ? 'bg-amber-500' : 'bg-slate-800'
                              }`}
                            />
                          ))}
                        </div>
                        <p className="text-xs text-slate-400">{clk.description}</p>
                        {clk.consequence && (
                          <p className="text-[11px] text-rose-300/90">Ao completar: {clk.consequence}</p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Scheduled Events Calendar (Manual + Chat Pins + Keeper Auto) */}
              <div className="rounded-2xl border border-amber-500/30 bg-[#111522] p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-amber-300">
                    <Calendar className="h-4 w-4" />
                    <h3 className="text-sm font-bold">Calendário de Eventos Agendados (Aviso ao GMD e Narrator no Dia)</h3>
                  </div>
                  <span className="text-[11px] text-slate-400">
                    Hoje: {formatIsoBr(snapshot.timeline.currentDateISO)} (Dia {snapshot.timeline.currentDay})
                  </span>
                </div>

                {/* Add Scheduled Event Form */}
                <div className="rounded-xl border border-slate-800 bg-[#0b0f18] p-3.5 space-y-2.5">
                  <div className="grid gap-2.5 md:grid-cols-4">
                    <input
                      value={schedTitle}
                      onChange={(e) => setSchedTitle(e.target.value)}
                      placeholder="Título (ex: Show da Cristal / Dazzler)"
                      className="md:col-span-2 rounded-lg border border-slate-700 bg-[#111622] px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500"
                    />
                    <input
                      type="date"
                      value={schedDateISO}
                      onChange={(e) => {
                        setSchedDateISO(e.target.value);
                        if (e.target.value) setSchedDay(String(calcDayFromIso(e.target.value)));
                      }}
                      title="Data exata no calendário da campanha"
                      className="rounded-lg border border-slate-700 bg-[#111622] px-2.5 py-1.5 text-xs text-slate-100"
                    />
                    <div className="flex gap-2">
                      <input
                        type="number"
                        min={1}
                        value={schedDay}
                        onChange={(e) => {
                          setSchedDay(e.target.value);
                          const n = Number(e.target.value);
                          if (Number.isFinite(n) && n >= 1) setSchedDateISO(calcIsoFromDay(n));
                        }}
                        placeholder="Dia"
                        title="Dia da campanha (sincronizado com a data)"
                        className="w-20 rounded-lg border border-slate-700 bg-[#111622] px-2.5 py-1.5 text-xs text-slate-100"
                      />
                      <input
                        value={schedTime}
                        onChange={(e) => setSchedTime(e.target.value)}
                        placeholder="21:00"
                        title="Horário opcional (HH:mm)"
                        className="flex-1 rounded-lg border border-slate-700 bg-[#111622] px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500"
                      />
                    </div>
                  </div>
                  <div className="grid gap-2.5 md:grid-cols-3">
                    <input
                      value={schedLocation}
                      onChange={(e) => setSchedLocation(e.target.value)}
                      placeholder="Local (opcional, ex: Clube em Manhattan)"
                      className="rounded-lg border border-slate-700 bg-[#111622] px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500"
                    />
                    <select
                      value={schedPriority}
                      onChange={(e) => setSchedPriority(e.target.value as 'mandatory' | 'optional')}
                      className="rounded-lg border border-slate-700 bg-[#111622] px-2.5 py-1.5 text-xs text-slate-100"
                    >
                      <option value="mandatory">Obrigatório (Aviso sério no dia)</option>
                      <option value="optional">Opcional (Gancho no dia)</option>
                    </select>
                    <select
                      value={schedVisibility}
                      onChange={(e) => setSchedVisibility(e.target.value as 'public' | 'secret')}
                      className="rounded-lg border border-slate-700 bg-[#111622] px-2.5 py-1.5 text-xs text-slate-100"
                    >
                      <option value="public">Público (combinado em RP)</option>
                      <option value="secret">Secreto (Fog-of-War até o dia)</option>
                    </select>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <input
                      value={schedDesc}
                      onChange={(e) => setSchedDesc(e.target.value)}
                      placeholder="Instrução / detalhes para o GMD e o Narrator no dia do evento..."
                      className="flex-1 min-w-[220px] rounded-lg border border-slate-700 bg-[#111622] px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500"
                    />
                    <button
                      type="button"
                      disabled={schedBusy || !schedTitle.trim()}
                      onClick={() => void handleAddScheduledEvent()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-1.5 text-xs font-bold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
                    >
                      <Plus className="h-3.5 w-3.5" /> Agendar Evento
                    </button>
                  </div>
                </div>

                {/* Scheduled Events List */}
                {(snapshot.timeline.scheduledEvents ?? []).length === 0 ? (
                  <p className="text-xs text-slate-500">
                    Nenhum evento agendado ainda. Adicione manualmente acima, clique no ícone de Pin em qualquer fala do roleplay, ou deixe o Keeper capturar compromissos automaticamente ao encerrar o episódio.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {[...(snapshot.timeline.scheduledEvents ?? [])]
                      .sort((a, b) => (a.targetDay ?? 9999) - (b.targetDay ?? 9999))
                      .map((ev) => {
                        const targetDay = ev.targetDay ?? calcDayFromIso(ev.targetDateISO);
                        const daysLeft = targetDay - snapshot.timeline.currentDay;
                        const statusPill =
                          ev.status === 'completed'
                            ? { text: 'Concluído', cls: 'bg-emerald-500/20 text-emerald-300' }
                            : ev.status === 'cancelled'
                              ? { text: 'Cancelado', cls: 'bg-slate-700 text-slate-400' }
                              : daysLeft < 0
                                ? { text: `Atrasado (${Math.abs(daysLeft)}d)`, cls: 'bg-rose-500/20 text-rose-300' }
                                : daysLeft === 0
                                  ? { text: 'HOJE — Aviso Ativo', cls: 'bg-rose-500/25 text-rose-200 font-bold' }
                                  : daysLeft === 1
                                    ? { text: 'Amanhã', cls: 'bg-amber-500/20 text-amber-200' }
                                    : { text: `Em ${daysLeft} dias`, cls: 'bg-indigo-500/20 text-indigo-200' };
                        const srcLabel =
                          ev.source === 'chat_pin'
                            ? 'Pin do Chat'
                            : ev.source === 'keeper_auto'
                              ? 'Auto Keeper'
                              : 'Manual';
                        return (
                          <div
                            key={ev.id}
                            className={`rounded-xl border p-3.5 flex flex-wrap items-start justify-between gap-3 ${
                              ev.status === 'completed'
                                ? 'border-slate-800/70 bg-[#0d111a] opacity-70'
                                : daysLeft <= 0
                                  ? 'border-rose-500/40 bg-rose-950/20'
                                  : 'border-slate-800 bg-[#0d121d]'
                            }`}
                          >
                            <div className="space-y-1 min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                                <span className={`rounded px-1.5 py-0.5 ${statusPill.cls}`}>
                                  {statusPill.text}
                                </span>
                                <span className="font-mono text-amber-300">
                                  {ev.targetDateISO ? `${formatIsoBr(ev.targetDateISO)} (Dia ${targetDay})` : `Dia ${targetDay}`}
                                  {ev.targetTime ? ` · ${ev.targetTime}` : ''}
                                </span>
                                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                                  {ev.priority === 'mandatory' ? 'Obrigatório' : 'Opcional'}
                                </span>
                                {ev.visibility === 'secret' && (
                                  <span className="inline-flex items-center gap-1 rounded bg-violet-500/20 px-1.5 py-0.5 text-[10px] text-violet-300">
                                    <EyeOff className="h-2.5 w-2.5" /> Fog-of-War
                                  </span>
                                )}
                                <span className="inline-flex items-center gap-1 rounded bg-slate-800/80 px-1.5 py-0.5 text-[10px] text-slate-400">
                                  {ev.source === 'chat_pin' && <Pin className="h-2.5 w-2.5" />}
                                  {srcLabel}
                                </span>
                              </div>
                              <div className={`text-sm font-bold ${ev.status === 'completed' ? 'line-through text-slate-400' : 'text-slate-100'}`}>
                                {ev.title}
                              </div>
                              {ev.locationName && (
                                <div className="text-[11px] text-slate-400">Local: {ev.locationName}</div>
                              )}
                              {ev.description && (
                                <p className="text-xs text-slate-300">{ev.description}</p>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() =>
                                  void api
                                    .updateScheduledEvent(snapshot.meta.id, ev.id, {
                                      status: ev.status === 'completed' ? 'pending' : 'completed',
                                    })
                                    .then(() => onRefresh())
                                }
                                title={ev.status === 'completed' ? 'Reabrir como pendente' : 'Marcar como concluído'}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2 py-1 text-[11px] text-slate-200 hover:border-emerald-500/50 hover:text-emerald-300"
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                {ev.status === 'completed' ? 'Reabrir' : 'Concluir'}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void api
                                    .deleteScheduledEvent(snapshot.meta.id, ev.id)
                                    .then(() => onRefresh())
                                }
                                title="Excluir evento agendado"
                                className="rounded-lg border border-slate-700 bg-slate-800/80 p-1.5 text-slate-400 hover:border-rose-500/50 hover:text-rose-300"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                  </div>
                )}
              </div>

              {/* Chronological Timeline */}
              <div className="space-y-3">
                <h3 className="text-sm font-bold text-slate-200">Linha do Tempo Canônica</h3>
                {snapshot.timeline.events.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    Os eventos entram na timeline automaticamente ao encerrar um episódio (Keeper).
                  </p>
                ) : (
                  <div className="space-y-2 border-l-2 border-emerald-500/40 pl-4">
                    {snapshot.timeline.events.map((ev) => (
                      <div key={ev.id} className="rounded-xl border border-slate-800 bg-[#111522] p-3.5">
                        <div className="flex items-center gap-2 text-[11px] font-mono font-semibold">
                          {ev.isPreCampaign ? (
                            <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-amber-300">
                              HISTÓRIA PRÉ-CAMPANHA · {ev.inWorldTime}
                            </span>
                          ) : (
                            <span className="text-emerald-300">
                              {ev.inWorldTime} (Dia {ev.day})
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 text-sm font-bold text-slate-100">{ev.title}</div>
                        <p className="mt-0.5 text-xs text-slate-300">{ev.description}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
