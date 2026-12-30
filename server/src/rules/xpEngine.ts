import crypto from 'node:crypto';
import { z } from 'zod';
import {
  getLiteDnDConstitution,
  getNextDnDLevelThreshold,
  getYzeAttributeUpgradeCost,
  getYzePowerUpgradeCost,
  getYzeSkillUpgradeCost,
  liteDnDHpGainPerLevel,
  liteDnDProficiencyForLevel,
  resolveProgressionMode,
  type AgentModelConfig,
  type PlayerSheet,
  type ProgressionMode,
  type RuleSystemDefinition,
  type XpAwardEntry,
} from '@rps/shared';
import { completeStructuredJson } from '../llm/llmClient.js';

export interface EpisodeXpInput {
  seasonId: string;
  arcId: string;
  episodeId: string;
  episodeTitle: string;
  centralTheme?: string;
  summaryMarkdown: string;
  completedMilestonesInArc?: number;
  playerName: string;
  playerLevel?: number;
  mode: ProgressionMode;
}

const YzeXpQuestionSchema = z.object({
  participated: z.boolean().default(true),
  participatedNote: z.string().default('Concluiu o episódio.'),
  facedRealRisk: z.boolean().default(false),
  facedRealRiskNote: z.string().default(''),
  followedValues: z.boolean().default(false),
  followedValuesNote: z.string().default(''),
  majorDiscoveryOrMastery: z.boolean().default(false),
  majorDiscoveryOrMasteryNote: z.string().default(''),
  extraordinaryFeat: z.boolean().default(false),
  extraordinaryFeatNote: z.string().default(''),
});

const DnDXpEvaluationSchema = z.object({
  combatAndThreatsXp: z.number().int().min(0).max(20000).default(0),
  combatReason: z.string().default(''),
  explorationAndPuzzleXp: z.number().int().min(0).max(10000).default(0),
  explorationReason: z.string().default(''),
  storyAndRoleplayXp: z.number().int().min(0).max(10000).default(0),
  storyReason: z.string().default(''),
});

export function evaluateEpisodeXpDeterministic(input: EpisodeXpInput): XpAwardEntry {
  const text = `${input.episodeTitle}\n${input.centralTheme ?? ''}\n${input.summaryMarkdown}`;
  const lower = text.toLowerCase();
  const now = new Date().toISOString();

  const hasCombatOrRisk = /(combate|luta|emboscad|ferid|queimad|sangue|cerco|tiro|explos|arritmia|constructo|ameaça|infiltra|persegui|derrot|destrui|dano|desmai|colapso|batalh|ataque)/i.test(lower);
  const hasValuesOrBonds = /(proteg|culpa|desculp|promet|sacrif|apoio|confess|amizad|alianç|resgat|ajud|família|medalha|colar|defend|cuid|confianç)/i.test(lower);
  const hasDiscoveryOrMastery = /(descobri|investig|identific|repar|consert|control|estabiliz|bpm|extrai|contenção|auditoria|analis|sensor|engenharia|técnic|neutr|sucesso extraordinário|domínio)/i.test(lower);
  const hasExtraordinary = /(sucesso extraordinário|catastróf|550 bpm|lâmina de plasma|destruiu.*constructo|captur.*núcleo|chefe|boss|nível alfa|sobreviv|crítico|salvou|extração com sucesso)/i.test(lower) || input.summaryMarkdown.length >= 9000;

  if (input.mode === 'yze_questions') {
    const breakdown: string[] = [];
    let xp = 0;

    xp += 1;
    breakdown.push('+1 XP · Participou e concluiu o episódio.');

    if (hasCombatOrRisk) {
      xp += 1;
      breakdown.push('+1 XP · Enfrentou risco real, perigo ou complicação grave.');
    }
    if (hasValuesOrBonds) {
      xp += 1;
      breakdown.push('+1 XP · Agiu conforme seus valores, enfrentou conflito interno ou protegeu aliados.');
    }
    if (hasDiscoveryOrMastery) {
      xp += 1;
      breakdown.push('+1 XP · Conquistou descoberta relevante, marco técnico ou evolução de controle.');
    }
    if (hasExtraordinary) {
      xp += 1;
      breakdown.push('+1 XP · Realizou feito extraordinário ou sobreviveu a uma ameaça crítica.');
    }

    return {
      id: `xp_${input.seasonId}_${input.arcId}_${input.episodeId}`,
      seasonId: input.seasonId,
      arcId: input.arcId,
      episodeId: input.episodeId,
      title: input.episodeTitle,
      amount: xp,
      mode: 'yze_questions',
      breakdown,
      createdAt: now,
    };
  }

  // D&D Episode XP (scaled cleanly by character level without requiring a full monster CR bestiary)
  const level = Math.max(1, input.playerLevel ?? 1);
  const scale = Math.round(100 * (1 + (level - 1) * 0.65));
  const combatXp = hasCombatOrRisk ? Math.round(scale * (hasExtraordinary ? 1.5 : 1.0)) : Math.round(scale * 0.25);
  const explorationXp = hasDiscoveryOrMastery ? Math.round(scale * 0.75) : Math.round(scale * 0.25);
  const storyXp = hasValuesOrBonds ? Math.round(scale * 0.75) : Math.round(scale * 0.5);
  const total = combatXp + explorationXp + storyXp;

  return {
    id: `xp_${input.seasonId}_${input.arcId}_${input.episodeId}`,
    seasonId: input.seasonId,
    arcId: input.arcId,
    episodeId: input.episodeId,
    title: input.episodeTitle,
    amount: total,
    mode: 'dnd_xp',
    breakdown: [
      `+${combatXp} XP · Combates, ameaças e riscos enfrentados (Nv.${level})`,
      `+${explorationXp} XP · Exploração, investigação e obstáculos superados`,
      `+${storyXp} XP · Avanço de história, marcos e interpretação`,
    ],
    createdAt: now,
  };
}

export async function evaluateEpisodeXpWithAgent(
  agentConfig: AgentModelConfig,
  input: EpisodeXpInput
): Promise<XpAwardEntry> {
  if (agentConfig.provider === 'mock' || !input.summaryMarkdown.trim()) {
    return evaluateEpisodeXpDeterministic(input);
  }

  const now = new Date().toISOString();
  const clippedSummary = input.summaryMarkdown.slice(0, 14_000);

  if (input.mode === 'yze_questions') {
    const sysPrompt = [
      'Você é o avaliador oficial de XP da Year Zero Engine (Hero World).',
      'Leia o resumo do episódio e responda às 5 perguntas oficiais (cada "true" vale +1 XP, máximo 5 XP por episódio):',
      '1. participated: O protagonista participou e concluiu o episódio? (quase sempre true)',
      '2. facedRealRisk: Enfrentou perigo real, combate sério, infiltração ou complicação grave?',
      '3. followedValues: Agiu segundo sua motivação/valores, enfrentou conflito interno ou protegeu alguém?',
      '4. majorDiscoveryOrMastery: Conquistou descoberta/marco relevante ou evoluiu técnica/controle de poder?',
      '5. extraordinaryFeat: Realizou feito extraordinário ou sobreviveu a ameaça crítica marcante?',
      'Responda APENAS JSON válido em pt-BR no schema:',
      '{ "participated": boolean, "participatedNote": string, "facedRealRisk": boolean, "facedRealRiskNote": string, "followedValues": boolean, "followedValuesNote": string, "majorDiscoveryOrMastery": boolean, "majorDiscoveryOrMasteryNote": string, "extraordinaryFeat": boolean, "extraordinaryFeatNote": string }',
    ].join('\n');

    const userPrompt = [
      `Protagonista: ${input.playerName}`,
      `Episódio: ${input.episodeTitle}${input.centralTheme ? ` | Tema: ${input.centralTheme}` : ''}`,
      `Resumo do Episódio:\n${clippedSummary}`,
    ].join('\n\n');

    try {
      const res = await completeStructuredJson(
        agentConfig,
        [
          { role: 'system', content: sysPrompt },
          { role: 'user', content: userPrompt },
        ],
        YzeXpQuestionSchema,
        () => ({
          participated: true,
          participatedNote: 'Concluiu o episódio.',
          facedRealRisk: false,
          facedRealRiskNote: '',
          followedValues: false,
          followedValuesNote: '',
          majorDiscoveryOrMastery: false,
          majorDiscoveryOrMasteryNote: '',
          extraordinaryFeat: false,
          extraordinaryFeatNote: '',
        })
      );

      const breakdown: string[] = [];
      let xp = 0;
      const pushQ = (ok: boolean, fallback: string, note: string) => {
        if (!ok) return;
        xp += 1;
        breakdown.push(`+1 XP · ${note.trim() || fallback}`);
      };
      pushQ(res.participated, 'Concluiu o episódio.', res.participatedNote);
      pushQ(res.facedRealRisk, 'Enfrentou risco real ou combate.', res.facedRealRiskNote);
      pushQ(res.followedValues, 'Agiu conforme seus valores ou protegeu aliados.', res.followedValuesNote);
      pushQ(res.majorDiscoveryOrMastery, 'Conquistou marco/descoberta ou domínio de poder.', res.majorDiscoveryOrMasteryNote);
      pushQ(res.extraordinaryFeat, 'Realizou feito extraordinário.', res.extraordinaryFeatNote);

      return {
        id: `xp_${input.seasonId}_${input.arcId}_${input.episodeId}`,
        seasonId: input.seasonId,
        arcId: input.arcId,
        episodeId: input.episodeId,
        title: input.episodeTitle,
        amount: Math.max(1, Math.min(5, xp)),
        mode: 'yze_questions',
        breakdown: breakdown.length > 0 ? breakdown : ['+1 XP · Concluiu o episódio.'],
        createdAt: now,
      };
    } catch {
      return evaluateEpisodeXpDeterministic(input);
    }
  }

  // D&D mode via LLM
  const level = Math.max(1, input.playerLevel ?? 1);
  const sysPrompt = [
    'Você é o avaliador oficial de XP por Episódio para RPG D&D (LiteDnD).',
    `O protagonista está no Nível ${level}. Como não há tabela fixa de CR de monstros, distribua XP justo e equilibrado pelo episódio inteiro (referência: Nv.1 ~150–350 XP/episódio; Nv.2 ~250–500 XP; Nv.3 ~400–800 XP; escale proporcionalmente ao nível).`,
    'Divida em 3 parcelas: combatAndThreatsXp (combates/ameaças superadas), explorationAndPuzzleXp (investigação/obstáculos) e storyAndRoleplayXp (marcos de trama e interpretação).',
    'Responda APENAS JSON válido em pt-BR no schema:',
    '{ "combatAndThreatsXp": number, "combatReason": string, "explorationAndPuzzleXp": number, "explorationReason": string, "storyAndRoleplayXp": number, "storyReason": string }',
  ].join('\n');

  const userPrompt = [
    `Protagonista: ${input.playerName} (Nível ${level})`,
    `Episódio: ${input.episodeTitle}${input.centralTheme ? ` | Tema: ${input.centralTheme}` : ''}`,
    `Resumo do Episódio:\n${clippedSummary}`,
  ].join('\n\n');

  try {
    const res = await completeStructuredJson(
      agentConfig,
      [
        { role: 'system', content: sysPrompt },
        { role: 'user', content: userPrompt },
      ],
      DnDXpEvaluationSchema,
      () => ({
        combatAndThreatsXp: 100,
        combatReason: 'Ameaças enfrentadas',
        explorationAndPuzzleXp: 75,
        explorationReason: 'Exploração e investigação',
        storyAndRoleplayXp: 75,
        storyReason: 'Avanço de história',
      })
    );
    const total = Math.max(25, res.combatAndThreatsXp + res.explorationAndPuzzleXp + res.storyAndRoleplayXp);
    const breakdown: string[] = [];
    if (res.combatAndThreatsXp > 0) breakdown.push(`+${res.combatAndThreatsXp} XP · Combate/Ameaças: ${res.combatReason || 'superados'}`);
    if (res.explorationAndPuzzleXp > 0) breakdown.push(`+${res.explorationAndPuzzleXp} XP · Exploração/Desafios: ${res.explorationReason || 'superados'}`);
    if (res.storyAndRoleplayXp > 0) breakdown.push(`+${res.storyAndRoleplayXp} XP · História/Roleplay: ${res.storyReason || 'marcos do episódio'}`);

    return {
      id: `xp_${input.seasonId}_${input.arcId}_${input.episodeId}`,
      seasonId: input.seasonId,
      arcId: input.arcId,
      episodeId: input.episodeId,
      title: input.episodeTitle,
      amount: total,
      mode: 'dnd_xp',
      breakdown,
      createdAt: now,
    };
  } catch {
    return evaluateEpisodeXpDeterministic(input);
  }
}

export const SpendXpActionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('skill'), key: z.string().min(1) }),
  z.object({ kind: z.literal('power'), powerId: z.string().min(1) }),
  z.object({ kind: z.literal('attribute_max'), key: z.string().min(1) }),
  z.object({ kind: z.literal('level_up'), hpGain: z.number().int().min(1).max(30).optional() }),
]);
export type SpendXpAction = z.infer<typeof SpendXpActionSchema>;

export function spendPlayerXp(
  player: PlayerSheet,
  ruleSystem: RuleSystemDefinition,
  action: SpendXpAction
): { player: PlayerSheet; entry: XpAwardEntry } {
  const mode = resolveProgressionMode(ruleSystem);
  const next: PlayerSheet = structuredClone(player);
  const now = new Date().toISOString();
  const currentXp = next.xp ?? 0;

  if (action.kind === 'level_up') {
    if (next.system !== 'lite_dnd' || mode !== 'dnd_xp') {
      throw new Error('Subida de nível D&D disponível apenas para sistemas com modo "dnd_xp".');
    }
    const threshold = getNextDnDLevelThreshold(next.level);
    if (threshold === null) {
      throw new Error('Personagem já atingiu o nível máximo (20).');
    }
    const progressXp = Math.max(next.totalXpEarned ?? 0, currentXp);
    if (progressXp < threshold) {
      throw new Error(`XP insuficiente para o Nível ${next.level + 1} (precisa de ${threshold} XP, atual: ${progressXp} XP).`);
    }
    const nextLevel = next.level + 1;
    const conScore = getLiteDnDConstitution(next.attributes);
    const hpGain = action.hpGain ?? liteDnDHpGainPerLevel(conScore);
    next.level = nextLevel;
    next.hp = { current: next.hp.current + hpGain, max: next.hp.max + hpGain };
    next.proficiencyBonus = liteDnDProficiencyForLevel(nextLevel);

    const entry: XpAwardEntry = {
      id: `lvl_${nextLevel}_${crypto.randomUUID().slice(0, 6)}`,
      title: `Subiu para Nível ${nextLevel}`,
      amount: 0,
      mode: 'spend',
      breakdown: [
        `Nível ${nextLevel - 1} → ${nextLevel} (marco de ${threshold} XP)`,
        `PV Máx +${hpGain} (${next.hp.max}) | Bônus de Proficiência +${next.proficiencyBonus}`,
      ],
      createdAt: now,
    };
    next.xpHistory = [...(next.xpHistory ?? []), entry];
    return { player: next, entry };
  }

  // Year Zero Engine XP Spending
  if (next.system !== 'hero_world_yze') {
    throw new Error('Evolução direta por XP (Perícia/Poder/Atributo) é usada no motor Year Zero Engine.');
  }

  if (action.kind === 'skill') {
    const curVal = next.skills[action.key] ?? 0;
    if (curVal >= 5) throw new Error(`A perícia "${action.key}" já está no limite padrão YZE (5).`);
    const cost = getYzeSkillUpgradeCost(curVal);
    if (currentXp < cost) throw new Error(`XP insuficiente (custo: ${cost} XP, disponível: ${currentXp} XP).`);
    next.skills[action.key] = curVal + 1;
    next.xp = currentXp - cost;
    const entry: XpAwardEntry = {
      id: `spend_${crypto.randomUUID().slice(0, 6)}`,
      title: `Evolução: ${action.key} (${curVal} → ${curVal + 1})`,
      amount: -cost,
      mode: 'spend',
      breakdown: [`Perícia "${action.key}" aumentada de ${curVal} para ${curVal + 1} (-${cost} XP).`],
      createdAt: now,
    };
    next.xpHistory = [...(next.xpHistory ?? []), entry];
    return { player: next, entry };
  }

  if (action.kind === 'power') {
    const pwr = next.powers.find((p) => p.id === action.powerId);
    if (!pwr) throw new Error('Poder não encontrado na ficha.');
    if (pwr.dice >= 10) throw new Error(`O poder "${pwr.name}" já atingiu o teto de 10d6.`);
    const cost = getYzePowerUpgradeCost(pwr.dice);
    if (currentXp < cost) throw new Error(`XP insuficiente (custo: ${cost} XP, disponível: ${currentXp} XP).`);
    const prevDice = pwr.dice;
    pwr.dice = prevDice + 1;
    next.xp = currentXp - cost;
    const entry: XpAwardEntry = {
      id: `spend_${crypto.randomUUID().slice(0, 6)}`,
      title: `Evolução: ${pwr.name} (${prevDice}d6 → ${pwr.dice}d6)`,
      amount: -cost,
      mode: 'spend',
      breakdown: [`Poder "${pwr.name}" evoluído de ${prevDice}d6 para ${pwr.dice}d6 (-${cost} XP).`],
      createdAt: now,
    };
    next.xpHistory = [...(next.xpHistory ?? []), entry];
    return { player: next, entry };
  }

  // attribute_max (progressive: 5 XP up to 4, then +5 XP per level above Sobre-Humano Básico 4)
  const attr = next.attributes[action.key];
  if (!attr) throw new Error(`Atributo "${action.key}" não encontrado na ficha.`);
  const sysDef = ruleSystem.attributes.find((a) => a.key === action.key);
  const cap = Math.max(5, sysDef?.maxValue ?? 10);
  if (attr.max >= cap) throw new Error(`O atributo "${action.key}" já atingiu o teto (${cap}).`);
  const cost = getYzeAttributeUpgradeCost(attr.max);
  if (currentXp < cost) throw new Error(`XP insuficiente (custo: ${cost} XP, disponível: ${currentXp} XP).`);
  const prevMax = attr.max;
  attr.max = prevMax + 1;
  attr.current = Math.min(attr.max, attr.current + 1);
  next.xp = currentXp - cost;
  const entry: XpAwardEntry = {
    id: `spend_${crypto.randomUUID().slice(0, 6)}`,
    title: `Evolução: ${action.key} Máx (${prevMax} → ${attr.max})`,
    amount: -cost,
    mode: 'spend',
    breakdown: [`Atributo "${action.key}" elevado de máx ${prevMax} para ${attr.max} (-${cost} XP).`],
    createdAt: now,
  };
  next.xpHistory = [...(next.xpHistory ?? []), entry];
  return { player: next, entry };
}
