import type {
  Arc, Episode, Season, CampaignSnapshot, CharacterTier, AiCastGenerationOutput,
  WorldHistoryEvent, GmdNetworkProposalOutput, WorldRegenerationOutput, WorldTurnTrigger, PlotSeed,
  GmdSeasonPlanOutput, RollResult, TranscriptEntry, ScmUpdateOutput, KeeperUpdateOutput,
  GmdNextEpisodeOutput,
} from '@rps/shared';

export function buildMockOriginalCast(
  universe: string,
  counts: Partial<Record<CharacterTier, number>>,
  directive?: string
): AiCastGenerationOutput {
  const templates: Record<
    CharacterTier,
    Array<{ name: string; role: string; appearance: string; personality: string; goal: string; secret: string }>
  > = {
    villain: [
      {
        name: 'Comandante Varek Korr',
        role: 'Estrategista Antagonista',
        appearance: 'Armadura escura marcada por batalhas antigas, postura impecável e olhar frio.',
        personality: 'Calculista, implacável e respeita apenas força ou inteligência superior.',
        goal: `Consolidar controle sobre os pontos estratégicos de ${universe}.`,
        secret: 'Está financiando uma facção rival nas sombras para eliminar seus próprios superiores.',
      },
      {
        name: 'Dama Nyxara',
        role: 'Artífice Sombria',
        appearance: 'Manto carmesim, luvas metálicas e sorriso tranquilo mesmo sob fogo cruzado.',
        personality: 'Elegante, sádica e obcecada por experimentos proibidos.',
        goal: 'Capturar uma anomalia rara para amplificar seu próprio poder.',
        secret: 'Já cruzou o caminho do protagonista no passado sob outra identidade.',
      },
    ],
    secondary: [
      {
        name: 'Soraia Vance',
        role: 'Investigadora / Piloto de Apoio',
        appearance: 'Jaqueta gasta de campo, comunicador no pulso e cicatriz fina na sobrancelha.',
        personality: 'Leal, sarcástica sob pressão e avessa a burocracia.',
        goal: 'Descobrir o paradeiro de seu antigo esquadrão desaparecido.',
        secret: 'Guarda um arquivo criptografado que compromete figuras influentes.',
      },
      {
        name: 'Dorian Mercer',
        role: 'Especialista Tático',
        appearance: 'Olhar atento, casaco reforçado e equipamento modular impecável.',
        personality: 'Disciplinado, direto e protetor com civis.',
        goal: 'Impedir que a crise atual escale para guerra aberta.',
        secret: 'Foi expulso de sua antiga ordem por desobedecer uma ordem cruel.',
      },
    ],
    tertiary: [
      {
        name: 'Tarik "Eco"',
        role: 'Corretor de Informações',
        appearance: 'Óculos espelhados e dedos manchados de tinta e graxa.',
        personality: 'Oportunista, bem-humorado e sempre tem uma rota de fuga.',
        goal: 'Lucrar com informações sem virar alvo dos peixes grandes.',
        secret: 'Vende dicas para dois lados ao mesmo tempo.',
      },
    ],
    ally: [
      {
        name: 'Mestra Helena Orlov',
        role: 'Mentora Veterana',
        appearance: 'Cabelos prateados presos, cicatrizes antigas e voz serena.',
        personality: 'Sábia, exigente e realista sobre o custo das escolhas.',
        goal: 'Preparar o protagonista para sobreviver às forças em movimento.',
        secret: 'Conhece a verdadeira origem da ameaça central.',
      },
    ],
    neutral: [
      {
        name: 'Juiz Cassian Vale',
        role: 'Mediador Independente',
        appearance: 'Terno sóbrio impecável e broche de uma guilda neutra.',
        personality: 'Frio, legalista e impossível de subornar.',
        goal: 'Manter o equilíbrio de poder no território.',
        secret: 'Apoiará quem provar ser capaz de restaurar a ordem.',
      },
    ],
  };

  const out: AiCastGenerationOutput['characters'] = [];
  let seq = 1;
  for (const [tierKey, rawCount] of Object.entries(counts)) {
    const tier = tierKey as CharacterTier;
    const count = Math.min(Math.max(rawCount ?? 0, 0), 8);
    const pool = templates[tier] ?? templates.secondary;
    for (let i = 0; i < count; i++) {
      const base = pool[i % pool.length];
      const suffix = i >= pool.length ? ` ${seq}` : '';
      out.push({
        name: `${base.name}${suffix}`,
        role: base.role,
        tier,
        appearance: base.appearance,
        personality: directive ? `${base.personality} (Alinhado a: ${directive.slice(0, 80)})` : base.personality,
        speechStyle: tier === 'villain' ? 'Tom calculista, frio e incisivo.' : 'Direto, expressivo e natural sob pressão.',
        exampleDialogue: tier === 'villain' ? '"Você subestima o preço de cruzar meu caminho."' : '"Fica de olho aberto — isso aqui tá calmo demais."',
        powersOrTraits: tier === 'villain' ? 'Energia Sombria / Tática Letal' : tier === 'secondary' ? 'Reflexos / Combate Urbano' : 'Furtividade / Informações',
        weaknesses: tier === 'villain' ? 'Arrogância tática quando encurralado.' : 'Sobrecarga em combates prolongados.',
        backstory: `Personagem original criado para o universo ${universe}.`,
        actingSubtext:
          tier === 'villain'
            ? 'Mantém calma artificial e observa saídas e câmeras enquanto conversa.'
            : 'Hesita brevemente quando perguntam sobre seu passado recente.',
        goals: [base.goal],
        secrets: [base.secret],
        tags: [universe.toLowerCase(), tier, 'ai_original'],
      });
      seq += 1;
    }
  }
  return { characters: out };
}

export function buildMockNetworkProposal(
  universe: string,
  playerName: string,
  cast: Array<{ name: string; role: string; tier: CharacterTier; personality?: string }>,
  worldHistory: WorldHistoryEvent[] = []
): GmdNetworkProposalOutput {
  const villains = cast.filter((c) => c.tier === 'villain');
  const allies = cast.filter((c) => c.tier === 'ally' || c.tier === 'secondary');
  const tertiaries = cast.filter((c) => c.tier === 'tertiary' || c.tier === 'neutral');

  const mainVillain = villains[0]?.name || 'Sindicato das Sombras';
  const mainAlly = allies[0]?.name || 'Aliado de Campo';
  const soloNpc = tertiaries[0]?.name || 'Informante Independente';

  const factions: GmdNetworkProposalOutput['factions'] = [
    {
      id: 'coalizao_aliada',
      name: `Núcleo Aliado de ${playerName}`,
      kind: 'faction',
      leader: mainAlly,
      territory: `Setor Central (${universe})`,
      ideology: 'Proteção tática e resposta rápida a crises.',
      memberNames: [playerName, ...allies.slice(0, 3).map((a) => a.name)],
      power: 6,
      influence: 5,
      stanceTowardPlayer: 'allied',
      currentGoal: 'Conter a escalada de ameaças sem perder apoio local.',
      currentActivity: 'Monitorando movimentações suspeitas na região.',
    },
    {
      id: 'faccao_antagonista',
      name: villains[0] ? `Forças de ${villains[0].name}` : `Conclave Hostil (${universe})`,
      kind: villains.length <= 1 ? 'solo_actor' : 'faction',
      leader: mainVillain,
      territory: 'Zona de Influência Oculta',
      ideology: 'Domínio pela força e controle estratégico.',
      memberNames: villains.length > 0 ? villains.map((v) => v.name) : [mainVillain],
      power: 8,
      influence: 7,
      stanceTowardPlayer: 'hostile',
      currentGoal: 'Consolidar poder e eliminar interferências antes que cresçam.',
      currentActivity: 'Expandindo operações clandestinas nos bastidores.',
    },
    {
      id: 'potencia_independente',
      name: `Grande Potência Independente (${universe})`,
      kind: 'faction',
      leader: 'Conselho / Alto Comando',
      territory: 'Fronteira Global',
      ideology: 'Agenda própria de poder e estabilidade — só intervém quando seus interesses são tocados.',
      memberNames: [],
      power: 9,
      influence: 9,
      stanceTowardPlayer: 'neutral',
      currentGoal: 'Lidar com suas próprias crises internas e disputas territoriais.',
      currentActivity: 'Contendo um conflito paralelo distante do protagonista.',
    },
    {
      id: 'circulo_cotidiano',
      name: `Círculo Pessoal de ${soloNpc}`,
      kind: 'personal_circle',
      leader: soloNpc,
      territory: 'Bairro Residencial / Vida Cotidiana',
      ideology: 'Sobreviver ao dia a dia, contas atrasadas e relações pessoais.',
      memberNames: [soloNpc],
      power: 2,
      influence: 2,
      stanceTowardPlayer: 'neutral',
      currentGoal: 'Pagar o aluguel atrasado e resolver dramas pessoais antes do fim do mês.',
      currentActivity: 'Vivendo a própria rotina longe das grandes guerras.',
    },
  ];

  const characterConnections: GmdNetworkProposalOutput['characterConnections'] = [];
  const firstHistory = worldHistory[0];

  // If World History events mention pairs of characters or betrayals/conflicts, directly wire their initial meters!
  for (const hist of worldHistory) {
    if (hist.involvedNames.length >= 2) {
      const lowImpact = `${hist.title} ${hist.description} ${hist.relationshipImpact}`.toLowerCase();
      const isBetrayal = /(trai|guerra|matou|rompeu|rival|conflito|queda|ataque)/i.test(lowImpact);
      const isFear = /(medo|temor|destrui|derrotou|massacre)/i.test(lowImpact);
      const isRomance = /(namor|amor|casal|romance|espos|noiv)/i.test(lowImpact);
      characterConnections.push({
        fromName: hist.involvedNames[0],
        toName: hist.involvedNames[1],
        label: isRomance ? 'Romance' : isBetrayal ? 'Ferida Histórica' : 'Vínculo do Passado',
        affinity: isBetrayal ? -4 : 7,
        trust: isBetrayal ? -5 : 6,
        tension: isBetrayal ? 8 : 2,
        fear: isFear ? 6 : 1,
        respect: isBetrayal ? -3 : 6,
        attachment: isRomance ? 16 : isBetrayal ? 5 : 8,
        isRomantic: isRomance,
        summary: hist.relationshipImpact || hist.description.slice(0, 140),
        historyBasis: `[${hist.dateLabel}] ${hist.title}`,
      });
    }
  }

  if (allies[0]) {
    characterConnections.push({
      fromName: 'player',
      toName: allies[0].name,
      label: 'Parceiro de Confiança',
      affinity: 7,
      trust: 7,
      tension: 1,
      fear: 0,
      respect: 7,
      attachment: 8,
      isRomantic: false,
      summary: `Trabalham lado a lado no núcleo de ${universe}.`,
      historyBasis: firstHistory ? `Sobreviveram juntos a "${firstHistory.title}"` : 'Histórico inicial',
    });
  }
  if (villains[0]) {
    characterConnections.push({
      fromName: 'player',
      toName: villains[0].name,
      label: 'Inimigo Declarado',
      affinity: -7,
      trust: -7,
      tension: 8,
      fear: 3,
      respect: -3,
      attachment: 3,
      isRomantic: false,
      summary: `Conflito direto de interesses em ${universe}.`,
      historyBasis: firstHistory ? `Lados opostos em "${firstHistory.title}"` : 'Conflito central',
    });
  }
  if (allies[0] && tertiaries[0]) {
    characterConnections.push({
      fromName: allies[0].name,
      toName: tertiaries[0].name,
      label: 'Rivalidade Amigável',
      affinity: 3,
      trust: 3,
      tension: 6,
      fear: 0,
      respect: 7,
      attachment: 5,
      isRomantic: false,
      summary: 'Competem e trocam provocações, mas respeitam muito a habilidade um do outro.',
      historyBasis: 'Rotina independente',
    });
  }

  return {
    summary: `O GMD mapeou ${factions.length} facções/núcleos e ${characterConnections.length} conexões calculadas com meters (Confiança, Tensão e Temor)${worldHistory.length > 0 ? ` a partir dos ${worldHistory.length} evento(s) de World History` : ''}. Revise e confirme antes de gerar as Seasons!`,
    factions,
    characterConnections,
  };
}

export function buildMockWorldRegeneration(
  snapshot: CampaignSnapshot,
  trigger: WorldTurnTrigger,
  contextSummary: string,
  timePassedHint?: string
): WorldRegenerationOutput {
  const days = trigger === 'between_seasons' ? 30 : trigger === 'major_event' ? 0 : 7;
  const timeLabel =
    timePassedHint ||
    (trigger === 'between_seasons'
      ? '1 mês'
      : trigger === 'major_event'
        ? 'Continuação imediata (eventos paralelos no mesmo dia)'
        : '1 semana');
  const factions = snapshot.worldState.factions;

  const hostileFac = factions.find((f) => f.stanceTowardPlayer === 'hostile' || f.stanceTowardPlayer === 'wary');
  const indepFac = factions.find((f) => f.kind === 'faction' && f.id !== hostileFac?.id && f.stanceTowardPlayer === 'neutral');
  const personalFac = factions.find((f) => f.kind === 'personal_circle' || f.kind === 'solo_actor');

  const events: WorldRegenerationOutput['events'] = [
    {
      factionId: hostileFac?.id ?? '',
      actorName: hostileFac?.name ?? 'Facção Rival',
      impactLevel: 'direct_reaction',
      scope: 'regional',
      title: 'Recuo tático diante da demonstração de força',
      description: `Após acompanharem os relatos sobre o feito de ${snapshot.player.name}, os líderes de ${hostileFac?.name ?? 'uma facção adversária'} evitaram confronto aberto e passaram a agir apenas pelas sombras, reforçando defesas e recrutando mercenários.`,
      howTheyViewPlayer: 'Passaram a temer um confronto direto e buscam meios indiretos.',
    },
    {
      factionId: indepFac?.id ?? '',
      actorName: indepFac?.name ?? `Grande Potência de ${snapshot.meta.universe}`,
      impactLevel: 'unaffected_own_life',
      scope: 'global',
      title: 'Crise paralela sacode outro setor do universo',
      description: `Enquanto ${snapshot.player.name} lidava com seus próprios combates, ${indepFac?.name ?? 'outras forças do mundo'} se envolveram em um incidente grave — uma ruptura de poder e uma disputa interna que mudou o equilíbrio geopolítico sem relação direta com o protagonista.`,
      howTheyViewPlayer: 'Estão ocupados demais com a própria crise para intervir agora.',
    },
    {
      factionId: personalFac?.id ?? '',
      actorName: personalFac?.leader || personalFac?.name || 'Cidadão / Núcleo Independente',
      impactLevel: 'unaffected_own_life',
      scope: 'personal',
      title: 'Viu no jornal e deu de ombros — a vida cotidiana continua',
      description: `As notícias sobre os acontecimentos recentes passaram na TV e nos jornais, mas para ${personalFac?.leader || personalFac?.name || 'pessoas comuns da cidade'} pouco mudou: o aluguel segue atrasado, compromissos de família exigem atenção imediata e os dramas pessoais continuam sendo a prioridade real.`,
      howTheyViewPlayer: 'Indiferente — apenas mais uma manchete distante no meio dos próprios problemas.',
    },
  ];

  const factionUpdates: WorldRegenerationOutput['factionUpdates'] = [];
  if (hostileFac) {
    factionUpdates.push({
      factionId: hostileFac.id,
      powerDelta: 0,
      influenceDelta: -1,
      newStanceTowardPlayer: 'fearful',
      newActivity: 'Evitando confronto direto; operando via agentes intermediários.',
      reactionToPlayer: `Ficaram cautelosos/com medo após os eventos recentes ligados a ${snapshot.player.name}.`,
      addRecentEvent: 'Recuou taticamente após avaliar a força do protagonista.',
    });
  }
  if (indepFac) {
    factionUpdates.push({
      factionId: indepFac.id,
      powerDelta: 0,
      influenceDelta: 1,
      newActivity: 'Contendo as consequências de sua própria crise paralela.',
      reactionToPlayer: 'Registraram o evento nos relatórios, mas seguem focados em sua própria agenda.',
      addRecentEvent: 'Enfrentou uma crise independente em outro setor do universo.',
    });
  }
  if (personalFac) {
    factionUpdates.push({
      factionId: personalFac.id,
      powerDelta: 0,
      influenceDelta: 0,
      newActivity: 'Lidando com problemas pessoais, contas e rotina normal.',
      reactionToPlayer: 'Viu no noticiário e seguiu a própria vida sem se envolver.',
      addRecentEvent: 'Ignorou as grandes manchetes para resolver urgências pessoais.',
    });
  }

  return {
    headline: `Enquanto a poeira baixa em ${snapshot.meta.universe}, rivais recuam e crises paralelas explodem pelo mundo`,
    timePassedLabel: timeLabel,
    timePassedDays: days,
    events,
    factionUpdates,
    characterMemoryUpdates: snapshot.characters.slice(0, 2).map((c) => ({
      characterId: c.id,
      addMemory: `Soube das repercussões no mundo após: ${contextSummary.slice(0, 90)}.`,
    })),
    addPublicFacts: [
      `Notícias sobre os feitos de ${snapshot.player.name} já circulam pela mídia e pelo submundo.`,
      `Uma crise paralela independente alterou o equilíbrio de poder em outra região de ${snapshot.meta.universe}.`,
    ],
    updatedWorldSummary: `${snapshot.worldState.summary} O mundo girou (+${timeLabel}): rivais passaram a evitar confronto direto enquanto forças independentes enfrentam suas próprias crises.`,
    updatedContinuityBrief: `Passou-se ${timeLabel}. Rivais agora demonstram respeito/medo de confronto direto com ${snapshot.player.name}, mas nem todo mundo se importa — eventos paralelos e vidas cotidianas seguem normalmente no universo.`,
  };
}

export function buildMockSeasonPlan(
  snapshot: CampaignSnapshot,
  seasonNumber: number,
  customTitle: string | undefined,
  premise: string,
  seeds: PlotSeed[]
): GmdSeasonPlanOutput {
  const isHero = snapshot.meta.system === 'hero_world_yze';
  const mustSeeds = seeds.filter((s) => s.priority === 'must_happen');
  const firstSeedTitle = mustSeeds[0]?.title ?? seeds[0]?.title ?? 'O Incidente Inicial';
  const secondSeedTitle = seeds[1]?.title ?? 'A Conspiração Oculta';

  if (isHero) {
    return {
      seasonTitle: customTitle?.trim() || `Season ${seasonNumber}: Sombras sobre Neo-Veridia`,
      endGoal: `Desmascarar quem está drenando poderes na cidade e resolver "${firstSeedTitle}" antes que o colapso urbano atinja o ponto sem retorno.`,
      endCondition: `Quando o sindicato responsável for confrontado no clímax do Arco Final ou a cidade entrar em quarentena total.`,
      directorNotes: `Premissa integrada: ${premise}. Todos os seeds do jogador foram tecidos nos Arcos.`,
      startingLocation: {
        id: 'estacao_central_setor_4',
        name: 'Estação Central — Setor 4',
        scope: 'canonical',
        category: 'transit',
        region: 'Distrito Industrial de Neo-Veridia',
        controlledBy: 'Autoridade Metropolitana',
        accessLevel: 'restricted',
        status: 'damaged',
        description: 'Uma antiga estação de monotrilho parcialmente tomada por névoa, neons falhando e drones de vigilância.',
        atmosphere: 'Névoa fria, faíscas intermitentes de neons e eco metálico nos trilhos.',
        currentState: 'Sob blecaute parcial após um pico de energia anômalo.',
        features: ['Passarelas elevadas', 'Trilhos energizados intermitentes', 'Saídas de serviço para o subsolo'],
        hiddenCues: 'Há marcas recentes de botas táticas próximas à escotilha de manutenção selada.',
        secrets: ['Uma subestação oculta abaixo da plataforma 4 alimenta um laboratório clandestino.'],
        notableFacts: ['Câmeras municipais estão fora do ar há 20 minutos.', 'Sinais de energia semelhante à do protagonista foram detectados no subsolo.'],
      },
      initialNpcs: [
        {
          id: 'inspetora_valeria',
          name: 'Inspetora Valéria Mendes',
          role: 'Contato na Divisão de Ocorrências Metahumanas',
          appearance: 'Casaco tático escuro, tablet holográfico rachado, olhar cansado.',
          personality: 'Pragmática, desconfiada de burocratas, valoriza quem entrega resultados.',
          speechStyle: 'Direta, objetiva e profissional, com frases curtas sob pressão.',
          exampleDialogue: '"Sem rodeios — me diga o que viu lá dentro antes que a corporação feche o setor."',
          powersOrTraits: 'Investigação Tática / Tecnologia Policial',
          weaknesses: 'Excesso de trabalho e falta de apoio da própria chefia.',
          backstory: 'Veterana da Divisão de Ocorrências Metahumanas.',
          actingSubtext: 'Abaixa a voz sempre que alguém da corporação ou da chefia passa por perto.',
          goals: ['Descobrir a origem do blecaute antes da corporação encobrir o caso.'],
          secrets: ['Suspeita que alguém dentro da própria polícia vende informações ao sindicato.'],
        },
        {
          id: 'kairo_sucateiro',
          name: 'Kairo "Fio-Solto"',
          role: 'Informante técnico do submundo',
          appearance: 'Jaqueta cheia de sensores improvisados e óculos de solda.',
          personality: 'Nervoso, falante, leal apenas a quem protege sua oficina.',
          speechStyle: 'Fala rápido, usa gírias técnicas e solta comentários nervosos.',
          exampleDialogue: '"Cara, esse pico de energia não é normal! Se esse scanner fritar eu tô morto!"',
          powersOrTraits: 'Engenharia Cyber / Scanner Elétrico',
          weaknesses: 'Baixa resistência em combate direto.',
          backstory: 'Sucateiro prodígio que conhece cada túnel do Distrito Industrial.',
          actingSubtext: 'Esconde o gravador de vídeo no bolso sempre que alguém menciona veículos blindados.',
          goals: ['Sobreviver à noite sem ser capturado pelos coletores.'],
          secrets: ['Gravou a placa de um furgão blindado ligado a ' + firstSeedTitle],
        },
      ],
      initialClocks: [
        {
          id: 'relogio_blecaute_urbano',
          name: 'Expansão do Blecaute Metahumano',
          max: 6,
          description: 'A cada atraso ou falha grave, mais setores da cidade perdem energia e proteção.',
          consequence: 'A cidade decreta lei marcial e caça vigilantes abertamente.',
        },
      ],
      arcs: [
        {
          title: `Rastros de "${firstSeedTitle}"`,
          objective: 'Investigar o incidente inicial na Estação Central e identificar quem está por trás da operação.',
          stakes: 'Civis desaparecidos e exposição da identidade ou base do protagonista.',
          connectedToArcNumbers: [2],
          linkedSeedTitles: [firstSeedTitle],
          milestones: ['Inspecionar a cena na Estação Central', 'Conseguir a pista chave de Kairo ou Valéria', 'Identificar o esconderijo dos operadores'],
        },
        {
          title: `${secondSeedTitle}`,
          objective: 'Infiltrar a rede adversária, lidar com alianças frágeis e impedir o plano em escala de distrito.',
          stakes: 'O destino dos heróis locais e a confiança da população.',
          connectedToArcNumbers: [1, 3],
          linkedSeedTitles: [secondSeedTitle],
          milestones: ['Descobrir o financiamento secreto', 'Sobreviver à emboscada do sindicato'],
        },
        {
          title: 'Ponto de Ruptura',
          objective: 'Confronto decisivo pelo End Goal da Season antes que o relógio de ameaça se complete.',
          stakes: 'O futuro de Neo-Veridia e a próxima Season.',
          connectedToArcNumbers: [2],
          linkedSeedTitles: seeds.map((s) => s.title),
          milestones: ['Desativar o núcleo do plano adversário', 'Enfrentar a liderança do sindicato'],
        },
      ],
      firstEpisode: {
        title: 'Blecaute na Plataforma 4',
        centralTheme: 'Investigação Tensa sob Ameaça Iminente',
        briefing: `Blecaute súbito na Estação Central do Setor 4. Valéria Mendes aponta uma porta arrombada enquanto Kairo tenta operar seu scanner portátil e drones hostis se aproximam. Nenhum inimigo ou NPC tem proteção de enredo.`,
        directorSecretNotes: `SEGREDO DO GMD (OCULTO DO NARRATOR): O sindicato ligado a "${firstSeedTitle}" usa os túneis abaixo da plataforma para extrair energia metahumana. Se os drones forem destruídos ou capturados aqui, o Arco 2 se adapta.`,
        openingScene: `A chuva fina reflete os neons falhando na Estação Central do Setor 4. Um zumbido grave ainda vibra nos trilhos metálicos minutos após o blecaute.\n\nAbaixo da passarela quebrada, a **Inspetora Valéria Mendes** acena discretamente com uma lanterna tática enquanto aponta para uma porta de serviço arrombada de dentro para fora. A poucos metros dali, escondido atrás de um quiosque apagado, **Kairo** tenta reiniciar um scanner portátil que dispara faíscas azuis.\n\nO silêncio da estação é cortado pelo som distante de hélices de drones se aproximando. **${snapshot.player.name}**, a iniciativa é toda sua — o que você faz?`,
        focusBeats: ['Investigar a porta arrombada ou falar com Valéria/Kairo', 'Lidar com a aproximação dos drones', 'Garantir a primeira pista concreta antes da meia-noite'],
        timeframe: {
          startTime: 'Dia 1 — 21:00',
          endLimit: 'Dia 1 — 23:59',
          durationLabel: '3 horas noturnas',
          hardBoundaryNote: 'O episódio termina obrigatoriamente antes da meia-noite do Dia 1.',
        },
      },
    };
  }

  return {
    seasonTitle: customTitle?.trim() || `Season ${seasonNumber}: A Coroa de Cinzas`,
    endGoal: `Decifrar a origem da praga arcana nas fronteiras e resolver "${firstSeedTitle}" antes do solstício de inverno.`,
    endCondition: `Quando o selo antigo for restaurado ou rompido em definitivo no clímax do Arco Final.`,
    directorNotes: `Premissa integrada: ${premise}. Seeds do jogador mapeados nos arcos.`,
    startingLocation: {
      id: 'estalagem_farol_partido',
      name: 'Estalagem do Farol Partido',
      scope: 'canonical',
      category: 'city_landmark',
      region: 'Vila Fronteiriça de Valen',
      controlledBy: 'Guarda de Valen',
      accessLevel: 'public',
      status: 'intact',
      description: 'Uma taverna de pedra sólida à beira da estrada velha, onde mercadores e batedores se abrigam da tempestade.',
      atmosphere: 'Cheiro de lenha molhada e ensopado, sussurros nervosos e chuva batendo nas venezianas.',
      currentState: 'Tensa após o desaparecimento de uma caravana real.',
      features: ['Lareira central', 'Estábulo lateral com saída para a mata', 'Porão de pedra com adega'],
      hiddenCues: 'Uma tábua solta perto da adega tem marcas frescas de barro cinzento.',
      secrets: ['Um túnel antigo liga o porão da estalagem às ruínas fora da muralha.'],
      notableFacts: ['Um mensageiro ferido chegou há menos de uma hora trazendo um selo quebrado.', 'A ponte leste foi interditada por guardas locais.'],
    },
    initialNpcs: [
      {
        id: 'capito_aldrin',
        name: 'Capitão Aldrin Voss',
        role: 'Comandante da Guarda de Valen',
        appearance: 'Capa encharcada, cicatriz no queixo, mão sempre próxima ao punho da espada.',
        personality: 'Sério, direto e preocupado com a sobrevivência da vila.',
        speechStyle: 'Voz grave, econômica e militar.',
        exampleDialogue: '"Mantenha sua arma pronta. A tempestade não é a única coisa rondando a estrada."',
        powersOrTraits: 'Aço / Combate de Fronteira',
        weaknesses: 'Rigidez de dever que o impede de abandonar o posto.',
        backstory: 'Serve na fronteira de Valen há quinze invernos.',
        actingSubtext: 'Corta rapidamente qualquer pergunta sobre o conteúdo do baú e olha para o horizonte.',
        goals: ['Recuperar o carregamento desaparecido sem causar pânico na população.'],
        secrets: ['Recebeu ordens seladas para não revelar o que havia dentro do baú real.'],
      },
      {
        id: 'lyra_cartografa',
        name: 'Lyra, a Cartógrafa',
        role: 'Estudiosa de ruínas antigas',
        appearance: 'Bolsa cheia de pergaminhos impermeáveis e lanterna de óleo verde.',
        personality: 'Curiosa, rápida no raciocínio, imprudente diante de mistérios.',
        speechStyle: 'Entusiasmada, faz perguntas em sequência e pensa em voz alta.',
        exampleDialogue: '"Olha esse entalhe! Isso não é um selo real comum — é muito, muito mais antigo!"',
        powersOrTraits: 'Magia Arcana / Cartografia Mística',
        weaknesses: 'Curiosidade impulsiva que a coloca em risco.',
        backstory: 'Estudiosa errante fascinada por ordens esquecidas.',
        actingSubtext: 'Aperta a alça da bolsa de pergaminhos e troca olhares tensos ao ver o selo quebrado.',
        goals: ['Mapear a passagem subterrânea ligada a ' + firstSeedTitle],
        secrets: ['Reconheceu o símbolo no selo quebrado como pertencente a uma ordem banida.'],
      },
    ],
    initialClocks: [
      {
        id: 'avanco_nevoa_cinzenta',
        name: 'Avanço da Névoa Cinzenta',
        max: 6,
        description: 'A anomalia mágica se espalha pelos vales vizinhos.',
        consequence: 'A estrada principal fica isolada e criaturas antigas invadem Valen.',
      },
    ],
    arcs: [
      {
        title: `Ecos de "${firstSeedTitle}"`,
        objective: 'Investigar o desaparecimento da caravana e a ligação com o selo quebrado.',
        stakes: 'A segurança de Valen e o destino dos sobreviventes.',
        connectedToArcNumbers: [2],
        linkedSeedTitles: [firstSeedTitle],
        milestones: ['Colher informações na Estalagem do Farol Partido', 'Rastrear a caravana até a estrada velha', 'Descobrir quem emboscou os guardas'],
      },
      {
        title: `${secondSeedTitle}`,
        objective: 'Adentrar as ruínas do vale e confrontar os interesses ocultos por trás do selo.',
        stakes: 'Alianças políticas e o despertar de uma força adormecida.',
        connectedToArcNumbers: [1, 3],
        linkedSeedTitles: [secondSeedTitle],
        milestones: ['Decifrar o mapa de Lyra', 'Atravessar o santuário submerso'],
      },
      {
        title: 'O Solstício de Cinzas',
        objective: 'Alcançar o coração do selo e selar o desfecho do End Goal da Season.',
        stakes: 'O destino de toda a fronteira.',
        connectedToArcNumbers: [2],
        linkedSeedTitles: seeds.map((s) => s.title),
        milestones: ['Reunir aliados contra a ameaça', 'Decidir o destino da relíquia'],
      },
    ],
    firstEpisode: {
      title: 'O Mensageiro da Tempestade',
      centralTheme: 'Mistério Fronteiriço em Noite de Tempestade',
      briefing: `Tempestade severa em Valen. Um mensageiro ferido acaba de chegar à Estalagem do Farol Partido com um selo partido; Aldrin e Lyra reagem à chegada enquanto a estrada leste segue bloqueada.`,
      directorSecretNotes: `SEGREDO DO GMD (OCULTO DO NARRATOR): O selo pertence à ordem banida conectada a "${firstSeedTitle}". Se o jogador interrogar ou enfrentar agentes inimigos já nesta noite, os próximos arcos se adaptam.`,
      openingScene: `O vento uiva contra as janelas da **Estalagem do Farol Partido** enquanto a lareira estala no salão meio vazio. Sobre uma mesa próxima à porta, um mensageiro ferido descansa sob cuidados apressados, segurando um pergaminho manchado de lama com um selo partido ao meio.\n\nO **Capitão Aldrin Voss** observa o movimento com o cenho franzido junto ao balcão, enquanto **Lyra, a Cartógrafa**, inclina sua lanterna sobre o símbolo no selo e murmura algo em voz baixa.\n\nAs portas da vila fecharão ao amanhecer, e o tempo urge. **${snapshot.player.name}**, como você decide agir?`,
      focusBeats: ['Conversar com Aldrin, Lyra ou examinar o mensageiro', 'Decidir o primeiro passo investigativo ainda esta noite'],
      timeframe: {
        startTime: 'Dia 1 — 20:00',
        endLimit: 'Dia 2 — 06:00',
        durationLabel: 'Uma noite de tempestade',
        hardBoundaryNote: 'O episódio termina no máximo ao nascer do sol do Dia 2.',
      },
    },
  };
}

export function buildMockNarratorReply(
  snapshot: CampaignSnapshot,
  episode: Episode,
  latestInput: string,
  latestRoll: RollResult | null
): string {
  const isHero = snapshot.meta.system === 'hero_world_yze';
  const lower = latestInput.toLowerCase();

  if (latestRoll) {
    const succeeded =
      latestRoll.system === 'lite_dnd'
        ? latestRoll.success ?? latestRoll.total >= 12
        : latestRoll.successes >= 1;

    if (succeeded) {
      return `O resultado favorece o seu movimento com precisão. O ambiente reage imediatamente: um detalhe crucial se revela diante de você — uma marca oculta no metal e um rastro recente que aponta direto para o próximo ponto do mistério dentro da janela de tempo de **${episode.title}**.\n\nUm dos presentes troca um olhar tenso ao perceber o que você descobriu, claramente escondendo algo que ainda não disse em voz alta. O que **${snapshot.player.name}** decide fazer agora?`;
    }
    return `A tentativa encontra resistência inesperada — o terreno cede no pior segundo e um ruído seco ecoa pelo local, atraindo atenção indesejada. Nada está perdido, mas a pressão aumenta visivelmente e o relógio do episódio (${episode.timeframe.endLimit}) continua correndo.\n\nVocê ainda mantém o controle da situação e pode reagir antes que a ameaça se aproxime. Qual é o seu próximo passo?`;
  }

  // Trigger a mechanical roll request when player attempts a risky/investigative/physical action
  const actionTriggers = ['investig', 'procur', 'atac', 'salt', 'escal', 'hack', 'convenc', 'persuad', 'furtiv', 'escond', 'arromb', 'examin', 'poder', 'forç', 'corr', 'lutar', 'abrir', 'test'];
  if (actionTriggers.some((w) => lower.includes(w))) {
    if (isHero) {
      const req = {
        reason: `Executar ação arriscada: "${latestInput.slice(0, 70)}"`,
        stakes: 'Um sucesso revela uma pista decisiva; uma falha desperta atenção hostil ou gera complicação imediata.',
        attribute: lower.includes('investig') || lower.includes('examin') || lower.includes('hack') ? 'Mente' : 'Agilidade',
        skill: lower.includes('investig') || lower.includes('examin') ? 'Investigação' : lower.includes('persuad') || lower.includes('convenc') ? 'Persuasão' : 'Atletismo',
        suggestedPowerName: snapshot.player.system === 'hero_world_yze' ? snapshot.player.powers[0]?.name : undefined,
        suggestedGearDice: snapshot.player.system === 'hero_world_yze' ? snapshot.player.powers[0]?.dice ?? 0 : 0,
        modifier: 0,
      };
      return `Você se posiciona para agir enquanto o som ao redor parece diminuir por um instante. A margem de erro aqui é estreita e qualquer vacilo terá consequências imediatas no local.\n\nAntes de sabermos o desfecho, o momento exige um teste de **Year Zero Engine** (você pode usar seus dados e, se quiser, decidir por um **Push Roll**).\n<ROLL_REQUEST>${JSON.stringify(req)}</ROLL_REQUEST>`;
    }

    const req = {
      reason: `Executar ação arriscada: "${latestInput.slice(0, 70)}"`,
      stakes: 'Sucesso garante vantagem clara na cena; falha complica a situação e consome tempo precioso.',
      attribute: lower.includes('investig') || lower.includes('examin') ? 'INT' : lower.includes('persuad') || lower.includes('convenc') ? 'CAR' : 'DES',
      skill: lower.includes('investig') || lower.includes('examin') ? 'Investigação' : lower.includes('persuad') ? 'Persuasão' : 'Percepção',
      dc: 12,
      advantage: 'normal',
    };
    return `O ar fica pesado enquanto você avança com sua abordagem. O desafio exige precisão e sangue-frio — e o resultado ainda está em aberto.\n\nFaça o teste no **Dice Roller integrado** (ou escolha mudar de estratégia antes de rolar).\n<ROLL_REQUEST>${JSON.stringify(req)}</ROLL_REQUEST>`;
  }

  const featuredNpc = snapshot.characters[0];
  const speakerPrefix = featuredNpc
    ? `**${featuredNpc.name}** encara você de perto e baixa a voz: *"O tempo até ${episode.timeframe.endLimit} está esgotando — há sinais claros de movimentação inimiga ligados ao que estamos investigando."*`
    : `O cenário responde à sua presença em **${episode.title}**, enquanto o prazo até **${episode.timeframe.endLimit}** continua correndo.`;

  return `${speakerPrefix}\n\nVocê continua com total controle da cena — deseja investigar de perto, pressionar alguém por respostas ou seguir outro caminho?`;
}

export function buildMockScmOutput(
  snapshot: CampaignSnapshot,
  episode: Episode,
  transcript: TranscriptEntry[]
): ScmUpdateOutput {
  const playerTurns = transcript.filter((t) => t.role === 'player');
  const rollTurns = transcript.filter((t) => t.role === 'roll_result');
  const firstNpc = snapshot.characters[0];
  const activeLoc = snapshot.locations.find((l) => l.id === (episode.featuredLocationId || snapshot.worldState.activeLocationId)) ?? snapshot.locations[0];

  return {
    summaryMarkdown: [
      `## Resumo — ${episode.title}`,
      `- **Timeframe:** ${episode.timeframe.startTime} → ${episode.timeframe.endLimit}`,
      `- **Ações do Protagonista (${snapshot.player.name}):** ${playerTurns.length > 0 ? playerTurns.map((t) => `"${t.content.slice(0, 80)}"`).join(' ; ') : 'Cena introdutória estabelecida.'}`,
      `- **Testes realizados:** ${rollTurns.length} rolagem(ns) registradas em disco.`,
      `- **Estado final:** As pistas iniciais foram levantadas e o próximo passo do arco está aberto.`,
    ].join('\n'),
    keyEvents: [
      `${snapshot.player.name} conduziu os eventos de "${episode.title}".`,
      ...(rollTurns.length > 0 ? [`Foram realizados ${rollTurns.length} testes decisivos durante o episódio.`] : []),
    ],
    characterUpserts: firstNpc
      ? [
          {
            id: firstNpc.id,
            name: firstNpc.name,
            addGoals: [],
            addSecrets: [],
            addMemories: [`Interagiu com ${snapshot.player.name} durante o episódio "${episode.title}".`],
          },
        ]
      : [],
    locationUpserts: activeLoc
      ? [
          {
            id: activeLoc.id,
            name: activeLoc.name,
            currentState: `Visitado e alterado pelos acontecimentos de "${episode.title}".`,
            addFeatures: [],
            addSecrets: [],
            addNotableFacts: [`Episódio "${episode.title}" deixou marcas e novas pistas no local.`],
            subLocationUpserts: [],
          },
        ]
      : [],
    relationUpserts: firstNpc
      ? [
          {
            fromId: 'player',
            toId: firstNpc.id,
            label: 'Aliado em Teste',
            affinityDelta: 1,
            trustDelta: 1,
            tensionDelta: 0,
            fearDelta: 0,
            respectDelta: 1,
            attachmentDelta: 1,
            summary: `Colaboração inicial durante "${episode.title}".`,
            addHistory: `Trabalharam juntos em ${episode.title}.`,
          },
        ]
      : [],
    playerUpdates: {
      addNotes: [`Concluiu o episódio "${episode.title}".`],
      addInventory: [],
      removeInventory: [],
      addConditions: [],
      removeConditions: [],
    },
  };
}

export function buildMockKeeperOutput(
  snapshot: CampaignSnapshot,
  episode: Episode,
  scmSummary: string
): KeeperUpdateOutput {
  const nextDay = snapshot.timeline.currentDay + 1;
  const nextTime = '08:30';
  const nextDate = `Dia ${nextDay} — ${nextTime}`;
  const firstClock = snapshot.worldState.clocks[0];

  const cleanDesc = scmSummary
    .replace(/^#+\s.*$/gm, '')
    .replace(/[*_`]/g, '')
    .replace(/^-\s*/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 220);

  return {
    newDay: nextDay,
    newTimeOfDay: nextTime,
    newInWorldDate: nextDate,
    timelineEvents: [
      {
        inWorldTime: episode.timeframe.endLimit,
        day: snapshot.timeline.currentDay,
        title: `Desfecho de "${episode.title}"`,
        description: cleanDesc || `Episódio "${episode.title}" concluído dentro do timeframe.`,
        involvedIds: ['player', ...episode.featuredCharacterIds.slice(0, 2)],
      },
    ],
    worldSummary: `${snapshot.worldState.summary} (Atualizado após "${episode.title}".)`,
    activeLocationId: episode.featuredLocationId || snapshot.worldState.activeLocationId || undefined,
    addActiveFacts: [`Consequências de "${episode.title}" já repercutem no dia seguinte.`],
    removeActiveFacts: [],
    clockUpdates: firstClock
      ? [{ id: firstClock.id, delta: 1 }]
      : [],
    continuityAlerts: [],
    continuityBrief: `O episódio "${episode.title}" encerrou dentro do timeframe (${episode.timeframe.endLimit}). Agora é ${nextDate}. Mantenha todas as consequências e memórias dos NPCs coerentes.`,
    scheduledEventsToAdd: [],
    completedScheduledEventIds: [],
  };
}

export function buildMockGmdNextEpisode(
  snapshot: CampaignSnapshot,
  season: Season,
  arc: Arc,
  finishedEpisode: Episode,
  _scmSummary: string
): GmdNextEpisodeOutput {
  const remaining = arc.milestones.filter(m => !m.completed);
  const day = snapshot.timeline.currentDay;
  const start = snapshot.timeline.currentInWorldDate;
  const end = `Dia ${day} — 18:00`;

  const willAdvance = remaining.length <= 1;
  const linkedGuaranteedToResolve = willAdvance
    ? season.plotSeeds
        .filter((s) => s.priority === 'must_happen' && arc.linkedSeedIds.includes(s.id) && s.status !== 'resolved')
        .map((s) => s.id)
    : [];

  return {
    rewriteNeeded: true,
    rewriteRationale: `Os eventos de "${finishedEpisode.title}" abriram novos desdobramentos; o GMD ajustou o ritmo do Arco ${arc.number} para refletir as escolhas do jogador.`,
    updatedSeasonNotes: `${season.directorNotes}\n[Pós-Ep ${finishedEpisode.number}] Adaptação aplicada mantendo o End Goal: ${season.endGoal}`,
    updatedArcObjective: arc.objective,
    completedMilestoneTitles: remaining.slice(0, 1).map(m => m.title),
    carryOverMilestoneTitles: [],
    resolvedSeedIds: linkedGuaranteedToResolve,
    advanceToNextArc: willAdvance,
    nextEpisode: {
      title: `Novas Pistas à Luz do Dia`,
      centralTheme: 'Caçada e Escalada Tática',
      briefing: `A manhã seguinte aos eventos de "${finishedEpisode.title}" começa com movimentação hostil nos bastidores e um recado urgente deixado para o protagonista. Consequências reais e sem plot armor.`,
      directorSecretNotes: `SEGREDO DO GMD (OCULTO DO NARRATOR): Conectar as pistas descobertas aqui ao clímax do Arco ${arc.number} somente conforme as escolhas do jogador.`,
      openingScene: `A manhã de **${start}** traz um silêncio enganoso após os acontecimentos de **${finishedEpisode.title}**. As consequências das suas escolhas já começam a se mover nos bastidores, e um novo contato deixou um recado urgente ligado ao objetivo do arco (**${arc.objective}**).\n\nVocê tem até **${end}** antes que o próximo movimento dos seus adversários se concretize. **${snapshot.player.name}**, por onde você quer começar?`,
      focusBeats: ['Seguir a pista deixada pelo episódio anterior', 'Confrontar a nova complicação antes do pôr do sol'],
      featuredLocationId: snapshot.worldState.activeLocationId,
      featuredCharacterIds: snapshot.characters.slice(0, 3).map((c) => c.id),
      timeframe: {
        startTime: start,
        endLimit: end,
        durationLabel: 'Manhã até o pôr do sol',
        hardBoundaryNote: `O episódio deve respeitar a janela até ${end}.`,
      },
    },
  };
}
