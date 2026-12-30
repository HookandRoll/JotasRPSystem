import { useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Camera,
  Check,
  ClipboardCopy,
  Download,
  FileUp,
  Flame,
  Globe,
  Image as ImageIcon,
  Layers,
  Link2,
  Loader2,
  MapPin,
  Network,
  Plus,
  Shield,
  Sparkles,
  Trash2,
  Users,
  Wand2,
} from 'lucide-react';
import {
  BESTIARY_JSON_TEMPLATE,
  BUILT_IN_AGNOSTIC_LOCATIONS,
  CANONICAL_LOCATION_EXAMPLES,
  CHARACTER_AI_PROMPT_TEMPLATE,
  CHARACTER_BATCH_JSON_TEMPLATE,
  CHARACTER_MARKDOWN_TEMPLATE,
  clampAttachment,
  computeRelationProfile,
  createPlayerSheetFromRuleSystem,
  LOCATION_SCOPE_LABELS,
  LOCATION_STATUS_LABELS,
  THREAT_TIER_META,
  type BestiaryEntry,
  type CharacterFile,
  type CharacterStatus,
  type CharacterSubStatus,
  type CharacterTier,
  type FactionKind,
  type FactionStance,
  type FactionState,
  type LocationFile,
  type LocationScope,
  type LocationStatus,
  type LoreDocument,
  type PlayerSheet,
  type RuleSystemDefinition,
  type ThreatTier,
  type WorldHistoryEvent,
} from '@rps/shared';
import { LiteDnDSheetFields } from './LiteDnDSheetFields';
import { api, type CampaignSnapshot } from '../api';

interface CampaignCreatorViewProps {
  systems: RuleSystemDefinition[];
  onCreated: (snapshot: CampaignSnapshot) => Promise<void>;
  onOpenSystemsStudio: () => void;
}

interface DraftCastMember {
  localId: string;
  name: string;
  role: string;
  tier: CharacterTier;
  threatTier?: ThreatTier;
  threatLevel?: number;
  stats?: Record<string, number>;
  status?: CharacterStatus;
  subStatus?: CharacterSubStatus;
  subStatusNote?: string;
  currentLocationId?: string;
  origin: 'user' | 'ai_original' | 'imported';
  sourceUrl: string;
  portraitUrl: string;
  powersOrTraits: string;
  weaknesses: string;
  appearance: string;
  personality: string;
  speechStyle: string;
  exampleDialogue: string;
  backstory: string;
  actingSubtext: string;
  goals: string[];
  secrets: string[];
  tags: string[];
}

interface DraftLoreItem {
  localId: string;
  title: string;
  category: LoreDocument['category'];
  sourceType: LoreDocument['sourceType'];
  sourceRef: string;
  content: string;
  includeInNarrator: boolean;
}

interface DraftSeasonPlan {
  localId: string;
  title: string;
  premise: string;
  aiDirective: string;
  plotSeeds: Array<{ title: string; description: string; priority: 'must_happen' | 'may_happen' }>;
}

interface DraftConnection {
  localId: string;
  fromName: string;
  toName: string;
  label: string;
  affinity: number;
  trust: number;
  tension: number;
  fear: number;
  respect: number;
  attachment: number;
  isRomantic: boolean;
  summary: string;
  historyBasis: string;
}

const FACTION_KIND_LABELS: Record<FactionKind, string> = {
  faction: 'Facção / Grupo',
  solo_actor: 'Ator Solo (1 NPC)',
  personal_circle: 'Círculo Pessoal / Cotidiano',
};

const STANCE_LABELS: Record<FactionStance, string> = {
  allied: 'Aliada',
  friendly: 'Amigável',
  neutral: 'Neutra',
  wary: 'Cautelosa',
  fearful: 'Com Medo (Evita Confronto)',
  hostile: 'Hostil',
};

const UNIVERSE_PRESETS = ['Original', 'Marvel', 'DC', 'Star Wars', 'Senhor dos Anéis', 'Cyberpunk', 'Anime / Shonen'];

const TIER_LABELS: Record<CharacterTier, { label: string; color: string }> = {
  villain: { label: 'Vilão / Boss', color: 'bg-rose-500/20 text-rose-300 border-rose-500/40' },
  secondary: { label: 'Secundário', color: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/40' },
  tertiary: { label: 'Terciário', color: 'bg-slate-700/60 text-slate-300 border-slate-600' },
  ally: { label: 'Aliado / Mentor', color: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40' },
  neutral: { label: 'Neutro / Facção', color: 'bg-amber-500/20 text-amber-300 border-amber-500/40' },
};

export function CampaignCreatorView({
  systems,
  onCreated,
  onOpenSystemsStudio,
}: CampaignCreatorViewProps) {
  const [step, setStep] = useState<number>(1);

  // Step 1: World, World History & System
  const [name, setName] = useState('');
  const [universe, setUniverse] = useState('Original');
  const [genre, setGenre] = useState('Super-Heróis Urbano / Noir');
  const [tone, setTone] = useState('Visceral, cinematográfico e sem puxar socos');
  const [premise, setPremise] = useState('');
  const [startEraLabel, setStartEraLabel] = useState('');
  const [startDateISO, setStartDateISO] = useState('2026-03-14');
  const [startTimeOfDay, setStartTimeOfDay] = useState('09:00');
  const [worldHistory, setWorldHistory] = useState<WorldHistoryEvent[]>([]);
  const [histDate, setHistDate] = useState('');
  const [histTitle, setHistTitle] = useState('');
  const [histDesc, setHistDesc] = useState('');
  const [histInvolved, setHistInvolved] = useState('');
  const [histImpact, setHistImpact] = useState('');
  const [noPullingPunches, setNoPullingPunches] = useState(true);
  const [ruleSystemId, setRuleSystemId] = useState<string>(systems[0]?.id ?? 'hero_world_yze');

  const selectedSystem = useMemo(
    () => systems.find((s) => s.id === ruleSystemId) ?? systems[0],
    [systems, ruleSystemId]
  );

  // Step 2: Protagonist Sheet
  const [playerSheet, setPlayerSheet] = useState<PlayerSheet>(() =>
    createPlayerSheetFromRuleSystem(selectedSystem, 'Protagonista')
  );

  function handleSelectSystem(sysId: string) {
    setRuleSystemId(sysId);
    const sys = systems.find((s) => s.id === sysId);
    if (sys) {
      setPlayerSheet((prev) => createPlayerSheetFromRuleSystem(sys, prev.name || 'Protagonista', prev));
    }
  }

  // Step 3: Lore / Context / Links / Uploaded Files + Initial Campaign Locations
  const [loreItems, setLoreItems] = useState<DraftLoreItem[]>([]);
  const [draftLocations, setDraftLocations] = useState<Array<Partial<LocationFile> & { localId: string; name: string }>>([]);
  const [locName, setLocName] = useState('');
  const [locScope, setLocScope] = useState<LocationScope>('canonical');
  const [locStatus, setLocStatus] = useState<LocationStatus>('intact');
  const [locRegion, setLocRegion] = useState('');
  const [locFeatures, setLocFeatures] = useState('');
  const [locSecrets, setLocSecrets] = useState('');
  const [urlInput, setUrlInput] = useState('');
  const [urlTarget, setUrlTarget] = useState<'lore' | 'character'>('lore');
  const [urlTier, setUrlTier] = useState<CharacterTier>('secondary');
  const [fetchingUrl, setFetchingUrl] = useState(false);
  const [manualLoreTitle, setManualLoreTitle] = useState('');
  const [manualLoreContent, setManualLoreContent] = useState('');

  // Step 4: Cast (Secondary, Tertiary, Villains, Allies) + AI Original Generator
  const [cast, setCast] = useState<DraftCastMember[]>([]);
  const [charName, setCharName] = useState('');
  const [charRole, setCharRole] = useState('');
  const [charTier, setCharTier] = useState<CharacterTier>('villain');
  const [charAppearance, setCharAppearance] = useState('');
  const [charPowers, setCharPowers] = useState('');
  const [charWeaknesses, setCharWeaknesses] = useState('');
  const [charPersonality, setCharPersonality] = useState('');
  const [charSpeechStyle, setCharSpeechStyle] = useState('');
  const [charExampleDialogue, setCharExampleDialogue] = useState('');
  const [charGoals, setCharGoals] = useState('');
  const [charSubtext, setCharSubtext] = useState('');
  const [charSecrets, setCharSecrets] = useState('');
  const [pasteTemplateOpen, setPasteTemplateOpen] = useState(false);
  const [pasteTemplateText, setPasteTemplateText] = useState('');
  const [templateCopiedToast, setTemplateCopiedToast] = useState<string | null>(null);
  const [portraitMode, setPortraitMode] = useState<'stylized_svg' | 'agy_cli'>('stylized_svg');
  const [generatingPortraits, setGeneratingPortraits] = useState(false);

  const [aiCounts, setAiCounts] = useState<Record<CharacterTier, number>>({
    villain: 1,
    secondary: 2,
    tertiary: 1,
    ally: 1,
    neutral: 0,
  });
  const [aiCastDirective, setAiCastDirective] = useState('');
  const [generatingCast, setGeneratingCast] = useState(false);

  // Step 5: Factions, Bestiary, Solo Actors & Character Network (GMD Proposal -> Player Confirmation!)
  const [factions, setFactions] = useState<FactionState[]>([]);
  const [bestiary, setBestiary] = useState<BestiaryEntry[]>([]);
  const [connections, setConnections] = useState<DraftConnection[]>([]);
  const [networkSummary, setNetworkSummary] = useState('');
  const [proposingNetwork, setProposingNetwork] = useState(false);
  const [networkConfirmed, setNetworkConfirmed] = useState(false);

  // Manual bestiary inputs
  const [mookName, setMookName] = useState('');
  const [mookFactionId, setMookFactionId] = useState('');
  const [mookThreatTier, setMookThreatTier] = useState<ThreatTier>('minion');
  const [mookEquip, setMookEquip] = useState('');
  const [mookTactics, setMookTactics] = useState('');
  const [mookWeaknesses, setMookWeaknesses] = useState('');

  // Manual faction & connection inputs
  const [facName, setFacName] = useState('');
  const [facKind, setFacKind] = useState<FactionKind>('faction');
  const [facLeader, setFacLeader] = useState('');
  const [facTerritory, setFacTerritory] = useState('');
  const [facGoal, setFacGoal] = useState('');
  const [connFrom, setConnFrom] = useState('player');
  const [connTo, setConnTo] = useState('');
  const [connLabel, setConnLabel] = useState('Aliado / Contato');
  const [connSummary, setConnSummary] = useState('');

  // Step 6: Multi-Season Planner
  const [seasonsPlan, setSeasonsPlan] = useState<DraftSeasonPlan[]>([
    {
      localId: 's_1',
      title: 'Temporada 1',
      premise: '',
      aiDirective: 'Estruture 3 arcos escalando a tensão e encaixe o elenco cadastrado organicamente.',
      plotSeeds: [{ title: '', description: '', priority: 'must_happen' }],
    },
  ]);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleImportUrl() {
    if (!urlInput.trim()) return;
    setFetchingUrl(true);
    setError(null);
    try {
      const res = await api.ingestUrl(urlInput.trim());
      if (urlTarget === 'character') {
        setCast((prev) => [
          ...prev,
          {
            localId: `c_${Date.now()}`,
            name: res.title.split('|')[0].split('-')[0].trim() || res.title,
            role: `Referência (${universe})`,
            tier: urlTier,
            origin: 'imported',
            sourceUrl: res.url,
            portraitUrl: '',
            powersOrTraits: '',
            weaknesses: '',
            appearance: res.content.slice(0, 800),
            personality: '',
            speechStyle: '',
            exampleDialogue: '',
            backstory: '',
            actingSubtext: '',
            goals: [],
            secrets: [],
            tags: ['importado_link', universe.toLowerCase()],
          },
        ]);
      } else {
        setLoreItems((prev) => [
          ...prev,
          {
            localId: `l_${Date.now()}`,
            title: res.title,
            category: 'world',
            sourceType: 'url',
            sourceRef: res.url,
            content: res.content,
            includeInNarrator: true,
          },
        ]);
      }
      setUrlInput('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao baixar link');
    } finally {
      setFetchingUrl(false);
    }
  }

  function toDraftCastMember(
    ch: Partial<CharacterFile> & { name: string },
    sourceLabel: string
  ): DraftCastMember {
    return {
      localId: `c_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: ch.name,
      role: ch.role || 'Importado (Template)',
      tier: ch.tier || 'secondary',
      ...(ch.threatTier ? { threatTier: ch.threatTier } : {}),
      ...(ch.threatLevel ? { threatLevel: ch.threatLevel } : {}),
      ...(ch.stats ? { stats: ch.stats } : {}),
      ...(ch.status ? { status: ch.status } : {}),
      ...(ch.subStatus ? { subStatus: ch.subStatus } : {}),
      ...(ch.subStatusNote ? { subStatusNote: ch.subStatusNote } : {}),
      ...(ch.currentLocationId ? { currentLocationId: ch.currentLocationId } : {}),
      origin: 'imported',
      sourceUrl: sourceLabel,
      portraitUrl: ch.portraitUrl || '',
      powersOrTraits: ch.powersOrTraits || '',
      weaknesses: ch.weaknesses || '',
      appearance: ch.appearance || '',
      personality: ch.personality || '',
      speechStyle: ch.speechStyle || '',
      exampleDialogue: ch.exampleDialogue || '',
      backstory: ch.backstory || '',
      actingSubtext: ch.actingSubtext || '',
      goals: ch.goals || [],
      secrets: ch.secrets || [],
      tags: ch.tags || ['importado'],
    };
  }

  function downloadTextFile(filename: string, content: string, mime: string) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleCopyAiTemplatePrompt() {
    try {
      await navigator.clipboard.writeText(CHARACTER_AI_PROMPT_TEMPLATE);
      setTemplateCopiedToast('Prompt + Template JSON copiados! Cole em qualquer IA (Gemini, ChatGPT, Claude) e liste os personagens.');
      setTimeout(() => setTemplateCopiedToast(null), 4500);
    } catch {
      setPasteTemplateOpen(true);
      setPasteTemplateText(CHARACTER_AI_PROMPT_TEMPLATE);
    }
  }

  function applyImportedLocations(locs: Array<Omit<LocationFile, 'updatedAt'>>, sourceLabel: string) {
    if (locs.length === 0) return;
    setDraftLocations((prev) => {
      const byKey = new Map(prev.map((l) => [(l.id || l.name).toLowerCase(), l]));
      locs.forEach((loc, idx) => {
        byKey.set((loc.id || loc.name).toLowerCase(), {
          ...loc,
          localId: `loc_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
        });
      });
      return Array.from(byKey.values());
    });
    setTemplateCopiedToast(`${locs.length} local(is) importado(s) de ${sourceLabel}!`);
    setTimeout(() => setTemplateCopiedToast(null), 5000);
  }

  function applyImportedBestiary(entries: BestiaryEntry[], sourceLabel: string) {
    if (entries.length === 0) return;
    setNetworkConfirmed(false);
    setBestiary((prev) => {
      const byId = new Map(prev.map((b) => [b.id.toLowerCase(), b]));
      for (const entry of entries) {
        byId.set(entry.id.toLowerCase(), entry);
      }
      return Array.from(byId.values());
    });
    setFactions((prev) =>
      prev.map((f) => {
        const linked = entries
          .filter((e) => e.factionId && e.factionId.toLowerCase() === f.id.toLowerCase())
          .map((e) => e.id);
        if (linked.length === 0) return f;
        const merged = Array.from(new Set([...(f.minionIds ?? []), ...linked]));
        return { ...f, minionIds: merged };
      })
    );
    setTemplateCopiedToast(`${entries.length} arquétipo(s) de capanga/bestiário importado(s) de ${sourceLabel}!`);
    setTimeout(() => setTemplateCopiedToast(null), 5000);
  }

  function applyImportedBatch(
    parsed: {
      characters: Array<Partial<CharacterFile> & { name: string }>;
      factions?: FactionState[];
      relations?: Array<{
        fromName: string;
        toName: string;
        label: string;
        affinity: number;
        trust: number;
        tension: number;
        fear: number;
        respect: number;
        attachment: number;
        isRomantic: boolean;
        summary: string;
        historyBasis: string;
      }>;
      bestiary?: BestiaryEntry[];
      locations?: Array<Omit<LocationFile, 'updatedAt'>>;
    },
    sourceLabel: string
  ) {
    if (parsed.characters.length > 0) {
      setCast((prev) => {
        const byName = new Map(prev.map((c) => [c.name.trim().toLowerCase(), c]));
        for (const ch of parsed.characters) {
          byName.set(ch.name.trim().toLowerCase(), toDraftCastMember(ch, sourceLabel));
        }
        return Array.from(byName.values());
      });
    }
    const importedFactions = parsed.factions ?? [];
    const importedBestiary = parsed.bestiary ?? [];
    if (importedFactions.length > 0) {
      setNetworkConfirmed(false);
      setFactions((prev) => {
        const byId = new Map(prev.map((f) => [f.id.toLowerCase(), f]));
        for (const fac of importedFactions) {
          byId.set(fac.id.toLowerCase(), { ...fac, minionIds: [...(fac.minionIds ?? [])] });
        }
        return Array.from(byId.values());
      });
    }
    if (importedBestiary.length > 0) {
      setNetworkConfirmed(false);
      setBestiary((prev) => {
        const byId = new Map(prev.map((b) => [b.id.toLowerCase(), b]));
        for (const entry of importedBestiary) {
          byId.set(entry.id.toLowerCase(), entry);
        }
        return Array.from(byId.values());
      });
      setFactions((prev) =>
        prev.map((f) => {
          const linked = importedBestiary
            .filter((e) => e.factionId && e.factionId.toLowerCase() === f.id.toLowerCase())
            .map((e) => e.id);
          if (linked.length === 0) return f;
          return { ...f, minionIds: Array.from(new Set([...(f.minionIds ?? []), ...linked])) };
        })
      );
    }
    const importedRelations = parsed.relations ?? [];
    if (importedRelations.length > 0) {
      setNetworkConfirmed(false);
      setConnections((prev) => {
        const pairKey = (a: string, b: string) => [a.trim().toLowerCase(), b.trim().toLowerCase()].sort().join('::');
        const byPair = new Map(prev.map((c) => [pairKey(c.fromName, c.toName), c]));
        importedRelations.forEach((rel, idx) => {
          byPair.set(pairKey(rel.fromName, rel.toName), {
            localId: `conn_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
            ...rel,
          });
        });
        return Array.from(byPair.values());
      });
    }
    const importedLocations = parsed.locations ?? [];
    if (importedLocations.length > 0) {
      setDraftLocations((prev) => {
        const byKey = new Map(prev.map((l) => [(l.id || l.name).toLowerCase(), l]));
        importedLocations.forEach((loc, idx) => {
          byKey.set((loc.id || loc.name).toLowerCase(), {
            ...loc,
            localId: `loc_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
          });
        });
        return Array.from(byKey.values());
      });
    }
    const parts: string[] = [];
    if (parsed.characters.length > 0) parts.push(`${parsed.characters.length} personagem(ns)`);
    if (importedFactions.length > 0) parts.push(`${importedFactions.length} facção(ões)`);
    if (importedRelations.length > 0) parts.push(`${importedRelations.length} relação(ões)`);
    if (importedBestiary.length > 0) parts.push(`${importedBestiary.length} capanga(s) no bestiário`);
    if (importedLocations.length > 0) parts.push(`${importedLocations.length} local(is)`);
    setTemplateCopiedToast(`${parts.join(', ')} importado(s) de ${sourceLabel}!`);
    setTimeout(() => setTemplateCopiedToast(null), 5000);
  }

  async function handleImportPastedTemplate() {
    if (!pasteTemplateText.trim()) return;
    setError(null);
    try {
      const parsed = await api.ingestFile('pasted_template.txt', pasteTemplateText);
      if (parsed.kind === 'characters_batch') {
        applyImportedBatch(parsed, 'template_colado');
      } else if (parsed.kind === 'bestiary_batch') {
        applyImportedBestiary(parsed.bestiary, 'template_colado');
      } else if (parsed.kind === 'locations_batch') {
        applyImportedLocations(parsed.locations, 'template_colado');
      } else if (parsed.kind === 'character') {
        setCast((prev) => [...prev, toDraftCastMember(parsed.character, 'template_colado')]);
        setTemplateCopiedToast(`Personagem "${parsed.character.name}" importado do template!`);
        setTimeout(() => setTemplateCopiedToast(null), 4000);
      } else {
        setError('Não foi possível reconhecer campos de personagem/bestiário/locais no texto colado. Use o Template JSON ou Markdown.');
        return;
      }
      setPasteTemplateText('');
      setPasteTemplateOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao importar texto colado');
    }
  }

  async function handleUploadFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    setError(null);
    for (const file of Array.from(files)) {
      try {
        const text = await file.text();
        const parsed = await api.ingestFile(file.name, text);
        if (parsed.kind === 'characters_batch') {
          applyImportedBatch(parsed, file.name);
        } else if (parsed.kind === 'bestiary_batch') {
          applyImportedBestiary(parsed.bestiary, file.name);
        } else if (parsed.kind === 'locations_batch') {
          applyImportedLocations(parsed.locations, file.name);
        } else if (parsed.kind === 'character') {
          setCast((prev) => [...prev, toDraftCastMember(parsed.character, file.name)]);
          setTemplateCopiedToast(`Personagem "${parsed.character.name}" importado de ${file.name}!`);
          setTimeout(() => setTemplateCopiedToast(null), 4000);
        } else {
          setLoreItems((prev) => [
            ...prev,
            {
              localId: `l_${Date.now()}_${Math.random()}`,
              ...parsed.lore,
            },
          ]);
        }
      } catch (err) {
        setError(`Erro ao ler ${file.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  function handleAddManualLore() {
    if (!manualLoreTitle.trim() || !manualLoreContent.trim()) return;
    setLoreItems((prev) => [
      ...prev,
      {
        localId: `l_${Date.now()}`,
        title: manualLoreTitle.trim(),
        category: 'world',
        sourceType: 'manual',
        sourceRef: 'manual',
        content: manualLoreContent.trim(),
        includeInNarrator: true,
      },
    ]);
    setManualLoreTitle('');
    setManualLoreContent('');
  }

  function handleAddManualChar() {
    if (!charName.trim()) return;
    setCast((prev) => [
      ...prev,
      {
        localId: `c_${Date.now()}`,
        name: charName.trim(),
        role: charRole.trim() || TIER_LABELS[charTier].label,
        tier: charTier,
        origin: 'user',
        sourceUrl: '',
        portraitUrl: '',
        powersOrTraits: charPowers.trim(),
        weaknesses: charWeaknesses.trim(),
        appearance: charAppearance.trim(),
        personality: charPersonality.trim(),
        speechStyle: charSpeechStyle.trim(),
        exampleDialogue: charExampleDialogue.trim(),
        backstory: '',
        actingSubtext: charSubtext.trim(),
        goals: charGoals.trim() ? [charGoals.trim()] : [],
        secrets: charSecrets.trim() ? [charSecrets.trim()] : [],
        tags: [charTier],
      },
    ]);
    setCharName('');
    setCharRole('');
    setCharAppearance('');
    setCharPowers('');
    setCharWeaknesses('');
    setCharPersonality('');
    setCharSpeechStyle('');
    setCharExampleDialogue('');
    setCharGoals('');
    setCharSubtext('');
    setCharSecrets('');
  }

  function readFileAsDataUrl(file: File, onLoaded: (dataUrl: string) => void) {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') onLoaded(reader.result);
    };
    reader.readAsDataURL(file);
  }

  async function handleGeneratePlayerPortrait() {
    setGeneratingPortraits(true);
    setError(null);
    try {
      const powerText =
        playerSheet.system === 'hero_world_yze'
          ? playerSheet.powers.map((p) => p.name).join(', ')
          : playerSheet.abilities.join(', ');
      const res = await api.generatePortraitsBatch({
        mode: portraitMode,
        subjects: [
          {
            id: 'player',
            targetType: 'player',
            name: playerSheet.name || 'Protagonista',
            role: playerSheet.archetype,
            tier: 'player',
            universe,
            appearance: playerSheet.biography,
            powersOrTraits: powerText,
          },
        ],
      });
      if (res.results[0]) {
        setPlayerSheet((prev) => ({ ...prev, portraitUrl: res.results[0].portraitUrl }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao gerar cabeça do protagonista');
    } finally {
      setGeneratingPortraits(false);
    }
  }

  async function handleGenerateCastPortraits(onlyMissing = true) {
    const targets = onlyMissing ? cast.filter((c) => !c.portraitUrl) : cast;
    if (targets.length === 0) return;
    setGeneratingPortraits(true);
    setError(null);
    try {
      const res = await api.generatePortraitsBatch({
        mode: portraitMode,
        subjects: targets.map((c) => ({
          id: c.localId,
          targetType: 'character',
          name: c.name,
          role: c.role,
          tier: c.tier,
          universe,
          appearance: c.appearance || c.personality,
          powersOrTraits: c.powersOrTraits || c.tags.join(', '),
        })),
      });
      const byId = new Map(res.results.map((r) => [r.id, r.portraitUrl]));
      setCast((prev) =>
        prev.map((c) => (byId.has(c.localId) ? { ...c, portraitUrl: byId.get(c.localId)! } : c))
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao gerar cabeças em lote');
    } finally {
      setGeneratingPortraits(false);
    }
  }

  async function handleGenerateAiCast() {
    setGeneratingCast(true);
    setError(null);
    try {
      const res = await api.generateOriginalCast({
        universe,
        genre,
        premise: premise || name || 'Campanha original',
        existingNames: [playerSheet.name, ...cast.map((c) => c.name)],
        loreSnippets: loreItems.map((l) => `${l.title}: ${l.content.slice(0, 700)}`),
        counts: aiCounts,
        directive: aiCastDirective,
      });
      setCast((prev) => [
        ...prev,
        ...res.characters.map((c, idx) => ({
          localId: `ai_${Date.now()}_${idx}`,
          name: c.name,
          role: c.role,
          tier: c.tier,
          origin: 'ai_original' as const,
          sourceUrl: '',
          portraitUrl: '',
          powersOrTraits: c.powersOrTraits || '',
          weaknesses: c.weaknesses || '',
          appearance: c.appearance,
          personality: c.personality,
          speechStyle: c.speechStyle || '',
          exampleDialogue: c.exampleDialogue || '',
          backstory: c.backstory || '',
          actingSubtext: c.actingSubtext || '',
          goals: c.goals,
          secrets: c.secrets,
          tags: c.tags,
        })),
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao gerar elenco original com IA');
    } finally {
      setGeneratingCast(false);
    }
  }

  function handleAddHistoryEvent() {
    if (!histTitle.trim() || !histDesc.trim()) return;
    setWorldHistory((prev) => [
      ...prev,
      {
        id: `wh_${Date.now()}`,
        dateLabel: histDate.trim() || 'Antes do Início',
        title: histTitle.trim(),
        description: histDesc.trim(),
        involvedNames: histInvolved
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        relationshipImpact: histImpact.trim(),
      },
    ]);
    setHistDate('');
    setHistTitle('');
    setHistDesc('');
    setHistInvolved('');
    setHistImpact('');
  }

  async function handleProposeNetworkWithGmd() {
    setProposingNetwork(true);
    setError(null);
    setNetworkConfirmed(false);
    try {
      const res = await api.proposeFactionsAndNetwork({
        universe,
        genre,
        premise: premise || name || 'Campanha original',
        playerName: playerSheet.name || 'Protagonista',
        startEraLabel,
        startDateISO,
        worldHistory,
        cast: cast.map((c) => ({
          name: c.name,
          role: c.role,
          tier: c.tier,
          personality: c.personality,
        })),
        loreSnippets: loreItems.map((l) => `${l.title}: ${l.content.slice(0, 600)}`),
        existingFactionNames: factions.map((f) => f.name),
      });
      setNetworkSummary(res.summary);
      setFactions(
        res.factions.map((f) => ({
          id: f.id,
          name: f.name,
          kind: f.kind,
          leader: f.leader,
          territory: f.territory,
          ideology: f.ideology,
          memberIds: f.memberNames,
          minionIds: [],
          power: f.power,
          influence: f.influence,
          stanceTowardPlayer: f.stanceTowardPlayer,
          currentGoal: f.currentGoal,
          currentActivity: f.currentActivity,
          reactionToPlayer: '',
          factionRelations: [],
          recentEvents: [],
        }))
      );
      setConnections(
        res.characterConnections.map((c, idx) => ({
          localId: `conn_${Date.now()}_${idx}`,
          fromName: c.fromName,
          toName: c.toName,
          label: c.label,
          affinity: c.affinity ?? 0,
          trust: c.trust,
          tension: c.tension,
          fear: c.fear ?? 0,
          respect: c.respect ?? 0,
          attachment: c.attachment ?? 0,
          isRomantic: Boolean(c.isRomantic) || (c.attachment ?? 0) > 10,
          summary: c.summary,
          historyBasis: c.historyBasis ?? '',
        }))
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao propor facções e rede com o GMD');
    } finally {
      setProposingNetwork(false);
    }
  }

  function handleAddManualFaction() {
    if (!facName.trim()) return;
    setNetworkConfirmed(false);
    setFactions((prev) => [
      ...prev,
      {
        id: `fac_${Date.now()}`,
        name: facName.trim(),
        kind: facKind,
        leader: facLeader.trim(),
        territory: facTerritory.trim(),
        ideology: '',
        memberIds: facLeader.trim() ? [facLeader.trim()] : [],
        minionIds: [],
        power: facKind === 'personal_circle' ? 2 : 5,
        influence: facKind === 'personal_circle' ? 2 : 5,
        stanceTowardPlayer: 'neutral',
        currentGoal: facGoal.trim(),
        currentActivity: facGoal.trim(),
        reactionToPlayer: '',
        factionRelations: [],
        recentEvents: [],
      },
    ]);
    setFacName('');
    setFacLeader('');
    setFacTerritory('');
    setFacGoal('');
  }

  function handleAddManualBestiary() {
    if (!mookName.trim()) return;
    setNetworkConfirmed(false);
    const id =
      mookName
        .trim()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '') || `mook_${Date.now()}`;
    const entry: BestiaryEntry = {
      id,
      name: mookName.trim(),
      factionId: mookFactionId,
      threatTier: mookThreatTier,
      role: 'Capanga / Tropa',
      description: '',
      equipmentOrPowers: mookEquip.trim(),
      tactics: mookTactics.trim(),
      weaknesses: mookWeaknesses.trim(),
      tags: ['capanga'],
    };
    setBestiary((prev) => [...prev.filter((b) => b.id !== id), entry]);
    if (mookFactionId) {
      setFactions((prev) =>
        prev.map((f) =>
          f.id === mookFactionId
            ? { ...f, minionIds: Array.from(new Set([...(f.minionIds ?? []), id])) }
            : f
        )
      );
    }
    setMookName('');
    setMookEquip('');
    setMookTactics('');
    setMookWeaknesses('');
  }

  function handleAddManualConnection() {
    if (!connFrom.trim() || !connTo.trim()) return;
    setNetworkConfirmed(false);
    setConnections((prev) => [
      ...prev,
      {
        localId: `conn_${Date.now()}`,
        fromName: connFrom.trim(),
        toName: connTo.trim(),
        label: connLabel.trim() || 'Conexão',
        affinity: 0,
        trust: 0,
        tension: 0,
        fear: 0,
        respect: 0,
        attachment: 0,
        isRomantic: false,
        summary: connSummary.trim(),
        historyBasis: 'Definido manualmente',
      },
    ]);
    setConnTo('');
    setConnSummary('');
  }

  function setSeasonCount(targetCount: number) {
    setSeasonsPlan((prev) => {
      if (targetCount === prev.length) return prev;
      if (targetCount < prev.length) return prev.slice(0, targetCount);
      const next = [...prev];
      while (next.length < targetCount) {
        const n = next.length + 1;
        next.push({
          localId: `s_${n}_${Date.now()}`,
          title: `Temporada ${n}`,
          premise: '',
          aiDirective: 'Crie arcos conectados à temporada anterior e encaixe novos desdobramentos.',
          plotSeeds: [{ title: '', description: '', priority: 'must_happen' }],
        });
      }
      return next;
    });
  }

  async function handleFinalizeCampaign() {
    if (!name.trim() || !playerSheet.name.trim()) {
      setError('Preencha o Nome da Campanha (Passo 1) e o Nome do Protagonista (Passo 2).');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const preparedSeasons = seasonsPlan
        .map((sp, idx) => ({
          title: sp.title.trim() || `Temporada ${idx + 1}`,
          premise: sp.premise.trim() || premise.trim() || `Conflito principal da Temporada ${idx + 1} em ${universe}.`,
          aiDirective: sp.aiDirective.trim() || undefined,
          plotSeeds: sp.plotSeeds.filter((ps) => ps.title.trim().length > 0),
        }));

      const snapshot = await api.createFullCampaign({
        name: name.trim(),
        ruleSystemId: selectedSystem.id,
        universe,
        genre,
        tone,
        premise,
        startEraLabel,
        startDateISO,
        startTimeOfDay,
        worldHistory,
        noPullingPunches,
        playerName: playerSheet.name.trim(),
        playerSheet,
        lore: loreItems.map(({ localId: _, ...rest }) => rest),
        characters: cast.map(({ localId: _, ...rest }) => rest),
        locations: draftLocations.map(({ localId: _, ...rest }) => rest),
        factions,
        bestiary,
        characterConnections: connections.map(({ localId: _, ...rest }) => rest),
        seasonsPlan: preparedSeasons,
      });
      await onCreated(snapshot);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao criar campanha completa');
    } finally {
      setSubmitting(false);
    }
  }

  const stepsMeta = [
    { num: 1, title: 'Mundo & Sistema', icon: Globe },
    { num: 2, title: 'Protagonista', icon: Shield },
    { num: 3, title: 'Lore & Links', icon: BookOpen },
    { num: 4, title: 'Elenco & Cabeças', icon: Users },
    { num: 5, title: 'Facções & Rede', icon: Network },
    { num: 6, title: 'Seasons & Arcos', icon: Layers },
  ];

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Stepper Header */}
      <header className="border-b border-slate-800 bg-[#0e121b] px-6 py-4">
        <div className="mx-auto max-w-5xl space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h1 className="flex items-center gap-2 text-lg font-bold text-white">
                <Wand2 className="h-5 w-5 text-indigo-400" />
                Campaign Creator Studio
              </h1>
              <p className="text-xs text-slate-400">
                Monte o universo (Marvel, DC, Star Wars, LOTR ou Original), suba arquivos/links, gere elenco com IA e planeje todas as Seasons.
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenSystemsStudio}
              className="rounded-xl border border-cyan-500/30 bg-cyan-500/10 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/20"
            >
              Customizar / Criar Sistema de Regras
            </button>
          </div>

          <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
            {stepsMeta.map((s) => {
              const Icon = s.icon;
              const active = step === s.num;
              const done = step > s.num;
              return (
                <button
                  key={s.num}
                  type="button"
                  onClick={() => setStep(s.num)}
                  className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs font-semibold transition ${
                    active
                      ? 'border-indigo-500 bg-indigo-600/20 text-white'
                      : done
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                        : 'border-slate-800 bg-[#121724] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-black/30 text-[10px]">
                    {done ? <Check className="h-3 w-3" /> : s.num}
                  </span>
                  <Icon className="h-3.5 w-3.5 shrink-0 hidden sm:block" />
                  <span className="truncate">{s.title}</span>
                </button>
              );
            })}
          </div>
        </div>
      </header>

      {/* Main Step Body */}
      <div className="flex-1 overflow-y-auto p-6">
        <div className="mx-auto max-w-5xl space-y-5">
          {error && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
              {error}
            </div>
          )}

          {/* STEP 1: WORLD & RULE SYSTEM */}
          {step === 1 && (
            <div className="space-y-5 rounded-2xl border border-slate-800 bg-[#111522] p-6">
              <div className="space-y-2">
                <label className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Universo / Cenário
                </label>
                <div className="flex flex-wrap gap-2">
                  {UNIVERSE_PRESETS.map((u) => (
                    <button
                      key={u}
                      type="button"
                      onClick={() => setUniverse(u)}
                      className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                        universe === u
                          ? 'border-indigo-400 bg-indigo-600 text-white'
                          : 'border-slate-700 bg-[#0b0f18] text-slate-300 hover:border-slate-500'
                      }`}
                    >
                      {u}
                    </button>
                  ))}
                </div>
                <input
                  value={universe}
                  onChange={(e) => setUniverse(e.target.value)}
                  placeholder="Ou digite qualquer universo personalizado..."
                  className="mt-1 w-full rounded-xl border border-slate-700 bg-[#0b0f18] px-3 py-2 text-sm text-slate-100"
                />
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <div>
                  <label className="text-xs font-medium text-slate-300">Nome da Campanha *</label>
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Ex: Star Wars — Sombras da Orla Exterior"
                    className="mt-1 w-full rounded-xl border border-slate-700 bg-[#0b0f18] px-3 py-2 text-sm text-slate-100"
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-300">Gênero / Subgênero</label>
                  <input
                    value={genre}
                    onChange={(e) => setGenre(e.target.value)}
                    placeholder="Ex: Space Opera Noir, Super-Heróis Urbano, Alta Fantasia"
                    className="mt-1 w-full rounded-xl border border-slate-700 bg-[#0b0f18] px-3 py-2 text-sm text-slate-100"
                  />
                </div>
              </div>

              <div>
                <label className="text-xs font-medium text-slate-300">Tom Narrativo</label>
                <input
                  value={tone}
                  onChange={(e) => setTone(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-700 bg-[#0b0f18] px-3 py-2 text-sm text-slate-100"
                />
              </div>

              <div>
                <label className="text-xs font-medium text-slate-300">
                  Premissa Geral da Campanha (Engloba todas as Seasons)
                </label>
                <textarea
                  rows={3}
                  value={premise}
                  onChange={(e) => setPremise(e.target.value)}
                  placeholder="Descreva o estado do mundo, a era da história e o papel do seu personagem..."
                  className="mt-1 w-full rounded-xl border border-slate-700 bg-[#0b0f18] px-3 py-2 text-sm text-slate-100"
                />
              </div>

              {/* WORLD HISTORY LAYER (When campaign begins + Pre-campaign events that shape NPC relationships!) */}
              <div className="rounded-2xl border border-amber-500/30 bg-[#0d111c] p-4 space-y-4">
                <div>
                  <div className="text-xs font-bold uppercase tracking-wider text-amber-300">
                    World History — Quando Começa &amp; Acontecimentos Anteriores
                  </div>
                  <p className="mt-0.5 text-[11px] text-slate-400">
                    Defina a data/era em que a campanha começa e registre eventos passados importantes — o GMD usa esses eventos para calcular os meters iniciais de <strong>Confiança</strong>, <strong>Tensão</strong> e <strong>Temor</strong> entre os NPCs!
                  </p>
                </div>

                <div className="grid gap-3 md:grid-cols-3">
                  <div>
                    <label className="text-[11px] text-slate-400">Era / Marco Inicial (opcional)</label>
                    <input
                      value={startEraLabel}
                      onChange={(e) => setStartEraLabel(e.target.value)}
                      placeholder="Ex: 19 ABY, Pós-Guerra Civil, Era Moderna..."
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-[#141926] px-2.5 py-1.5 text-xs text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] text-slate-400">Data de Início (Calendário)</label>
                    <input
                      type="date"
                      value={startDateISO}
                      onChange={(e) => setStartDateISO(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-[#141926] px-2.5 py-1.5 text-xs text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] text-slate-400">Hora Inicial</label>
                    <input
                      type="time"
                      value={startTimeOfDay}
                      onChange={(e) => setStartTimeOfDay(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-[#141926] px-2.5 py-1.5 text-xs text-slate-100"
                    />
                  </div>
                </div>

                {/* Add Pre-Campaign Historical Event */}
                <div className="space-y-2 rounded-xl border border-slate-800 bg-[#111623] p-3">
                  <div className="text-[11px] font-semibold text-slate-300">
                    Adicionar Evento Histórico Pré-Campanha
                  </div>
                  <div className="grid gap-2 md:grid-cols-3">
                    <input
                      value={histDate}
                      onChange={(e) => setHistDate(e.target.value)}
                      placeholder="Quando (ex: 2 anos antes, 2012...)"
                      className="rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                    />
                    <input
                      value={histTitle}
                      onChange={(e) => setHistTitle(e.target.value)}
                      placeholder="Título (ex: A Guerra Civil dos Heróis)"
                      className="rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                    />
                    <input
                      value={histInvolved}
                      onChange={(e) => setHistInvolved(e.target.value)}
                      placeholder="Envolvidos separados por vírgula (ex: Tony Stark, Steve Rogers)"
                      className="rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                    />
                  </div>
                  <div className="grid gap-2 md:grid-cols-2">
                    <input
                      value={histDesc}
                      onChange={(e) => setHistDesc(e.target.value)}
                      placeholder="O que aconteceu..."
                      className="rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                    />
                    <input
                      value={histImpact}
                      onChange={(e) => setHistImpact(e.target.value)}
                      placeholder="Como isso afetou as relações entre NPCs (ex: Quebrou a confiança e gerou alta tensão)"
                      className="rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleAddHistoryEvent}
                    className="flex items-center gap-1 rounded-lg bg-amber-500/90 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-amber-400"
                  >
                    <Plus className="h-3.5 w-3.5" /> Registrar Evento na História do Mundo
                  </button>
                </div>

                {worldHistory.length > 0 && (
                  <div className="space-y-1.5">
                    {worldHistory.map((h) => (
                      <div
                        key={h.id}
                        className="flex items-start justify-between gap-2 rounded-lg border border-slate-800 bg-[#111522] px-3 py-2 text-xs"
                      >
                        <div className="space-y-0.5">
                          <div>
                            <span className="font-mono font-bold text-amber-300">[{h.dateLabel}]</span>{' '}
                            <strong className="text-white">{h.title}</strong>
                            {h.involvedNames.length > 0 && (
                              <span className="ml-2 text-[10px] text-indigo-300">
                                ({h.involvedNames.join(', ')})
                              </span>
                            )}
                          </div>
                          <p className="text-slate-300">{h.description}</p>
                          {h.relationshipImpact && (
                            <p className="text-[11px] text-amber-200/80">
                              Impacto nas relações: {h.relationshipImpact}
                            </p>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => setWorldHistory((prev) => prev.filter((x) => x.id !== h.id))}
                          className="text-slate-500 hover:text-rose-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <label className="flex items-center gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={noPullingPunches}
                  onChange={(e) => setNoPullingPunches(e.target.checked)}
                  className="h-4 w-4 accent-rose-500"
                />
                <div>
                  <div className="flex items-center gap-1.5 text-xs font-bold text-rose-200">
                    <Flame className="h-4 w-4 text-rose-400" /> Modo &quot;Sem Puxar Socos&quot; (No Pulling Punches &amp; Zero Plot Armor)
                  </div>
                  <p className="text-[11px] text-rose-200/75">
                    Lutas e consequências são 100% reais; chefes e vilões podem morrer ou ser capturados em qualquer episódio.
                  </p>
                </div>
              </label>

              {/* Rule System Picker */}
              <div className="space-y-2">
                <label className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Sistema de Regras (Base ou Customizado)
                </label>
                <div className="grid gap-3 md:grid-cols-2">
                  {systems.map((sys) => {
                    const active = sys.id === selectedSystem.id;
                    return (
                      <button
                        key={sys.id}
                        type="button"
                        onClick={() => handleSelectSystem(sys.id)}
                        className={`rounded-xl border p-4 text-left transition ${
                          active
                            ? 'border-cyan-400 bg-cyan-500/15 text-white'
                            : 'border-slate-700 bg-[#0b0f18] text-slate-300 hover:border-slate-500'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-bold">{sys.name}</span>
                          <span className="rounded bg-black/30 px-2 py-0.5 text-[10px]">
                            {sys.baseEngine === 'yze_pool' ? 'Year Zero d6' : 'LiteDnD d20'}
                          </span>
                        </div>
                        <p className="mt-1 text-xs opacity-80 line-clamp-2">{sys.description}</p>
                        <div className="mt-2 text-[10px] font-mono opacity-70">
                          Atributos: {sys.attributes.map((a) => a.key).join(', ')}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* STEP 2: PROTAGONIST SHEET */}
          {step === 2 && (
            <div className="space-y-5 rounded-2xl border border-slate-800 bg-[#111522] p-6">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-4">
                  <div className="h-16 w-16 shrink-0 overflow-hidden rounded-2xl border-2 border-indigo-500/60 bg-[#0b0f18] flex items-center justify-center">
                    {playerSheet.portraitUrl ? (
                      <img
                        src={playerSheet.portraitUrl}
                        alt={playerSheet.name}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <ImageIcon className="h-6 w-6 text-slate-500" />
                    )}
                  </div>
                  <div>
                    <h2 className="text-base font-bold text-white">
                      Criar Protagonista — {selectedSystem.name}
                    </h2>
                    <p className="text-xs text-slate-400">
                      Suba a imagem da cabeça do seu personagem ou gere automaticamente conforme seus poderes.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700">
                    <Camera className="h-3.5 w-3.5 text-indigo-400" /> Subir Cabeça
                    <input
                      type="file"
                      accept="image/*"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) readFileAsDataUrl(f, (url) => setPlayerSheet((p) => ({ ...p, portraitUrl: url })));
                      }}
                      className="hidden"
                    />
                  </label>
                  <button
                    type="button"
                    disabled={generatingPortraits}
                    onClick={handleGeneratePlayerPortrait}
                    className="flex items-center gap-1.5 rounded-xl bg-violet-600/20 border border-violet-500/40 px-3 py-1.5 text-xs font-semibold text-violet-200 hover:bg-violet-600/30 disabled:opacity-50"
                  >
                    {generatingPortraits ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                    Gerar Cabeça
                  </button>
                </div>
              </div>

              <div className="grid gap-4 md:grid-cols-3">
                <div>
                  <label className="text-xs text-slate-300">Nome do Protagonista *</label>
                  <input
                    value={playerSheet.name}
                    onChange={(e) => setPlayerSheet({ ...playerSheet, name: e.target.value })}
                    className="mt-1 w-full rounded-xl border border-slate-700 bg-[#0b0f18] px-3 py-2 text-sm text-slate-100"
                  />
                </div>
                <div>
                  <label className="text-xs text-slate-300">
                    {playerSheet.system === 'hero_world_yze' ? 'Codinome / Alcunha' : 'Título'}
                  </label>
                  <input
                    value={playerSheet.system === 'hero_world_yze' ? playerSheet.codename : playerSheet.title}
                    onChange={(e) =>
                      playerSheet.system === 'hero_world_yze'
                        ? setPlayerSheet({ ...playerSheet, codename: e.target.value })
                        : setPlayerSheet({ ...playerSheet, title: e.target.value })
                    }
                    className="mt-1 w-full rounded-xl border border-slate-700 bg-[#0b0f18] px-3 py-2 text-sm text-slate-100"
                  />
                </div>
                <div>
                  <label className="text-xs text-slate-300">Arquétipo / Classe / Origem</label>
                  <input
                    value={playerSheet.archetype}
                    onChange={(e) => setPlayerSheet({ ...playerSheet, archetype: e.target.value })}
                    className="mt-1 w-full rounded-xl border border-slate-700 bg-[#0b0f18] px-3 py-2 text-sm text-slate-100"
                  />
                </div>
              </div>

              {playerSheet.system === 'lite_dnd' && (
                <LiteDnDSheetFields sheet={playerSheet} onChange={setPlayerSheet} isNewCharacter />
              )}

              {/* Dynamic Attributes */}
              <div className="space-y-2">
                <div className="text-xs font-semibold uppercase tracking-wider text-amber-300">Atributos</div>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {Object.entries(playerSheet.attributes).map(([key, val]) => (
                    <div key={key} className="rounded-xl border border-slate-800 bg-[#0b0f18] p-3">
                      <div className="text-xs font-bold text-slate-200">{key}</div>
                      {playerSheet.system === 'hero_world_yze' && typeof val === 'object' ? (
                        <input
                          type="number"
                          min={1}
                          max={12}
                          value={val.max}
                          onChange={(e) => {
                            const n = Math.max(1, Number(e.target.value) || 1);
                            setPlayerSheet({
                              ...playerSheet,
                              attributes: {
                                ...playerSheet.attributes,
                                [key]: { current: n, max: n },
                              },
                            });
                          }}
                          className="mt-1.5 w-20 rounded border border-slate-700 bg-[#141926] px-2 py-1 font-mono text-sm text-amber-300"
                        />
                      ) : (
                        <input
                          type="number"
                          min={1}
                          max={30}
                          value={typeof val === 'number' ? val : 10}
                          onChange={(e) => {
                            if (playerSheet.system !== 'lite_dnd') return;
                            setPlayerSheet({
                              ...playerSheet,
                              attributes: {
                                ...playerSheet.attributes,
                                [key]: Math.max(1, Number(e.target.value) || 10),
                              },
                            });
                          }}
                          className="mt-1.5 w-20 rounded border border-slate-700 bg-[#141926] px-2 py-1 font-mono text-sm text-amber-300"
                        />
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* Dynamic Skills */}
              <div className="space-y-2">
                <div className="text-xs font-semibold uppercase tracking-wider text-cyan-300">Perícias</div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {Object.entries(playerSheet.skills).map(([sk, val]) => (
                    <div
                      key={sk}
                      className="flex items-center justify-between rounded-lg border border-slate-800 bg-[#0b0f18] px-3 py-1.5"
                    >
                      <span className="text-xs text-slate-200 truncate">{sk}</span>
                      <input
                        type="number"
                        min={0}
                        max={10}
                        value={val}
                        onChange={(e) =>
                          setPlayerSheet({
                            ...playerSheet,
                            skills: { ...playerSheet.skills, [sk]: Number(e.target.value) || 0 },
                          })
                        }
                        className="w-12 rounded border border-slate-700 bg-[#141926] px-1.5 py-0.5 text-center font-mono text-xs text-cyan-300"
                      />
                    </div>
                  ))}
                </div>
              </div>

              {/* Powers (if YZE) */}
              {playerSheet.system === 'hero_world_yze' && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wider text-violet-300">
                      {selectedSystem.powerDiceLabel} (d6)
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setPlayerSheet({
                          ...playerSheet,
                          powers: [
                            ...playerSheet.powers,
                            { id: `p_${Date.now()}`, name: 'Novo Poder / Item', dice: 2, description: '' },
                          ],
                        })
                      }
                      className="flex items-center gap-1 rounded-lg bg-violet-600/20 px-2.5 py-1 text-xs text-violet-300"
                    >
                      <Plus className="h-3 w-3" /> Adicionar
                    </button>
                  </div>
                  <div className="grid gap-2 md:grid-cols-2">
                    {playerSheet.powers.map((p, idx) => (
                      <div key={p.id} className="rounded-xl border border-violet-500/30 bg-[#0b0f18] p-3 space-y-2">
                        <div className="flex gap-2">
                          <input
                            value={p.name}
                            onChange={(e) =>
                              setPlayerSheet({
                                ...playerSheet,
                                powers: playerSheet.powers.map((x, i) =>
                                  i === idx ? { ...x, name: e.target.value } : x
                                ),
                              })
                            }
                            className="flex-1 rounded border border-slate-700 bg-[#141926] px-2 py-1 text-xs font-semibold text-white"
                          />
                          <input
                            type="number"
                            min={0}
                            max={10}
                            value={p.dice}
                            onChange={(e) =>
                              setPlayerSheet({
                                ...playerSheet,
                                powers: playerSheet.powers.map((x, i) =>
                                  i === idx ? { ...x, dice: Math.max(0, Number(e.target.value) || 0) } : x
                                ),
                              })
                            }
                            className="w-14 rounded border border-slate-700 bg-[#141926] px-2 py-1 text-center font-mono text-xs text-violet-300"
                          />
                        </div>
                        <input
                          value={p.description}
                          onChange={(e) =>
                            setPlayerSheet({
                              ...playerSheet,
                              powers: playerSheet.powers.map((x, i) =>
                                i === idx ? { ...x, description: e.target.value } : x
                              ),
                            })
                          }
                          placeholder="Descrição do poder/equipamento..."
                          className="w-full rounded border border-slate-800 bg-[#141926] px-2 py-1 text-xs text-slate-300"
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <label className="text-xs text-slate-300">Biografia / Backstory do Protagonista</label>
                <textarea
                  rows={3}
                  value={playerSheet.biography}
                  onChange={(e) => setPlayerSheet({ ...playerSheet, biography: e.target.value })}
                  placeholder="História pessoal, motivações, traumas, conexões com o mundo..."
                  className="mt-1 w-full rounded-xl border border-slate-700 bg-[#0b0f18] px-3 py-2 text-xs text-slate-100"
                />
              </div>
            </div>
          )}

          {/* STEP 3: LORE, LINKS & FILE UPLOADS */}
          {step === 3 && (
            <div className="space-y-5">
              <div className="grid gap-4 md:grid-cols-2">
                {/* Upload Local Files */}
                <div className="rounded-2xl border border-slate-800 bg-[#111522] p-5 space-y-3">
                  <div className="flex items-center gap-2 text-sm font-bold text-indigo-300">
                    <FileUp className="h-4 w-4" /> Subir Arquivos de Contexto / Personagens
                  </div>
                  <p className="text-xs text-slate-400">
                    Aceita <code>.txt</code>, <code>.md</code> e <code>.json</code> (incluindo <strong>Character Cards do SillyTavern</strong>, que entram direto no Elenco!).
                  </p>
                  <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-700 bg-[#0b0f18] p-6 text-center transition hover:border-indigo-500">
                    <FileUp className="h-6 w-6 text-indigo-400 mb-1" />
                    <span className="text-xs font-semibold text-slate-200">
                      Clique para selecionar um ou vários arquivos
                    </span>
                    <input
                      type="file"
                      multiple
                      accept=".txt,.md,.json"
                      onChange={(e) => void handleUploadFiles(e.target.files)}
                      className="hidden"
                    />
                  </label>
                </div>

                {/* Fetch Links / Wiki URLs */}
                <div className="rounded-2xl border border-slate-800 bg-[#111522] p-5 space-y-3">
                  <div className="flex items-center gap-2 text-sm font-bold text-cyan-300">
                    <Link2 className="h-4 w-4" /> Importar Links (Wikis Marvel, DC, Star Wars, LOTR...)
                  </div>
                  <p className="text-xs text-slate-400">
                    Cole a URL de um artigo/wiki para extrair o texto e salvar na memória em disco como <strong>Lore</strong> ou direto como <strong>Personagem</strong>.
                  </p>
                  <input
                    value={urlInput}
                    onChange={(e) => setUrlInput(e.target.value)}
                    placeholder="https://starwars.fandom.com/wiki/..."
                    className="w-full rounded-xl border border-slate-700 bg-[#0b0f18] px-3 py-2 text-xs text-slate-100"
                  />
                  <div className="flex flex-wrap gap-2">
                    <select
                      value={urlTarget}
                      onChange={(e) => setUrlTarget(e.target.value as 'lore' | 'character')}
                      className="rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                    >
                      <option value="lore">Salvar como Lore / Contexto</option>
                      <option value="character">Importar como Personagem no Elenco</option>
                    </select>
                    {urlTarget === 'character' && (
                      <select
                        value={urlTier}
                        onChange={(e) => setUrlTier(e.target.value as CharacterTier)}
                        className="rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                      >
                        {Object.entries(TIER_LABELS).map(([k, v]) => (
                          <option key={k} value={k}>
                            {v.label}
                          </option>
                        ))}
                      </select>
                    )}
                    <button
                      type="button"
                      disabled={fetchingUrl || !urlInput.trim()}
                      onClick={handleImportUrl}
                      className="flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-cyan-500 disabled:opacity-50"
                    >
                      {fetchingUrl && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      Baixar &amp; Extrair
                    </button>
                  </div>
                </div>
              </div>

              {/* Manual Lore Note */}
              <div className="rounded-2xl border border-slate-800 bg-[#111522] p-5 space-y-3">
                <div className="text-sm font-bold text-slate-100">Adicionar Contexto / Lore Manual</div>
                <input
                  value={manualLoreTitle}
                  onChange={(e) => setManualLoreTitle(e.target.value)}
                  placeholder="Título (ex: Regras de Magia da Terra-Média, Linha do Tempo do Universo...)"
                  className="w-full rounded-xl border border-slate-700 bg-[#0b0f18] px-3 py-2 text-xs text-slate-100"
                />
                <textarea
                  rows={3}
                  value={manualLoreContent}
                  onChange={(e) => setManualLoreContent(e.target.value)}
                  placeholder="Cole ou escreva o contexto do mundo aqui..."
                  className="w-full rounded-xl border border-slate-700 bg-[#0b0f18] px-3 py-2 text-xs text-slate-100"
                />
                <button
                  type="button"
                  onClick={handleAddManualLore}
                  className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
                >
                  Adicionar ao Contexto
                </button>
              </div>

              {/* Attached Lore List */}
              {loreItems.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-bold uppercase tracking-wider text-slate-400">
                    Documentos de Contexto Anexados ({loreItems.length})
                  </div>
                  {loreItems.map((item) => (
                    <div
                      key={item.localId}
                      className="flex items-start justify-between gap-3 rounded-xl border border-slate-800 bg-[#111522] p-4"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-bold text-slate-100">{item.title}</span>
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase text-cyan-300">
                            {item.sourceType}
                          </span>
                        </div>
                        <p className="text-xs text-slate-400 line-clamp-2">{item.content}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setLoreItems((prev) => prev.filter((l) => l.localId !== item.localId))}
                        className="text-slate-500 hover:text-rose-400"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* Initial Campaign Locations (Canonical Bases + Agnostic Field Locations) */}
              <div className="rounded-2xl border border-slate-800 bg-[#111522] p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-bold text-amber-300">
                    <MapPin className="h-4 w-4" /> Locais da Campanha (Canônicos & Agnósticos)
                  </div>
                  <label className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/25">
                    <FileUp className="h-3.5 w-3.5" /> Subir Locais (.JSON)
                    <input
                      type="file"
                      multiple
                      accept=".json"
                      onChange={(e) => void handleUploadFiles(e.target.files)}
                      className="hidden"
                    />
                  </label>
                </div>
                <p className="text-xs text-slate-400">
                  Adicione bases icônicas da campanha (<em>Base Secreta da S.H.I.E.L.D.</em>, <em>Mansão dos X-Men</em>,{' '}
                  <em>Avengers Tower</em>) e locais agnósticos de campo (<em>Floresta Russa</em>, <em>Ilha do Pacífico</em>) com features, status e segredos de GMD.
                </p>

                <div className="grid gap-3 md:grid-cols-2">
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold text-indigo-300">Bases Canônicas (1 clique):</div>
                    <div className="flex flex-wrap gap-1.5">
                      {CANONICAL_LOCATION_EXAMPLES.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() =>
                            setDraftLocations((prev) =>
                              prev.some((l) => l.name.toLowerCase() === preset.name.toLowerCase())
                                ? prev
                                : [...prev, { ...preset, localId: `loc_${Date.now()}_${Math.random()}` }]
                            )
                          }
                          className="rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-1 text-[11px] text-indigo-200 hover:bg-indigo-500/20"
                        >
                          + {preset.name}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold text-cyan-300">Locais Agnósticos (1 clique):</div>
                    <div className="flex flex-wrap gap-1.5">
                      {BUILT_IN_AGNOSTIC_LOCATIONS.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() =>
                            setDraftLocations((prev) =>
                              prev.some((l) => l.name.toLowerCase() === preset.name.toLowerCase())
                                ? prev
                                : [...prev, { ...preset, localId: `loc_${Date.now()}_${Math.random()}` }]
                            )
                          }
                          className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1 text-[11px] text-cyan-200 hover:bg-cyan-500/20"
                        >
                          + {preset.name}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                  <input
                    value={locName}
                    onChange={(e) => setLocName(e.target.value)}
                    placeholder="Nome do local..."
                    className="rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                  />
                  <select
                    value={locScope}
                    onChange={(e) => setLocScope(e.target.value as LocationScope)}
                    className="rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                  >
                    {(Object.entries(LOCATION_SCOPE_LABELS) as [LocationScope, string][]).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                  <select
                    value={locStatus}
                    onChange={(e) => setLocStatus(e.target.value as LocationStatus)}
                    className="rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                  >
                    {(Object.entries(LOCATION_STATUS_LABELS) as [LocationStatus, string][]).map(([k, v]) => (
                      <option key={k} value={k}>
                        Status: {v}
                      </option>
                    ))}
                  </select>
                  <input
                    value={locRegion}
                    onChange={(e) => setLocRegion(e.target.value)}
                    placeholder="Região..."
                    className="rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                  />
                  <input
                    value={locFeatures}
                    onChange={(e) => setLocFeatures(e.target.value)}
                    placeholder="Features (separe por ';')..."
                    className="sm:col-span-2 rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                  />
                  <input
                    value={locSecrets}
                    onChange={(e) => setLocSecrets(e.target.value)}
                    placeholder="Segredo do local (GMD/Keeper)..."
                    className="rounded-lg border border-amber-500/30 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (!locName.trim()) return;
                      setDraftLocations((prev) => [
                        ...prev,
                        {
                          localId: `loc_${Date.now()}`,
                          name: locName.trim(),
                          scope: locScope,
                          status: locStatus,
                          region: locRegion.trim(),
                          currentState: LOCATION_STATUS_LABELS[locStatus],
                          features: locFeatures
                            .split(/[;\n]+/)
                            .map((s) => s.trim())
                            .filter(Boolean),
                          secrets: locSecrets
                            .split(/[;\n]+/)
                            .map((s) => s.trim())
                            .filter(Boolean),
                        },
                      ]);
                      setLocName('');
                      setLocRegion('');
                      setLocFeatures('');
                      setLocSecrets('');
                    }}
                    className="flex items-center justify-center gap-1 rounded-lg bg-amber-600/80 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-500"
                  >
                    <Plus className="h-3.5 w-3.5" /> Adicionar Local
                  </button>
                </div>

                {draftLocations.length > 0 && (
                  <div className="grid gap-2 md:grid-cols-2">
                    {draftLocations.map((loc) => (
                      <div
                        key={loc.localId}
                        className="flex items-start justify-between gap-2 rounded-xl border border-slate-800 bg-[#0b0f18] p-3 text-xs"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-bold text-slate-100">{loc.name}</span>
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-cyan-300">
                              {LOCATION_SCOPE_LABELS[loc.scope ?? 'canonical']}
                            </span>
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                              {LOCATION_STATUS_LABELS[loc.status ?? 'intact']}
                            </span>
                          </div>
                          {loc.features && loc.features.length > 0 && (
                            <div className="text-[11px] text-slate-400">
                              Features: {loc.features.join(' · ')}
                            </div>
                          )}
                          {loc.secrets && loc.secrets.length > 0 && (
                            <div className="text-[11px] text-amber-300/90">
                              Segredo (GMD): {loc.secrets.join(' · ')}
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setDraftLocations((prev) => prev.filter((item) => item.localId !== loc.localId))
                          }
                          className="text-slate-500 hover:text-rose-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* STEP 4: CAST (SECONDARY, TERTIARY, VILLAINS, ALLIES) + AI ORIGINAL GENERATOR */}
          {step === 4 && (
            <div className="space-y-5">
              {/* AI Original Cast Generator */}
              <div className="rounded-2xl border border-violet-500/40 bg-[#121728] p-5 space-y-4">
                <div className="flex items-center gap-2 text-sm font-bold text-violet-300">
                  <Sparkles className="h-4 w-4" /> Pedir para a IA (GMD) Criar Personagens Originais
                </div>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                  {(Object.keys(TIER_LABELS) as CharacterTier[]).map((tier) => (
                    <div key={tier} className="rounded-xl border border-slate-800 bg-[#0b0f18] p-2.5">
                      <div className="text-[11px] font-semibold text-slate-300">{TIER_LABELS[tier].label}</div>
                      <input
                        type="number"
                        min={0}
                        max={6}
                        value={aiCounts[tier]}
                        onChange={(e) =>
                          setAiCounts((prev) => ({ ...prev, [tier]: Math.max(0, Number(e.target.value) || 0) }))
                        }
                        className="mt-1 w-full rounded border border-slate-700 bg-[#141926] px-2 py-1 text-center font-mono text-sm text-violet-300"
                      />
                    </div>
                  ))}
                </div>
                <div className="flex flex-wrap gap-2">
                  <input
                    value={aiCastDirective}
                    onChange={(e) => setAiCastDirective(e.target.value)}
                    placeholder="Diretiva opcional (ex: um Sith renegado como vilão e um contrabandista sarcástico como secundário)..."
                    className="flex-1 min-w-[240px] rounded-xl border border-slate-700 bg-[#0b0f18] px-3 py-2 text-xs text-slate-100"
                  />
                  <button
                    type="button"
                    disabled={generatingCast}
                    onClick={handleGenerateAiCast}
                    className="flex items-center gap-2 rounded-xl bg-violet-600 px-4 py-2 text-xs font-bold text-white hover:bg-violet-500 disabled:opacity-50"
                  >
                    {generatingCast ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                    {generatingCast ? 'Criando Elenco...' : 'Gerar Personagens Originais'}
                  </button>
                </div>
              </div>

              {/* Character Template Toolkit (Batch X-Men / Any AI / Manual) */}
              <div className="rounded-2xl border border-emerald-500/30 bg-[#101822] p-5 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2 text-sm font-bold text-emerald-300">
                      <Download className="h-4 w-4" /> Template Completo de Personagens (Manual ou p/ Qualquer IA — Lote)
                    </div>
                    <p className="mt-0.5 text-xs text-slate-300">
                      Quer subir os <strong>X-Men, Vingadores ou seu elenco inteiro</strong> de uma vez? Copie o Prompt + Template, peça para qualquer IA preencher (físico, jeito de falar, falas icônicas, poderes, fraquezas) e cole ou suba o arquivo aqui!
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopyAiTemplatePrompt()}
                    className="flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400"
                  >
                    <ClipboardCopy className="h-3.5 w-3.5" /> Copiar Prompt + Template p/ IA
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      downloadTextFile(
                        'character_template.json',
                        JSON.stringify(CHARACTER_BATCH_JSON_TEMPLATE, null, 2),
                        'application/json'
                      )
                    }
                    className="flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-700"
                  >
                    <Download className="h-3.5 w-3.5 text-cyan-400" /> Baixar Template .JSON
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      downloadTextFile(
                        'character_template.md',
                        CHARACTER_MARKDOWN_TEMPLATE,
                        'text/markdown'
                      )
                    }
                    className="flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-700"
                  >
                    <Download className="h-3.5 w-3.5 text-amber-400" /> Baixar Template .MD
                  </button>
                  <label className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-indigo-500/40 bg-indigo-500/15 px-3 py-2 text-xs font-semibold text-indigo-200 hover:bg-indigo-500/25">
                    <FileUp className="h-3.5 w-3.5" /> Subir Arquivo(s) / Lote
                    <input
                      type="file"
                      multiple
                      accept=".json,.md,.txt"
                      onChange={(e) => void handleUploadFiles(e.target.files)}
                      className="hidden"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => setPasteTemplateOpen((v) => !v)}
                    className="rounded-xl border border-slate-700 bg-slate-800/80 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-700"
                  >
                    {pasteTemplateOpen ? 'Fechar Colagem' : 'Colar JSON / MD Direto'}
                  </button>
                </div>

                {templateCopiedToast && (
                  <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
                    {templateCopiedToast}
                  </div>
                )}

                {pasteTemplateOpen && (
                  <div className="space-y-2 pt-1">
                    <textarea
                      rows={5}
                      value={pasteTemplateText}
                      onChange={(e) => setPasteTemplateText(e.target.value)}
                      placeholder='Cole aqui o JSON (ex: { "characters": [...] }) ou o Template Markdown com um ou vários personagens...'
                      className="w-full rounded-xl border border-slate-700 bg-[#0b0f18] p-3 font-mono text-xs text-slate-100"
                    />
                    <button
                      type="button"
                      onClick={() => void handleImportPastedTemplate()}
                      className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-500"
                    >
                      Importar Personagem(ns) do Texto Colado
                    </button>
                  </div>
                )}
              </div>

              {/* Manual Character Add */}
              <div className="rounded-2xl border border-slate-800 bg-[#111522] p-5 space-y-3">
                <div className="text-sm font-bold text-slate-100">Adicionar Personagem Manualmente (Ficha de Atuação Completa)</div>
                <div className="grid gap-2 md:grid-cols-3">
                  <input
                    value={charName}
                    onChange={(e) => setCharName(e.target.value)}
                    placeholder="Nome (ex: Wolverine, Magneto...)"
                    className="rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                  />
                  <input
                    value={charRole}
                    onChange={(e) => setCharRole(e.target.value)}
                    placeholder="Papel / Título"
                    className="rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                  />
                  <select
                    value={charTier}
                    onChange={(e) => setCharTier(e.target.value as CharacterTier)}
                    className="rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                  >
                    {Object.entries(TIER_LABELS).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid gap-2 md:grid-cols-3">
                  <input
                    value={charAppearance}
                    onChange={(e) => setCharAppearance(e.target.value)}
                    placeholder="Aparência física..."
                    className="rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                  />
                  <input
                    value={charPersonality}
                    onChange={(e) => setCharPersonality(e.target.value)}
                    placeholder="Personalidade..."
                    className="rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                  />
                  <input
                    value={charSpeechStyle}
                    onChange={(e) => setCharSpeechStyle(e.target.value)}
                    placeholder="Jeito de falar (tom, gírias, cadência)..."
                    className="rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                  />
                </div>
                <div className="grid gap-2 md:grid-cols-4">
                  <input
                    value={charExampleDialogue}
                    onChange={(e) => setCharExampleDialogue(e.target.value)}
                    placeholder='Exemplos de fala (ex: "Fica atrás de mim, bub.")'
                    className="rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                  />
                  <input
                    value={charPowers}
                    onChange={(e) => setCharPowers(e.target.value)}
                    placeholder="Poderes / Habilidades..."
                    className="rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                  />
                  <input
                    value={charWeaknesses}
                    onChange={(e) => setCharWeaknesses(e.target.value)}
                    placeholder="Fraquezas / Limites..."
                    className="rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                  />
                  <input
                    value={charGoals}
                    onChange={(e) => setCharGoals(e.target.value)}
                    placeholder="Objetivo principal..."
                    className="rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                  />
                </div>
                <input
                  value={charSubtext}
                  onChange={(e) => setCharSubtext(e.target.value)}
                  placeholder="Subtexto de atuação (opcional — tiques/comportamentos que o Narrator atua sem dar spoiler)..."
                  className="w-full rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                />
                <input
                  value={charSecrets}
                  onChange={(e) => setCharSecrets(e.target.value)}
                  placeholder="Segredo bruto (opcional — exclusivo do GMD/Keeper, oculto do Narrator pelo Fog-of-War)..."
                  className="w-full rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                />
                <button
                  type="button"
                  onClick={handleAddManualChar}
                  className="flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
                >
                  <Plus className="h-3.5 w-3.5" /> Adicionar ao Elenco
                </button>
              </div>

              {/* GM Portrait Request & Batch Generator Banner */}
              {cast.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-cyan-500/30 bg-cyan-500/5 p-4">
                  <div>
                    <div className="flex items-center gap-2 text-xs font-bold text-cyan-200">
                      <Camera className="h-4 w-4 text-cyan-400" />
                      Pedido do GM: Imagens das Cabeças do Elenco ({cast.filter((c) => !c.portraitUrl).length} de {cast.length} pendentes)
                    </div>
                    <p className="mt-0.5 text-[11px] text-slate-400">
                      Suba a foto da cabeça em cada cartão abaixo ou gere todas de uma vez conforme os poderes e o tipo de cada personagem!
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={portraitMode}
                      onChange={(e) => setPortraitMode(e.target.value as 'stylized_svg' | 'agy_cli')}
                      className="rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                    >
                      <option value="stylized_svg">Estilizado por Poderes (Instantâneo)</option>
                      <option value="agy_cli">Antigravity CLI — agy (Geração IA em Lote)</option>
                    </select>
                    <button
                      type="button"
                      disabled={generatingPortraits}
                      onClick={() => void handleGenerateCastPortraits(true)}
                      className="flex items-center gap-1.5 rounded-xl bg-cyan-500 px-3.5 py-1.5 text-xs font-bold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
                    >
                      {generatingPortraits ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                      Gerar Cabeças Faltantes
                    </button>
                  </div>
                </div>
              )}

              {/* Cast Roster */}
              <div className="space-y-2">
                <div className="text-xs font-bold uppercase tracking-wider text-slate-400">
                  Elenco da Campanha ({cast.length} personagem(ns))
                </div>
                {cast.length === 0 && (
                  <div className="rounded-xl border border-dashed border-slate-800 p-6 text-center text-xs text-slate-500">
                    Nenhum personagem adicionado ainda — crie manualmente, importe por link/card no Passo 3 ou gere originais com a IA acima!
                  </div>
                )}
                <div className="grid gap-3 md:grid-cols-2">
                  {cast.map((ch) => (
                    <div key={ch.localId} className="rounded-xl border border-slate-800 bg-[#111522] p-4 flex gap-3.5">
                      {/* Character Headshot Slot */}
                      <div className="flex flex-col items-center gap-1.5 shrink-0">
                        <div className="h-14 w-14 overflow-hidden rounded-xl border border-slate-700 bg-[#0b0f18] flex items-center justify-center">
                          {ch.portraitUrl ? (
                            <img src={ch.portraitUrl} alt={ch.name} className="h-full w-full object-cover" />
                          ) : (
                            <span className="text-xs font-bold text-slate-500">
                              {ch.name.slice(0, 2).toUpperCase()}
                            </span>
                          )}
                        </div>
                        <label className="cursor-pointer rounded bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-indigo-300 hover:bg-slate-700">
                          Subir Foto
                          <input
                            type="file"
                            accept="image/*"
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              if (f) {
                                readFileAsDataUrl(f, (url) =>
                                  setCast((prev) =>
                                    prev.map((c) => (c.localId === ch.localId ? { ...c, portraitUrl: url } : c))
                                  )
                                );
                              }
                            }}
                            className="hidden"
                          />
                        </label>
                      </div>

                      <div className="flex-1 min-w-0 space-y-1.5">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-sm font-bold text-white">{ch.name}</span>
                              <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${TIER_LABELS[ch.tier].color}`}>
                                {TIER_LABELS[ch.tier].label}
                              </span>
                              <select
                                value={ch.threatTier ?? ''}
                                onChange={(e) => {
                                  const val = e.target.value as ThreatTier | '';
                                  setCast((prev) =>
                                    prev.map((c) =>
                                      c.localId === ch.localId
                                        ? { ...c, threatTier: val || undefined, threatLevel: undefined }
                                        : c
                                    )
                                  );
                                }}
                                title="Nível de Ameaça (calibra dificuldade YZE / LiteDnD)"
                                className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-200"
                              >
                                <option value="">Ameaça: Padrão</option>
                                {(Object.keys(THREAT_TIER_META) as ThreatTier[]).map((tk) => (
                                  <option key={tk} value={tk}>
                                    {THREAT_TIER_META[tk].label}
                                  </option>
                                ))}
                              </select>
                              {ch.threatLevel && (
                                <span className="rounded-full border border-amber-500/30 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
                                  Nível {ch.threatLevel}/10
                                </span>
                              )}
                              {ch.origin === 'ai_original' && (
                                <span className="rounded bg-violet-500/20 px-1.5 py-0.5 text-[9px] text-violet-300">
                                  IA Original
                                </span>
                              )}
                            </div>
                            <div className="text-xs text-slate-400">
                              {ch.role}
                              {ch.powersOrTraits ? ` · ⚡ ${ch.powersOrTraits}` : ''}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => setCast((prev) => prev.filter((c) => c.localId !== ch.localId))}
                            className="text-slate-500 hover:text-rose-400"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                        {ch.personality && <p className="text-xs text-slate-300">{ch.personality}</p>}
                        {ch.speechStyle && (
                          <p className="text-[11px] text-cyan-300/90">
                            <strong>Voz/Fala:</strong> {ch.speechStyle}
                          </p>
                        )}
                        {ch.goals.length > 0 && (
                          <p className="text-[11px] text-slate-400">
                            <strong>Objetivo:</strong> {ch.goals.join(' · ')}
                          </p>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* STEP 5: FACTIONS, SOLO ACTORS & CHARACTER NETWORK (GMD PROPOSES -> PLAYER CONFIRMS) */}
          {step === 5 && (
            <div className="space-y-5">
              {/* GMD Proposal Banner */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-indigo-500/40 bg-[#121728] p-5">
                <div className="max-w-2xl">
                  <div className="flex items-center gap-2 text-sm font-bold text-indigo-300">
                    <Network className="h-4 w-4" /> GMD — Mapear Facções, Atores Solo &amp; Rede de Personagens
                  </div>
                  <p className="mt-1 text-xs text-slate-300 leading-relaxed">
                    Uma facção pode ser um <strong>grupo grande</strong> (ex: X-Men, Vingadores), um <strong>ator solo</strong> (1 NPC independente) ou um <strong>círculo pessoal/cotidiano</strong> (ex: Peter Parker, Tia May e Mary Jane vivendo a própria vida em NY). O GMD propõe tudo e você <strong>revisa e confirma</strong> antes das Seasons.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={proposingNetwork}
                  onClick={handleProposeNetworkWithGmd}
                  className="flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-bold text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  {proposingNetwork ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                  {proposingNetwork ? 'GMD mapeando conexões...' : 'GMD Propor Facções & Rede'}
                </button>
              </div>

              {networkSummary && (
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs text-emerald-100">
                  <strong>Proposta do GMD:</strong> {networkSummary}
                </div>
              )}

              {/* Factions & Solo Actors List + Manual Add */}
              <div className="rounded-2xl border border-slate-800 bg-[#111522] p-5 space-y-4">
                <div className="text-sm font-bold text-slate-100">
                  Facções, Atores Solo &amp; Círculos Pessoais ({factions.length})
                </div>

                <div className="grid gap-2 md:grid-cols-12">
                  <input
                    value={facName}
                    onChange={(e) => setFacName(e.target.value)}
                    placeholder="Nome (ex: Irmandade de Mutantes, Núcleo Peter Parker...)"
                    className="md:col-span-3 rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                  />
                  <select
                    value={facKind}
                    onChange={(e) => setFacKind(e.target.value as FactionKind)}
                    className="md:col-span-2 rounded-lg border border-slate-700 bg-[#0b0f18] px-2 py-1.5 text-xs text-slate-100"
                  >
                    {Object.entries(FACTION_KIND_LABELS).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                  <input
                    value={facLeader}
                    onChange={(e) => setFacLeader(e.target.value)}
                    placeholder="Líder / NPC foco"
                    className="md:col-span-2 rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                  />
                  <input
                    value={facTerritory}
                    onChange={(e) => setFacTerritory(e.target.value)}
                    placeholder="Local / Território"
                    className="md:col-span-2 rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                  />
                  <input
                    value={facGoal}
                    onChange={(e) => setFacGoal(e.target.value)}
                    placeholder="Objetivo / Rotina atual"
                    className="md:col-span-2 rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                  />
                  <button
                    type="button"
                    onClick={handleAddManualFaction}
                    className="md:col-span-1 rounded-lg bg-indigo-600 px-2 py-1.5 text-xs font-bold text-white hover:bg-indigo-500"
                  >
                    + Add
                  </button>
                </div>

                <div className="grid gap-3 md:grid-cols-2">
                  {factions.map((f, idx) => (
                    <div key={f.id} className="rounded-xl border border-slate-800 bg-[#0b0f18] p-4 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-sm font-bold text-white">{f.name}</span>
                            <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 text-[10px] text-cyan-300">
                              {FACTION_KIND_LABELS[f.kind]}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {f.leader ? `Líder/Foco: ${f.leader}` : ''}{' '}
                            {f.territory ? `· 📍 ${f.territory}` : ''}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setNetworkConfirmed(false);
                            setFactions((prev) => prev.filter((_, i) => i !== idx));
                          }}
                          className="text-slate-500 hover:text-rose-400"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-[11px]">
                        <span className="text-slate-400">Postura:</span>
                        <select
                          value={f.stanceTowardPlayer}
                          onChange={(e) => {
                            setNetworkConfirmed(false);
                            setFactions((prev) =>
                              prev.map((x, i) =>
                                i === idx ? { ...x, stanceTowardPlayer: e.target.value as FactionStance } : x
                              )
                            );
                          }}
                          className="rounded border border-slate-700 bg-[#141926] px-2 py-0.5 text-[11px] text-amber-200"
                        >
                          {Object.entries(STANCE_LABELS).map(([k, v]) => (
                            <option key={k} value={k}>
                              {v}
                            </option>
                          ))}
                        </select>
                        <span className="font-mono text-slate-400">Poder {f.power}/10</span>
                      </div>

                      {f.memberIds.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {f.memberIds.map((m, mIdx) => (
                            <span key={mIdx} className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                              {m}
                            </span>
                          ))}
                        </div>
                      )}
                      {(f.minionIds?.length ?? 0) > 0 && (
                        <div className="flex flex-wrap items-center gap-1 pt-0.5">
                          <span className="text-[10px] font-semibold text-amber-300">Capangas:</span>
                          {f.minionIds.map((mid) => {
                            const mook = bestiary.find((b) => b.id === mid);
                            return (
                              <span
                                key={mid}
                                className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-200"
                              >
                                {mook ? `${mook.name} (${THREAT_TIER_META[mook.threatTier].label})` : mid}
                              </span>
                            );
                          })}
                        </div>
                      )}
                      {f.currentGoal && <p className="text-xs text-slate-300">{f.currentGoal}</p>}
                    </div>
                  ))}
                </div>
              </div>

              {/* Bestiary / Basic Minions per Faction */}
              <div className="rounded-2xl border border-amber-500/30 bg-[#111522] p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-bold text-amber-200">
                      Bestiário de Capangas & Tropas por Facção ({bestiary.length})
                    </div>
                    <p className="text-[11px] text-slate-400">
                      Arquétipos básicos que o Narrador puxa em cena (com Tier de Ameaça calibrado pro Year Zero / LiteDnD) sem poluir a lista de NPCs nomeados.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        downloadTextFile(
                          'bestiary_template.json',
                          JSON.stringify(BESTIARY_JSON_TEMPLATE, null, 2),
                          'application/json'
                        )
                      }
                      className="flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
                    >
                      <Download className="h-3.5 w-3.5 text-amber-400" /> Template Bestiário .JSON
                    </button>
                    <label className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/25">
                      <FileUp className="h-3.5 w-3.5" /> Subir Arquivo de Bestiário
                      <input
                        type="file"
                        multiple
                        accept=".json"
                        onChange={(e) => void handleUploadFiles(e.target.files)}
                        className="hidden"
                      />
                    </label>
                  </div>
                </div>

                <div className="grid gap-2 md:grid-cols-12">
                  <input
                    value={mookName}
                    onChange={(e) => setMookName(e.target.value)}
                    placeholder="Nome do capanga/tropa (ex: Soldado Purificador)"
                    className="md:col-span-3 rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                  />
                  <select
                    value={mookFactionId}
                    onChange={(e) => setMookFactionId(e.target.value)}
                    className="md:col-span-3 rounded-lg border border-slate-700 bg-[#0b0f18] px-2 py-1.5 text-xs text-slate-100"
                  >
                    <option value="">Sem facção / Geral</option>
                    {factions.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                  <select
                    value={mookThreatTier}
                    onChange={(e) => setMookThreatTier(e.target.value as ThreatTier)}
                    className="md:col-span-2 rounded-lg border border-slate-700 bg-[#0b0f18] px-2 py-1.5 text-xs text-amber-200"
                  >
                    {(Object.keys(THREAT_TIER_META) as ThreatTier[]).map((tk) => (
                      <option key={tk} value={tk}>
                        {THREAT_TIER_META[tk].label}
                      </option>
                    ))}
                  </select>
                  <input
                    value={mookEquip}
                    onChange={(e) => setMookEquip(e.target.value)}
                    placeholder="Equipamento / Poderes..."
                    className="md:col-span-3 rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                  />
                  <button
                    type="button"
                    onClick={handleAddManualBestiary}
                    className="md:col-span-1 rounded-lg bg-amber-500 px-2 py-1.5 text-xs font-bold text-slate-950 hover:bg-amber-400"
                  >
                    + Add
                  </button>
                </div>

                {bestiary.length > 0 && (
                  <div className="grid gap-2.5 md:grid-cols-2">
                    {bestiary.map((b) => {
                      const tm = THREAT_TIER_META[b.threatTier];
                      const yzeMod = b.yzeModifierHint ?? tm.yzeModifier;
                      const linkedFac = factions.find((f) => f.id === b.factionId || f.minionIds?.includes(b.id));
                      return (
                        <div key={b.id} className="rounded-xl border border-slate-800 bg-[#0b0f18] p-3.5 space-y-1.5 text-xs">
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-bold text-white">{b.name}</span>
                              <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200">
                                {tm.label}
                              </span>
                              <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300">
                                YZE {yzeMod >= 0 ? `+${yzeMod}` : yzeMod} · CD {tm.dndDc}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setBestiary((prev) => prev.filter((x) => x.id !== b.id));
                                setFactions((prev) =>
                                  prev.map((f) => ({
                                    ...f,
                                    minionIds: (f.minionIds ?? []).filter((mid) => mid !== b.id),
                                  }))
                                );
                              }}
                              className="text-slate-500 hover:text-rose-400"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                          {linkedFac && (
                            <div className="text-[11px] text-indigo-300">Facção: {linkedFac.name}</div>
                          )}
                          {b.equipmentOrPowers && (
                            <p className="text-[11px] text-slate-300">
                              <strong>Equip./Poderes:</strong> {b.equipmentOrPowers}
                            </p>
                          )}
                          {b.tactics && (
                            <p className="text-[11px] text-slate-400">
                              <strong>Tática:</strong> {b.tactics}
                            </p>
                          )}
                          {b.weaknesses && (
                            <p className="text-[11px] text-rose-300/80">
                              <strong>Fraquezas:</strong> {b.weaknesses}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Character Connection Network */}
              <div className="rounded-2xl border border-slate-800 bg-[#111522] p-5 space-y-3">
                <div className="text-sm font-bold text-slate-100">
                  Rede de Conexões entre Personagens ({connections.length})
                </div>

                <div className="grid gap-2 md:grid-cols-12">
                  <input
                    value={connFrom}
                    onChange={(e) => setConnFrom(e.target.value)}
                    placeholder="De (player ou NPC)"
                    className="md:col-span-3 rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                  />
                  <input
                    value={connTo}
                    onChange={(e) => setConnTo(e.target.value)}
                    placeholder="Para (NPC)"
                    className="md:col-span-3 rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                  />
                  <input
                    value={connLabel}
                    onChange={(e) => setConnLabel(e.target.value)}
                    placeholder="Tipo (Ex: Família, Rival, ONG)"
                    className="md:col-span-2 rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                  />
                  <input
                    value={connSummary}
                    onChange={(e) => setConnSummary(e.target.value)}
                    placeholder="Resumo da relação..."
                    className="md:col-span-3 rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                  />
                  <button
                    type="button"
                    onClick={handleAddManualConnection}
                    className="md:col-span-1 rounded-lg bg-indigo-600 px-2 py-1.5 text-xs font-bold text-white"
                  >
                    + Add
                  </button>
                </div>

                <div className="space-y-2.5">
                  {connections.map((c, cIdx) => {
                    const profile = computeRelationProfile(c);
                    const patchConn = (patch: Partial<DraftConnection>) => {
                      setNetworkConfirmed(false);
                      setConnections((prev) =>
                        prev.map((x, i) => (i === cIdx ? { ...x, ...patch } : x))
                      );
                    };
                    return (
                      <div
                        key={c.localId}
                        className="rounded-xl border border-slate-800 bg-[#0b0f18] p-3.5 space-y-2.5 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-bold text-white">
                              {c.fromName === 'player' ? playerSheet.name : c.fromName}
                            </span>
                            <span className="text-slate-500">↔</span>
                            <span className="font-bold text-indigo-300">{c.toName}</span>
                            <span className="rounded bg-indigo-500/20 px-2 py-0.5 text-[10px] text-indigo-200">
                              {c.label}
                            </span>
                            <span className="rounded bg-amber-500/20 px-2 py-0.5 text-[10px] font-bold text-amber-200">
                              {profile.archetype}
                            </span>
                            {profile.uniqueTags.map((t) => (
                              <span key={t} className="rounded bg-slate-800 px-1.5 py-0.5 text-[9px] text-cyan-300">
                                {t}
                              </span>
                            ))}
                          </div>
                          <div className="flex items-center gap-2">
                            <label className="flex items-center gap-1 text-[10px] text-pink-300 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={c.isRomantic}
                                onChange={(e) => {
                                  const nextRom = e.target.checked;
                                  patchConn({
                                    isRomantic: nextRom,
                                    attachment: clampAttachment(c.attachment, nextRom),
                                  });
                                }}
                                className="accent-pink-500"
                              />
                              Romance (Apego até 20)
                            </label>
                            <button
                              type="button"
                              onClick={() => {
                                setNetworkConfirmed(false);
                                setConnections((prev) => prev.filter((x) => x.localId !== c.localId));
                              }}
                              className="text-slate-500 hover:text-rose-400"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        {/* Interactive 6-Axis Relationship Meters */}
                        <div className="grid gap-2.5 sm:grid-cols-3 pt-1">
                          <div>
                            <div className="flex justify-between text-[10px] text-slate-400">
                              <span>Afinidade (-10..+10)</span>
                              <span className="font-mono font-bold text-pink-300">
                                {c.affinity >= 0 ? `+${c.affinity}` : c.affinity}
                              </span>
                            </div>
                            <input
                              type="range"
                              min={-10}
                              max={10}
                              value={c.affinity}
                              onChange={(e) => patchConn({ affinity: Number(e.target.value) })}
                              className="w-full accent-pink-500"
                            />
                          </div>
                          <div>
                            <div className="flex justify-between text-[10px] text-slate-400">
                              <span>Confiança (-10..+10)</span>
                              <span className="font-mono font-bold text-emerald-300">
                                {c.trust >= 0 ? `+${c.trust}` : c.trust}
                              </span>
                            </div>
                            <input
                              type="range"
                              min={-10}
                              max={10}
                              value={c.trust}
                              onChange={(e) => patchConn({ trust: Number(e.target.value) })}
                              className="w-full accent-emerald-500"
                            />
                          </div>
                          <div>
                            <div className="flex justify-between text-[10px] text-slate-400">
                              <span>Tensão (0..10)</span>
                              <span className="font-mono font-bold text-rose-300">{c.tension}/10</span>
                            </div>
                            <input
                              type="range"
                              min={0}
                              max={10}
                              value={c.tension}
                              onChange={(e) => patchConn({ tension: Number(e.target.value) })}
                              className="w-full accent-rose-500"
                            />
                          </div>
                          <div>
                            <div className="flex justify-between text-[10px] text-slate-400">
                              <span>Temor (0..10)</span>
                              <span className="font-mono font-bold text-orange-300">{c.fear}/10</span>
                            </div>
                            <input
                              type="range"
                              min={0}
                              max={10}
                              value={c.fear}
                              onChange={(e) => patchConn({ fear: Number(e.target.value) })}
                              className="w-full accent-orange-500"
                            />
                          </div>
                          <div>
                            <div className="flex justify-between text-[10px] text-slate-400">
                              <span>Respeito (-10..+10)</span>
                              <span className="font-mono font-bold text-cyan-300">
                                {c.respect >= 0 ? `+${c.respect}` : c.respect}
                              </span>
                            </div>
                            <input
                              type="range"
                              min={-10}
                              max={10}
                              value={c.respect}
                              onChange={(e) => patchConn({ respect: Number(e.target.value) })}
                              className="w-full accent-cyan-500"
                            />
                          </div>
                          <div>
                            <div className="flex justify-between text-[10px] text-slate-400">
                              <span>Apego (0..{profile.attachmentCap})</span>
                              <span className="font-mono font-bold text-violet-300">
                                {c.attachment}/{profile.attachmentCap}
                              </span>
                            </div>
                            <input
                              type="range"
                              min={0}
                              max={profile.attachmentCap}
                              value={c.attachment}
                              onChange={(e) => patchConn({ attachment: Number(e.target.value) })}
                              className="w-full accent-violet-500"
                            />
                          </div>
                        </div>

                        {c.summary && <p className="text-slate-300">{c.summary}</p>}
                        {c.historyBasis && (
                          <p className="text-[11px] text-amber-300/80">Base histórica: {c.historyBasis}</p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Player Confirmation Box */}
              <div
                className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-4 ${
                  networkConfirmed
                    ? 'border-emerald-500/50 bg-emerald-500/10'
                    : 'border-amber-500/40 bg-amber-500/10'
                }`}
              >
                <div className="text-xs">
                  <strong className={networkConfirmed ? 'text-emerald-300' : 'text-amber-200'}>
                    {networkConfirmed
                      ? '✓ Facções e Rede de Personagens Confirmadas pelo Jogador!'
                      : 'Confirmação do Jogador (Recomendado antes das Seasons)'}
                  </strong>
                  <p className="text-slate-300">
                    Ao confirmar, o GMD e o World State Regenerator usarão exatamente essas facções, círculos cotidianos e conexões para fazer o mundo girar.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setNetworkConfirmed(true);
                    setStep(6);
                  }}
                  className="flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400"
                >
                  <Check className="h-4 w-4" /> Confirmar Rede &amp; Ir p/ Seasons
                </button>
              </div>
            </div>
          )}

          {/* STEP 6: MULTI-SEASON PLANNER */}
          {step === 6 && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/5 p-4">
                <div>
                  <h2 className="text-sm font-bold text-amber-200">Quantas Seasons deseja planejar agora?</h2>
                  <p className="text-xs text-slate-400">
                    Para cada Season, defina o foco, os acontecimentos específicos que você quer (Plot Seeds) e o que o GMD deve criar e encaixar nos Arcos.
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  {[1, 2, 3, 4].map((count) => (
                    <button
                      key={count}
                      type="button"
                      onClick={() => setSeasonCount(count)}
                      className={`h-9 w-9 rounded-xl font-mono text-xs font-bold transition ${
                        seasonsPlan.length === count
                          ? 'bg-amber-500 text-slate-950'
                          : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                      }`}
                    >
                      {count}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setSeasonCount(seasonsPlan.length + 1)}
                    className="rounded-xl bg-slate-800 px-3 py-2 text-xs text-slate-200 hover:bg-slate-700"
                  >
                    +1
                  </button>
                </div>
              </div>

              {seasonsPlan.map((sp, sIdx) => (
                <div
                  key={sp.localId}
                  className="rounded-2xl border border-slate-800 bg-[#111522] p-5 space-y-4"
                >
                  <div className="flex items-center justify-between">
                    <span className="rounded-md bg-amber-500/20 px-2.5 py-0.5 text-xs font-bold text-amber-300">
                      SEASON {sIdx + 1} {sIdx === 0 ? '(ATIVA AO INICIAR)' : '(ROADMAP FUTURO)'}
                    </span>
                  </div>

                  <div className="grid gap-3 md:grid-cols-2">
                    <div>
                      <label className="text-xs text-slate-300">Título da Season {sIdx + 1}</label>
                      <input
                        value={sp.title}
                        onChange={(e) =>
                          setSeasonsPlan((prev) =>
                            prev.map((x, i) => (i === sIdx ? { ...x, title: e.target.value } : x))
                          )
                        }
                        className="mt-1 w-full rounded-xl border border-slate-700 bg-[#0b0f18] px-3 py-2 text-xs text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="text-xs text-slate-300">O que esta Season vai ser (Premissa / Conflito)</label>
                      <input
                        value={sp.premise}
                        onChange={(e) =>
                          setSeasonsPlan((prev) =>
                            prev.map((x, i) => (i === sIdx ? { ...x, premise: e.target.value } : x))
                          )
                        }
                        placeholder="Ex: A ascensão do cartel nas fronteiras e o primeiro choque com o vilão..."
                        className="mt-1 w-full rounded-xl border border-slate-700 bg-[#0b0f18] px-3 py-2 text-xs text-slate-100"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="text-xs text-indigo-300">
                      O que a IA (GMD) deve criar para esta Season e encaixar em cada Arco
                    </label>
                    <textarea
                      rows={2}
                      value={sp.aiDirective}
                      onChange={(e) =>
                        setSeasonsPlan((prev) =>
                          prev.map((x, i) => (i === sIdx ? { ...x, aiDirective: e.target.value } : x))
                        )
                      }
                      placeholder="Ex: Crie 3 arcos, sendo o Arco 1 investigativo, o Arco 2 uma emboscada brutal do vilão e o Arco 3 o confronto final..."
                      className="mt-1 w-full rounded-xl border border-slate-700 bg-[#0b0f18] px-3 py-2 text-xs text-slate-100"
                    />
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-300">
                        Acontecimentos Específicos desta Season (Plot Seeds)
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setSeasonsPlan((prev) =>
                            prev.map((x, i) =>
                              i === sIdx
                                ? {
                                    ...x,
                                    plotSeeds: [
                                      ...x.plotSeeds,
                                      { title: '', description: '', priority: 'may_happen' },
                                    ],
                                  }
                                : x
                            )
                          )
                        }
                        className="flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1 text-[11px] text-slate-200"
                      >
                        <Plus className="h-3 w-3" /> Seed
                      </button>
                    </div>
                    {sp.plotSeeds.map((seed, pIdx) => (
                      <div key={pIdx} className="grid gap-2 md:grid-cols-12">
                        <input
                          value={seed.title}
                          onChange={(e) =>
                            setSeasonsPlan((prev) =>
                              prev.map((x, i) =>
                                i === sIdx
                                  ? {
                                      ...x,
                                      plotSeeds: x.plotSeeds.map((ps, j) =>
                                        j === pIdx ? { ...ps, title: e.target.value } : ps
                                      ),
                                    }
                                  : x
                              )
                            )
                          }
                          placeholder="Evento específico que você quer nesta Season..."
                          className="md:col-span-5 rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                        />
                        <input
                          value={seed.description}
                          onChange={(e) =>
                            setSeasonsPlan((prev) =>
                              prev.map((x, i) =>
                                i === sIdx
                                  ? {
                                      ...x,
                                      plotSeeds: x.plotSeeds.map((ps, j) =>
                                        j === pIdx ? { ...ps, description: e.target.value } : ps
                                      ),
                                    }
                                  : x
                              )
                            )
                          }
                          placeholder="Detalhes..."
                          className="md:col-span-4 rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                        />
                        <select
                          value={seed.priority}
                          onChange={(e) =>
                            setSeasonsPlan((prev) =>
                              prev.map((x, i) =>
                                i === sIdx
                                  ? {
                                      ...x,
                                      plotSeeds: x.plotSeeds.map((ps, j) =>
                                        j === pIdx
                                          ? { ...ps, priority: e.target.value as 'must_happen' | 'may_happen' }
                                          : ps
                                      ),
                                    }
                                  : x
                              )
                            )
                          }
                          className="md:col-span-2 rounded-lg border border-slate-700 bg-[#0b0f18] px-2 py-1.5 text-xs text-slate-100"
                        >
                          <option value="must_happen">Vai Acontecer</option>
                          <option value="may_happen">Pode Acontecer</option>
                        </select>
                        <button
                          type="button"
                          onClick={() =>
                            setSeasonsPlan((prev) =>
                              prev.map((x, i) =>
                                i === sIdx
                                  ? { ...x, plotSeeds: x.plotSeeds.filter((_, j) => j !== pIdx) }
                                  : x
                              )
                            )
                          }
                          className="md:col-span-1 flex items-center justify-center text-slate-500 hover:text-rose-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Bottom Wizard Action Bar */}
      <footer className="border-t border-slate-800 bg-[#0d111a] px-6 py-3.5">
        <div className="mx-auto flex max-w-5xl items-center justify-between">
          <button
            type="button"
            disabled={step === 1 || submitting}
            onClick={() => setStep((s) => Math.max(1, s - 1))}
            className="flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-4 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-40"
          >
            <ArrowLeft className="h-4 w-4" /> Voltar
          </button>

          <div className="text-xs text-slate-400">
            Passo {step} de 6 · {loreItems.length} lore(s) · {cast.length} personagem(ns) · {factions.length} facção(ões) · {seasonsPlan.length} season(s)
          </div>

          {step < 6 ? (
            <button
              type="button"
              onClick={() => setStep((s) => Math.min(6, s + 1))}
              className="flex items-center gap-1.5 rounded-xl bg-indigo-600 px-5 py-2 text-xs font-bold text-white hover:bg-indigo-500"
            >
              Próximo <ArrowRight className="h-4 w-4" />
            </button>
          ) : (
            <button
              type="button"
              disabled={submitting}
              onClick={handleFinalizeCampaign}
              className="flex items-center gap-2 rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-500 px-6 py-2.5 text-xs font-black text-slate-950 shadow-lg hover:from-emerald-400 hover:to-cyan-400 disabled:opacity-50"
            >
              {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
              {submitting
                ? 'Criando Campanha e Gerando Seasons com GMD...'
                : 'Criar Campanha & Gerar Seasons com GMD'}
            </button>
          )}
        </div>
      </footer>
    </div>
  );
}
