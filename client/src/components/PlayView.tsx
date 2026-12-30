import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Calendar,
  Camera,
  CheckCircle2,
  Clock,
  Dices,
  Eye,
  EyeOff,
  Flag,
  Flame,
  Layers,
  Loader2,
  MapPin,
  Pin,
  Play,
  RotateCcw,
  Save,
  Send,
  Sparkles,
  Trash2,
  User,
  Zap,
} from 'lucide-react';
import {
  computeRelationProfile,
  computeYzeCombatMaxHp,
  LOCATION_ACCESS_LABELS,
  LOCATION_SCOPE_LABELS,
  LOCATION_STATUS_LABELS,
  SCENE_MODE_META,
  type PipelineStepResult,
  type RollRequest,
  type RollResult,
  type SceneMode,
  type TranscriptEntry,
  type TurnUpdate,
  type EpisodeVersion,
} from '@rps/shared';
import { api, type CampaignSnapshot, type ContextPackResponse } from '../api';
import { CombatSidebarPanel } from './CombatSidebarPanel';
import { DiceRollerPanel } from './DiceRollerPanel';
import { LiteDnDCombatCard } from './LiteDnDCombat';

interface PlayViewProps {
  snapshot: CampaignSnapshot;
  onRefresh: () => Promise<void>;
  onTurn: (update: TurnUpdate) => void;
  onGoToSeasons: () => void;
}

function renderSimpleMarkdown(text: string) {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return (
        <strong key={idx} className="font-semibold text-white">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

function stripControlTags(raw: string): string {
  return raw
    .replace(/<ROLL_REQUEST>[\s\S]*?(?:<\/ROLL_REQUEST>|$)/gi, '')
    .replace(/<SCENE_STATE>[\s\S]*?(?:<\/SCENE_STATE>|$)/gi, '')
    .replace(/<COMBAT_(?:UPDATE|STATE)>[\s\S]*?(?:<\/COMBAT_(?:UPDATE|STATE)>|$)/gi, '')
    .replace(/<(?:SCENE_DATE|SCENE_TIME|SCENE_CLOCK|TIME_STATE|WORLD_CLOCK)>[\s\S]*?(?:<\/(?:SCENE_DATE|SCENE_TIME|SCENE_CLOCK|TIME_STATE|WORLD_CLOCK)>|$)/gi, '')
    .replace(/<INTERNAL_STATE>[\s\S]*?(?:<\/INTERNAL_STATE>|$)/gi, '')
    .replace(/<\/?(?:SCENE_STATE|SCENE_DATE|SCENE_TIME|SCENE_CLOCK|TIME_STATE|WORLD_CLOCK|ROLL_REQUEST|INTERNAL_STATE|COMBAT_UPDATE|COMBAT_STATE)\b[^>]*>/gi, '')
    .replace(/\[(?:REL[ÓO]GIO F[ÍI]SICO ATUAL|SALA ATUAL EM FOCO|NOTA DE ESTILO)[^\]]*\]/gi, '')
    .trim();
}

interface SpeakerSegment {
  speakerId: string; // "narrator" or character id
  text: string;
}

const SPEAKER_TAG_REGEX =
  /\[\[\s*(?:(NARR[A-Z0-9]{1,10})(?:\s*[\]\}\)]+|(?=\s*(?:\r?\n|$)))|NPC\s*:\s*([^\n\r]{1,90}?)\s*(?:\]\s*\]|[\}\)]\s*\]|\}\s*\}|\)\s*\)|[\]\}\)](?![a-zA-Z0-9_-]))|NPC\s*:\s*([a-zA-Z0-9_\u00C0-\u00FF|:%^{}'-]{2,90})(?=\s*(?:\r?\n|$|["\u201C\u201D\u2014])))/gi;

function normalizeSpeakerKey(raw: string): string {
  return raw
    .replace(/\|.*$/, '')
    .replace(/%20/gi, '_')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

const SPEAKER_STOP_TOKENS = new Set(['de', 'do', 'da', 'dos', 'das', 'the', 'npc', 'id', 'dr', 'dra', 'mr', 'ms']);

function tokenizeSpeakerKey(raw: string): string[] {
  return normalizeSpeakerKey(raw)
    .split('_')
    .filter((t) => t.length >= 2 && !SPEAKER_STOP_TOKENS.has(t));
}

function smallEditDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > 2) return 99;
  const m = a.length;
  const n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const curr = [i];
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = curr;
  }
  return prev[n];
}

function resolveCharacterBySpeakerId<T extends { id: string; name: string }>(
  rawSpeakerId: string | undefined,
  characters: T[]
): T | undefined {
  if (!rawSpeakerId) return undefined;
  const trimmed = rawSpeakerId.trim();
  if (!trimmed || /^narrat(or|dor)$/i.test(trimmed)) return undefined;

  const lower = trimmed.toLowerCase();
  const exact = characters.find((c) => c.id.toLowerCase() === lower);
  if (exact) return exact;

  const norm = normalizeSpeakerKey(trimmed);
  if (!norm) return undefined;
  const normExact = characters.find((c) => normalizeSpeakerKey(c.id) === norm);
  if (normExact) return normExact;

  const queryTokens = tokenizeSpeakerKey(trimmed);
  if (queryTokens.length === 0) return undefined;

  let best: T | undefined;
  let bestScore = 0;
  let secondBest = 0;

  for (const c of characters) {
    const idNorm = normalizeSpeakerKey(c.id);
    if (idNorm.startsWith(norm) || norm.startsWith(idNorm)) {
      const score = 100 + Math.min(idNorm.length, norm.length);
      if (score > bestScore) {
        secondBest = bestScore;
        bestScore = score;
        best = c;
      }
      continue;
    }

    const candTokens = Array.from(new Set([...tokenizeSpeakerKey(c.id), ...tokenizeSpeakerKey(c.name)]));
    let score = 0;
    let matchedCount = 0;
    for (const qt of queryTokens) {
      let tokenBest = 0;
      for (const ct of candTokens) {
        if (qt === ct) {
          tokenBest = Math.max(tokenBest, qt.length >= 4 ? 4 : 3);
        } else if (qt.length >= 4 && ct.length >= 4) {
          if (ct.startsWith(qt) || qt.startsWith(ct)) {
            tokenBest = Math.max(tokenBest, 2.5);
          } else {
            const dist = smallEditDistance(qt, ct);
            if (dist === 1) tokenBest = Math.max(tokenBest, 2.5);
            else if (dist === 2 && Math.min(qt.length, ct.length) >= 5) tokenBest = Math.max(tokenBest, 1.5);
          }
        }
      }
      if (tokenBest > 0) {
        score += tokenBest;
        matchedCount++;
      }
    }

    // Require strong token evidence (at least 4 pts or >= 2 matched tokens) so unknown NPCs don't misattribute
    if (score >= 4 || (matchedCount >= 2 && score >= 3.5)) {
      if (score > bestScore) {
        secondBest = bestScore;
        bestScore = score;
        best = c;
      } else if (score > secondBest) {
        secondBest = score;
      }
    }
  }

  if (!best || (bestScore < 100 && bestScore - secondBest < 1.5)) {
    return undefined;
  }
  return best;
}

function parseMultiSpeakerSegments(content: string): SpeakerSegment[] | null {
  const matches = Array.from(content.matchAll(SPEAKER_TAG_REGEX));
  if (matches.length === 0) return null;

  const segments: SpeakerSegment[] = [];
  const leading = content.slice(0, matches[0].index ?? 0).trim();
  if (leading) {
    segments.push({ speakerId: 'narrator', text: leading });
  }

  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const start = (m.index ?? 0) + m[0].length;
    const end = i + 1 < matches.length ? (matches[i + 1].index ?? content.length) : content.length;
    const body = content.slice(start, end).trim();
    if (!body) continue;
    const speakerId = m[1] ? 'narrator' : (m[2] ?? m[3] ?? '').trim();
    segments.push({ speakerId: speakerId || 'narrator', text: body });
  }

  return segments.length > 0 ? segments : null;
}

function formatShortDelta(minutes: number): string {
  if (minutes <= 0) return '';
  if (minutes < 60) return `+${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m > 0 ? `+${h}h ${m}m` : `+${h}h`;
}

function addDaysIsoLocal(iso: string, days: number): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return iso;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  d.setUTCDate(d.getUTCDate() + days);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function diffDaysIsoLocal(fromIso: string, toIso: string): number | null {
  const a = fromIso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const b = toIso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!a || !b) return null;
  return Math.round(
    (Date.UTC(Number(b[1]), Number(b[2]) - 1, Number(b[3])) -
      Date.UTC(Number(a[1]), Number(a[2]) - 1, Number(a[3]))) /
      86_400_000
  );
}

function extractEventDraftFromMessage(
  rawText: string,
  timeline: { startDateISO: string; currentDateISO: string; currentDay: number }
): { title: string; targetDateISO: string; targetDay: number; targetTime: string; description: string } {
  const clean = rawText
    .replace(SPEAKER_TAG_REGEX, '')
    .replace(/\s+/g, ' ')
    .trim();

  let targetDateISO = addDaysIsoLocal(timeline.currentDateISO, 1);
  let targetTime = '';

  const timeMatch = clean.match(/\b(?:às\s+|as\s+)?([01]?\d|2[0-3])(?:[:h]([0-5]\d)|h\b)/i);
  if (timeMatch) {
    const hh = String(Number(timeMatch[1])).padStart(2, '0');
    const mm = timeMatch[2] ? timeMatch[2] : '00';
    targetTime = `${hh}:${mm}`;
  }

  const fullBrDate = clean.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\b/);
  const inDaysMatch = clean.match(/\b(?:daqui\s+a|em)\s+(\d{1,3})\s+dias?\b/i);
  const diaNumMatch = clean.match(/\bdia\s+(\d{1,2})\b/i);

  const curMatch = timeline.currentDateISO.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const curYear = curMatch ? Number(curMatch[1]) : 1996;
  const curMonth = curMatch ? Number(curMatch[2]) : 1;
  const curDayNum = curMatch ? Number(curMatch[3]) : 1;

  if (fullBrDate) {
    const dd = Math.min(31, Math.max(1, Number(fullBrDate[1])));
    const mm = Math.min(12, Math.max(1, Number(fullBrDate[2])));
    let yy = fullBrDate[3] ? Number(fullBrDate[3]) : curYear;
    if (!fullBrDate[3] && (mm < curMonth || (mm === curMonth && dd < curDayNum))) {
      yy += 1;
    }
    targetDateISO = `${yy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
  } else if (/depois\s+de\s+amanh[aã]/i.test(clean)) {
    targetDateISO = addDaysIsoLocal(timeline.currentDateISO, 2);
  } else if (/\bamanh[aã]\b/i.test(clean)) {
    targetDateISO = addDaysIsoLocal(timeline.currentDateISO, 1);
  } else if (inDaysMatch) {
    targetDateISO = addDaysIsoLocal(timeline.currentDateISO, Math.max(1, Number(inDaysMatch[1])));
  } else if (diaNumMatch) {
    const desiredDay = Math.min(31, Math.max(1, Number(diaNumMatch[1])));
    let yy = curYear;
    let mm = curMonth;
    if (desiredDay <= curDayNum) {
      mm += 1;
      if (mm > 12) {
        mm = 1;
        yy += 1;
      }
    }
    const maxInMonth = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
    targetDateISO = `${yy}-${String(mm).padStart(2, '0')}-${String(Math.min(desiredDay, maxInMonth)).padStart(2, '0')}`;
  }

  const diff = diffDaysIsoLocal(timeline.startDateISO, targetDateISO);
  const targetDay = diff !== null ? Math.max(1, 1 + diff) : timeline.currentDay + 1;

  const firstSentence = clean.split(/[.!?\n]/)[0]?.trim() || clean;
  const title = firstSentence.length > 72 ? `${firstSentence.slice(0, 69)}...` : firstSentence;

  return {
    title: title || 'Evento combinado no roleplay',
    targetDateISO,
    targetDay,
    targetTime,
    description: clean.slice(0, 320),
  };
}

export function PlayView({ snapshot, onRefresh, onTurn, onGoToSeasons }: PlayViewProps) {
  const [transcript, setTranscript] = useState<TranscriptEntry[]>([]);
  const [input, setInput] = useState('');
  const [streamingText, setStreamingText] = useState('');
  const [busy, setBusy] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Clock adjustment popover & Speaker Relations popover
  const [clockMenuOpen, setClockMenuOpen] = useState(false);
  const [clockLocInput, setClockLocInput] = useState('');
  const [clockDateInput, setClockDateInput] = useState(snapshot.timeline.currentDateISO || '');
  const [clockTimeInput, setClockTimeInput] = useState(snapshot.timeline.currentTimeOfDay || '09:00');
  const [speakerRelationsOpen, setSpeakerRelationsOpen] = useState(false);
  const [combatDrawerOpen, setCombatDrawerOpen] = useState(false);
  const [selectedCombatTargetId, setSelectedCombatTargetId] = useState<string | null>(null);
  const [generatingPortrait, setGeneratingPortrait] = useState(false);

  // Guided Redo (regenerate last narrator reply with explicit correction instruction)
  const [redoPromptOpen, setRedoPromptOpen] = useState(false);
  const [redoInstruction, setRedoInstruction] = useState('');

  // 3rd-level Emergency Notes (temporary per episode, auto-cleared when episode ends)
  const [emergencyDrawerOpen, setEmergencyDrawerOpen] = useState(false);
  const [emergencyDraft, setEmergencyDraft] = useState('');
  const [emergencySaving, setEmergencySaving] = useState(false);

  // Episode Opening Command state (Narrator starts episode under Fog-of-War!)
  const [openingTheme, setOpeningTheme] = useState('');
  const [openingDirective, setOpeningDirective] = useState('');

  // Context Inspector Modal
  const [contextPack, setContextPack] = useState<ContextPackResponse | null>(null);

  // End Episode Pipeline Modal
  const [endModalOpen, setEndModalOpen] = useState(false);
  const [directionNote, setDirectionNote] = useState('');
  const [pipelineRunning, setPipelineRunning] = useState(false);
  const [pipelineReport, setPipelineReport] = useState<PipelineStepResult[] | null>(null);

  const chatEndRef = useRef<HTMLDivElement>(null);

  const activeInfo = useMemo(() => {
    const { activeSeasonId, activeArcId, activeEpisodeId } = snapshot.meta;
    if (!activeSeasonId || !activeArcId || !activeEpisodeId) return null;
    const seasonEntry = snapshot.seasons.find((s) => s.season.id === activeSeasonId);
    const arcEntry = seasonEntry?.arcs.find((a) => a.arc.id === activeArcId);
    const episode = arcEntry?.episodes.find((e) => e.id === activeEpisodeId);
    if (!seasonEntry || !arcEntry || !episode) return null;
    return { season: seasonEntry.season, arc: arcEntry.arc, episode };
  }, [snapshot]);

  const activeSpeaker = useMemo(() => {
    for (let i = transcript.length - 1; i >= 0; i--) {
      const entry = transcript[i];
      if (entry.role === 'narrator') {
        const charMatch = resolveCharacterBySpeakerId(entry.speakerId, snapshot.characters);
        return {
          id: charMatch?.id ?? entry.speakerId ?? 'narrator',
          name: charMatch?.name ?? entry.speakerName ?? 'Narrator',
          role: charMatch?.role ?? 'Narrador em Tempo Real',
          tier: charMatch?.tier ?? null,
          portraitUrl: charMatch?.portraitUrl || entry.speakerPortraitUrl || '',
          character: charMatch ?? null,
        };
      }
    }
    const featuredIds = activeInfo?.episode.featuredCharacterIds ?? [];
    const featured =
      featuredIds
        .map((fid) => snapshot.characters.find((c) => c.id === fid))
        .find((c): c is NonNullable<typeof c> => Boolean(c)) ??
      snapshot.characters.find(
        (c) =>
          activeInfo?.episode.featuredLocationId &&
          c.currentLocationId === activeInfo.episode.featuredLocationId
      );
    return {
      id: featured?.id ?? 'narrator',
      name: featured?.name ?? 'Narrator',
      role: featured?.role ?? 'Narrador em Tempo Real',
      tier: featured?.tier ?? null,
      portraitUrl: featured?.portraitUrl ?? '',
      character: featured ?? null,
    };
  }, [transcript, snapshot.characters, activeInfo]);

  const activeSpeakerRelations = useMemo(() => {
    const targetId = activeSpeaker.id === 'narrator' ? 'player' : activeSpeaker.id;
    const nameMap = new Map<string, string>([
      ['player', snapshot.player.name],
      ...snapshot.characters.map((c) => [c.id, c.name] as [string, string]),
    ]);
    return snapshot.relations.relations
      .filter((r) => r.fromId === targetId || r.toId === targetId)
      .map((r) => {
        const otherId = r.fromId === targetId ? r.toId : r.fromId;
        return {
          rel: r,
          otherId,
          otherName: nameMap.get(otherId) ?? otherId,
          profile: computeRelationProfile(r),
        };
      });
  }, [activeSpeaker.id, snapshot.relations.relations, snapshot.characters, snapshot.player.name]);

  const [legacyEntry, setLegacyEntry] = useState('');
  const [pendingRollRequest, setPendingRollRequest] = useState<RollRequest | null>(null);

  // Pin Event Modal (Mode 2: schedule an event directly from any chat message)
  const [pinModal, setPinModal] = useState<{
    messageId: string;
    title: string;
    targetDateISO: string;
    targetDay: number;
    targetTime: string;
    locationName: string;
    description: string;
    priority: 'mandatory' | 'optional';
    visibility: 'public' | 'secret';
  } | null>(null);
  const [pinSaving, setPinSaving] = useState(false);

  const provisionalTurnCount = useMemo(() => {
    let count = 0;
    for (let i = transcript.length - 1; i >= 0; i--) {
      const t = transcript[i];
      if (t.role === 'narrator') {
        if (t.clockProvisional) count += 1;
        else break;
      }
    }
    return count;
  }, [transcript]);
  const hasProvisionalClock = Boolean(snapshot.timeline.clockProvisional) || provisionalTurnCount > 0;
  const awaitingKeeperBatch = provisionalTurnCount >= 5;

  // Poll lightweight /clock-sync ONLY once a 5-turn batch is actively reconciling with Keeper
  useEffect(() => {
    if (!awaitingKeeperBatch || !activeInfo) return;
    let active = true;
    const timer = window.setInterval(() => {
      void api
        .getClockSync(snapshot.meta.id)
        .then((res) => {
          if (!active) return;
          const byId = new Map(res.latestEntries.map((e) => [e.id, e]));
          setTranscript((prev) =>
            prev.map((item) => {
              const updated = byId.get(item.id);
              if (!updated) return item;
              if (
                updated.inWorldClock !== item.inWorldClock ||
                updated.elapsedMinutes !== item.elapsedMinutes ||
                updated.clockProvisional !== item.clockProvisional ||
                updated.clockReason !== item.clockReason
              ) {
                return {
                  ...item,
                  inWorldClock: updated.inWorldClock,
                  elapsedMinutes: updated.elapsedMinutes,
                  clockProvisional: updated.clockProvisional,
                  clockReason: updated.clockReason,
                  locationName: updated.locationName,
                };
              }
              return item;
            })
          );
          if (
            res.timeline.currentInWorldDate !== snapshot.timeline.currentInWorldDate ||
            res.timeline.clockProvisional !== snapshot.timeline.clockProvisional ||
            res.timeline.lastTimeDeltaMinutes !== snapshot.timeline.lastTimeDeltaMinutes
          ) {
            onTurn({
              episode: activeInfo.episode,
              entries: [],
              timeline: res.timeline,
            });
          }
        })
        .catch(() => {
          // ignore transient poll errors
        });
    }, 2000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [
    awaitingKeeperBatch,
    snapshot.meta.id,
    snapshot.timeline.currentInWorldDate,
    snapshot.timeline.clockProvisional,
    snapshot.timeline.lastTimeDeltaMinutes,
    activeInfo,
    onTurn,
  ]);

  const activeEpisodeId = activeInfo?.episode.id ?? '';
  const activeEpisodeEmergencyNotes = activeInfo?.episode.emergencyNotes ?? '';
  useEffect(() => {
    setEmergencyDraft(activeEpisodeEmergencyNotes);
  }, [activeEpisodeId, activeEpisodeEmergencyNotes]);

  async function handleSaveEmergencyNotes(nextNotes: string) {
    setEmergencySaving(true);
    setError(null);
    try {
      const cleaned = nextNotes.trim();
      await api.saveEmergencyNotes(snapshot.meta.id, cleaned);
      setEmergencyDraft(cleaned);
      setStatusBanner(
        cleaned
          ? 'Notas de Emergência (3º nível) salvas — serão lidas pelo Narrator em todo turno deste episódio.'
          : 'Notas de Emergência limpas.'
      );
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar Notas de Emergência');
    } finally {
      setEmergencySaving(false);
    }
  }

  const dueTodayScheduledEvents = useMemo(() => {
    const list = snapshot.timeline.scheduledEvents ?? [];
    return list.filter((ev) => {
      if (ev.status !== 'pending') return false;
      const day =
        ev.targetDay ??
        (() => {
          const d = diffDaysIsoLocal(snapshot.timeline.startDateISO, ev.targetDateISO);
          return d !== null ? Math.max(1, 1 + d) : snapshot.timeline.currentDay + 1;
        })();
      return day <= snapshot.timeline.currentDay;
    });
  }, [snapshot.timeline.scheduledEvents, snapshot.timeline.startDateISO, snapshot.timeline.currentDay]);

  function openPinModalForEntry(entry: TranscriptEntry) {
    const draft = extractEventDraftFromMessage(entry.content, snapshot.timeline);
    setPinModal({
      messageId: entry.id,
      title: draft.title,
      targetDateISO: draft.targetDateISO,
      targetDay: draft.targetDay,
      targetTime: draft.targetTime,
      locationName: '',
      description: draft.description,
      priority: 'mandatory',
      visibility: 'public',
    });
  }

  const openPinModalRef = useRef(openPinModalForEntry);
  openPinModalRef.current = openPinModalForEntry;

  const resolveSpeakerCached = useMemo(() => {
    const cache = new Map<string, (typeof snapshot.characters)[number] | undefined>();
    return (rawId?: string) => {
      if (!rawId) return undefined;
      if (cache.has(rawId)) return cache.get(rawId);
      const found = resolveCharacterBySpeakerId(rawId, snapshot.characters);
      cache.set(rawId, found);
      return found;
    };
  }, [snapshot.characters]);

  const renderedTranscript = useMemo(() => {
    const pinnedSet = new Set(
      (snapshot.timeline.scheduledEvents ?? [])
        .filter((se) => se.status === 'pending' && se.sourceMessageId)
        .map((se) => se.sourceMessageId!)
    );

    return transcript.map((entry) => {
      if (entry.role === 'system') {
        return (
          <div
            key={entry.id}
            className="rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-2 text-center text-xs text-slate-400"
          >
            {entry.content}
          </div>
        );
      }

      if (entry.role === 'roll_request') {
        return (
          <div
            key={entry.id}
            className="mx-auto max-w-2xl rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200 flex items-center gap-2"
          >
            <Dices className="h-4 w-4 shrink-0 text-amber-400" />
            <span>{entry.content} — Use o Dice Roller ao lado ou aja de outra forma.</span>
          </div>
        );
      }

      if (entry.role === 'roll_result') {
        if (entry.rollResult?.system === 'lite_dnd' && entry.rollResult.combatResolution) {
          return (
            <LiteDnDCombatCard key={entry.id} roll={entry.rollResult} combat={entry.rollResult.combatResolution} />
          );
        }
        const yzeCombat =
          entry.rollResult?.system === 'hero_world_yze' ? entry.rollResult.combatResolution : undefined;
        if (yzeCombat && entry.rollResult?.system === 'hero_world_yze') {
          const r = entry.rollResult;
          const actionLabel =
            yzeCombat.action === 'attack'
              ? yzeCombat.areaAttack
                ? '⚔ ATAQUE EM ÁREA'
                : '⚔ ATAQUE'
              : yzeCombat.action === 'heal'
                ? '💚 REGENERAÇÃO'
                : yzeCombat.action === 'defend'
                  ? '🛡 DEFESA'
                  : '🎯 AÇÃO EM COMBATE';
          return (
            <div
              key={entry.id}
              className={`mx-auto max-w-2xl rounded-xl border px-4 py-3 text-xs space-y-2 shadow-md ${
                yzeCombat.playerBroken || yzeCombat.heavyBlowTriggered
                  ? 'border-rose-500/60 bg-rose-950/30 text-slate-100'
                  : 'border-emerald-500/35 bg-[#0e1918] text-slate-100'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded bg-indigo-500/25 px-2 py-0.5 font-mono text-[10px] font-bold text-indigo-200">
                    {actionLabel}
                  </span>
                  <span className="font-semibold text-slate-100">{r.reason}</span>
                  {r.pushed && (
                    <span className="rounded bg-orange-500/20 px-1.5 py-0.5 font-mono text-[10px] font-bold text-orange-300">
                      PUSH
                    </span>
                  )}
                </div>
                <span
                  className={`font-mono font-bold ${
                    r.successes > 0 ? 'text-emerald-300' : 'text-rose-300'
                  }`}
                >
                  {r.successes} sucesso{r.successes === 1 ? '' : 's'}
                </span>
              </div>

              {/* Player Action Outcomes */}
              <div className="space-y-1 text-[11px]">
                {yzeCombat.targetHits.map((t) => (
                  <div key={t.targetId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-900/70 px-2.5 py-1">
                    <span className="text-slate-200">
                      → <strong>{t.targetName}</strong>{' '}
                      <span className={t.successesApplied > 0 ? 'font-mono font-bold text-emerald-300' : 'font-mono text-slate-400'}>
                        +{t.successesApplied}
                      </span>
                      {t.appliedConditions.length > 0 && (
                        <span className="ml-1.5 rounded bg-violet-500/20 px-1.5 py-0.5 text-[10px] text-violet-200">
                          {t.appliedConditions.join(', ')}
                        </span>
                      )}
                    </span>
                    <span className="font-mono text-[10px]">
                      {t.newSuccesses}/{t.requiredSuccesses}{' '}
                      <strong
                        className={
                          t.defeatedNow
                            ? 'text-emerald-300'
                            : t.newStatus === 'staggered'
                              ? 'text-amber-300'
                              : 'text-rose-300'
                        }
                      >
                        ({t.defeatedNow ? 'DERROTADO!' : t.newStatus === 'staggered' ? 'Abalado' : 'De pé'})
                      </strong>
                    </span>
                  </div>
                ))}

                {yzeCombat.action === 'heal' && (
                  <div className="rounded-lg bg-emerald-500/15 border border-emerald-500/30 px-2.5 py-1 text-emerald-200">
                    💚 Regeneração aplicada: <strong>+{yzeCombat.healedHp} HP</strong>
                  </div>
                )}

                {(yzeCombat.defenseBlockedHits > 0 || yzeCombat.coverBlockedHits > 0) && (
                  <div className="rounded-lg bg-cyan-500/15 border border-cyan-500/30 px-2.5 py-1 text-cyan-200">
                    🛡 Mitigação neste turno:{' '}
                    {yzeCombat.defenseBlockedHits > 0 && <strong>-{yzeCombat.defenseBlockedHits} defesa </strong>}
                    {yzeCombat.coverBlockedHits > 0 && <strong>-{yzeCombat.coverBlockedHits} cobertura</strong>}
                  </div>
                )}

                {yzeCombat.advantageGrantedDice > 0 && (
                  <div className="rounded-lg bg-cyan-500/10 px-2.5 py-1 text-cyan-300">
                    ✨ Stunt Vantagem: <strong>+{yzeCombat.advantageGrantedDice}d6</strong> prontos para a próxima rolagem
                  </div>
                )}
              </div>

              {/* Enemy Automatic Counter-Attack Rolls */}
              {yzeCombat.enemyRolls.length > 0 && (
                <div className="space-y-1.5 border-t border-slate-800/90 pt-2">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-orange-300">
                    Contra-ataque Inimigo (Dados Base = Threat Tier + 2)
                  </div>
                  {yzeCombat.enemyRolls.map((e) => (
                    <div
                      key={e.targetId}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#160f1a] border border-rose-500/20 px-2.5 py-1.5"
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-rose-100">{e.targetName}</span>
                        <span className="font-mono text-[10px] text-slate-400">
                          {e.skippedReason ? e.skippedReason : `${e.baseDice}d6${e.penaltyDice > 0 ? ` (-${e.penaltyDice} stunt)` : ''}`}
                        </span>
                      </div>
                      {!e.skippedReason && (
                        <div className="flex flex-wrap items-center gap-1">
                          {e.dice.map((d, idx) => (
                            <span
                              key={idx}
                              className={`inline-flex h-5 w-5 items-center justify-center rounded border font-mono text-[10px] font-bold ${
                                d === 6
                                  ? 'border-rose-400 bg-rose-500/30 text-rose-100 ring-1 ring-rose-400'
                                  : 'border-slate-700 bg-slate-900 text-slate-400'
                              }`}
                            >
                              {d}
                            </span>
                          ))}
                          <span
                            className={`ml-1 font-mono text-[11px] font-bold ${
                              e.hits > 0 ? 'text-rose-300' : 'text-slate-400'
                            }`}
                          >
                            → {e.hits} acerto{e.hits === 1 ? '' : 's'}
                          </span>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* Protagonist HP / Broken Footer */}
              <div
                className={`flex flex-wrap items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 font-mono text-[11px] ${
                  yzeCombat.playerBroken || yzeCombat.heavyBlowTriggered
                    ? 'border border-rose-400/60 bg-rose-500/20 text-rose-100 font-bold'
                    : 'bg-slate-900/70 text-slate-200'
                }`}
              >
                {yzeCombat.playerBroken ? (
                  <span>
                    💀 HP ZERADO ({yzeCombat.playerHpAfter}/{yzeCombat.playerMaxHp}) — PROTAGONISTA INCAPACITADO / MORRENDO!
                  </span>
                ) : yzeCombat.heavyBlowTriggered ? (
                  <span>
                    ⚠️ GOLPE PODEROSO! HP zerou → {yzeCombat.constitutionKey ?? 'Constituição'} {yzeCombat.constitutionBefore}→{yzeCombat.constitutionAfter}, +{yzeCombat.stressAdded} Stress · Barra resetada ({yzeCombat.playerHpAfter}/{yzeCombat.playerMaxHp})
                  </span>
                ) : (
                  <>
                    <span>
                      ❤️ HP Combate: {yzeCombat.playerHpBefore} → <strong>{yzeCombat.playerHpAfter}/{yzeCombat.playerMaxHp}</strong>
                    </span>
                    <span className={yzeCombat.netEnemyHitsTaken > 0 ? 'text-rose-300' : 'text-emerald-300'}>
                      {yzeCombat.netEnemyHitsTaken > 0 ? `-${yzeCombat.netEnemyHitsTaken} dano líquido` : 'Sem dano recebido'}
                    </span>
                  </>
                )}
              </div>
            </div>
          );
        }

        return (
          <div
            key={entry.id}
            className="mx-auto max-w-2xl rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 font-mono text-xs text-emerald-200"
          >
            {entry.content}
          </div>
        );
      }

      if (entry.role === 'player') {
        const isPinned = pinnedSet.has(entry.id);
        return (
          <div key={entry.id} className="flex justify-end items-end gap-2.5">
            <div className="max-w-2xl rounded-2xl rounded-br-sm border border-indigo-500/30 bg-indigo-600/20 px-4 py-3 text-sm text-slate-100 space-y-1">
              <div className="flex items-center justify-between gap-3 text-[11px] font-semibold text-indigo-300">
                <span className="flex items-center gap-1.5">
                  <User className="h-3 w-3" /> {snapshot.player.name}
                </span>
                <button
                  type="button"
                  onClick={() => openPinModalRef.current(entry)}
                  title="Agendar evento no calendário a partir desta mensagem"
                  className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] transition ${
                    isPinned
                      ? 'bg-amber-500/25 text-amber-200'
                      : 'text-indigo-200/70 hover:bg-indigo-500/20 hover:text-amber-200'
                  }`}
                >
                  <Pin className="h-3 w-3" /> {isPinned ? 'Agendado' : 'Agendar'}
                </button>
              </div>
              <p className="whitespace-pre-wrap leading-relaxed">{entry.content}</p>
            </div>
            {snapshot.player.portraitUrl && (
              <img
                src={snapshot.player.portraitUrl}
                alt={snapshot.player.name}
                className="h-9 w-9 shrink-0 rounded-xl border border-indigo-400/50 object-cover"
              />
            )}
          </div>
        );
      }

      const multiSegments = parseMultiSpeakerSegments(entry.content);
      if (multiSegments) {
        return (
          <div key={entry.id} className="space-y-2.5 max-w-3xl">
            {multiSegments.map((seg, sIdx) => {
              const npc = seg.speakerId !== 'narrator' ? resolveSpeakerCached(seg.speakerId) : undefined;
              const isNarratorSeg = seg.speakerId === 'narrator' || !npc;
              return (
                <div key={sIdx} className="flex justify-start items-start gap-3">
                  {npc && (
                    <div className="h-11 w-11 shrink-0 overflow-hidden rounded-xl border border-indigo-500/50 bg-[#141926] flex items-center justify-center mt-0.5 shadow">
                      {npc.portraitUrl ? (
                        <img src={npc.portraitUrl} alt={npc.name} className="h-full w-full object-cover" />
                      ) : (
                        <span className="text-xs font-bold text-indigo-300">
                          {npc.name.slice(0, 2).toUpperCase()}
                        </span>
                      )}
                    </div>
                  )}
                  <div
                    className={`flex-1 rounded-2xl rounded-bl-sm border px-5 py-3.5 text-sm text-slate-200 space-y-1.5 shadow-md ${
                      isNarratorSeg
                        ? 'border-slate-800/80 bg-[#101420]'
                        : 'border-indigo-500/30 bg-[#13192b]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <span className="flex items-center gap-1.5 font-semibold uppercase tracking-wider text-violet-300">
                        <BookOpen className="h-3.5 w-3.5" />
                        {npc ? `${npc.name} (${npc.role})` : 'Narrator'}
                      </span>
                      {sIdx === multiSegments.length - 1 && (
                        <div className="flex items-center gap-2">
                          {entry.inWorldClock && (
                            <span
                              className={`inline-flex items-center gap-1 font-mono text-[10px] ${
                                entry.clockProvisional ? 'text-amber-300' : 'text-slate-400'
                              }`}
                              title={entry.clockProvisional ? 'Horário provisório — Keeper confirmando...' : entry.clockReason || 'Horário real confirmado'}
                            >
                              {entry.inWorldClock}
                              {entry.elapsedMinutes ? ` (${formatShortDelta(entry.elapsedMinutes)})` : ''}
                              {entry.clockProvisional && (
                                <span className="rounded bg-amber-500/20 px-1 text-[9px] font-sans text-amber-200">
                                  provisório
                                </span>
                              )}
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => openPinModalRef.current(entry)}
                            title="Agendar evento no calendário a partir desta cena"
                            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-slate-400 hover:bg-amber-500/20 hover:text-amber-200"
                          >
                            <Pin className="h-3 w-3" /> Agendar
                          </button>
                        </div>
                      )}
                    </div>
                    <div className="whitespace-pre-wrap leading-7">
                      {renderSimpleMarkdown(seg.text)}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        );
      }

      const matchedSpeaker = resolveSpeakerCached(entry.speakerId);
      const speakerImg = matchedSpeaker?.portraitUrl || entry.speakerPortraitUrl || '';
      const speakerTitle = matchedSpeaker?.name || entry.speakerName || 'Narrator';

      return (
        <div key={entry.id} className="flex justify-start items-start gap-3">
          {speakerImg && (
            <img
              src={speakerImg}
              alt={speakerTitle}
              className="h-11 w-11 shrink-0 rounded-xl border border-slate-700 object-cover mt-1 shadow"
            />
          )}
          <div className="max-w-3xl rounded-2xl rounded-bl-sm border border-slate-800 bg-[#121724] px-5 py-4 text-sm text-slate-200 space-y-2 shadow-md">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="flex items-center gap-1.5 font-semibold uppercase tracking-wider text-violet-300">
                <BookOpen className="h-3.5 w-3.5" /> {speakerTitle}
              </span>
              <div className="flex items-center gap-2">
                {entry.inWorldClock && (
                  <span
                    className={`inline-flex items-center gap-1 font-mono text-[10px] ${
                      entry.clockProvisional ? 'text-amber-300' : 'text-slate-400'
                    }`}
                    title={entry.clockProvisional ? 'Horário provisório — Keeper confirmando...' : entry.clockReason || 'Horário real confirmado'}
                  >
                    {entry.inWorldClock}
                    {entry.elapsedMinutes ? ` (${formatShortDelta(entry.elapsedMinutes)})` : ''}
                    {entry.clockProvisional && (
                      <span className="rounded bg-amber-500/20 px-1 text-[9px] font-sans text-amber-200">
                        provisório
                      </span>
                    )}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => openPinModalRef.current(entry)}
                  title="Agendar evento no calendário a partir desta cena"
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-slate-400 hover:bg-amber-500/20 hover:text-amber-200"
                >
                  <Pin className="h-3 w-3" /> Agendar
                </button>
              </div>
            </div>
            <div className="whitespace-pre-wrap leading-7">
              {renderSimpleMarkdown(entry.content)}
            </div>
          </div>
        </div>
      );
    });
  }, [transcript, resolveSpeakerCached, snapshot.player.name, snapshot.player.portraitUrl, snapshot.timeline.scheduledEvents]);

  async function handleSavePinnedEvent() {
    if (!pinModal || !pinModal.title.trim() || pinSaving) return;
    setPinSaving(true);
    try {
      await api.saveScheduledEvent(snapshot.meta.id, {
        title: pinModal.title.trim(),
        description: pinModal.description.trim(),
        targetDateISO: pinModal.targetDateISO.trim(),
        targetDay: pinModal.targetDay,
        targetTime: pinModal.targetTime.trim(),
        locationName: pinModal.locationName.trim(),
        priority: pinModal.priority,
        visibility: pinModal.visibility,
        source: 'chat_pin',
        sourceMessageId: pinModal.messageId,
        status: 'pending',
      });
      setStatusBanner(`📌 Evento agendado: "${pinModal.title.trim()}" (Dia ${pinModal.targetDay}).`);
      setPinModal(null);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao agendar evento.');
    } finally {
      setPinSaving(false);
    }
  }

  useEffect(() => {
    setLegacyEntry('');
    setStatusBanner(null);
    setError(null);
    setTranscript([]);
    if (!activeInfo) {
      setPendingRollRequest(null);
      return;
    }
    setPendingRollRequest(activeInfo.episode.pendingRollRequest);
    setOpeningTheme(activeInfo.episode.centralTheme || '');
    setOpeningDirective('');
    let current = true;
    api
      .getTranscript(
        snapshot.meta.id,
        activeInfo.season.id,
        activeInfo.arc.id,
        activeInfo.episode.id
      )
      .then(entries => { if (current) setTranscript(entries); })
      .catch(err => { if (current) setError(err instanceof Error ? err.message : 'Erro ao carregar o histórico'); });
    return () => { current = false; };
  }, [
    snapshot.meta.id,
    activeInfo?.season.id,
    activeInfo?.arc.id,
    activeInfo?.episode.id,
  ]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [transcript.length, streamingText]);

  if (!activeInfo) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-8 text-center">
        <div className="max-w-md space-y-4 rounded-2xl border border-slate-800 bg-[#111622] p-8">
          <Layers className="mx-auto h-10 w-10 text-amber-400" />
          <h2 className="text-lg font-bold text-slate-100">Nenhum Episódio Ativo</h2>
          <p className="text-sm text-slate-400">
            {snapshot.seasons.length
              ? 'Ative uma temporada planejada ou prepare a próxima com o GMD.'
              : 'Adicione suas ideias para que o GMD planeje a primeira temporada, os arcos e o episódio inicial.'}
          </p>
          <button
            type="button"
            onClick={onGoToSeasons}
            className="rounded-xl bg-amber-500 px-5 py-2.5 text-sm font-bold text-slate-950 hover:bg-amber-400"
          >
            {snapshot.seasons.length ? 'Ver temporadas e arcos' : 'Planejar a primeira temporada'}
          </button>
        </div>
      </div>
    );
  }

  function expected(): EpisodeVersion {
    if (!activeInfo) throw new Error('Episódio indisponível.');
    return {
      seasonId: activeInfo.season.id, arcId: activeInfo.arc.id, episodeId: activeInfo.episode.id,
      lastEntryId: transcript.at(-1)?.id ?? '',
    };
  }

  function applyTurn(update: TurnUpdate) {
    setPendingRollRequest(update.episode.pendingRollRequest);
    setTranscript(prev => {
      const log = prev.filter(e => !e.id.startsWith('tmp_'));
      const existing = new Set(log.map(e => e.id));
      return [...log, ...update.entries.filter(e => !existing.has(e.id))];
    });
    if (update.timeline.lastTimeReason.startsWith('Limite do episódio')) {
      setStatusBanner(update.timeline.lastTimeReason);
    }
    onTurn(update);
  }


  async function handleQuickAdvanceClock(deltaMinutes: number, reason: string) {
    setError(null);
    try {
      const clock = await api.advanceClock(snapshot.meta.id, {
        deltaMinutes, reason, locationName: clockLocInput.trim() || undefined,
      });
      if (deltaMinutes > 0 && clock.lastTimeDeltaMinutes < deltaMinutes) setStatusBanner(clock.lastTimeReason);
      else setStatusBanner(`Relógio ajustado para ${clock.currentInWorldDate}.`);
      setClockLocInput('');
      setClockMenuOpen(false);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao ajustar o relógio.');
    }
  }

  async function handleSetExactClock() {
    try {
      const timeMatch = clockTimeInput.match(/^(\d{1,2}):(\d{2})$/);
      if (!timeMatch) {
        setError('Informe um horário válido (HH:mm).');
        return;
      }
      const setHour = Math.min(23, Math.max(0, Number(timeMatch[1])));
      const setMinute = Math.min(59, Math.max(0, Number(timeMatch[2])));
      const clock = await api.advanceClock(snapshot.meta.id, {
        setDateISO: /^\d{4}-\d{2}-\d{2}$/.test(clockDateInput) ? clockDateInput : undefined,
        setHour,
        setMinute,
        reason: 'Ajuste manual do relógio',
        locationName: clockLocInput.trim() || undefined,
      });
      setStatusBanner(`Relógio definido manualmente para ${clock.currentInWorldDate}.`);
      setClockLocInput('');
      setClockMenuOpen(false);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao definir o relógio.');
    }
  }

  async function handleUploadSpeakerPortrait(file: File | null) {
    if (!file || !activeSpeaker.character) return;
    const reader = new FileReader();
    reader.onload = async () => {
      if (typeof reader.result !== 'string') return;
      await api.uploadPortrait(snapshot.meta.id, {
        targetType: 'character',
        targetId: activeSpeaker.character!.id,
        name: activeSpeaker.character!.name,
        dataUrl: reader.result,
      });
      await onRefresh();
    };
    reader.readAsDataURL(file);
  }

  async function handleGenerateMissingPortraits(mode: 'stylized_svg' | 'agy_cli') {
    setGeneratingPortrait(true);
    setError(null);
    try {
      const targets = snapshot.characters
        .filter((c) => !c.portraitUrl)
        .map((c) => ({
          id: c.id,
          targetType: 'character' as const,
          name: c.name,
          role: c.role,
          tier: c.tier,
          universe: snapshot.meta.universe,
          appearance: c.appearance,
          powersOrTraits: c.powersOrTraits || c.tags.join(', '),
        }));
      if (targets.length === 0 && activeSpeaker.character) {
        targets.push({
          id: activeSpeaker.character.id,
          targetType: 'character',
          name: activeSpeaker.character.name,
          role: activeSpeaker.character.role,
          tier: activeSpeaker.character.tier,
          universe: snapshot.meta.universe,
          appearance: activeSpeaker.character.appearance,
          powersOrTraits: activeSpeaker.character.powersOrTraits || activeSpeaker.character.tags.join(', '),
        });
      }
      if (targets.length > 0) {
        await api.generatePortraitsBatch({
          campaignId: snapshot.meta.id,
          mode,
          subjects: targets,
        });
        await onRefresh();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao gerar retrato');
    } finally {
      setGeneratingPortrait(false);
    }
  }

  async function handleStartEpisodeWithNarrator(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    setBusy(true);
    setStreamingText('');
    try {
      let acc = '';
      const result = await api.startEpisodeStream(
        snapshot.meta.id,
        {
          expected: expected(),
          centralThemeOverride: openingTheme.trim() || undefined,
          customDirective: openingDirective.trim() || undefined,
        },
        (tok) => {
          acc += tok;
          setStreamingText(stripControlTags(acc));
        }
      );
      setStreamingText('');
      setOpeningDirective('');
      applyTurn(result.update);
    } catch (err) {
      setStreamingText('');
      setError(err instanceof Error ? err.message : 'Erro ao iniciar episódio com o Narrator');
    } finally {
      setBusy(false);
    }
  }

  async function handleUndoLastTurn(mode: 'turn' | 'narrator_only' = 'turn') {
    if (busy || !activeInfo) return;
    if (activeInfo.episode.stagedRoll) {
      setError('Confirme ou descarte a rolagem pendente no Dice Roller antes de apagar o último turno.');
      return;
    }
    setError(null);
    setStatusBanner(null);
    setBusy(true);
    try {
      const res = await api.undoLastTurn(snapshot.meta.id, expected(), mode);
      setTranscript(res.transcript);
      setPendingRollRequest(res.episode.pendingRollRequest);
      if (res.removedPlayerMessage && !input.trim()) {
        setInput(res.removedPlayerMessage);
      }
      onTurn({ timeline: res.timeline, entries: [], episode: res.episode });
      await onRefresh();
      setStatusBanner(
        res.removedPlayerMessage
          ? 'Último turno apagado — seu texto foi devolvido à caixa de mensagem para editar.'
          : 'Última resposta removida do episódio.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao apagar último turno');
    } finally {
      setBusy(false);
    }
  }

  async function handleRegenerateLastReply(instruction?: string) {
    if (busy || !activeInfo) return;
    if (activeInfo.episode.stagedRoll) {
      setError('Confirme ou descarte a rolagem pendente no Dice Roller antes de refazer a resposta.');
      return;
    }
    const version = expected();
    const cleanInstruction = instruction?.trim() || undefined;
    setError(null);
    setStatusBanner(null);
    setRedoPromptOpen(false);
    setRedoInstruction('');
    setBusy(true);
    setStreamingText('');
    // Visually remove the last narrator reply (+ trailing roll_request) while regenerating
    setTranscript((prev) => {
      let cut = prev.length;
      if (cut > 0 && prev[cut - 1].role === 'roll_request') cut -= 1;
      if (cut > 0 && prev[cut - 1].role === 'narrator') cut -= 1;
      return prev.slice(0, cut);
    });
    try {
      let acc = '';
      const res = await api.regenerateLastReplyStream(
        snapshot.meta.id,
        version,
        (tok) => {
          acc += tok;
          setStreamingText(stripControlTags(acc));
        },
        cleanInstruction
      );
      setStreamingText('');
      setTranscript(res.transcript);
      setPendingRollRequest(res.episode.pendingRollRequest);
      onTurn({ timeline: res.timeline, entries: [], episode: res.episode });
      await onRefresh();
    } catch (err) {
      setStreamingText('');
      setError(err instanceof Error ? err.message : 'Erro ao refazer resposta do Narrator');
      // Reload true transcript from disk if regeneration failed
      if (activeInfo) {
        api
          .getTranscript(snapshot.meta.id, activeInfo.season.id, activeInfo.arc.id, activeInfo.episode.id)
          .then(setTranscript)
          .catch(() => {});
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleNoPullingPunches() {
    await api.updateCampaignMeta(snapshot.meta.id, {
      noPullingPunches: !snapshot.meta.noPullingPunches,
    });
    await onRefresh();
  }

  async function handleSendTurn(e: React.FormEvent) {
    e.preventDefault();
    const text = input.trim();
    if (!text || busy) return;
    setInput('');
    setError(null);
    setBusy(true);
    setStreamingText('');

    // Optimistic player message
    setTranscript((prev) => [
      ...prev,
      {
        id: `tmp_${Date.now()}`,
        role: 'player',
        content: text,
        timestamp: new Date().toISOString(),
      },
    ]);

    try {
      let acc = '';
      const result = await api.playTurnStream(snapshot.meta.id, text, expected(), (tok) => {
        acc += tok;
        setStreamingText(stripControlTags(acc));
      });
      setStreamingText('');
      applyTurn(result.update);
    } catch (err) {
      setStreamingText('');
      setTranscript(prev => prev.filter(entry => !entry.id.startsWith('tmp_')));
      setInput(text);
      setError(err instanceof Error ? err.message : 'Erro no turno do Narrator');
    } finally {
      setBusy(false);
    }
  }

  async function handleCommitRoll(rollResult: RollResult, resolveWithNarrator: boolean) {
    setError(null);
    setBusy(true);
    setStreamingText('');
    try {
      let acc = '';
      const res = await api.commitRollStream(
        snapshot.meta.id,
        rollResult,
        resolveWithNarrator,
        expected(),
        (tok) => {
          acc += tok;
          setStreamingText(stripControlTags(acc));
        }
      );
      setStreamingText('');
      applyTurn(res.update);
      if (res.rollEntry.rollResult?.combatResolution) {
        await onRefresh();
      }
    } catch (err) {
      setStreamingText('');
      setError(err instanceof Error ? err.message : 'Erro ao processar rolagem');
      throw err;
    } finally {
      setBusy(false);
    }
  }

  async function handleScmCheckpoint() {
    setBusy(true);
    setError(null);
    setStatusBanner('SCM resumindo episódio e atualizando fichas em disco...');
    try {
      const res = await api.runScmCheckpoint(snapshot.meta.id, expected(), snapshot.legacyCheckpoint ? legacyEntry : undefined);
      await onRefresh();
      setStatusBanner(snapshot.legacyCheckpoint
        ? 'Resumo vinculado. O próximo checkpoint considerará apenas as mensagens posteriores.'
        : `SCM Checkpoint salvo! Atualizados: ${res.stats.updatedCharacters} NPCs, ${res.stats.updatedLocations} locais, ${res.stats.updatedRelations} relações.`
      );
      setTimeout(() => setStatusBanner(null), 5000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro no checkpoint SCM');
      setStatusBanner(null);
    } finally {
      setBusy(false);
    }
  }

  async function handleRunEndEpisode() {
    setPipelineRunning(true);
    setError(null);
    try {
      const res = await api.endEpisode(snapshot.meta.id, expected(), directionNote);
      setPipelineReport(res.steps);
      setDirectionNote('');
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao encerrar episódio');
    } finally {
      setPipelineRunning(false);
    }
  }

  async function handleInspectContext() {
    try {
      const pack = await api.getContextPack(snapshot.meta.id);
      setContextPack(pack);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao inspecionar contexto');
    }
  }

  return (
    <div className="flex h-full flex-col lg:flex-row overflow-hidden">
      {/* Main Narrative Column */}
      <div className="flex flex-1 flex-col min-w-0 overflow-hidden">
        {/* Episode, Active Speaker Portrait & Live Date/Clock/Location Top Bar */}
        <header className="relative border-b border-slate-800/80 bg-[#0e121b] px-5 py-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* Active Speaker Portrait + Hierarchy */}
            <div className="flex items-center gap-3.5 min-w-0">
              {/* Speaking Character Headshot */}
              <div className="relative shrink-0 group">
                <div
                  className={`h-14 w-14 overflow-hidden rounded-2xl border-2 bg-[#141926] flex items-center justify-center shadow-lg ${
                    activeSpeaker.tier === 'villain'
                      ? 'border-rose-500/80 shadow-rose-950/50'
                      : activeSpeaker.tier === 'ally'
                        ? 'border-emerald-500/70'
                        : 'border-indigo-500/70'
                  }`}
                >
                  {activeSpeaker.portraitUrl ? (
                    <img
                      src={activeSpeaker.portraitUrl}
                      alt={activeSpeaker.name}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <span className="text-base font-black text-indigo-300">
                      {activeSpeaker.name.slice(0, 2).toUpperCase()}
                    </span>
                  )}
                </div>
                {activeSpeaker.character && (
                  <label
                    title="Subir imagem da cabeça deste personagem"
                    className="absolute -bottom-1 -right-1 flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border border-slate-700 bg-slate-900 text-slate-200 hover:bg-indigo-600"
                  >
                    <Camera className="h-3 w-3" />
                    <input
                      type="file"
                      accept="image/*"
                      onChange={(e) => void handleUploadSpeakerPortrait(e.target.files?.[0] ?? null)}
                      className="hidden"
                    />
                  </label>
                )}
              </div>

              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                  <span className="font-semibold text-amber-400">S{activeInfo.season.number}</span>
                  <span>/</span>
                  <span className="font-medium text-indigo-300 truncate max-w-[200px]">
                    Arco {activeInfo.arc.number}: {activeInfo.arc.title}
                  </span>
                  <span>/</span>
                  <span className="font-bold text-slate-100">
                    Ep {activeInfo.episode.number}: {activeInfo.episode.title}
                  </span>
                </div>

                {/* Speaking Character + Theme */}
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-bold text-white">{activeSpeaker.name}</span>
                  <span className="text-[11px] text-slate-400">({activeSpeaker.role})</span>
                  {snapshot.characters.length > 0 && (() => {
                    const featuredCast = (activeInfo.episode.featuredCharacterIds ?? [])
                      .map((fid) => snapshot.characters.find((c) => c.id === fid))
                      .filter((c): c is NonNullable<typeof c> => Boolean(c));
                    const shownCast = (featuredCast.length > 0 ? featuredCast : snapshot.characters).slice(0, 6);
                    return (
                      <div className="flex items-center -space-x-1.5 pl-1">
                        {shownCast.map((ch) => (
                          <div
                            key={ch.id}
                            title={`${ch.name} (${ch.role})`}
                            className={`h-6 w-6 overflow-hidden rounded-full border bg-[#141926] flex items-center justify-center text-[9px] font-bold text-slate-300 ${
                              ch.id === activeSpeaker.id
                                ? 'border-indigo-400 ring-2 ring-indigo-500/50 z-10'
                                : 'border-slate-700'
                            }`}
                          >
                            {ch.portraitUrl ? (
                              <img src={ch.portraitUrl} alt={ch.name} className="h-full w-full object-cover" />
                            ) : (
                              ch.name.slice(0, 2).toUpperCase()
                            )}
                          </div>
                        ))}
                      </div>
                    );
                  })()}
                  <span className="rounded-md bg-violet-500/15 px-2 py-0.5 text-[11px] text-violet-200 border border-violet-500/30">
                    Tema: {activeInfo.episode.centralTheme}
                  </span>
                  {activeSpeakerRelations.slice(0, 2).map(({ rel, otherName, profile }) => {
                    const toneCls =
                      profile.tone === 'pink'
                        ? 'border-pink-500/40 bg-pink-500/15 text-pink-200'
                        : profile.tone === 'emerald'
                          ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                          : profile.tone === 'cyan'
                            ? 'border-cyan-500/40 bg-cyan-500/15 text-cyan-200'
                            : profile.tone === 'rose'
                              ? 'border-rose-500/40 bg-rose-500/15 text-rose-200'
                              : profile.tone === 'orange'
                                ? 'border-orange-500/40 bg-orange-500/15 text-orange-200'
                                : 'border-amber-500/40 bg-amber-500/15 text-amber-200';
                    return (
                      <button
                        key={rel.id}
                        type="button"
                        onClick={() => setSpeakerRelationsOpen((v) => !v)}
                        className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold transition hover:brightness-110 ${toneCls}`}
                        title="Clique para ver os 6 eixos desta relação"
                      >
                        {profile.archetype} ↔ {otherName} (Apego {rel.attachment ?? 0}/{profile.attachmentCap})
                      </button>
                    );
                  })}
                  {activeSpeakerRelations.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSpeakerRelationsOpen((v) => !v)}
                      className="rounded-md bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300 hover:bg-slate-700"
                    >
                      {speakerRelationsOpen ? 'Ocultar 6 Eixos' : `Ver Relações (${activeSpeakerRelations.length})`}
                    </button>
                  )}
                  {snapshot.characters.some((c) => !c.portraitUrl) && (
                    <button
                      type="button"
                      disabled={generatingPortrait}
                      onClick={() => void handleGenerateMissingPortraits('stylized_svg')}
                      className="rounded-md bg-indigo-500/20 px-2 py-0.5 text-[10px] font-semibold text-indigo-200 hover:bg-indigo-500/30 disabled:opacity-50"
                      title="Gerar cabeças automaticamente para personagens sem retrato"
                    >
                      {generatingPortrait ? 'Gerando...' : '✨ Gerar Cabeças'}
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Action Buttons */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleToggleNoPullingPunches}
                className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                  snapshot.meta.noPullingPunches
                    ? 'border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
                    : 'border-slate-700 bg-slate-800/80 text-slate-400 hover:bg-slate-700'
                }`}
                title="Quando ativo, o Narrator não suaviza riscos/combates e nenhum Boss/NPC tem plot armor"
              >
                <Flame className="h-3.5 w-3.5 text-rose-400" />
                {snapshot.meta.noPullingPunches ? 'Sem Puxar Socos: ON' : 'Sem Puxar Socos: OFF'}
              </button>
              <button
                type="button"
                onClick={handleInspectContext}
                className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
                title="Ver pacote cirúrgico de contexto enviado ao Narrator"
              >
                <Eye className="h-3.5 w-3.5 text-indigo-400" /> Contexto
              </button>
              <button
                type="button"
                disabled={busy || !!snapshot.legacyCheckpoint}
                onClick={handleScmCheckpoint}
                className="flex items-center gap-1.5 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-50"
                title="Salvar resumo parcial e atualizar NPCs/Locais/Relações em disco"
              >
                <Save className="h-3.5 w-3.5" /> Checkpoint SCM
              </button>
              <button
                type="button"
                disabled={busy || !!snapshot.legacyCheckpoint}
                onClick={() => {
                  setPipelineReport(null);
                  setEndModalOpen(true);
                }}
                className="flex items-center gap-1.5 rounded-lg bg-amber-500/90 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
              >
                <Flag className="h-3.5 w-3.5" /> Encerrar Episódio
              </button>
            </div>
          </div>

          {/* Live Date, Realistic Advancing Clock & Current Location Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800/90 bg-[#0a0e16] px-3 py-1.5 text-[11px]">
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  setClockDateInput(snapshot.timeline.currentDateISO || '');
                  setClockTimeInput(snapshot.timeline.currentTimeOfDay || '09:00');
                  setClockMenuOpen((v) => !v);
                }}
                className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 font-mono font-bold border ${
                  hasProvisionalClock
                    ? 'bg-amber-500/15 text-amber-200 border-amber-500/40 hover:bg-amber-500/25'
                    : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/25'
                }`}
                title={
                  awaitingKeeperBatch
                    ? 'Keeper (agy_cli) calibrando o relógio real dos últimos 5 turnos...'
                    : hasProvisionalClock
                      ? `Relógio provisório (${provisionalTurnCount}/5 turnos) — o Keeper calibra automaticamente ao completar 5 turnos`
                      : 'Relógio Físico confirmado — clique para avançar tempo manualmente ou ajustar local'
                }
              >
                {awaitingKeeperBatch ? (
                  <Loader2 className="h-3 w-3 animate-spin text-amber-300" />
                ) : (
                  <Calendar className="h-3 w-3" />
                )}
                {snapshot.timeline.currentInWorldDate}
                {hasProvisionalClock && (
                  <span className="rounded bg-amber-500/25 px-1 text-[9px] font-sans uppercase tracking-wide text-amber-200">
                    {awaitingKeeperBatch ? 'Calibrando' : `Provisório ${provisionalTurnCount}/5`}
                  </span>
                )}
              </button>

              {snapshot.timeline.lastTimeDeltaMinutes > 0 && (
                <span className="inline-flex items-center gap-1 rounded-md bg-cyan-500/15 px-2 py-0.5 font-mono text-cyan-200">
                  {formatShortDelta(snapshot.timeline.lastTimeDeltaMinutes)}
                  {snapshot.timeline.lastTimeReason ? ` (${snapshot.timeline.lastTimeReason})` : ''}
                </span>
              )}

              {dueTodayScheduledEvents.length > 0 && (
                <div className="inline-flex flex-wrap items-center gap-1.5">
                  {dueTodayScheduledEvents.map((ev) => (
                    <span
                      key={ev.id}
                      className="inline-flex items-center gap-1.5 rounded-md border border-rose-500/40 bg-rose-500/20 px-2 py-0.5 font-semibold text-rose-200"
                      title={`${ev.title}${ev.targetTime ? ` (${ev.targetTime})` : ''}${ev.locationName ? ` · ${ev.locationName}` : ''}`}
                    >
                      <Pin className="h-3 w-3 shrink-0 text-rose-300" />
                      <span className="max-w-[220px] truncate">
                        {ev.targetDay && ev.targetDay < snapshot.timeline.currentDay ? `Atrasado (Dia ${ev.targetDay}): ` : 'Hoje: '}
                        {ev.title}
                      </span>
                      <button
                        type="button"
                        disabled={busy}
                        title="Marcar evento como concluído"
                        onClick={() => {
                          void api
                            .updateScheduledEvent(snapshot.meta.id, ev.id, { status: 'completed' })
                            .then(() => {
                              setStatusBanner(`Evento marcado como concluído: ${ev.title}`);
                              return onRefresh();
                            })
                            .catch((err) => setError(err instanceof Error ? err.message : 'Erro ao concluir evento'));
                        }}
                        className="rounded px-1 text-[10px] text-emerald-300 hover:bg-emerald-500/25"
                      >
                        ✓
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        title="Dispensar / cancelar este evento agendado"
                        onClick={() => {
                          void api
                            .updateScheduledEvent(snapshot.meta.id, ev.id, { status: 'cancelled' })
                            .then(() => {
                              setStatusBanner(`Evento dispensado: ${ev.title}`);
                              return onRefresh();
                            })
                            .catch((err) => setError(err instanceof Error ? err.message : 'Erro ao dispensar evento'));
                        }}
                        className="rounded px-1 text-[10px] text-rose-200/80 hover:bg-rose-500/35 hover:text-white"
                      >
                        ✕
                      </button>
                    </span>
                  ))}
                </div>
              )}

              {(() => {
                const activeLocId = activeInfo.episode.featuredLocationId || snapshot.worldState.activeLocationId;
                const activeLoc =
                  snapshot.locations.find((l) => l.id === activeLocId) ??
                  snapshot.locations.find((l) => l.name === snapshot.timeline.currentLocationName) ??
                  null;
                const statusColor =
                  activeLoc?.status === 'destroyed' || activeLoc?.status === 'compromised'
                    ? 'bg-rose-500/20 text-rose-200 border-rose-500/30'
                    : activeLoc?.status === 'damaged' || activeLoc?.status === 'under_lockdown'
                      ? 'bg-amber-500/20 text-amber-200 border-amber-500/30'
                      : 'bg-slate-800 text-slate-300 border-slate-700';
                return (
                  <div className="inline-flex flex-wrap items-center gap-1.5">
                    <MapPin className="h-3 w-3 text-amber-400 shrink-0" />
                    {snapshot.locations.length > 0 ? (
                      <select
                        value={activeLoc?.id ?? ''}
                        disabled={busy}
                        onChange={(e) => {
                          const nextId = e.target.value;
                          if (!nextId) return;
                          void api
                            .setActiveLocation(snapshot.meta.id, nextId)
                            .then(() => onRefresh())
                            .catch((err) => setError(err instanceof Error ? err.message : 'Erro ao trocar local'));
                        }}
                        title="Local atual (clique para mudar de local cadastrado na campanha)"
                        className="rounded-md border border-slate-700 bg-[#111622] px-2 py-0.5 text-[11px] font-medium text-slate-200 hover:border-amber-500/50"
                      >
                        {!activeLoc && (
                          <option value="">{snapshot.timeline.currentLocationName || 'Local Inicial'}</option>
                        )}
                        {snapshot.locations.map((loc) => (
                          <option key={loc.id} value={loc.id}>
                            {loc.name} ({loc.scope === 'agnostic' ? 'Agnóstico' : 'Canônico'})
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className="text-slate-300 font-medium">
                        {snapshot.timeline.currentLocationName || 'Local Inicial'}
                      </span>
                    )}
                    {activeLoc && (activeLoc.subLocations?.length ?? 0) > 0 && (
                      <select
                        value={snapshot.worldState.activeSubLocationId ?? ''}
                        disabled={busy}
                        onChange={(e) => {
                          const nextSubId = e.target.value;
                          void api
                            .setActiveLocation(snapshot.meta.id, activeLoc.id, nextSubId)
                            .then(() => onRefresh())
                            .catch((err) => setError(err instanceof Error ? err.message : 'Erro ao trocar sala'));
                        }}
                        title="Sub-local / sala atual dentro deste local"
                        className="rounded-md border border-indigo-500/40 bg-[#111622] px-2 py-0.5 text-[11px] font-medium text-indigo-200 hover:border-indigo-400"
                      >
                        <option value="">↳ Geral ({activeLoc.subLocations.length} salas)</option>
                        {activeLoc.subLocations.map((sub) => (
                          <option key={sub.id} value={sub.id}>
                            ↳ {sub.name}{sub.floorOrWing ? ` (${sub.floorOrWing})` : ''}
                          </option>
                        ))}
                      </select>
                    )}
                    {activeLoc && (
                      <>
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                            activeLoc.scope === 'agnostic'
                              ? 'border-cyan-500/30 bg-cyan-500/15 text-cyan-200'
                              : 'border-indigo-500/30 bg-indigo-500/15 text-indigo-200'
                          }`}
                        >
                          {LOCATION_SCOPE_LABELS[activeLoc.scope ?? 'canonical']}
                        </span>
                        <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${statusColor}`}>
                          {LOCATION_STATUS_LABELS[activeLoc.status ?? 'intact']}
                        </span>
                        {activeLoc.accessLevel && activeLoc.accessLevel !== 'public' && (
                          <span className="rounded border border-amber-500/30 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-200">
                            {LOCATION_ACCESS_LABELS[activeLoc.accessLevel]}
                          </span>
                        )}
                      </>
                    )}
                  </div>
                );
              })()}
            </div>

            <span className="inline-flex items-center gap-1 text-amber-200/80">
              <Clock className="h-3 w-3 text-amber-400" />
              Limite do Ep: {activeInfo.episode.timeframe.startTime} → {activeInfo.episode.timeframe.endLimit}
            </span>
          </div>

          {/* Scene Mode Status Selector (Normal / Treino / Combate / Simulação) */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800/80 bg-[#0b101a] px-3 py-1.5 text-[11px]">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 mr-1">
                Status da Cena:
              </span>
              {(['normal', 'training', 'combat', 'simulation'] as SceneMode[]).map((mode) => {
                const currentMode: SceneMode = activeInfo.episode.sceneMode ?? 'normal';
                const active = currentMode === mode;
                const meta = SCENE_MODE_META[mode];
                const activeStyle =
                  mode === 'simulation'
                    ? 'border-cyan-400/70 bg-cyan-500/20 text-cyan-100 shadow-sm shadow-cyan-950/50'
                    : mode === 'combat'
                      ? 'border-rose-500/70 bg-rose-500/20 text-rose-100 shadow-sm shadow-rose-950/50'
                      : mode === 'training'
                        ? 'border-amber-400/70 bg-amber-500/20 text-amber-100 shadow-sm shadow-amber-950/50'
                        : 'border-indigo-400/60 bg-indigo-500/20 text-indigo-100';
                return (
                  <button
                    key={mode}
                    type="button"
                    disabled={busy}
                    title={meta.description}
                    onClick={() => {
                      if (active) return;
                      void api
                        .setSceneMode(snapshot.meta.id, mode)
                        .then(() => {
                          setStatusBanner(`Status da cena alterado para: ${meta.label}`);
                          return onRefresh();
                        })
                        .catch((err) => setError(err instanceof Error ? err.message : 'Erro ao alterar status da cena'));
                    }}
                    className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold transition disabled:opacity-50 ${
                      active
                        ? activeStyle
                        : 'border-slate-800 bg-slate-900/80 text-slate-400 hover:border-slate-600 hover:text-slate-200'
                    }`}
                  >
                    {meta.shortLabel}
                  </button>
                );
              })}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setEmergencyDrawerOpen((v) => !v)}
                title="3º nível de memória (temporário deste episódio) — lido em todo turno e apagado ao encerrar o episódio"
                className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-semibold transition ${
                  emergencyDrawerOpen || Boolean(activeInfo.episode.emergencyNotes?.trim())
                    ? 'border-amber-400/70 bg-amber-500/20 text-amber-100 shadow-sm shadow-amber-950/40'
                    : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-amber-500/40 hover:text-amber-200'
                }`}
              >
                <Zap className="h-3 w-3 text-amber-400" />
                Emergência
                {activeInfo.episode.emergencyNotes?.trim() ? (
                  <span className="rounded bg-amber-400/25 px-1 text-[9px] uppercase text-amber-200">
                    Ativa
                  </span>
                ) : null}
              </button>
              <button
                type="button"
                onClick={() => setCombatDrawerOpen((v) => !v)}
                className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold transition ${
                  combatDrawerOpen || (activeInfo.episode.combatTrackers?.length ?? 0) > 0
                    ? 'border-rose-500/60 bg-rose-500/20 text-rose-100'
                    : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-rose-500/40'
                }`}
              >
                ⚔ Contador ({activeInfo.episode.combatTrackers?.length ?? 0})
              </button>
              <span className="text-[10px] text-slate-400 truncate max-w-md hidden xl:inline">
                {SCENE_MODE_META[activeInfo.episode.sceneMode ?? 'normal'].description}
              </span>
            </div>
          </div>

          {/* 3rd-Level Emergency Notes Drawer (Episode-scoped temporary cache, auto-cleared on episode end) */}
          {emergencyDrawerOpen && (() => {
            const savedText = (activeInfo.episode.emergencyNotes ?? '').trim();
            const isDirty = emergencyDraft.trim() !== savedText;
            return (
              <div className="rounded-xl border border-amber-500/40 bg-[#15120c] p-3 space-y-2 shadow-lg">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <Zap className="h-3.5 w-3.5 text-amber-400" />
                    <span className="font-bold text-amber-200">
                      Notas de Emergência do Episódio (3º Nível · Temporário)
                    </span>
                    {savedText && !isDirty && (
                      <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                        Ativo no Narrator
                      </span>
                    )}
                    {isDirty && (
                      <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                        Alterações não salvas
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setEmergencyDrawerOpen(false)}
                    className="text-[10px] text-slate-400 hover:text-slate-200"
                  >
                    Ocultar
                  </button>
                </div>
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  Fatos críticos, segredos de cena ou limites de quem sabe o quê. O Narrator lê isso em{' '}
                  <strong className="text-amber-200">todo turno com prioridade máxima</strong> (sem invalidar o cache base) e tudo é{' '}
                  <strong className="text-slate-200">apagado automaticamente</strong> ao encerrar este episódio.
                </p>
                <textarea
                  rows={3}
                  maxLength={6000}
                  value={emergencyDraft}
                  disabled={emergencySaving}
                  onChange={(e) => setEmergencyDraft(e.target.value)}
                  placeholder="Ex: Treinei de manhã e atingi 550 BPM; ninguém sabe disso a não ser o Bobby e o Xavier (que espionou). Nenhum outro NPC pode mencionar ou saber disso."
                  className="w-full min-h-[72px] max-h-[35vh] resize-y overflow-y-auto rounded-lg border border-amber-500/30 bg-[#0b0f18] px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-amber-400 focus:outline-none disabled:opacity-50"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[10px] text-slate-500">
                    {emergencyDraft.length}/6000 caracteres · Apagado automaticamente no próximo episódio
                  </span>
                  <div className="flex items-center gap-2">
                    {(savedText || emergencyDraft.trim()) && (
                      <button
                        type="button"
                        disabled={emergencySaving}
                        onClick={() => void handleSaveEmergencyNotes('')}
                        className="rounded-lg border border-slate-700 px-2.5 py-1 text-[11px] text-slate-300 hover:border-rose-500/50 hover:text-rose-200 disabled:opacity-40"
                      >
                        Limpar
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={emergencySaving || !isDirty}
                      onClick={() => void handleSaveEmergencyNotes(emergencyDraft)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1 text-[11px] font-bold text-slate-950 hover:bg-amber-400 disabled:opacity-40"
                    >
                      {emergencySaving ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Save className="h-3 w-3" />
                      )}
                      Salvar no 3º Nível
                    </button>
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Combat Panel moved to right sidebar directly above the Dice Roller */}

          {/* Speaker 6-Axis Relations Drawer inside Header */}
          {speakerRelationsOpen && activeSpeakerRelations.length > 0 && (
            <div className="rounded-xl border border-indigo-500/30 bg-[#101524] p-3 space-y-2 shadow-xl">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-bold text-indigo-300">
                  Relações de {activeSpeaker.name === 'Narrator' ? snapshot.player.name : activeSpeaker.name} (6 Eixos)
                </span>
                <button
                  type="button"
                  onClick={() => setSpeakerRelationsOpen(false)}
                  className="text-slate-400 hover:text-slate-200"
                >
                  Fechar
                </button>
              </div>
              <div className="grid gap-2 md:grid-cols-2">
                {activeSpeakerRelations.map(({ rel, otherName, profile }) => {
                  const fmt = (n: number) => (n >= 0 ? `+${n}` : `${n}`);
                  return (
                    <div
                      key={rel.id}
                      className="rounded-lg border border-slate-800 bg-[#0a0e17] p-2.5 text-[11px] space-y-1.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <span className="font-bold text-white">↔ {otherName}</span>
                        <span className="rounded bg-indigo-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-200">
                          {profile.archetype}
                        </span>
                      </div>
                      {profile.uniqueTags.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {profile.uniqueTags.map((tag) => (
                            <span key={tag} className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] text-amber-200">
                              {tag}
                            </span>
                          ))}
                        </div>
                      )}
                      <div className="grid grid-cols-3 gap-x-2 gap-y-0.5 font-mono text-[10px]">
                        <span className="text-pink-300">Afin: {fmt(rel.affinity ?? 0)}</span>
                        <span className="text-emerald-300">Conf: {fmt(rel.trust)}</span>
                        <span className="text-rose-300">Tens: {rel.tension}/10</span>
                        <span className="text-orange-300">Temor: {rel.fear ?? 0}/10</span>
                        <span className="text-cyan-300">Resp: {fmt(rel.respect ?? 0)}</span>
                        <span className="text-violet-300">
                          Apego: {rel.attachment ?? 0}/{profile.attachmentCap}
                          {rel.isRomantic ? ' ♥' : ''}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Quick Manual Time Jump & Rewind Popover */}
          {clockMenuOpen && (
            <div className="space-y-2.5 rounded-xl border border-emerald-500/30 bg-[#111725] p-3 text-xs shadow-xl">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-semibold text-amber-300">Voltar:</span>
                {[
                  { m: -180, label: '-3h' },
                  { m: -60, label: '-1h' },
                  { m: -30, label: '-30 min' },
                  { m: -15, label: '-15 min' },
                ].map((opt) => (
                  <button
                    key={opt.m}
                    type="button"
                    onClick={() => void handleQuickAdvanceClock(opt.m, `Ajuste manual (${opt.label})`)}
                    className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-200 hover:bg-amber-500 hover:text-slate-950"
                  >
                    {opt.label}
                  </button>
                ))}
                <span className="ml-2 font-semibold text-emerald-300">Avançar:</span>
                {[
                  { m: 5, label: '+5 min' },
                  { m: 30, label: '+30 min' },
                  { m: 60, label: '+1h' },
                  { m: 180, label: '+3h' },
                  { m: 480, label: '+8h' },
                ].map((opt) => (
                  <button
                    key={opt.m}
                    type="button"
                    onClick={() => void handleQuickAdvanceClock(opt.m, opt.label)}
                    className="rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-200 hover:bg-emerald-600 hover:text-white"
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2 border-t border-slate-800 pt-2">
                <span className="font-semibold text-cyan-300">Definir exato:</span>
                <input
                  type="date"
                  value={clockDateInput}
                  onChange={(e) => setClockDateInput(e.target.value)}
                  className="rounded-lg border border-slate-700 bg-[#0a0e16] px-2 py-1 text-[11px] text-slate-100"
                />
                <input
                  type="time"
                  value={clockTimeInput}
                  onChange={(e) => setClockTimeInput(e.target.value)}
                  className="rounded-lg border border-slate-700 bg-[#0a0e16] px-2 py-1 text-[11px] text-slate-100"
                />
                <input
                  value={clockLocInput}
                  onChange={(e) => setClockLocInput(e.target.value)}
                  placeholder="Mudar local (opcional)..."
                  className="min-w-[160px] flex-1 rounded-lg border border-slate-700 bg-[#0a0e16] px-2.5 py-1 text-[11px] text-slate-100"
                />
                <button
                  type="button"
                  onClick={() => void handleSetExactClock()}
                  className="rounded-lg bg-cyan-600 px-3 py-1 text-[11px] font-bold text-white hover:bg-cyan-500"
                >
                  Aplicar Horário
                </button>
              </div>
            </div>
          )}
        </header>

        {statusBanner && (
          <div className="border-b border-cyan-500/30 bg-cyan-500/10 px-5 py-2 text-xs text-cyan-200">
            {statusBanner}
          </div>
        )}

        {error && (
          <div className="border-b border-rose-500/30 bg-rose-500/10 px-5 py-2 text-xs text-rose-300">
            {error}
          </div>
        )}

        {snapshot.legacyCheckpoint && (
          <section className="space-y-2 border-b border-amber-500/30 bg-amber-500/10 px-5 py-3 text-xs text-amber-100">
            <p>Este resumo antigo já pode ter alterado as fichas. Para evitar repetir efeitos, indique a última mensagem que ele abrange.</p>
            <details>
              <summary className="cursor-pointer">Ler resumo anterior</summary>
              <p className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap">{snapshot.legacyCheckpoint}</p>
            </details>
            <div className="flex flex-wrap gap-2">
              <select aria-label="Última mensagem incluída no resumo" value={legacyEntry}
                onChange={e => setLegacyEntry(e.target.value)} className="min-w-0 flex-1 rounded bg-slate-900 p-2">
                <option value="">Selecione a última mensagem incluída</option>
                {transcript.filter(t => !t.id.startsWith('tmp_')).map((t, i) => (
                  <option key={t.id} value={t.id}>{i + 1} · {t.content.slice(0, 100)}</option>
                ))}
              </select>
              <button type="button" disabled={busy || !legacyEntry} onClick={handleScmCheckpoint}
                className="rounded bg-amber-400 px-3 py-2 font-semibold text-slate-950 disabled:opacity-50">Vincular resumo</button>
            </div>
          </section>
        )}

        {/* Narrative Transcript Stream */}
        <div className="flex-1 overflow-y-auto px-5 py-5 space-y-4">
          {renderedTranscript}

          {/* Quick Turn Controls (Regenerate last AI reply / Delete last turn + restore player input) */}
          {!busy &&
            !streamingText &&
            activeInfo.episode.status === 'active' &&
            transcript.some((t) => t.role !== 'system' && !t.id.startsWith('tmp_')) && (() => {
              const lastNonRollReq =
                transcript.at(-1)?.role === 'roll_request' ? transcript.at(-2) : transcript.at(-1);
              const canRegenerate = lastNonRollReq?.role === 'narrator';
              const hasStagedRoll = Boolean(activeInfo.episode.stagedRoll);
              const stagedLockTitle =
                'Confirme ou descarte a rolagem pendente no Dice Roller antes de desfazer ou refazer o turno';
              return (
                <div className="space-y-2 pt-1">
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    {hasStagedRoll && (
                      <span className="text-[11px] text-amber-300/90">
                        Confirme ou descarte a rolagem pendente no Dice Roller antes de refazer ou apagar.
                      </span>
                    )}
                    {canRegenerate && (
                      <>
                        <button
                          type="button"
                          disabled={hasStagedRoll}
                          onClick={() => void handleRegenerateLastReply()}
                          title={
                            hasStagedRoll
                              ? stagedLockTitle
                              : 'Apaga a última resposta do Narrator e gera uma nova para a mesma ação'
                          }
                          className="inline-flex items-center gap-1.5 rounded-lg border border-violet-500/40 bg-violet-500/10 px-3 py-1.5 text-xs font-medium text-violet-200 transition hover:bg-violet-500/20 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          Refazer Resposta
                        </button>
                        <button
                          type="button"
                          disabled={hasStagedRoll}
                          onClick={() => setRedoPromptOpen((v) => !v)}
                          title={
                            hasStagedRoll
                              ? stagedLockTitle
                              : 'Refaz a última resposta explicando ao Narrator o que corrigir (sem salvar no histórico)'
                          }
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
                            redoPromptOpen
                              ? 'border-amber-400/60 bg-amber-500/20 text-amber-100'
                              : 'border-amber-500/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20'
                          }`}
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          Refazer com Instrução
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      disabled={hasStagedRoll}
                      onClick={() => void handleUndoLastTurn('turn')}
                      title={
                        hasStagedRoll
                          ? stagedLockTitle
                          : 'Apaga sua última mensagem e a resposta da IA (devolvendo seu texto para a caixa de digitação)'
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-200 transition hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Apagar Último Turno
                    </button>
                  </div>

                  {canRegenerate && redoPromptOpen && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!redoInstruction.trim()) return;
                        void handleRegenerateLastReply(redoInstruction);
                      }}
                      className="ml-auto max-w-2xl rounded-xl border border-amber-500/40 bg-[#141827] p-3 space-y-2.5 shadow-lg"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-amber-200">
                          O que o Narrator errou ou deve mudar ao refazer?
                        </span>
                        <span className="text-[10px] text-slate-400">
                          Instrução temporária (não polui o chat nem o SCM)
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {[
                          'Esse evento já aconteceu antes — não repita, siga a cena atual.',
                          'Corrija quem está fisicamente presente na sala.',
                          'Respeite o horário e a luz natural exatos do relógio oficial.',
                          'Deixe a resposta mais curta, direta e natural.',
                          'Menos drama/metáfora — diálogo mais realista.',
                        ].map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() =>
                              setRedoInstruction((prev) =>
                                prev.trim() ? `${prev.trim()} ${preset}` : preset
                              )
                            }
                            className="rounded-md border border-slate-700 bg-slate-800/80 px-2 py-0.5 text-[10px] text-slate-300 hover:border-amber-500/40 hover:text-amber-200"
                          >
                            + {preset.split('—')[0].replace(/\.$/, '')}
                          </button>
                        ))}
                      </div>
                      <textarea
                        rows={4}
                        maxLength={8000}
                        value={redoInstruction}
                        onChange={(e) => setRedoInstruction(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            if (redoInstruction.trim()) void handleRegenerateLastReply(redoInstruction);
                          }
                        }}
                        placeholder="Ex: Esse negócio azul no corredor já foi resolvido antes, não repita isso; continue a conversa normalmente..."
                        className="w-full resize-y rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
                      />
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] text-slate-500">
                          {redoInstruction.length}/8000 caracteres
                        </span>
                        <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setRedoPromptOpen(false);
                            setRedoInstruction('');
                          }}
                          className="rounded-lg border border-slate-700 px-3 py-1 text-xs text-slate-300 hover:bg-slate-800"
                        >
                          Cancelar
                        </button>
                        <button
                          type="submit"
                          disabled={!redoInstruction.trim()}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-40"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          Refazer com Instrução
                        </button>
                        </div>
                      </div>
                    </form>
                  )}
                </div>
              );
            })()}

          {/* Dedicated Episode Opening Command Card (Prevents GMD Spoilers & Plot Armor) */}
          {!activeInfo.episode.openingGenerated &&
            !transcript.some((t) => t.role === 'narrator') &&
            !streamingText && (
              <form
                onSubmit={handleStartEpisodeWithNarrator}
                className="mx-auto max-w-2xl rounded-2xl border border-violet-500/40 bg-[#121728] p-5 space-y-4 shadow-xl"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-violet-300">
                      <EyeOff className="h-4 w-4" /> Comando Inicial do Episódio (Fog-of-War Ativo)
                    </div>
                    <p className="mt-1 text-xs text-slate-300 leading-relaxed">
                      O <strong>Narrator</strong> vai abrir este episódio enxergando apenas o presente — sem spoilers do End Goal, sem planos futuros do GMD e sem <em>plot armor</em> para chefes/NPCs.
                    </p>
                  </div>
                </div>

                <div className="space-y-3">
                  <div>
                    <label className="text-xs font-medium text-slate-300">
                      Tema Central do Episódio (pode editar antes de começar)
                    </label>
                    <input
                      value={openingTheme}
                      onChange={(e) => setOpeningTheme(e.target.value)}
                      placeholder="Ex: Luta brutal sem piedade na Plataforma 4"
                      className="mt-1 w-full rounded-xl border border-slate-700 bg-[#0b0f18] px-3 py-2 text-sm text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-medium text-slate-400">
                      Diretiva extra para o Narrator na abertura (opcional)
                    </label>
                    <input
                      value={openingDirective}
                      onChange={(e) => setOpeningDirective(e.target.value)}
                      placeholder="Ex: Comece já no meio da emboscada sob chuva forte..."
                      className="mt-1 w-full rounded-xl border border-slate-700 bg-[#0b0f18] px-3 py-2 text-xs text-slate-100"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={busy}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 px-4 py-2.5 text-sm font-bold text-white shadow-lg transition hover:from-violet-500 hover:to-indigo-500 disabled:opacity-50"
                >
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
                  Iniciar Episódio com o Narrator
                </button>
              </form>
            )}

          {streamingText && (
            <div className="flex justify-start">
              <div className="max-w-3xl rounded-2xl rounded-bl-sm border border-violet-500/40 bg-[#121724] px-5 py-4 text-sm text-slate-200 space-y-2">
                <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-violet-300">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Narrator escrevendo...
                </div>
                <div className="whitespace-pre-wrap leading-7">
                  {renderSimpleMarkdown(streamingText)}
                </div>
              </div>
            </div>
          )}

          <div ref={chatEndRef} />
        </div>

        {/* Player Action Bar */}
        <form
          onSubmit={handleSendTurn}
          className="border-t border-slate-800/80 bg-[#0d111a] p-4"
        >
          <div className="flex items-end gap-3">
            <textarea
              rows={2}
              value={input}
              disabled={busy}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSendTurn(e);
                }
              }}
              placeholder={`O que ${snapshot.player.name} faz agora? (Enter para enviar, Shift+Enter para quebrar linha · arraste o canto para redimensionar)`}
              className="flex-1 min-h-[62px] max-h-[45vh] resize-y overflow-y-auto rounded-xl border border-slate-700/80 bg-[#141926] px-4 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none disabled:opacity-50"
            />
            <button
              type="submit"
              disabled={busy || !input.trim()}
              className="flex h-[62px] items-center gap-2 rounded-xl bg-indigo-600 px-5 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-40"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              Agir
            </button>
          </div>
        </form>
      </div>

      {/* Integrated Right Dock: Combat & Target Highlight ABOVE Dice Roller */}
      {(() => {
        const trackers = activeInfo.episode.combatTrackers ?? [];
        const aliveTrackers = trackers.filter((t) => t.status !== 'defeated' && t.status !== 'retreated');
        const effectiveTargetId =
          selectedCombatTargetId && aliveTrackers.some((t) => t.id === selectedCombatTargetId)
            ? selectedCombatTargetId
            : (aliveTrackers[0]?.id ?? null);
        const yzeHpSpec =
          snapshot.player.system === 'hero_world_yze' ? computeYzeCombatMaxHp(snapshot.player) : null;
        const sheetHp = snapshot.player.system === 'lite_dnd' ? snapshot.player.hp : null;
        const maxCombatHp = yzeHpSpec?.maxHp ?? sheetHp?.max ?? 12;
        const curCombatHp = sheetHp
          ? Math.max(0, sheetHp.current)
          : activeInfo.episode.playerCombatHp !== undefined
              ? Math.min(maxCombatHp, Math.max(0, activeInfo.episode.playerCombatHp))
              : maxCombatHp;

        return (
          <aside className="flex h-full flex-col border-l border-slate-800/80 bg-[#0f131d] w-full lg:w-[390px] shrink-0 overflow-hidden">
            <CombatSidebarPanel
              campaignId={snapshot.meta.id}
              player={snapshot.player}
              sceneMode={activeInfo.episode.sceneMode ?? 'normal'}
              trackers={trackers}
              playerCombatHp={activeInfo.episode.playerCombatHp}
              combatAdvantageDice={activeInfo.episode.combatAdvantageDice ?? 0}
              characters={snapshot.characters}
              bestiary={snapshot.worldState.bestiary ?? []}
              selectedTargetId={effectiveTargetId}
              onSelectTarget={setSelectedCombatTargetId}
              open={combatDrawerOpen}
              onToggleOpen={() => setCombatDrawerOpen((v) => !v)}
              disabled={busy}
              onRefresh={onRefresh}
              onError={setError}
            />
            <DiceRollerPanel
              key={[snapshot.meta.id, activeInfo.season.id, activeInfo.arc.id, activeInfo.episode.id].join('/')}
              savedRoll={activeInfo.episode.stagedRoll}
              campaignId={snapshot.meta.id}
              player={snapshot.player}
              ruleSystem={snapshot.ruleSystem}
              pendingRequest={pendingRollRequest}
              combatTrackers={trackers}
              selectedTargetId={effectiveTargetId}
              combatAdvantageDice={activeInfo.episode.combatAdvantageDice ?? 0}
              playerCombatHp={curCombatHp}
              playerMaxCombatHp={maxCombatHp}
              sceneMode={activeInfo.episode.sceneMode ?? 'normal'}
              disabled={busy}
              onCommitRoll={handleCommitRoll}
              onPlayerUpdated={onRefresh}
            />
          </aside>
        );
      })()}

      {/* Context Pack Inspector Modal */}
      {contextPack && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="flex max-h-[85vh] w-full max-w-3xl flex-col rounded-2xl border border-slate-700 bg-[#111623] p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-bold text-slate-100">Pacote Cirúrgico de Contexto (Enviado ao Narrator)</h3>
                <p className="text-xs text-slate-400">
                  {contextPack.stats.charactersIncluded} NPC(s) · {contextPack.stats.locationsIncluded} Local ·{' '}
                  {contextPack.stats.relationsIncluded} Relação(ões) · ~{contextPack.stats.estimatedChars} chars
                  {contextPack.stats.fogOfWarEnforced && (
                    <span className="ml-2 rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                      Fog-of-War Ativo (Sem Spoilers do GMD)
                    </span>
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setContextPack(null)}
                className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
              >
                Fechar
              </button>
            </div>
            {activeInfo.episode.emergencyNotes?.trim() && (
              <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 space-y-1">
                <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-amber-300">
                  <Zap className="h-3.5 w-3.5" />
                  3º Nível — Notas de Emergência Ativas (Injetadas em todo turno deste episódio)
                </div>
                <p className="whitespace-pre-wrap text-xs text-amber-100">
                  {activeInfo.episode.emergencyNotes}
                </p>
              </div>
            )}
            <pre className="flex-1 overflow-y-auto whitespace-pre-wrap rounded-xl border border-slate-800 bg-[#0a0d15] p-4 font-mono text-xs text-slate-300">
              {contextPack.contextText}
            </pre>
          </div>
        </div>
      )}

      {/* End Episode Pipeline Modal (SCM -> Keeper -> GMD) */}
      {endModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-xl rounded-2xl border border-amber-500/40 bg-[#111623] p-6 space-y-5">
            <div className="flex items-center gap-2 text-amber-300">
              <Sparkles className="h-5 w-5" />
              <h3 className="text-base font-bold">
                Encerrar Episódio & Rodar Pipeline (SCM → Keeper → GMD)
              </h3>
            </div>

            {!pipelineReport ? (
              <>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Ao encerrar <strong>{activeInfo.episode.title}</strong>, os 3 agentes de retaguarda vão rodar em sequência e gravar tudo em disco:
                </p>
                <ol className="list-decimal pl-5 text-xs text-slate-400 space-y-1">
                  <li><strong className="text-cyan-300">SCM:</strong> gera <code>summary.md</code> e atualiza NPCs, Locais, Relações e notas.</li>
                  <li><strong className="text-emerald-300">Keeper:</strong> avança a <code>timeline.json</code>, atualiza Clocks e verifica continuidade.</li>
                  <li><strong className="text-amber-300">GMD:</strong> reescreve/adapta o Arco se necessário e abre o próximo Episódio com novo timeframe.</li>
                </ol>

                <div>
                  <label className="text-xs font-medium text-slate-300">
                    Direcionamento opcional para o GMD no próximo Episódio
                  </label>
                  <textarea
                    rows={2}
                    value={directionNote}
                    onChange={(e) => setDirectionNote(e.target.value)}
                    placeholder="Ex: Quero que o próximo episódio foque na infiltração da oficina ou traga um novo plot seed..."
                    className="mt-1 w-full rounded-xl border border-slate-700 bg-[#0b0f18] px-3 py-2 text-xs text-slate-100"
                  />
                </div>

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    disabled={pipelineRunning}
                    onClick={() => setEndModalOpen(false)}
                    className="rounded-lg bg-slate-800 px-4 py-2 text-xs text-slate-300 hover:bg-slate-700"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    disabled={pipelineRunning}
                    onClick={handleRunEndEpisode}
                    className="flex items-center gap-2 rounded-lg bg-amber-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
                  >
                    {pipelineRunning && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {pipelineRunning ? 'Executando SCM → Keeper → GMD...' : 'Confirmar e Avançar Episódio'}
                  </button>
                </div>
              </>
            ) : (
              <div className="space-y-4">
                <div className="space-y-2">
                  {pipelineReport.map((step) => (
                    <div
                      key={step.agent}
                      className="flex items-start gap-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-100"
                    >
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400 mt-0.5" />
                      <div>
                        <div className="font-bold uppercase text-emerald-300">{step.agent}</div>
                        <p className="mt-0.5 text-slate-200">{step.summary}</p>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      setEndModalOpen(false);
                      setPipelineReport(null);
                    }}
                    className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
                  >
                    Iniciar Novo Episódio
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      {/* Pin Scheduled Event Modal (Mode 2: Quick Pin from Chat) */}
      {pinModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-2xl border border-amber-500/40 bg-[#111622] p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-amber-300">
                <Pin className="h-4 w-4" />
                <h3 className="text-sm font-bold">Agendar Evento no Calendário</h3>
              </div>
              <span className="font-mono text-[11px] text-slate-400">
                Hoje: {snapshot.timeline.currentDateISO} (Dia {snapshot.timeline.currentDay})
              </span>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-300">Título do Evento</label>
                <input
                  value={pinModal.title}
                  onChange={(e) => setPinModal({ ...pinModal, title: e.target.value })}
                  className="w-full rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-2 text-slate-100"
                />
              </div>
              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-300">Data no Mundo</label>
                  <input
                    type="date"
                    value={pinModal.targetDateISO}
                    onChange={(e) => {
                      const iso = e.target.value;
                      const diff = diffDaysIsoLocal(snapshot.timeline.startDateISO, iso);
                      setPinModal({
                        ...pinModal,
                        targetDateISO: iso,
                        targetDay: diff !== null ? Math.max(1, 1 + diff) : pinModal.targetDay,
                      });
                    }}
                    className="w-full rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-slate-100"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-300">Dia da Campanha</label>
                  <input
                    type="number"
                    min={1}
                    value={pinModal.targetDay}
                    onChange={(e) => {
                      const d = Math.max(1, Number(e.target.value) || 1);
                      setPinModal({
                        ...pinModal,
                        targetDay: d,
                        targetDateISO: addDaysIsoLocal(snapshot.timeline.startDateISO, d - 1),
                      });
                    }}
                    className="w-full rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-slate-100"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-300">Horário (opcional)</label>
                  <input
                    value={pinModal.targetTime}
                    onChange={(e) => setPinModal({ ...pinModal, targetTime: e.target.value })}
                    placeholder="21:00"
                    className="w-full rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-slate-100 placeholder-slate-500"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-300">Local (opcional)</label>
                  <input
                    value={pinModal.locationName}
                    onChange={(e) => setPinModal({ ...pinModal, locationName: e.target.value })}
                    placeholder="Ex: Clube em Manhattan"
                    className="w-full rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-slate-100 placeholder-slate-500"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-300">Prioridade no Dia</label>
                  <select
                    value={pinModal.priority}
                    onChange={(e) =>
                      setPinModal({ ...pinModal, priority: e.target.value as 'mandatory' | 'optional' })
                    }
                    className="w-full rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-slate-100"
                  >
                    <option value="mandatory">Obrigatório (aviso sério)</option>
                    <option value="optional">Opcional (gancho)</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-300">Contexto / Instrução para o Dia</label>
                <textarea
                  rows={3}
                  value={pinModal.description}
                  onChange={(e) => setPinModal({ ...pinModal, description: e.target.value })}
                  className="w-full rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-2 text-slate-100"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setPinModal(null)}
                className="rounded-lg border border-slate-700 px-3.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={pinSaving || !pinModal.title.trim()}
                onClick={() => void handleSavePinnedEvent()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-4 py-1.5 text-xs font-bold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
              >
                {pinSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Confirmar Agendamento
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
