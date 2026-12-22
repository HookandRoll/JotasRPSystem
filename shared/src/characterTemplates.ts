export interface ImportedConnectionDraft {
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

export const CHARACTER_BATCH_JSON_TEMPLATE = {
  rps_template_version: 3,
  characters: [
    {
      name: 'Logan (Wolverine)',
      role: 'Batedor / Combatente dos X-Men',
      tier: 'neutral',
      threatTier: 'elite',
      threatLevel: 5,
      stats: {
        Força: 4,
        Agilidade: 4,
        Mente: 3,
        Presença: 5,
        Constituição: 6,
      },
      status: 'active',
      subStatus: 'available',
      subStatusNote: 'De prontidão na mansão, desconfiado de visitantes novos',
      currentLocationId: 'mansao_xmen',
      appearance:
        'Baixo e extremamente musculoso, cabelos escuros espetados nas laterais, costeletas marcadas, olhar feroz, jaqueta de couro surrada e cheiro de charuto.',
      personality:
        'Ríspido, solitário, desconfiado de autoridades, mas ferozmente leal a quem conquista sua confiança e protetor com jovens mutantes.',
      speechStyle:
        'Frases curtas, diretas e secas. Usa "garoto/garota" ou "bub", rosna quando irritado, evita discursos longos.',
      exampleDialogue:
        '"Olha só, não tô aqui pra discurso bonito. Diz onde eles tão antes que eu perca a paciência." / "Fica atrás de mim. Eu resolvo isso rápido."',
      powersOrTraits:
        'Fator de cura acelerado, esqueleto e garras retráteis de adamantium, sentidos animais aguçados, combate corpo a corpo letal.',
      weaknesses:
        'Magnetismo (esqueleto de metal), ataques psíquicos intensos, sobrecarga sensorial, fúria berserker.',
      backstory:
        'Sobrevivente do programa Arma X com memórias fragmentadas; encontrou propósito lutando ao lado dos X-Men.',
      actingSubtext:
        'Fica subitamente silencioso e muda de assunto se mencionarem laboratórios no Canadá; posiciona-se sempre de costas para a parede.',
      goals: ['Proteger os alunos do Instituto', 'Descobrir quem está caçando mutantes'],
      secrets: ['Sente culpa por missões antigas que prefere nunca contar aos mais novos'],
      tags: ['x-men', 'mutante', 'combate', 'feroz'],
    },
  ],
  factions: [
    {
      id: 'instituto_xavier',
      name: 'Instituto Xavier (X-Men)',
      kind: 'faction',
      leader: 'Charles Xavier (Professor X)',
      territory: 'Mansão Xavier, Westchester (Nova York)',
      ideology: 'Coexistência pacífica entre humanos e mutantes através de educação e proteção.',
      memberIds: ['Logan (Wolverine)'],
      minionIds: [],
      power: 8,
      influence: 6,
      stanceTowardPlayer: 'neutral',
      currentGoal: 'Recrutar e treinar novos mutantes com segurança.',
      currentActivity: 'Monitorando sinais mutantes pelo Cérebro e protegendo jovens ameaçados.',
      factionRelations: [
        {
          targetFactionId: 'irmandade_de_mutantes',
          status: 'at_war',
          note: 'Conflito ideológico e tático aberto pela liderança do futuro mutante.',
        },
      ],
    },
  ],
  relations: [
    {
      fromName: 'Logan (Wolverine)',
      toName: 'Scott Summers (Ciclope)',
      label: 'Rivalidade de Equipe',
      affinity: -1,
      trust: 4,
      tension: 7,
      fear: 0,
      respect: 6,
      attachment: 4,
      isRomantic: false,
      summary: 'Atrito constante sobre liderança e métodos, mas confiam um no outro quando o combate começa.',
      historyBasis: 'Missões conjuntas nos X-Men onde divergem em disciplina vs. instinto.',
    },
  ],
};

export const BESTIARY_JSON_TEMPLATE = {
  rps_bestiary_version: 1,
  bestiary: [
    {
      id: 'purificador_choque',
      name: 'Soldado de Choque dos Purificadores',
      factionId: 'purificadores_stryker',
      threatTier: 'minion',
      role: 'Tropa Antimutante Básica',
      description: 'Militante fanático com armadura tática leve branca e preta, capacete com visor e escudos balísticos.',
      equipmentOrPowers: 'Rifle de assalto com munição de contenção/incendiária, granadas de atordoamento e bastões de choque.',
      tactics: 'Ataca em esquadrões de 3 a 6 usando fogo cruzado e tentando cercar jovens mutantes isolados.',
      weaknesses: 'Humano comum; moral quebra se o comandante cair ou diante de mutantes de alto impacto.',
      tags: ['purificadores', 'capanga', 'antimutante'],
    },
  ],
};

export const CHARACTER_MARKDOWN_TEMPLATE = `# Nome: Ororo Munroe (Tempestade)
Papel: Líder de Campo dos X-Men
Categoria: ally
Nível de Ameaça: boss
Status: active
Substatus: available
Nota de Substatus: Coordenando o treino da equipe no pátio da mansão
Local Inicial: mansao_xmen
Aparência: Mulher alta e imponente de pele escura, longos cabelos brancos que flutuam quando usa seus poderes, olhos azuis intensos que brilham em branco sob tempestades.
Personalidade: Serena, nobre, estratégica, compassiva mas implacável quando precisa proteger inocentes.
Jeito de Falar: Voz firme, calma e eloquente; fala com autoridade natural e metáforas sutis da natureza sem perder objetividade em combate.
Exemplos de Fala: "A tempestade não pede permissão para cair — e nem eu." / "Respire fundo, Logan. Raiva sem direção só nos custa tempo."
Poderes: Controle atmosférico total (raios, ventos, neblina, voo em correntes de ar, queda súbita de temperatura).
Fraquezas: Claustrofobia severa em espaços fechados; emoções extremas podem desestabilizar o clima ao redor.
História: Reverenciada no Quênia antes de se unir aos X-Men; grande amiga e âncora emocional de Logan e da equipe.
Subtexto de Atuação: Quando pressionada por escolhas impossíveis, sua respiração fica fria e o ar ao redor ganha leve estática antes de responder.
Objetivos: Manter os X-Men unidos; impedir uma guerra aberta entre humanos e mutantes.
Segredos: Teme que o peso da liderança a afaste de sua própria humanidade.
Tags: x-men, mutante, tempestade, lider
---
# Nome: Erik Lehnsherr (Magneto)
Papel: Líder da Irmandade de Mutantes
Categoria: villain
Nível de Ameaça: omega
Status: active
Substatus: on_mission
Nota de Substatus: Reagrupando aliados fora do radar dos governos
Local Inicial: asteroide_m
Aparência: Homem imponente de cabelos prateados, postura aristocrática, capa carmesim e capacete metálico contra telepatia.
Personalidade: Visionário, brilhante, orgulhoso, implacável com inimigos dos mutantes, mas respeita força e convicção genuína.
Jeito de Falar: Culto, pausado, teatral e incisivo; trata adversários respeitados como iguais filosóficos e despreza hipocrisia.
Exemplos de Fala: "Vocês constroem gaiolas e chamam de paz. Eu prefiro derreter as grades." / "Não confunda prudência com fraqueza."
Poderes: Manipulação absoluta de campos magnéticos e metais, escudos eletromagnéticos, voo.
Fraquezas: Esgotamento físico ao mover massas colossais; arrogância estratégica quando subestima alianças inesperadas.
História: Sobrevivente de perseguições humanas; antigo amigo e rival ideológico de Charles Xavier.
Objetivos: Garantir a soberania mutante a qualquer custo.
Segredos: Evita confronto direto contra adversários que provaram poder destruir ameaças nível Ômega.
Tags: irmandade, mutante, magnetismo, vilao
`;

export const CHARACTER_AI_PROMPT_TEMPLATE = `Preencha o template JSON abaixo para os personagens que eu listar no final.
REGRAS:
- Responda APENAS com um JSON válido exatamente nesse formato (sem texto antes ou depois).
- "tier" deve ser um destes: "villain", "secondary", "tertiary", "ally" ou "neutral".
- "threatTier" (legado): "civilian", "minion", "trained", "elite", "boss" ou "omega". Opcionalmente use também "threatLevel" (1 a 10) e "stats" ({ "Força": 1..10, "Agilidade": 1..10, "Mente": 1..10, "Presença": 1..10, "Constituição": 1..10 }) para personagens assimétricos (ex.: Juggernaut com Força 8 / Constituição 8 / Agilidade 2 / Mente 2 / Presença 7).
- "status" deve ser: "active", "injured", "missing", "dead" ou "retired".
- "subStatus" deve ser: "available", "training", "on_mission", "recovering", "captured", "in_hiding", "busy", "unconscious" ou "patrolling" (use "subStatusNote" para detalhar a situação momentânea sem alterar "appearance").
- "currentLocationId" (opcional): slug do local inicial em snake_case (ex.: "mansao_xmen").
- Capriche em "appearance" (traços físicos permanentes — nunca roupa temporária), "personality", "speechStyle" (tom de voz, gírias, cadência), "exampleDialogue" (2 a 3 falas icônicas), "powersOrTraits" e "weaknesses".
- Em "actingSubtext", escreva APENAS sinais comportamentais/tiques observáveis (sem revelar o segredo bruto — isso vai para o Narrator atuar sem dar spoiler). Em "secrets", coloque os segredos reais (exclusivos do GMD/Keeper).
- Opcionalmente, preencha também "factions" (facções/grupos/atores solo/círculos pessoais), "relations" (relações de 6 eixos entre os personagens: affinity/trust/respect de -10 a 10, tension/fear de 0 a 10, attachment de 0 a 10 ou 11 a 20 quando isRomantic=true), "bestiary" (tropas/capangas genéricos) e "locations" (incluindo "subLocations" para salas/alas internas).

TEMPLATE JSON:
${JSON.stringify(CHARACTER_BATCH_JSON_TEMPLATE, null, 2)}

PERSONAGENS PARA CRIAR (edite esta lista):
1. [Coloque aqui o Personagem 1]
2. [Coloque aqui o Personagem 2]
3. [Coloque aqui o Personagem 3]`;
