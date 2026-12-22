import type {
  LocationAccessLevel,
  LocationCategory,
  LocationFile,
  LocationScope,
  LocationStatus,
  SubLocation,
} from './world.js';

export const LOCATION_SCOPE_LABELS: Record<LocationScope, string> = {
  canonical: 'Canônico (Campanha)',
  agnostic: 'Agnóstico (Reutilizável)',
};

export const LOCATION_CATEGORY_LABELS: Record<LocationCategory, string> = {
  hq_base: 'Base / Quartel-General',
  secret_facility: 'Instalação Secreta',
  city_landmark: 'Ponto Urbano / Marco',
  wilderness: 'Ermo / Natureza',
  transit: 'Trânsito / Veículo / Estrada',
  other: 'Outro',
};

export const LOCATION_ACCESS_LABELS: Record<LocationAccessLevel, string> = {
  public: 'Público',
  restricted: 'Restrito',
  secret: 'Secreto',
};

export const LOCATION_STATUS_LABELS: Record<LocationStatus, string> = {
  intact: 'Intacto',
  damaged: 'Danificado',
  compromised: 'Comprometido',
  under_lockdown: 'Em Lockdown',
  abandoned: 'Abandonado',
  destroyed: 'Destruído',
};

export type LocationPreset = Omit<LocationFile, 'updatedAt' | 'subLocations'> & {
  subLocations?: SubLocation[];
};

/**
 * Built-in reusable agnostic locations seeded into `data/locations/`
 * so any campaign (Marvel, DC, Star Wars, RPG Clássico, etc.) can import them in 1 click.
 */
export const BUILT_IN_AGNOSTIC_LOCATIONS: LocationPreset[] = [
  {
    id: 'agnostic_floresta_russa',
    name: 'Floresta Russa (Taiga)',
    scope: 'agnostic',
    category: 'wilderness',
    region: 'Sibéria / Fronteira Boreal',
    controlledBy: 'Nenhum (Território Ermo)',
    accessLevel: 'public',
    status: 'intact',
    description:
      'Extensão gelada de pinheiros altos, neve profunda e antigas trilhas madeireiras quase apagadas pelo inverno.',
    atmosphere:
      'Silêncio abafado pela neve, vento cortante, céu cinza-chumbo e visibilidade curta entre troncos escuros.',
    currentState: 'Nevasca leve com temperaturas abaixo de zero.',
    features: [
      'Frio extremo (-18°C) exige abrigo ou resistência',
      'Sem sinal de celular e rádio instável',
      'Pegadas na neve entregam qualquer deslocamento',
      'Claras linhas de emboscada entre pinheiros densos',
    ],
    hiddenCues:
      'Fios de aço antigos e marcas de esteiras pesadas aparecem sob a neve perto de uma encosta rochosa.',
    secrets: [
      'Um bunker soviético desativado existe sob a encosta rochosa com energia de reserva ainda ativa.',
    ],
    connectedLocationIds: [],
    notableFacts: ['Distante de estradas pavimentadas; evacuação aérea só em clareiras estreitas.'],
    tags: ['agnostico', 'neve', 'floresta', 'sobrevivencia', 'emboscada'],
  },
  {
    id: 'agnostic_ilha_pacifico',
    name: 'Ilha Remota do Pacífico',
    scope: 'agnostic',
    category: 'wilderness',
    region: 'Pacífico Sul (Fora das Rotas Comerciais)',
    controlledBy: 'Nenhum / Disputado',
    accessLevel: 'restricted',
    status: 'intact',
    description:
      'Ilha vulcânica cercada por recifes afiados, mata tropical fechada e uma pequena pista de pouso tomada por cipós.',
    atmosphere:
      'Calor úmido, cheiro de sal e vegetação molhada, som constante de ondas batendo nas falésias e insetos.',
    currentState: 'Maré alta e nuvens pesadas de tempestade tropical no horizonte.',
    features: [
      'Recifes impedem atracação de barcos grandes',
      'Pista de pouso improvisada (curta e irregular)',
      'Mata fechada bloqueia visão aérea/satélite',
      'Tempestades súbitas cortam comunicações',
    ],
    hiddenCues:
      'Um zumbido grave e constante vibra no solo perto da cratera, apesar de nenhuma estrutura aparecer na superfície.',
    secrets: [
      'Existe um hangar camuflado dentro da parede interna da falésia com acesso submarino.',
    ],
    connectedLocationIds: [],
    notableFacts: ['Localizada a horas de voo do continente mais próximo.'],
    tags: ['agnostico', 'ilha', 'selva', 'isolado', 'missao'],
  },
  {
    id: 'agnostic_galpao_portuario',
    name: 'Galpão Portuário Abandonado',
    scope: 'agnostic',
    category: 'city_landmark',
    region: 'Docas Industriais',
    controlledBy: 'Submundo / Neutro',
    accessLevel: 'public',
    status: 'abandoned',
    description:
      'Armazém metálico gigante à beira do cais, lotado de contêineres enferrujados, guindastes travados e passarelas altas.',
    atmosphere:
      'Cheiro de óleo diesel e maresia, pingos ecoando nas chapas de zinco, claraboias quebradas deixando frestas de luz.',
    currentState: 'Vazio na superfície, mas com marcas recentes de pneus no piso molhado.',
    features: [
      'Passarelas metálicas elevadas dão vantagem de altura',
      'Contêineres criam labirinto de cobertura pesada',
      'Guindaste suspenso pode ser derrubado ou acionado',
      'Saída direta para o cais e água profunda',
    ],
    hiddenCues:
      'Um dos contêineres no fundo tem um cadeado novo e limpo, diferente da ferrugem do resto do galpão.',
    secrets: [
      'O ponto é usado como entreposto de contrabando de tecnologia militar às terças e sextas.',
    ],
    connectedLocationIds: [],
    notableFacts: ['Câmeras da autoridade portuária não cobrem o interior do galpão.'],
    tags: ['agnostico', 'urbano', 'combate', 'docas', 'noir'],
  },
  {
    id: 'agnostic_base_subterranea',
    name: 'Base Subterrânea Clandestina',
    scope: 'agnostic',
    category: 'secret_facility',
    region: 'Subsolo / Bunker Oculto',
    controlledBy: 'Facção Secreta',
    accessLevel: 'secret',
    status: 'under_lockdown',
    description:
      'Complexo blindado escavado dezenas de metros abaixo da superfície, com corredores estéreis, portas herméticas e sala de servidores.',
    atmosphere:
      'Ar reciclado frio, zumbido elétrico contínuo, iluminação branca fria ou vermelha de emergência.',
    currentState: 'Protocolo de segurança ativo com controle biométrico nas comportas.',
    features: [
      'Portas blindadas com trava eletrônica de lockdown',
      'Dutos de ventilação estreitos conectam setores',
      'Gerador auxiliar no nível inferior sustenta as defesas',
      'Câmeras de vigilância com pontos cegos nas esquinas',
    ],
    hiddenCues:
      'Os selos de contenção de um laboratório lateral mostram marcas recentes de impacto vindas de dentro.',
    secrets: [
      'Há um protocolo de autodestruição de 5 minutos vinculado ao terminal central do diretor.',
    ],
    connectedLocationIds: [],
    notableFacts: ['Sinais externos não penetram o concreto reforçado sem repetidores.'],
    tags: ['agnostico', 'base', 'infiltracao', 'secreto', 'tecnologia'],
  },
  {
    id: 'agnostic_estrada_noturna',
    name: 'Estrada Noturna Chuvosa',
    scope: 'agnostic',
    category: 'transit',
    region: 'Rodovia Interestadual Isolada',
    controlledBy: 'Nenhum (Via Pública)',
    accessLevel: 'public',
    status: 'intact',
    description:
      'Trecho escuro de rodovia cercado por mata e barrancos, com asfalto encharcado e quilômetros até o próximo posto.',
    atmosphere:
      'Chuva batendo forte no para-brisa, faróis cortando a neblina, asfalto espelhado e trovões ao longe.',
    currentState: 'Tráfego quase nulo e pista escorregadia.',
    features: [
      'Visibilidade reduzida fora do facho dos faróis',
      'Pista molhada dificulta manobras em alta velocidade',
      'Acostamento estreito com barranco lateral',
      'Ideal para perseguições veiculares ou bloqueios',
    ],
    hiddenCues:
      'Um carro sem faróis está estacionado no recuo de terra alguns metros adiante, com o motor ainda soltando vapor.',
    secrets: [
      'A ponte 2 km à frente foi sabotada ou vigiada por uma equipe de interceptação.',
    ],
    connectedLocationIds: [],
    notableFacts: ['Reforços levam pelo menos 25 minutos para alcançar este quilômetro.'],
    tags: ['agnostico', 'estrada', 'perseguicao', 'chuva', 'viagem'],
  },
  {
    id: 'agnostic_navio_cargueiro',
    name: 'Navio Cargueiro em Alto-Mar',
    scope: 'agnostic',
    category: 'transit',
    region: 'Águas Internacionais',
    controlledBy: 'Companhia Marítima / Mercenários',
    accessLevel: 'restricted',
    status: 'intact',
    description:
      'Cargueiro de aço de 180 metros balançando em ondas pesadas, com pilhas de contêineres no convés e casa de máquinas barulhenta.',
    atmosphere:
      'Vento salgado violento, convés escorregadio, rugido constante dos motores diesel e luzes de navegação piscando.',
    currentState: 'Em curso constante sob mar agitado.',
    features: [
      'Sem rota fácil de fuga (alto-mar ao redor)',
      'Convés molhado e inclinando com as ondas',
      'Ponte de comando controla radar, leme e alarmes',
      'Casa de máquinas abafa som de disparos e combate',
    ],
    hiddenCues:
      'A tripulação evita o porão número 3 e guardas armados fora do padrão fazem rodízio na escotilha.',
    secrets: [
      'O navio transporta uma carga viva ou artefato de alto risco sob bandeira falsa.',
    ],
    connectedLocationIds: [],
    notableFacts: ['Fora da jurisdição direta de qualquer país.'],
    tags: ['agnostico', 'navio', 'mar', 'infiltracao', 'acao'],
  },
];

/**
 * Quick canonical headquarters/landmark examples users can insert and customize in 1 click.
 */
export const CANONICAL_LOCATION_EXAMPLES: LocationPreset[] = [
  {
    id: 'base_secreta_shield',
    name: 'Base Secreta da S.H.I.E.L.D.',
    scope: 'canonical',
    category: 'secret_facility',
    region: 'Coordenadas Classificadas',
    controlledBy: 'S.H.I.E.L.D.',
    accessLevel: 'secret',
    status: 'intact',
    description:
      'Instalação tática oculta com hangar de Quinjets, centro de inteligência holográfico, celas de contenção para super-humanos e arsenal restrito.',
    atmosphere:
      'Aço escovado, telas táticas azuis, movimento disciplinado de agentes e protocolos rígidos de credencial.',
    currentState: 'Operação normal em nível de alerta Bravo.',
    features: [
      'Hangar oculto com Quinjets prontos para decolagem',
      'Celas de contenção reforçadas contra poderes',
      'Sala de comando com varredura global por satélite',
      'Defesas automatizadas e bloqueio biométrico por nível',
    ],
    hiddenCues:
      'Um dos terminais do nível 7 recebe pacotes criptografados fora da rede oficial da diretoria.',
    secrets: [
      'Existe uma célula adormecida infiltrada entre os técnicos de segurança do setor de contenção.',
    ],
    connectedLocationIds: [],
    notableFacts: ['Localização conhecida apenas por agentes de credencial Nível 7 ou superior.'],
    tags: ['canonico', 'shield', 'base', 'secreto', 'herois'],
  },
  {
    id: 'mansao_xmen',
    name: 'Mansão dos X-Men (Instituto Xavier)',
    scope: 'canonical',
    category: 'hq_base',
    region: 'Westchester, Nova York',
    controlledBy: 'X-Men',
    accessLevel: 'restricted',
    status: 'intact',
    description:
      'Propriedade histórica cercada por jardins e bosques que serve de escola para jovens mutantes na superfície e base tática de alta tecnologia no subsolo.',
    atmosphere:
      'Calor humano e conversas de alunos nos corredores superiores; silêncio metálico e alta tecnologia nos subníveis.',
    currentState: 'Aulas em andamento; Blackbird em manutenção no hangar.',
    features: [
      'Sala de Perigo holográfica no subsolo',
      'Cérebro (amplificador telepático) em câmara blindada',
      'Hangar camuflado sob a quadra de basquete (X-Jet)',
      'Enfermaria equipada para fisiologia mutante',
    ],
    hiddenCues:
      'Os sensores perimetrais do bosque leste dispararam alarmes falsos duas vezes nesta semana.',
    secrets: [
      'Protocolos de contingência secretos contra ameaças nível Ômega estão arquivados sob trava psíquica.',
    ],
    connectedLocationIds: [],
    notableFacts: ['A população local conhece o lugar apenas como escola particular para jovens superdotados.'],
    tags: ['canonico', 'x-men', 'mansao', 'base', 'mutantes'],
  },
  {
    id: 'avengers_tower',
    name: 'Avengers Tower',
    scope: 'canonical',
    category: 'hq_base',
    region: 'Midtown Manhattan, Nova York',
    controlledBy: 'Vingadores',
    accessLevel: 'restricted',
    status: 'intact',
    description:
      'Arranha-céu icônico de vidro e aço no coração de Manhattan com laboratórios avançados, plataforma de pouso aérea, salão tático e reator próprio.',
    atmosphere:
      'Vista panorâmica da cidade, arquitetura futurista limpa, voz calma da IA de monitoramento nos alto-falantes.',
    currentState: 'Escudos perimetrais em standby; tráfego intenso em Manhattan lá embaixo.',
    features: [
      'Plataforma de pouso externa para jatos e armaduras',
      'IA integrada controla portas, sensores e defesas',
      'Laboratório de engenharia/biotecnologia de ponta',
      'Alta visibilidade pública (qualquer batalha vira notícia imediata)',
    ],
    hiddenCues:
      'O subsolo restrito mantém um consumo de energia bem acima do que consta nos projetos públicos do prédio.',
    secrets: [
      'Um cofre blindado no subnível guarda tecnologia alienígena confiscada que ainda emite radiação residual.',
    ],
    connectedLocationIds: [],
    notableFacts: ['Símbolo público dos heróis — ataques aqui atraem imprensa e autoridades em minutos.'],
    tags: ['canonico', 'vingadores', 'nova_york', 'base', 'tecnologia'],
  },
];
