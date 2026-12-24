import type { CampaignSnapshot } from '../storage/fileStore.js';
import type { NarrativeChronicle } from '../storage/scene.js';
import {
  extractDayRangeFromTimeframe,
  formatBrDate,
  getScheduledEventDaysUntil,
  resolveScheduledEventTiming,
} from '../rules/timeEngine.js';
import {
  CHARACTER_STATUS_LABELS,
  CHARACTER_SUBSTATUS_LABELS,
  computeRelationProfile,
  computeRequiredSuccesses,
  getAttributeScaleLabel,
  LOCATION_ACCESS_LABELS,
  LOCATION_CATEGORY_LABELS,
  LOCATION_SCOPE_LABELS,
  LOCATION_STATUS_LABELS,
  resolveThreatLevel,
  THREAT_LEVEL_META,
  THREAT_TIER_META,
  type Arc,
  type Episode,
  type Season,
  type TranscriptEntry,
} from '@rps/shared';

export interface NarratorContextPack {
  season: Season;
  arc: Arc;
  episode: Episode;
  contextText: string;
  stats: {
    charactersIncluded: number;
    mentionedOffScreenCharacters: number;
    locationsIncluded: number;
    relationsIncluded: number;
    bestiaryIncluded: number;
    transcriptEntries: number;
    estimatedChars: number;
    fogOfWarEnforced: boolean;
  };
}

function normalizeForMatch(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

const GENERIC_LOCATION_WORDS = new Set([
  'para', 'como', 'pelo', 'pela', 'entre', 'sobre', 'sede', 'base', 'ilha', 'torre',
  'mansao', 'instituto', 'edificio', 'escritorio', 'castelo', 'centro', 'complexo',
  'reino', 'local', 'sala', 'area', 'zona', 'cidade', 'floresta', 'estrada', 'galpao',
  'navio', 'shopping', 'escola', 'estacao', 'laboratorio', 'laboratorios', 'subterranea',
  'noturna', 'secreta', 'esconderijo', 'fortaleza', 'santuario', 'tuneis', 'docas', 'patio',
  'clube', 'campo', 'casa', 'hotel', 'praca', 'avenida', 'bairro', 'mundo',
  'azul', 'azulada', 'azulado', 'vermelha', 'vermelho', 'negra', 'negro', 'branca', 'branco',
  'verde', 'cinza', 'escura', 'escuro', 'leste', 'oeste', 'norte', 'sul', 'agua', 'lago',
  'mata', 'terra', 'jardim', 'setor', 'bloco', 'andar', 'nivel',
]);

export function findMentionedOffScreenLocations<T extends { id: string; name: string }>(
  allLocations: T[],
  activeLocId: string | undefined,
  recentTexts: string[]
): T[] {
  const haystack = normalizeForMatch(recentTexts.join(' \n '));
  if (!haystack.trim()) return [];

  const matched: T[] = [];
  for (const loc of allLocations) {
    if (activeLocId && loc.id === activeLocId) continue;
    const fullName = normalizeForMatch(loc.name);
    const baseName = fullName.split('(')[0].trim();
    const rawTokens = baseName
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 4 && !GENERIC_LOCATION_WORDS.has(t));
    const allBaseTokens = baseName.split(/[^a-z0-9]+/).filter((t) => t.length >= 4);

    let isMentioned = false;
    if (fullName.length >= 5 && haystack.includes(fullName)) {
      isMentioned = true;
    } else if (baseName.length >= 5 && haystack.includes(baseName)) {
      isMentioned = true;
    } else if (rawTokens.length >= 2) {
      isMentioned = rawTokens.slice(0, 2).every((tok) => new RegExp(`\\b${tok}\\b`).test(haystack));
    } else if (rawTokens.length === 1 && rawTokens[0].length >= 6) {
      isMentioned = new RegExp(`\\b${rawTokens[0]}\\b`).test(haystack);
    } else if (allBaseTokens.length >= 2) {
      // Handles names composed of generic words like "estrada noturna" or "floresta russa" only when adjacent (never scattered across unrelated turns!)
      isMentioned = new RegExp(`\\b${allBaseTokens[0]}\\s+${allBaseTokens[1]}\\b`).test(haystack);
    }

    if (isMentioned) {
      matched.push(loc);
      if (matched.length >= 2) break; // keep prompt lean
    }
  }
  return matched;
}

const GENERIC_BESTIARY_WORDS = new Set([
  ...GENERIC_LOCATION_WORDS,
  'soldado', 'soldados', 'agente', 'agentes', 'guarda', 'guardas', 'guerreiro', 'guerreiros',
  'guerreira', 'guerreiras', 'capanga', 'capangas', 'tropa', 'tropas', 'forca', 'forcas',
  'grupo', 'grupos', 'imperio', 'reino', 'comum', 'comuns', 'elite', 'menor', 'menores',
  'teste', 'campo', 'assalto', 'ataque', 'defesa', 'urbano', 'urbanos', 'submundo',
  'projeto', 'programa', 'ordem', 'circulo', 'interno', 'global', 'nova', 'york',
  'comunidade', 'industrias', 'governo', 'cruzada', 'dupla', 'faccao', 'mutante', 'mutantes',
  'soltos', 'herois', 'aluguel', 'filhas', 'vigilantes', 'poderosos', 'perdidos', 'fronteiras',
  'saqueador', 'saqueadores', 'rebelde', 'rebeldes', 'pirata', 'piratas', 'espacial', 'espaciais',
  'porto', 'recruta', 'academia', 'drone', 'drones', 'gangue', 'gangues', 'becos', 'reporteres',
  'fotografos', 'cientista', 'traje', 'mercenario', 'mercenarios', 'blindado', 'automatos',
  'infiltrador', 'feiticeiro', 'acolito', 'tribo', 'armada', 'imperial', 'comando', 'comandos',
  'morte', 'subguardiao', 'caca', 'estelar', 'abordagem', 'contrabandistas', 'demonio', 'hordas',
  'senhores', 'misticos', 'sombrios', 'sombria', 'ciencia', 'terrorismo', 'espionagem',
  'conspiracao', 'campeoes', 'trono', 'dominio', 'insurreicao', 'rivais', 'ameacas',
  'independente', 'independentes', 'tarefa', 'laminas', 'departamento', 'exilados',
  'civil', 'civis', 'raso', 'choque', 'ilusorios', 'prototipo', 'apicultor', 'superviloes',
  'sindicato', 'crime', 'terror', 'negra', 'negro', 'infernal', 'inferno', 'real', 'alto', 'alta',
  'ruas', 'mais', 'muito', 'esse', 'essa', 'este', 'esta', 'aqui', 'onde', 'tudo', 'nada', 'cada',
  'celula', 'corte', 'horda', 'possivel', 'possiveis', 'futuros', 'general', 'barao', 'doutor',
  'professor', 'senhor', 'lady', 'william', 'wilson', 'justin', 'thunderbolt',
]);

export function findRelevantBestiaryEntries<
  TBestiary extends { id: string; name: string; factionId: string },
  TFaction extends { id: string; name: string; minionIds?: string[] },
>(
  bestiary: TBestiary[],
  factions: TFaction[],
  contextTexts: string[],
  maxEntries = 8
): TBestiary[] {
  if (bestiary.length === 0) return [];
  const rawJoined = contextTexts.filter(Boolean).join(' \n ');
  const haystack = normalizeForMatch(rawJoined).replace(/\b([a-z])\.([a-z])\.([a-z])(?:\.([a-z]))?(?:\.([a-z]))?(?:\.([a-z]))?\.?\b/g, (_m, ...g) =>
    g.slice(0, 6).filter(Boolean).join('')
  );
  if (!haystack.trim()) return [];

  const factionById = new Map(factions.map((f) => [f.id, f]));
  const matched: TBestiary[] = [];

  const extractDistinctiveTokens = (label: string): string[] =>
    normalizeForMatch(label)
      .replace(/\b([a-z])\.([a-z])\.([a-z])(?:\.([a-z]))?(?:\.([a-z]))?(?:\.([a-z]))?\.?\b/g, (_m, ...g) =>
        g.slice(0, 6).filter(Boolean).join('')
      )
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 4 && !GENERIC_BESTIARY_WORDS.has(t));

  for (const entry of bestiary) {
    const linkedFactions: TFaction[] = [];
    if (entry.factionId && factionById.has(entry.factionId)) {
      linkedFactions.push(factionById.get(entry.factionId)!);
    }
    for (const f of factions) {
      if (f.minionIds?.includes(entry.id) && !linkedFactions.includes(f)) {
        linkedFactions.push(f);
      }
    }

    const entryNorm = normalizeForMatch(entry.name);
    const entryBase = entryNorm.split('(')[0].trim();

    let isMatch = false;
    if (entryNorm.length >= 5 && haystack.includes(entryNorm)) {
      isMatch = true;
    } else if (entryBase.length >= 5 && haystack.includes(entryBase)) {
      isMatch = true;
    }

    if (!isMatch) {
      const candidateTokens = new Set<string>(extractDistinctiveTokens(entry.name));
      for (const fac of linkedFactions) {
        const facNorm = normalizeForMatch(fac.name);
        const facBase = facNorm.split('(')[0].trim();
        if (facBase.length >= 5 && haystack.includes(facBase)) {
          isMatch = true;
          break;
        }
        for (const tok of extractDistinctiveTokens(fac.name)) {
          candidateTokens.add(tok);
        }
      }

      if (!isMatch) {
        for (const tok of candidateTokens) {
          if (new RegExp(`\\b${tok}\\b`).test(haystack)) {
            isMatch = true;
            break;
          }
        }
      }
    }

    if (isMatch) {
      matched.push(entry);
      if (matched.length >= maxEntries) break;
    }
  }

  return matched;
}

const GENERIC_CHARACTER_WORDS = new Set([
  ...GENERIC_BESTIARY_WORDS,
  'homem', 'mulher', 'garota', 'garoto', 'menina', 'menino', 'jovem', 'coisa', 'thing',
  'estrela', 'guerra', 'aranha', 'gorila', 'pantera', 'ferro', 'gelo', 'fogo', 'prata',
  'ouro', 'verde', 'azul', 'vermelha', 'vermelho', 'branca', 'branco', 'preta', 'preto',
  'cinza', 'fantasma', 'motoqueiro', 'cavaleiro', 'justiceiro', 'demolidor', 'invisivel',
  'fantastico', 'estranho', 'destino', 'rainha', 'principe', 'princesa', 'imperatriz',
  'imperador', 'capitao', 'capitana', 'major', 'coronel', 'sargento', 'tenente', 'agente',
  'mestre', 'mago', 'bruxa', 'feiticeira', 'magia', 'sombra', 'noite', 'noturno', 'invernal',
  'jaqueta', 'amarela', 'formiga', 'vespa', 'viuva', 'gaviao', 'arqueiro', 'tocha', 'humana',
  'humano', 'soldado', 'letal', 'samurai', 'dentes', 'sabre', 'garra', 'sonica', 'cabeca',
  'martelo', 'campeao', 'imortal', 'tentaculo', 'diretor', 'prototipo', 'identificado',
  'limpeza', 'tecnico', 'estatua', 'misterioso', 'constructo', 'rede', 'eletrica', 'black',
  'white', 'silver', 'iron', 'captain', 'doctor', 'master', 'lord', 'king', 'queen', 'star',
  'super', 'dark', 'moon', 'night', 'winter', 'man', 'woman', 'girl', 'boy', 'the', 'from',
  'with', 'para', 'como', 'sobre', 'entre',
]);

export function findMentionedOffScreenCharacters<T extends { id: string; name: string }>(
  allCharacters: T[],
  presentIds: Set<string>,
  recentTexts: string[],
  presentCharacters: Array<{ id: string; name: string }> = []
): T[] {
  const haystack = normalizeForMatch(recentTexts.join(' \n '));
  if (!haystack.trim()) return [];

  // Collect first/nick tokens of characters ALREADY present in the scene so e.g. mentioning "Hank"
  // when Hank McCoy is present does NOT pull in off-screen "Henry 'Hank' Pym".
  const presentNameTokens = new Set<string>();
  for (const pc of presentCharacters) {
    for (const tok of normalizeForMatch(pc.name).split(/[^a-z0-9]+/)) {
      if (tok.length >= 4) presentNameTokens.add(tok);
    }
  }

  const matched: T[] = [];
  for (const ch of allCharacters) {
    if (presentIds.has(ch.id)) continue;
    const fullName = normalizeForMatch(ch.name);
    const baseName = fullName.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
    const baseTokens = baseName
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 4 && !GENERIC_CHARACTER_WORDS.has(t));
    const allDistinctiveTokens = fullName
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 5 && !GENERIC_CHARACTER_WORDS.has(t) && !presentNameTokens.has(t));

    // Check explicit parenthetical aliases (e.g. "Homem-Aranha", "Magneto", "Doutor Destino") as whole phrases
    const parenAliases = (fullName.match(/\(([^)]+)\)/g) ?? [])
      .flatMap((m) => m.slice(1, -1).split('/'))
      .map((s) => s.trim())
      .filter((s) => s.length >= 5 && !GENERIC_CHARACTER_WORDS.has(s));

    let isMentioned = false;
    if (fullName.length >= 5 && haystack.includes(fullName)) {
      isMentioned = true;
    } else if (baseName.length >= 5 && haystack.includes(baseName)) {
      isMentioned = true;
    } else if (parenAliases.some((al) => new RegExp(`\\b${al.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&')}\\b`).test(haystack))) {
      isMentioned = true;
    } else if (baseTokens.length >= 2) {
      // Match if at least 2 base name tokens appear (e.g. "peter" + "parker"), or 1 unambiguous surname/token >= 5 not shared with present cast
      const hits = baseTokens.filter((tok) => new RegExp(`\\b${tok}\\b`).test(haystack));
      if (hits.length >= 2) {
        isMentioned = true;
      } else if (hits.length === 1 && hits[0].length >= 5 && !presentNameTokens.has(hits[0])) {
        isMentioned = true;
      }
    } else if (allDistinctiveTokens.length >= 1) {
      isMentioned = allDistinctiveTokens.some((tok) => new RegExp(`\\b${tok}\\b`).test(haystack));
    }

    if (isMentioned) {
      matched.push(ch);
      if (matched.length >= 6) break; // cap off-screen hydration to keep prompt lean
    }
  }
  return matched;
}

// Project only scene fields below. Also redact literal copies of private notes in public text.
// This cannot detect paraphrases in generated prose or player-authored lore.
export function filterPrivate(text: string, season: Season, episode: Episode) {
  const privateText = [season.endGoal, season.endCondition, season.directorNotes, episode.directorSecretNotes,
    ...season.plotSeeds.flatMap(s => [s.title, s.description])];
  for (const value of privateText) {
    const token = value?.trim();
    if (!token || token.length < 3) continue;
    const escaped = token.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&');
    text = text.replace(new RegExp(escaped, 'giu'), '[reservado]');
  }
  return text;
}

export function buildNarratorContextPack(
  snapshot: CampaignSnapshot,
  seasonId: string,
  arcId: string,
  episodeId: string,
  transcript: TranscriptEntry[],
  previousEpisodeSummaries: Array<{ title: string; summary: string }>,
  activeEpisodeSummary = '',
  chronicle?: NarrativeChronicle
): NarratorContextPack {
  const seasonEntry = snapshot.seasons.find((s) => s.season.id === seasonId);
  if (!seasonEntry) throw new Error(`Season não encontrada: ${seasonId}`);
  const arcEntry = seasonEntry.arcs.find((a) => a.arc.id === arcId);
  if (!arcEntry) throw new Error(`Arco não encontrado: ${arcId}`);
  const episode = arcEntry.episodes.find((e) => e.id === episodeId);
  if (!episode) throw new Error(`Episódio não encontrado: ${episodeId}`);

  const activeLocId = episode.featuredLocationId || snapshot.worldState.activeLocationId;
  const activeLocation = snapshot.locations.find((l) => l.id === activeLocId) ?? snapshot.locations[0];
  const recentTurnTexts = transcript.slice(-4).map((t) => t.content);
  const mentionedLocations = snapshot.locations.filter(
    (l) => !activeLocation || l.id !== activeLocation.id
  );
  const hydratedOffScreenLocations =
    mentionedLocations.length > 0
      ? mentionedLocations.slice(0, 2)
      : findMentionedOffScreenLocations(snapshot.locations, activeLocation?.id, recentTurnTexts);

  const relevantChars = snapshot.characters.filter(
    (c) =>
      episode.featuredCharacterIds.includes(c.id) ||
      (activeLocation && c.currentLocationId === activeLocation.id && c.status !== 'dead')
  );
  const includedChars =
    relevantChars.length > 0
      ? relevantChars
      : snapshot.characters.filter((c) => c.status !== 'dead').slice(0, 6);
  const presentIds = new Set(['player', ...includedChars.map((c) => c.id)]);

  // On-Demand Dynamic Mention Retrieval: scan last 4 turns for any off-screen NPC mentioned in dialogue!
  const mentionedOffScreenChars = findMentionedOffScreenCharacters(
    snapshot.characters.filter((c) => c.status !== 'dead'),
    presentIds,
    recentTurnTexts,
    includedChars
  );
  const allRelevantEntityIds = new Set([
    ...presentIds,
    ...mentionedOffScreenChars.map((c) => c.id),
  ]);

  // Active Cast Subgraph + On-Demand Mentioned Edges:
  // Loads relations among present actors AND between present/mentioned off-screen actors!
  const relevantRelations = snapshot.relations.relations.filter(
    (r) => allRelevantEntityIds.has(r.fromId) && allRelevantEntityIds.has(r.toId)
  );
  const fallbackRelations =
    relevantRelations.length > 0
      ? relevantRelations
      : snapshot.relations.relations
          .filter((r) => allRelevantEntityIds.has(r.fromId) || allRelevantEntityIds.has(r.toId))
          .slice(0, 12);

  const customResEntries = Object.entries(snapshot.player.customResources ?? {});
  const customResText =
    customResEntries.length > 0
      ? ` | Recursos Extras: ${customResEntries.map(([k, v]) => `${k} ${v.current}/${v.max}`).join(', ')}`
      : '';

  const bioAppearanceLine = (() => {
    const bio = snapshot.player.biography?.trim() ?? '';
    if (!bio) return '';
    const firstPara = bio.split(/\r?\n\s*\r?\n/)[0]?.replace(/\s+/g, ' ').trim() ?? '';
    return firstPara ? firstPara.slice(0, 320) : '';
  })();

  const playerCoreLine =
    snapshot.player.system === 'lite_dnd'
      ? `Protagonista: ${snapshot.player.name} (${snapshot.player.archetype} Nv.${snapshot.player.level}) | PV ${snapshot.player.hp.current}/${snapshot.player.hp.max} | CA ${snapshot.player.ac} | Atributos: ${Object.entries(snapshot.player.attributes).map(([k, v]) => `${k} ${v}`).join(', ')}${customResText} | Condições: ${snapshot.player.conditions.join(', ') || 'Nenhuma'} | Inventário: ${snapshot.player.inventory.join(', ') || 'Vazio'}`
      : `Protagonista: ${snapshot.player.name} ("${snapshot.player.codename}" — ${snapshot.player.archetype}) | Atributos: ${Object.entries(snapshot.player.attributes).map(([k, v]) => `${k} ${v.current}/${v.max}`).join(', ')} | ${snapshot.ruleSystem.powerDiceLabel}: ${snapshot.player.powers.map((p) => `${p.name} (${p.dice}d6)`).join(', ') || 'Nenhum'} | Stress: ${snapshot.player.stress} | Pontos Heroicos: ${snapshot.player.heroPoints}${customResText} | Condições: ${snapshot.player.conditions.join(', ') || 'Nenhuma'} | Inventário: ${snapshot.player.inventory.join(', ') || 'Vazio'}`;

  const playerDiaryEntries = snapshot.player.diary ?? [];
  const playerLatestMemories = (snapshot.player.latestDayMemories ?? []).filter((m) => m.trim());
  const playerDiaryLines: string[] = [];
  if (playerDiaryEntries.length > 0) {
    const recentDiary = playerDiaryEntries.slice(-7);
    playerDiaryLines.push(
      `- **Diário do Protagonista (Resumo por Dia):**`,
      ...recentDiary.map((d) => `  • [${d.dateLabel}] ${d.summary}`)
    );
  }
  if (playerLatestMemories.length > 0) {
    const dayTag = snapshot.player.latestDayDateLabel?.trim() || (snapshot.player.latestDayNumber ? `Dia ${snapshot.player.latestDayNumber}` : 'Último Dia');
    playerDiaryLines.push(
      `- **Memórias Diretas do Último Dia (${dayTag}):** ${playerLatestMemories.slice(-20).join(' | ')}`
    );
  }

  const playerBlock = [
    playerCoreLine,
    bioAppearanceLine ? `- **Aparência / Perfil:** ${bioAppearanceLine}` : '',
    ...playerDiaryLines,
  ]
    .filter(Boolean)
    .join('\n');

  const loreDocs = snapshot.lore.filter((l) => l.includeInNarrator).slice(0, 6);
  const customModules = snapshot.ruleSystem.ruleModules ?? [];

  // Scheduled Calendar Events:
  // - Events due on the episode's active day window (or overdue pending) ALWAYS surface with a serious warning (including secret events, since the day has arrived!).
  // - Future events only surface as gentle reminders if visibility === 'public' (strict Fog-of-War on 'secret' events!).
  const dayRange = extractDayRangeFromTimeframe(snapshot.timeline, episode.timeframe);
  const pendingScheduled = (snapshot.timeline.scheduledEvents ?? []).filter((e) => e.status === 'pending');
  const dueTodayEvents = pendingScheduled.filter((e) => {
    const resolved = resolveScheduledEventTiming(snapshot.timeline, e);
    return resolved.targetDay <= dayRange.maxDay;
  });
  const upcomingPublicEvents = pendingScheduled.filter((e) => {
    if (e.visibility === 'secret') return false;
    const resolved = resolveScheduledEventTiming(snapshot.timeline, e);
    return resolved.targetDay > dayRange.maxDay;
  });

  const formatScheduledLine = (e: (typeof pendingScheduled)[number], includeCountdown: boolean) => {
    const resolved = resolveScheduledEventTiming(snapshot.timeline, e);
    const dateLabel = resolved.targetDateISO ? `${formatBrDate(resolved.targetDateISO)} (Dia ${resolved.targetDay})` : `Dia ${resolved.targetDay}`;
    const timePart = e.targetTime ? ` às ${e.targetTime}` : '';
    const locPart = e.locationName ? ` · Local: ${e.locationName}` : '';
    const prioTag = e.priority === 'mandatory' ? 'OBRIGATÓRIO' : 'OPCIONAL';
    const daysLeft = getScheduledEventDaysUntil(snapshot.timeline, resolved, dayRange.minDay);
    const countdown =
      includeCountdown && daysLeft !== null
        ? daysLeft === 1
          ? ' (amanhã)'
          : ` (faltam ${daysLeft} dias)`
        : '';
    return `- **[${prioTag}] ${e.title}** · ${dateLabel}${timePart}${countdown}${locPart}${e.description ? ` — ${e.description}` : ''}`;
  };

  // NOTE: Intentionally excludes season.endGoal, plotSeeds, future arcs, and episode.directorSecretNotes!
  // ORDERING FOR GPU KV-CACHE STABILITY:
  // Static/episode-wide blocks come FIRST (so llama-server reuses the GPU KV Cache prefix across turns);
  // turn-volatile / on-demand blocks (off-screen mentions, on-demand bestiary, dynamic relations) come LAST.
  const sections: string[] = [
    `# PACOTE DE CONTEXTO DO PRESENTE (FOG-OF-WAR ATIVO)`,
    ...(dueTodayEvents.length > 0
      ? [
          `## ⚠️ AVISO SÉRIO — EVENTOS AGENDADOS PARA HOJE (SIGA OBRIGATORIAMENTE!)`,
          `> ATENÇÃO NARRATOR: Estes eventos estão marcados no calendário da campanha para acontecer HOJE (ou pendentes imediatos). Conduza a narrativa para que eles aconteçam de forma natural dentro deste episódio, respeitando horário, local e consequências reais — NÃO ignore nem esqueça!`,
          ...dueTodayEvents.map((e) => formatScheduledLine(e, false)),
          ``,
        ]
      : []),
    `## Episódio Atual (Sem Spoilers de Arcos Futuros)`,
    `- **Campanha:** ${snapshot.meta.name} | Universo: ${snapshot.meta.universe} (${snapshot.meta.genre})`,
    `- **Sistema de Regras:** ${snapshot.ruleSystem.name}`,
    `- **Arco atual:** ${arcEntry.arc.number}`,
    `- **Episódio ${episode.number}:** ${episode.title}`,
    `- **TEMA CENTRAL DO EPISÓDIO:** ${episode.centralTheme}`,
    `- **TIMEFRAME ESTRITO:** ${episode.timeframe.startTime} até ${episode.timeframe.endLimit} (${episode.timeframe.durationLabel})`,
    `- **Situação Imediata (Sem Plot Armor):** ${episode.briefing}`,
    episode.focusBeats.length > 0 ? `- **Elementos Presentes na Cena:** ${episode.focusBeats.join(' | ')}` : '',
    customModules.length > 0
      ? `- **Módulos Extras de Regras Ativos:** ${customModules.map((m) => `${m.title}: ${m.description}`).join(' ; ')}`
      : '',
  ];

  if (snapshot.meta.worldHistory && snapshot.meta.worldHistory.length > 0) {
    sections.push(
      ``,
      `## História Pré-Campanha (Acontecimentos Anteriores que Moldam Relações)`,
      ...snapshot.meta.worldHistory
        .slice(0, 8)
        .map(
          (h) =>
            `- [${h.dateLabel}] **${h.title}**: ${h.description}${h.relationshipImpact ? ` (Impacto: ${h.relationshipImpact})` : ''}`
        )
    );
  }

  if (loreDocs.length > 0) {
    sections.push(
      ``,
      `## Contexto & Lore de Referência do Universo (${snapshot.meta.universe})`,
      ...loreDocs.map((d) => `### ${d.title} [${d.category}]\n${d.content.slice(0, 1200)}`)
    );
  }

  const trimWithEllipsis = (text: string, limit: number): string =>
    text.length > limit
      ? `${text.slice(0, Math.round(limit * 0.35)).trim()}\n[...]\n${text.slice(-Math.round(limit * 0.65)).trim()}`
      : text;

  if (chronicle) {
    if (chronicle.previousSeasons.length > 0) {
      sections.push(
        ``,
        `## Crônica de Temporadas Anteriores (Resumo Consolidado — SCM)`,
        ...chronicle.previousSeasons.map((s) => `### ${s.title}\n${trimWithEllipsis(s.summary, 6500)}`)
      );
    }
    if (chronicle.olderArcsInSeason.length > 0) {
      sections.push(
        ``,
        `## Arcos Anteriores desta Temporada — Marcos em Tópicos com Datas (SCM)`,
        ...chronicle.olderArcsInSeason.map((a) => `### ${a.title}\n${trimWithEllipsis(a.summary, 3500)}`)
      );
    }
    if (chronicle.previousArcInSeason) {
      sections.push(
        ``,
        `## Resumo Completo do Arco Anterior (SCM)`,
        `### ${chronicle.previousArcInSeason.title}\n${trimWithEllipsis(chronicle.previousArcInSeason.summary, 10500)}`
      );
    }
    if (chronicle.recentEpisodesInArc.length > 0) {
      const recentPrev = chronicle.recentEpisodesInArc.slice(-3);
      sections.push(
        ``,
        `## Passado Canônico (Episódios Anteriores do Arco Atual — SCM)`,
        ...recentPrev.map((s, idx) => {
          const isMostRecent = idx === recentPrev.length - 1;
          const limit = isMostRecent ? 7000 : 3000;
          return `### ${s.title}\n${trimWithEllipsis(s.summary, limit)}`;
        })
      );
    }
  } else if (previousEpisodeSummaries.length > 0) {
    const recentPrev = previousEpisodeSummaries.slice(-3);
    sections.push(
      ``,
      `## Passado Canônico (Episódios Anteriores — SCM)`,
      ...recentPrev.map((s, idx) => {
        const isMostRecent = idx === recentPrev.length - 1;
        const limit = isMostRecent ? 7000 : 3000;
        return `### ${s.title}\n${trimWithEllipsis(s.summary, limit)}`;
      })
    );
  }

  const trimmedActiveSummary = activeEpisodeSummary.trim();
  if (trimmedActiveSummary && transcript.length > 0) {
    const limit = 8000;
    const activeBody =
      trimmedActiveSummary.length > limit
        ? `${trimmedActiveSummary.slice(0, Math.round(limit * 0.35)).trim()}\n[...]\n${trimmedActiveSummary.slice(-Math.round(limit * 0.65)).trim()}`
        : trimmedActiveSummary;
    sections.push(
      ``,
      `## Resumo do Que Já Aconteceu Neste Episódio (Checkpoint SCM — Episódio em Andamento)`,
      activeBody
    );
  }

  sections.push(
    ``,
    `## Estado do Mundo & Continuidade (KEEPER)`,
    `- **Janela do Episódio:** ${episode.timeframe.startTime} → ${episode.timeframe.endLimit} (horário exato atualizado no bloco silencioso <INTERNAL_STATE> ao final do turno)`,
    `- **Continuity Brief:** ${snapshot.worldState.continuityBrief || 'Manter continuidade direta.'}`,
    snapshot.worldState.activeFacts.length > 0
      ? `- **Fatos Já Conhecidos/Ativos:** ${snapshot.worldState.activeFacts.join(' ; ')}`
      : '',
    upcomingPublicEvents.length > 0
      ? `- **Compromissos Futuros Já Combinados no Calendário (NÃO antecipe nem pule o tempo até lá; apenas saiba que existem):**\n${upcomingPublicEvents
          .slice(0, 6)
          .map((e) => `  ${formatScheduledLine(e, true)}`)
          .join('\n')}`
      : '',
    snapshot.worldState.clocks.filter((c) => c.status === 'active').length > 0
      ? `- **Pressões/Relógios em Andamento:** ${snapshot.worldState.clocks
          .filter((c) => c.status === 'active')
          .map((c) => `${c.name} (${c.current}/${c.max})`)
          .join(' | ')}`
      : '',
    snapshot.worldState.factions.length > 0
      ? `- **Facções & Núcleos Ativos no Mundo:** ${snapshot.worldState.factions
          .slice(0, 8)
          .map(
            (f) =>
              `${f.name} [${f.kind}, postura=${f.stanceTowardPlayer}, poder=${f.power}/10]: ${f.reactionToPlayer || f.currentActivity || f.currentGoal}`
          )
          .join(' ; ')}`
      : '',
    snapshot.worldState.worldTurns.length > 0
      ? `- **Último Boletim do Universo (Notícias Recentes):** ${snapshot.worldState.worldTurns[0].headline} — ${snapshot.worldState.worldTurns[0].events
          .slice(0, 4)
          .map((e) => `${e.actorName}: ${e.title}`)
          .join(' | ')}`
      : '',
    ``,
    `## Protagonista`,
    playerBlock,
    ``,
    `## Local Atual (Sem Segredos Privados do Local — Fog-of-War)`,
    activeLocation
      ? (() => {
          const subs = activeLocation.subLocations ?? [];
          // Keep the full room directory in a fixed deterministic order so GPU KV Cache stays warm across room changes!
          const subDirectoryBlock =
            subs.length > 0
              ? [
                  `### Planta / Sub-Locais de ${activeLocation.name} (use estes detalhes reais sempre que o protagonista se mover pela área!)`,
                  ...subs.map((s) => {
                    const wing = s.floorOrWing ? ` [${s.floorOrWing}]` : '';
                    const props = s.notableObjects.length > 0 ? ` · Objetos: ${s.notableObjects.join(', ')}` : '';
                    const state = s.currentState ? ` · Agora: ${s.currentState}` : '';
                    const occ = s.typicalOccupants.length > 0 ? ` · Frequente: ${s.typicalOccupants.join(', ')}` : '';
                    return `- **${s.name}**${wing} (${LOCATION_ACCESS_LABELS[s.accessLevel]}): ${s.description}${s.atmosphere ? ` Clima: ${s.atmosphere}` : ''}${props}${state}${occ}`;
                  }),
                ]
                  .filter(Boolean)
                  .join('\n')
              : '';
          return [
            `**${activeLocation.name}** (${activeLocation.region || 'Região'}) [${LOCATION_SCOPE_LABELS[activeLocation.scope ?? 'canonical']} | ${LOCATION_CATEGORY_LABELS[activeLocation.category ?? 'other']} | Acesso: ${LOCATION_ACCESS_LABELS[activeLocation.accessLevel ?? 'public']} | Status: ${LOCATION_STATUS_LABELS[activeLocation.status ?? 'intact']}]`,
            activeLocation.controlledBy ? `- **Controlado por:** ${activeLocation.controlledBy}` : '',
            `- **Descrição:** ${activeLocation.description}`,
            activeLocation.atmosphere ? `- **Atmosfera / Clima:** ${activeLocation.atmosphere}` : '',
            `- **Estado Atual:** ${activeLocation.currentState}`,
            activeLocation.features && activeLocation.features.length > 0 && subs.length === 0
              ? `- **Features & Elementos Táticos/Ambientais:** ${activeLocation.features.join(' | ')}`
              : '',
            subDirectoryBlock,
            activeLocation.hiddenCues
              ? `- **Pistas Ambientais Observáveis (Descreva apenas os indícios físicos — NUNCA revele o segredo oculto):** ${activeLocation.hiddenCues}`
              : '',
            activeLocation.notableFacts.length > 0
              ? `- **Fatos Conhecidos:** ${activeLocation.notableFacts.slice(-8).join('; ')}`
              : '',
          ]
            .filter(Boolean)
            .join('\n');
        })()
      : 'Local não especificado.',
    ``,
    `## Fichas de Atuação dos NPCs Presentes (Sem Plot Armor — Atue fielmente como cada card!)`,
    includedChars.length > 0
      ? includedChars
          .map((c) => {
            const resolvedLvl = resolveThreatLevel(c);
            const tlMeta = resolvedLvl ? THREAT_LEVEL_META[resolvedLvl] : null;
            const conStat = c.stats
              ? Object.entries(c.stats).find(([k]) => k.toLowerCase().includes('const') || k.toLowerCase().includes('vigor'))?.[1]
              : undefined;
            const reqSucc = resolvedLvl ? computeRequiredSuccesses(resolvedLvl, conStat) : null;
            const yzeFmt = tlMeta ? (tlMeta.yzeModifier >= 0 ? `+${tlMeta.yzeModifier}` : `${tlMeta.yzeModifier}`) : '';
            const statsLine =
              c.stats && Object.keys(c.stats).length > 0
                ? `- **Atributos Assimétricos (Escala 1–10 — respeite pontos fortes e brechas!):** ${Object.entries(c.stats)
                    .map(([k, v]) => `${k} ${v} [${getAttributeScaleLabel(k, v)}]`)
                    .join(' · ')}`
                : '';
            const statusLabel = CHARACTER_STATUS_LABELS[c.status ?? 'active'] ?? c.status;
            const subLabel = c.subStatus && c.subStatus !== 'available' ? CHARACTER_SUBSTATUS_LABELS[c.subStatus] : '';
            const statusSummary = [statusLabel, subLabel, c.subStatusNote?.trim()].filter(Boolean).join(' · ');
            const lines = [
              `### ${c.name} (id: "${c.id}" | status: ${statusSummary} | papel: ${c.role})`,
              tlMeta && resolvedLvl
                ? `- **Nível de Ameaça:** ${tlMeta.label} (${snapshot.meta.system === 'hero_world_yze' ? `Mod YZE sugerido: ${yzeFmt} · ~${reqSucc} sucesso(s) p/ derrubar` : `CD sugerida: ${tlMeta.dndDc}`}) — ${tlMeta.summary}`
                : '',
              statsLine,
              c.appearance ? `- **Aparência Física:** ${c.appearance}` : '',
              c.personality ? `- **Personalidade:** ${c.personality}` : '',
              c.speechStyle ? `- **Jeito de Falar / Voz:** ${c.speechStyle}` : '',
              c.exampleDialogue ? `- **Exemplos de Fala:** ${c.exampleDialogue}` : '',
              c.powersOrTraits ? `- **Poderes / Habilidades:** ${c.powersOrTraits}` : '',
              c.weaknesses ? `- **Fraquezas:** ${c.weaknesses}` : '',
              c.actingSubtext
                ? `- **Subtexto de Atuação (Atue em gestos/hesitações — NUNCA revele o motivo ao jogador):** ${c.actingSubtext}`
                : '',
              c.goals.length > 0 ? `- **Objetivos imediatos:** ${c.goals.slice(-5).join(' | ')}` : '',
              c.longTermMemorySummary?.trim()
                ? `- **Memória de Longo Prazo (Histórico Antigo):** ${c.longTermMemorySummary.trim()}`
                : '',
              c.mediumTermMemorySummary?.trim()
                ? `- **Memória de Médio Prazo (20 anteriores):** ${c.mediumTermMemorySummary.trim()}`
                : '',
              c.memories.length > 0
                ? `- **Memórias Recentes (Últimas ${Math.min(5, c.memories.length)}):** ${c.memories.slice(-5).join(' | ')}`
                : '',
            ];
            return lines.filter(Boolean).join('\n');
          })
          .join('\n\n')
      : '- Nenhum NPC catalogado nesta cena ainda.'
  );

  // === DYNAMIC / ON-DEMAND TAIL (placed at end of contextPack so turn-to-turn changes do NOT invalidate the static GPU KV-cache prefix above!) ===

  const activeCombatTrackers = (episode.combatTrackers ?? []).filter((t) => t.status !== 'retreated');
  if (activeCombatTrackers.length > 0) {
    sections.push(
      ``,
      `## Placar de Combate Ativo (Contador de Sucessos para Derrubar — OBEDEÇA RIGOROSAMENTE!)`,
      `> REGRA DE COMBATE: Um inimigo só cai ou é derrotado fisicamente quando seus sucessos acumulados atingem o total necessário (ou por fraqueza tática explícita). Se um oponente pesado (ex.: Juggernaut, Hulk) levou 2/12 sucessos, ele sente o impacto mas CONTINUA lutando e avançando!`,
      ...activeCombatTrackers.map((t) => {
        const pct = Math.round((t.currentSuccesses / t.requiredSuccesses) * 100);
        const stateTag =
          t.status === 'defeated' || t.currentSuccesses >= t.requiredSuccesses
            ? 'DERROTADO / FORA DE COMBATE'
            : t.status === 'staggered' || pct >= 50
              ? 'ABALADO / FERIDO (ainda de pé)'
              : 'ATIVO / DE PÉ (segue pressionando)';
        const conLabel = t.constitution ? ` · CON ${t.constitution}` : '';
        const noteLabel = t.notes.trim() ? ` | Nota tática: ${t.notes.trim()}` : '';
        return `- **${t.name}** [Tier ${t.threatLevel}/10${conLabel}]: **${t.currentSuccesses}/${t.requiredSuccesses} sucessos** (${stateTag})${noteLabel}`;
      })
    );
  }

  if (hydratedOffScreenLocations.length > 0) {
    sections.push(
      ``,
      `## Locais Mencionados / Destinos na Memória (Carregados Sob Demanda — Sem Segredos Privados)`,
      `> Estes locais existem na memória da campanha e foram mencionados recentemente. Use estes detalhes reais caso os personagens falem sobre eles ou se desloquem até lá (respeitando tempo de deslocamento realista e informando o nome do local em <SCENE_STATE> ao chegarem).`,
      ...hydratedOffScreenLocations.map((loc) => {
        const subs = (loc.subLocations ?? [])
          .slice(0, 6)
          .map((s) => `${s.name}${s.floorOrWing ? ` (${s.floorOrWing})` : ''}`)
          .join(', ');
        return [
          `- **${loc.name}** (id: "${loc.id}" | ${loc.region || 'Região'} | Acesso: ${LOCATION_ACCESS_LABELS[loc.accessLevel ?? 'public']} | Status: ${LOCATION_STATUS_LABELS[loc.status ?? 'intact']}): ${loc.description}`,
          loc.atmosphere ? `  Atmosfera: ${loc.atmosphere}` : '',
          loc.currentState ? `  Estado atual: ${loc.currentState}` : '',
          subs ? `  Salas/Ambientes: ${subs}` : '',
          loc.hiddenCues ? `  Pistas observáveis: ${loc.hiddenCues}` : '',
        ]
          .filter(Boolean)
          .join('\n');
      })
    );
  }

  if (mentionedOffScreenChars.length > 0) {
    sections.push(
      ``,
      `## Personagens Mencionados na Conversa (FORA DE CENA — Carregados Sob Demanda)`,
      `> ATENÇÃO: Estes NPCs NÃO estão fisicamente na sala agora. NÃO teleporte eles para a cena sem causa lógica/temporal — use estes dados apenas para que os personagens presentes falem sobre eles com 100% de coerência!`,
      ...mentionedOffScreenChars.map((c) => {
        const statusTxt = [
          CHARACTER_STATUS_LABELS[c.status ?? 'active'] ?? c.status,
          c.subStatus && c.subStatus !== 'available' ? CHARACTER_SUBSTATUS_LABELS[c.subStatus] : '',
          c.subStatusNote?.trim(),
        ]
          .filter(Boolean)
          .join(' · ');
        return `- **[FORA DE CENA] ${c.name}** [${statusTxt}] (${c.role} | Último local: ${c.currentLocationId || 'Desconhecido'}): ${c.personality || c.appearance.slice(0, 140)}. Memórias recentes: ${c.memories.slice(-2).join(' | ') || '—'}`;
      })
    );
  }

  // On-Demand Bestiary: only hydrate troops/mooks relevant to the current episode, active location, or recent 6 turns!
  const bestiaryContextTexts = [
    episode.title,
    episode.centralTheme,
    episode.briefing,
    ...episode.focusBeats,
    activeLocation?.name ?? '',
    activeLocation?.controlledBy ?? '',
    activeLocation?.currentState ?? '',
    ...transcript.slice(-6).map((t) => t.content),
  ];
  const relevantBestiary = findRelevantBestiaryEntries(
    snapshot.worldState.bestiary ?? [],
    snapshot.worldState.factions,
    bestiaryContextTexts,
    8
  );
  if (relevantBestiary.length > 0) {
    const factionNameById = new Map(snapshot.worldState.factions.map((f) => [f.id, f.name]));
    const factionNamesForMook = (mookId: string, directFactionId: string): string => {
      const names = new Set<string>();
      if (directFactionId && factionNameById.has(directFactionId)) {
        names.add(factionNameById.get(directFactionId)!);
      }
      for (const f of snapshot.worldState.factions) {
        if (f.minionIds?.includes(mookId)) names.add(f.name);
      }
      return names.size > 0 ? Array.from(names).join(', ') : 'Independente / Geral';
    };
    sections.push(
      ``,
      `## Bestiário de Capangas & Tropas Relevantes (Carregado Sob Demanda — Use para inimigos básicos sem precisar criar fichas de NPC!)`,
      ...relevantBestiary.map((b) => {
        const tm = THREAT_TIER_META[b.threatTier];
        const yzeMod = b.yzeModifierHint ?? tm.yzeModifier;
        const modStr =
          snapshot.meta.system === 'hero_world_yze'
            ? `Mod YZE: ${yzeMod >= 0 ? `+${yzeMod}` : yzeMod}`
            : `CD: ${tm.dndDc}`;
        const facLabel = factionNamesForMook(b.id, b.factionId);
        return `- **${b.name}** [${tm.label} | ${modStr} | Facção: ${facLabel}] — ${b.role}. ${b.equipmentOrPowers ? `Equip./Poderes: ${b.equipmentOrPowers}. ` : ''}${b.tactics ? `Tática: ${b.tactics}. ` : ''}${b.weaknesses ? `Fraqueza: ${b.weaknesses}.` : ''}`;
      })
    );
  }

  if (fallbackRelations.length > 0) {
    const prioritizedRelations = [...fallbackRelations]
      .sort((a, b) => {
        const aPlayer = a.fromId === 'player' || a.toId === 'player' ? 1 : 0;
        const bPlayer = b.fromId === 'player' || b.toId === 'player' ? 1 : 0;
        if (aPlayer !== bPlayer) return bPlayer - aPlayer;
        const score = (r: typeof a) =>
          Math.abs(r.affinity ?? 0) + Math.abs(r.trust ?? 0) + (r.tension ?? 0) + (r.attachment ?? 0);
        return score(b) - score(a);
      })
      .slice(0, 22);
    const nameById = new Map<string, string>([
      ['player', snapshot.player.name],
      ...snapshot.characters.map((c) => [c.id, c.name] as [string, string]),
    ]);
    sections.push(
      ``,
      `## Dinâmica Interpessoal dos Atores do Episódio (6 Eixos & Arquétipos Únicos — Considere desde o início!)`,
      ...prioritizedRelations.map((r) => {
        const profile = computeRelationProfile(r);
        const fromName = nameById.get(r.fromId) ?? r.fromId;
        const toName = nameById.get(r.toId) ?? r.toId;
        const tagsStr = profile.uniqueTags.length > 0 ? ` · ${profile.uniqueTags.join(', ')}` : '';
        const fmt = (n: number) => (n >= 0 ? `+${n}` : `${n}`);
        return `- **${fromName} → ${toName}** [${profile.archetype}${tagsStr} | ${r.label}]: Afinidade ${fmt(r.affinity ?? 0)}, Confiança ${fmt(r.trust)}, Tensão ${r.tension}/10, Temor ${r.fear ?? 0}/10, Respeito ${fmt(r.respect ?? 0)}, Apego ${r.attachment ?? 0}/${profile.attachmentCap}${r.isRomantic ? ' (Romance)' : ''}. ${r.summary}`;
      })
    );
  }

  const contextText = filterPrivate(sections.filter(Boolean).join('\n'), seasonEntry.season, episode);

  return {
    season: seasonEntry.season,
    arc: arcEntry.arc,
    episode,
    contextText,
    stats: {
      charactersIncluded: includedChars.length,
      mentionedOffScreenCharacters: mentionedOffScreenChars.length,
      locationsIncluded: (activeLocation ? 1 : 0) + hydratedOffScreenLocations.length,
      relationsIncluded: fallbackRelations.length,
      bestiaryIncluded: relevantBestiary.length,
      transcriptEntries: transcript.length,
      estimatedChars: contextText.length,
      fogOfWarEnforced: true,
    },
  };
}
