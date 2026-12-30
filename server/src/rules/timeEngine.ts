import type { ScheduledEvent, Timeline, TurnTimeCategory } from '@rps/shared';

export const TIME_CATEGORY_MINUTES: Record<TurnTimeCategory, number> = {
  dialogue: 1,
  quick_action: 5,
  short_activity: 15,
  work_or_search: 30,
  city_travel: 45,
  long_activity: 120,
  sleep: 420,
};

export const TIME_CATEGORY_LABELS: Record<TurnTimeCategory, string> = {
  dialogue: 'Diálogo / ação imediata',
  quick_action: 'Ação rápida',
  short_activity: 'Atividade curta',
  work_or_search: 'Trabalho / investigação',
  city_travel: 'Deslocamento pela cidade',
  long_activity: 'Atividade longa / viagem',
  sleep: 'Descanso / sono',
};

function pad2(n: number): string {
  return String(Math.floor(Math.max(0, n))).padStart(2, '0');
}

export function formatBrDate(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

export function formatInWorldDate(isoDate: string, day: number, hour: number, minute: number): string {
  return `${formatBrDate(isoDate)} (Dia ${day}) · ${pad2(hour)}:${pad2(minute)}`;
}

export function formatDeltaLabel(minutes: number): string {
  if (minutes <= 0) return '0 min';
  if (minutes < 60) return `+${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m > 0 ? `+${h}h ${m}m` : `+${h}h`;
}

export function addDaysToIso(isoDate: string, daysToAdd: number): string {
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return isoDate;
  const d = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  d.setUTCDate(d.getUTCDate() + daysToAdd);
  const y = d.getUTCFullYear();
  const m = pad2(d.getUTCMonth() + 1);
  const day = pad2(d.getUTCDate());
  return `${y}-${m}-${day}`;
}

export function diffDaysIso(fromIso: string, toIso: string): number | null {
  const a = fromIso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const b = toIso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!a || !b) return null;
  const msA = Date.UTC(Number(a[1]), Number(a[2]) - 1, Number(a[3]));
  const msB = Date.UTC(Number(b[1]), Number(b[2]) - 1, Number(b[3]));
  return Math.round((msB - msA) / 86_400_000);
}

export function resolveScheduledEventTiming(
  timeline: Pick<Timeline, 'startDateISO' | 'currentDateISO' | 'currentDay'>,
  input: { targetDateISO?: string; targetDay?: number }
): { targetDateISO: string; targetDay: number } {
  const iso = (input.targetDateISO ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    const diff = diffDaysIso(timeline.startDateISO, iso);
    const computedDay =
      typeof input.targetDay === 'number' && input.targetDay >= 1
        ? input.targetDay
        : diff !== null
          ? Math.max(1, 1 + diff)
          : timeline.currentDay;
    return { targetDateISO: iso, targetDay: computedDay };
  }
  const day =
    typeof input.targetDay === 'number' && Number.isFinite(input.targetDay) && input.targetDay >= 1
      ? Math.round(input.targetDay)
      : timeline.currentDay;
  const computedIso = /^\d{4}-\d{2}-\d{2}$/.test(timeline.startDateISO)
    ? addDaysToIso(timeline.startDateISO, day - 1)
    : timeline.currentDateISO;
  return { targetDateISO: computedIso, targetDay: day };
}

export function getScheduledEventDaysUntil(
  timeline: Pick<Timeline, 'startDateISO' | 'currentDateISO' | 'currentDay'>,
  ev: Pick<ScheduledEvent, 'targetDateISO' | 'targetDay'>,
  referenceDay?: number,
  referenceDateISO?: string
): number | null {
  const refDay = referenceDay ?? timeline.currentDay;
  const refIso = referenceDateISO ?? timeline.currentDateISO;
  if (ev.targetDateISO && /^\d{4}-\d{2}-\d{2}$/.test(ev.targetDateISO) && /^\d{4}-\d{2}-\d{2}$/.test(refIso)) {
    const d = diffDaysIso(refIso, ev.targetDateISO);
    if (d !== null) return d;
  }
  if (typeof ev.targetDay === 'number' && Number.isFinite(ev.targetDay)) {
    return ev.targetDay - refDay;
  }
  return null;
}

export interface ParsedInWorldDateTime {
  day: number;
  dateISO: string;
  hour: number;
  minute: number;
  hasExplicitDay: boolean;
  hasExplicitTime: boolean;
}

export function timelineTotalMinutes(
  t: Pick<Timeline, 'currentDay' | 'currentHour' | 'currentMinute'>
): number {
  return (Math.max(1, t.currentDay) - 1) * 1440 + t.currentHour * 60 + t.currentMinute;
}

/**
 * Single canonical parser for in-world date/time strings across episode start, endLimit,
 * clock sync, and timeframe validation. Supports:
 * - "Dia 2 — 08:00"
 * - "15/03/2026 08:00" / "15/03/2026 (Dia 2) · 08:00"
 * - "2026-03-15 08:00"
 */
export function parseInWorldDateTime(
  timeline: Pick<Timeline, 'startDateISO' | 'currentDateISO' | 'currentDay' | 'currentHour' | 'currentMinute'>,
  label: string
): ParsedInWorldDateTime {
  const text = (label ?? '').trim();
  const dayMatch = text.match(/Dia\s+(\d+)/i);
  const brDateMatch = text.match(/\b(\d{2})\/(\d{2})\/(\d{4})\b/);
  const isoDateMatch = text.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);

  // Detect invalid clock literals like "25:99" explicitly instead of silently ignoring them
  const rawColonMatch = text.match(/\b(\d{1,2}):(\d{2})\b/);
  let hasExplicitTime = false;
  let hour = timeline.currentHour;
  let minute = timeline.currentMinute;
  if (rawColonMatch) {
    const h = Number(rawColonMatch[1]);
    const m = Number(rawColonMatch[2]);
    if (h < 0 || h > 23 || m < 0 || m > 59) {
      throw new Error(`Horário inválido "${rawColonMatch[0]}". Use HH:mm (00:00 a 23:59).`);
    }
    hour = h;
    minute = m;
    hasExplicitTime = true;
  }

  let day = timeline.currentDay;
  let dateISO = timeline.currentDateISO;
  let hasExplicitDay = false;

  const isoFromLabel = brDateMatch
    ? `${brDateMatch[3]}-${brDateMatch[2]}-${brDateMatch[1]}`
    : isoDateMatch
      ? `${isoDateMatch[1]}-${isoDateMatch[2]}-${isoDateMatch[3]}`
      : null;

  if (dayMatch) {
    day = Math.max(1, Number(dayMatch[1]));
    hasExplicitDay = true;
    if (isoFromLabel) {
      dateISO = isoFromLabel;
    } else if (/^\d{4}-\d{2}-\d{2}$/.test(timeline.startDateISO)) {
      dateISO = addDaysToIso(timeline.startDateISO, day - 1);
    } else {
      dateISO = addDaysToIso(timeline.currentDateISO, day - timeline.currentDay);
    }
  } else if (isoFromLabel) {
    dateISO = isoFromLabel;
    hasExplicitDay = true;
    const diffFromStart = /^\d{4}-\d{2}-\d{2}$/.test(timeline.startDateISO)
      ? diffDaysIso(timeline.startDateISO, isoFromLabel)
      : null;
    if (diffFromStart !== null) {
      day = Math.max(1, 1 + diffFromStart);
    } else {
      const diffFromCurrent = /^\d{4}-\d{2}-\d{2}$/.test(timeline.currentDateISO)
        ? diffDaysIso(timeline.currentDateISO, isoFromLabel)
        : null;
      if (diffFromCurrent !== null) {
        day = Math.max(1, timeline.currentDay + diffFromCurrent);
      }
    }
  }

  return { day, dateISO, hour, minute, hasExplicitDay, hasExplicitTime };
}

export function validateEpisodeTimeframe(
  timeline: Pick<Timeline, 'startDateISO' | 'currentDateISO' | 'currentDay' | 'currentHour' | 'currentMinute'>,
  timeframe: { startTime: string; endLimit: string }
): { start: ParsedInWorldDateTime; end: ParsedInWorldDateTime; durationMinutes: number } {
  const start = parseInWorldDateTime(timeline, timeframe.startTime);
  const end = parseInWorldDateTime(timeline, timeframe.endLimit);
  if (!start.hasExplicitTime || !end.hasExplicitTime) {
    throw new Error('Timeframe do episódio precisa conter horários válidos no formato HH:mm em startTime e endLimit.');
  }

  let startDay = start.day;
  let startDateISO = start.dateISO;
  const endDay = end.hasExplicitDay ? end.day : startDay;
  let endDateISO = end.dateISO;

  // If startTime omitted its day (e.g. "21:00") while endLimit has an explicit day (e.g. "Dia 2 08:00"),
  // and the campaign clock already crossed midnight into endDay, anchor startTime to endDay - 1 instead of
  // falsely reinterpreting "21:00" as Day 2 21:00 > Day 2 08:00!
  if (!start.hasExplicitDay && end.hasExplicitDay) {
    const startTotalCurr = (startDay - 1) * 1440 + start.hour * 60 + start.minute;
    const endTotalVal = (endDay - 1) * 1440 + end.hour * 60 + end.minute;
    if (startTotalCurr > endTotalVal && endDay > 1) {
      const prevDay = endDay - 1;
      const startTotalPrev = (prevDay - 1) * 1440 + start.hour * 60 + start.minute;
      if (startTotalPrev <= endTotalVal) {
        startDay = prevDay;
        startDateISO = /^\d{4}-\d{2}-\d{2}$/.test(timeline.startDateISO)
          ? addDaysToIso(timeline.startDateISO, startDay - 1)
          : addDaysToIso(timeline.currentDateISO, startDay - timeline.currentDay);
      }
    }
  }

  if (!end.hasExplicitDay) {
    endDateISO = startDateISO;
  }

  const startTotal = (startDay - 1) * 1440 + start.hour * 60 + start.minute;
  const endTotal = (endDay - 1) * 1440 + end.hour * 60 + end.minute;
  if (endTotal < startTotal) {
    throw new Error(
      `Janela de tempo inválida: o limite (${timeframe.endLimit}) é anterior ao início (${timeframe.startTime}).`
    );
  }
  return {
    start: { ...start, day: startDay, dateISO: startDateISO },
    end: { ...end, day: endDay, dateISO: endDateISO },
    durationMinutes: endTotal - startTotal,
  };
}

/**
 * Validates and anchors any dayless startTime/endLimit strings (e.g. "21:00") to explicit
 * canonical date + day labels ("14/03/2026 (Dia 1) · 21:00") so crossing midnight later
 * can never shift the meaning of an episode's timeframe.
 */
export function anchorEpisodeTimeframe<T extends { startTime: string; endLimit: string }>(
  timeline: Pick<Timeline, 'startDateISO' | 'currentDateISO' | 'currentDay' | 'currentHour' | 'currentMinute'>,
  timeframe: T
): T {
  const { start, end } = validateEpisodeTimeframe(timeline, timeframe);
  return {
    ...timeframe,
    startTime: start.hasExplicitDay
      ? timeframe.startTime
      : formatInWorldDate(start.dateISO, start.day, start.hour, start.minute),
    endLimit: end.hasExplicitDay
      ? timeframe.endLimit
      : formatInWorldDate(end.dateISO, end.day, end.hour, end.minute),
  };
}

export function extractDayRangeFromTimeframe(
  timeline: Pick<Timeline, 'startDateISO' | 'currentDateISO' | 'currentDay' | 'currentHour' | 'currentMinute'>,
  timeframe?: { startTime?: string; endLimit?: string }
): { minDay: number; maxDay: number } {
  const safeDay = (label?: string): number | null => {
    if (!label) return null;
    try {
      const parsed = parseInWorldDateTime(timeline, label);
      return parsed.hasExplicitDay ? parsed.day : null;
    } catch {
      return null;
    }
  };
  const s = safeDay(timeframe?.startTime);
  const e = safeDay(timeframe?.endLimit);
  const minDay = s ?? timeline.currentDay;
  const maxDay = Math.max(minDay, e ?? minDay, timeline.currentDay);
  return { minDay, maxDay };
}

export function shiftTimelineClock(
  timeline: Timeline,
  deltaMinutes: number,
  reason: string,
  locationName?: string
): Timeline {
  const safeDelta = Math.max(-60 * 24 * 365, Math.min(Math.round(deltaMinutes), 60 * 24 * 365));
  if (safeDelta >= 0) {
    return advanceTimelineClock(timeline, safeDelta, reason, locationName);
  }
  const currentTotal = (timeline.currentDay - 1) * 1440 + timeline.currentHour * 60 + timeline.currentMinute;
  const targetTotal = Math.max(0, currentTotal + safeDelta);
  const nextDay = Math.floor(targetTotal / 1440) + 1;
  const rem = targetTotal % 1440;
  const nextHour = Math.floor(rem / 60);
  const nextMinute = rem % 60;
  const nextDateISO = /^\d{4}-\d{2}-\d{2}$/.test(timeline.startDateISO)
    ? addDaysToIso(timeline.startDateISO, nextDay - 1)
    : addDaysToIso(timeline.currentDateISO, nextDay - timeline.currentDay);
  const nextTimeOfDay = `${pad2(nextHour)}:${pad2(nextMinute)}`;

  return {
    ...timeline,
    calendarLabel: `Dia ${nextDay}`,
    currentDay: nextDay,
    currentDateISO: nextDateISO,
    currentHour: nextHour,
    currentMinute: nextMinute,
    currentTimeOfDay: nextTimeOfDay,
    currentInWorldDate: formatInWorldDate(nextDateISO, nextDay, nextHour, nextMinute),
    currentLocationName: locationName?.trim() || timeline.currentLocationName,
    lastTimeDeltaMinutes: 0,
    lastTimeReason: reason,
    clockProvisional: false,
    updatedAt: new Date().toISOString(),
  };
}

export function advanceTimelineClock(
  timeline: Timeline,
  elapsedMinutes: number,
  reason: string,
  locationName?: string
): Timeline {
  // Handle legacy timeline.json files that had currentInWorldDate ("Dia 1 — 21:00") before currentHour/currentMinute existed
  let baseHour = timeline.currentHour;
  let baseMinute = timeline.currentMinute;
  const legacyTime = timeline.currentInWorldDate.match(/(\d{1,2}):(\d{2})/);
  if (legacyTime && timeline.lastTimeDeltaMinutes === 0 && baseHour === 9 && baseMinute === 0) {
    baseHour = Math.min(23, Number(legacyTime[1]));
    baseMinute = Math.min(59, Number(legacyTime[2]));
  }

  const safeDelta = Math.max(0, Math.min(Math.round(elapsedMinutes), 60 * 24 * 365));
  const totalMinutes = baseHour * 60 + baseMinute + safeDelta;
  const extraDays = Math.floor(totalMinutes / (24 * 60));
  const remMinutes = totalMinutes % (24 * 60);
  const nextHour = Math.floor(remMinutes / 60);
  const nextMinute = remMinutes % 60;
  const nextDay = timeline.currentDay + extraDays;
  const nextDateISO = extraDays > 0 ? addDaysToIso(timeline.currentDateISO, extraDays) : timeline.currentDateISO;
  const nextTimeOfDay = `${pad2(nextHour)}:${pad2(nextMinute)}`;

  return {
    ...timeline,
    calendarLabel: `Dia ${nextDay}`,
    currentDay: nextDay,
    currentDateISO: nextDateISO,
    currentHour: nextHour,
    currentMinute: nextMinute,
    currentTimeOfDay: nextTimeOfDay,
    currentInWorldDate: formatInWorldDate(nextDateISO, nextDay, nextHour, nextMinute),
    currentLocationName: locationName?.trim() || timeline.currentLocationName,
    lastTimeDeltaMinutes: safeDelta,
    lastTimeReason: reason,
    clockProvisional: false,
    updatedAt: new Date().toISOString(),
  };
}

function minuteOfDay(label: string) {
  const match = label.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  if (!match) throw new Error('Horário inválido. Use HH:mm.');
  return Number(match[1]) * 60 + Number(match[2]);
}

export function remainingMinutes(t: Timeline, end: string) {
  const parsed = parseInWorldDateTime(t, end);
  if (!parsed.hasExplicitTime) {
    throw new Error('Horário inválido. Use HH:mm.');
  }
  const endTotal = (parsed.day - 1) * 1440 + parsed.hour * 60 + parsed.minute;
  const nowTotal = timelineTotalMinutes(t);
  return Math.max(0, endTotal - nowTotal);
}

export function applyKeeperTime(t: Timeline, day: number, time: string) {
  const delta = (day - t.currentDay) * 1440 + minuteOfDay(time) - t.currentHour * 60 - t.currentMinute;
  if (delta < 0 || delta > 365 * 1440) throw new Error('Avanço inválido proposto pelo Keeper.');
  return advanceTimelineClock(t, delta, 'Encerramento do episódio');
}

export function syncTimelineFromString(
  timeline: Timeline,
  timeString: string,
  locationName?: string
): Timeline {
  const parsed = parseInWorldDateTime(timeline, timeString);
  const nextTimeOfDay = `${pad2(parsed.hour)}:${pad2(parsed.minute)}`;

  return {
    ...timeline,
    calendarLabel: `Dia ${parsed.day}`,
    currentDay: parsed.day,
    currentDateISO: parsed.dateISO,
    currentHour: parsed.hour,
    currentMinute: parsed.minute,
    currentTimeOfDay: nextTimeOfDay,
    currentInWorldDate: formatInWorldDate(parsed.dateISO, parsed.day, parsed.hour, parsed.minute),
    currentLocationName: locationName?.trim() || timeline.currentLocationName,
    updatedAt: new Date().toISOString(),
  };
}

export function syncTimelineForwardToEpisodeStart(
  timeline: Timeline,
  startTimeString: string,
  locationName?: string
): Timeline {
  const parsed = parseInWorldDateTime(timeline, startTimeString);
  const targetTotal = (parsed.day - 1) * 1440 + parsed.hour * 60 + parsed.minute;
  const currentTotal = timelineTotalMinutes(timeline);
  const delta = targetTotal - currentTotal;

  if (delta <= 0) {
    return timeline;
  }

  return advanceTimelineClock(
    timeline,
    delta,
    'Início do episódio',
    locationName?.trim() || timeline.currentLocationName
  );
}

/**
 * Parses an explicit duration stated in a character ACTION:
 * - If the player uses "- texto -" or "— texto —", ONLY text inside dashes is treated as action
 *   (spoken dialogue outside dashes like "espere 5 minutinhos" is ignored!).
 * - If the message has no dashes, scans the message as an action only when it isn't past-tense dialogue.
 */
export function extractExplicitActionDuration(
  playerText: string
): { minutes: number; reason: string } | null {
  const dashMatches = Array.from(playerText.matchAll(/(?:^|\s)[—-]\s*([^—\n-]+?)\s*[—-](?=\s|$|[.,!?;:])/g));
  const actionChunks = dashMatches.map((m) => m[1].trim()).filter(Boolean);
  const scanTarget = actionChunks.length > 0 ? actionChunks.join(' ; ') : playerText.trim();
  if (!scanTarget) return null;

  // If there are no dashes and the text looks like pure quoted speech, do not parse dialogue numbers as time
  if (actionChunks.length === 0 && /^["“'].*["”']$/.test(scanTarget)) {
    return null;
  }

  // Strip clock-time readings (e.g. "é 8 horas da manhã", "são 8:20", "às 14 horas", "8 horas da noite")
  // so looking at a clock is NEVER mistaken for an 8-hour duration!
  const lower = scanTarget
    .toLowerCase()
    .replace(
      /\b(?:[eé]|s[aã]o|[aà]s?|era|eram|deu|deram|marca(?:ndo)?|s[aã]o\s+quase|perto\s+das?|at[eé]\s+as?)\s+\d{1,2}(?:[:h]\d{2}|\s*(?:hora|horas|h\b))(?:\s+da\s+(?:manh[aã]|tarde|noite|madrugada)|\s+em\s+ponto)?/gi,
      ' '
    )
    .replace(
      /\b\d{1,2}\s*(?:hora|horas|h\b)(?:\s+e\s+\d{1,2})?\s+da\s+(?:manh[aã]|tarde|noite|madrugada)\b/gi,
      ' '
    )
    .replace(/\b(?:meio[- ]dia|meia[- ]noite)\b/gi, ' ');

  const hoursAndMins = lower.match(
    /\b(?:por|durante|em|uns|umas|mais|cerca\s+de|passo|fico|espero|volto\s+em|levo|durmo|descanso|treino|trabalho|ando|dirijo|viajo)?\s*(\d{1,2})\s*h(?:oras?)?\s*(?:e\s*)?(\d{1,2})\s*(?:m|min|minutos?)\b/i
  );
  if (hoursAndMins) {
    const h = Math.min(Number(hoursAndMins[1]), 48);
    const m = Math.min(Number(hoursAndMins[2]), 59);
    const total = h * 60 + m;
    if (total > 0) return { minutes: total, reason: `Ação declarada (${h}h${pad2(m)})` };
  }

  const explicitHours = lower.match(
    /\b(?:por|durante|em|uns|umas|mais|cerca\s+de|passo|fico|espero|volto\s+em|levo|durmo|descanso|treino|trabalho|ando|dirijo|viajo)\s+(\d{1,2})\s*(?:hora|horas|h\b)/i
  );
  if (explicitHours) {
    const hrs = Math.min(Number(explicitHours[1]), 48);
    if (hrs > 0) return { minutes: hrs * 60, reason: `Ação declarada (${hrs}h)` };
  }

  const explicitMins = lower.match(/(\d{1,3})\s*(?:minuto|minutos|minutinho|minutinhos|min\b)/i);
  if (explicitMins) {
    const mins = Math.min(Number(explicitMins[1]), 600);
    if (mins > 0) return { minutes: mins, reason: `Ação declarada (${mins} min)` };
  }

  if (/meia\s+hora/i.test(lower)) {
    return { minutes: 30, reason: 'Ação declarada (30 min)' };
  }

  return null;
}

/**
 * Resolves the provisional elapsed minutes for a turn right after the local Narrator replies.
 * Priority:
 * 1) Roll resolution -> 1 min
 * 2) Explicit duration declared inside player action (- texto -) -> exact number
 * 3) Valid closed category from local Narrator's <SCENE_STATE> timeCategory
 * 4) Deterministic heuristic fallback (never blindly trusting arbitrary huge numbers!)
 */
export function resolveProvisionalTurnMinutes(
  playerText: string,
  narratorText: string,
  sceneState: { timeCategory?: TurnTimeCategory; elapsedMinutes?: number; timeReason?: string } | null,
  isRollResolution: boolean
): { minutes: number; reason: string; category?: TurnTimeCategory } {
  if (isRollResolution) {
    return { minutes: 1, reason: 'Resolução de teste', category: 'dialogue' };
  }

  const explicit = extractExplicitActionDuration(playerText);
  if (explicit) {
    return {
      minutes: explicit.minutes,
      reason: sceneState?.timeReason?.trim() || explicit.reason,
    };
  }

  if (sceneState?.timeCategory && sceneState.timeCategory in TIME_CATEGORY_MINUTES) {
    const cat = sceneState.timeCategory;
    return {
      minutes: TIME_CATEGORY_MINUTES[cat],
      reason: sceneState.timeReason?.trim() || TIME_CATEGORY_LABELS[cat],
      category: cat,
    };
  }

  const fallback = estimateTurnElapsedMinutes(playerText, narratorText);
  if (typeof sceneState?.elapsedMinutes === 'number' && Number.isFinite(sceneState.elapsedMinutes)) {
    // Sanity guard for legacy elapsedMinutes: prevent local LLM from jumping hours on plain dialogue
    const maxAllowed = Math.max(15, fallback.minutes * 2);
    const safeMinutes = Math.max(1, Math.min(Math.round(sceneState.elapsedMinutes), maxAllowed));
    return {
      minutes: safeMinutes,
      reason: sceneState.timeReason?.trim() || fallback.reason,
    };
  }

  return fallback;
}

/**
 * Deterministic realistic time estimator (used as fallback when a local/uncensored model
 * omits <SCENE_STATE>, or in mock mode).
 */
export function estimateTurnElapsedMinutes(
  playerText: string,
  narratorText: string
): { minutes: number; reason: string } {
  const combined = `${playerText} ${narratorText}`.toLowerCase();
  const explicit = extractExplicitActionDuration(playerText);
  if (explicit) return explicit;

  const dashMatches = Array.from(playerText.matchAll(/(?:^|\s)[—-]\s*([^—\n-]+?)\s*[—-](?=\s|$|[.,!?;:])/g));
  const actionOnly = dashMatches.length > 0 ? dashMatches.map((m) => m[1]).join(' ').toLowerCase() : playerText.toLowerCase();

  // 2. Sleep / Long Rest
  if (/(dormir|durmo|pernoit|descansar até amanhecer|passar a noite)/i.test(actionOnly)) {
    return { minutes: TIME_CATEGORY_MINUTES.sleep, reason: TIME_CATEGORY_LABELS.sleep };
  }

  // 3. Inter-city travel / road / spaceship
  if (/(cidade vizinha|outra cidade|pegar a estrada|na estrada|viajar para|viajo para|hiperespaço|outro planeta|voar para)/i.test(actionOnly)) {
    return { minutes: 180, reason: 'Viagem longa (3h)' };
  }

  // 4. Local vehicle travel / crossing district
  if (/(entro no carro|pego o carro|dirijo até|vou de carro|pegar o trem|metrô|vou até o distrito|atravesso a cidade)/i.test(actionOnly)) {
    return { minutes: TIME_CATEGORY_MINUTES.city_travel, reason: TIME_CATEGORY_LABELS.city_travel };
  }

  // 5. Work / shift / deep search / study / repair
  if (/(trabalhar|trabalho|expediente|vasculhar tudo|investigar a fundo|analisar os arquivos|consertar|treinar|fazer vigília)/i.test(actionOnly)) {
    return { minutes: TIME_CATEGORY_MINUTES.work_or_search, reason: TIME_CATEGORY_LABELS.work_or_search };
  }

  // 6. Short activity (shower, eating, checking)
  if (/(banho|tomo um banho|comer|almoç|jantar|café da manhã|preparar comida|gororoba)/i.test(actionOnly)) {
    return { minutes: TIME_CATEGORY_MINUTES.short_activity, reason: TIME_CATEGORY_LABELS.short_activity };
  }

  // 7. Quick action (walking to another room, dressing)
  if (/(vou até|caminho até|sigo para|entro na|subo até|desço até|exploro|me visto|visto)/i.test(actionOnly)) {
    return { minutes: TIME_CATEGORY_MINUTES.quick_action, reason: TIME_CATEGORY_LABELS.quick_action };
  }

  // 8. Quick investigation / combat / dialogue -> realistic 1 minute
  if (/(pergunto|falo|digo|respondo|converso|comento|sussurro|grito|olho|observo|ataco|disparo|desvio)/i.test(combined)) {
    return { minutes: TIME_CATEGORY_MINUTES.dialogue, reason: TIME_CATEGORY_LABELS.dialogue };
  }

  return { minutes: 1, reason: 'Interação em cena' };
}

/**
 * Returns a realistic, season-aware natural daylight description for a given ISO date, hour, minute, and region.
 * Prevents the local LLM from confusing "16:00" in spring/summer (or an episode's endLimit) with sunset/dusk.
 */
export function describeDaylightForClock(
  dateISO: string,
  hour: number,
  minute: number,
  region = ''
): string {
  const monthMatch = dateISO.match(/^\d{4}-(\d{2})-\d{2}$/);
  const month = monthMatch ? Number(monthMatch[1]) : 5;
  const isSouthern =
    /(brasil|brazil|s[aã]o paulo|paran[aá]|rio de janeiro|curitiba|argentina|chile|uruguai|austr[aá]lia|sydney|wakanda|[aá]frica do sul)/i.test(
      region
    );

  // Map month to meteorological season by hemisphere (0=winter, 1=spring, 2=summer, 3=autumn)
  const northSeason =
    month === 12 || month <= 2 ? 0 : month <= 5 ? 1 : month <= 8 ? 2 : 3;
  const seasonIdx = isSouthern ? (northSeason + 2) % 4 : northSeason;
  const seasonNames = ['inverno', 'primavera', 'verão', 'outono'] as const;
  const seasonName = seasonNames[seasonIdx];

  // Realistic sunrise/sunset minutes from midnight (mid-latitude like NY/Westchester or Southern Brazil)
  const sunriseBySeason = [7 * 60 + 15, 5 * 60 + 40, 5 * 60 + 30, 6 * 60 + 45];
  const sunsetBySeason = [16 * 60 + 50, 20 * 60 + 5, 20 * 60 + 25, 17 * 60 + 45];
  const sunriseMin = sunriseBySeason[seasonIdx];
  const sunsetMin = sunsetBySeason[seasonIdx];
  const sunsetStr = `${pad2(Math.floor(sunsetMin / 60))}:${pad2(sunsetMin % 60)}`;
  const nowMin = hour * 60 + minute;

  if (nowMin < sunriseMin - 35 || nowMin >= sunsetMin + 40) {
    return `Noite (${seasonName} — escuro lá fora, iluminação artificial)`;
  }
  if (nowMin < sunriseMin + 35) {
    return `Amanhecer (${seasonName} — primeiros raios de sol)`;
  }
  if (nowMin < 12 * 60) {
    return `Manhã clara com luz do dia (${seasonName} — pôr do sol só por volta das ${sunsetStr})`;
  }
  if (nowMin < 14 * 60) {
    return `Meio-dia / início da tarde com sol alto (${seasonName} — pôr do sol só por volta das ${sunsetStr})`;
  }
  if (nowMin < sunsetMin - 150) {
    return `Plena tarde clara com sol ainda alto (${seasonName} — pôr do sol só por volta das ${sunsetStr}; NÃO é fim de tarde nem anoitecer!)`;
  }
  if (nowMin < sunsetMin - 35) {
    return `Tarde avançada ainda clara (${seasonName} — luz natural antes do pôr do sol às ${sunsetStr}; ainda NÃO escureceu)`;
  }
  return `Pôr do sol / crepúsculo (${seasonName} — luz dourada/avermelhada perto das ${sunsetStr})`;
}
