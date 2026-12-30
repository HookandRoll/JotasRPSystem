# Arquitetura e Operação — RolePlayingSystem

O projeto funciona na máquina do jogador. Use uma única instância do servidor para cada diretório de dados. A interface e a API compartilham tipos e devem ser atualizadas juntas.

### Continuidade das campanhas · 13 de dezembro de 2026

- Antes da primeira execução da versão nova, guarde uma cópia privada de `data/` com o servidor parado. O servidor recupera publicações pendentes na inicialização. Inclua os arquivos ocultos e o diretório `.rps/` ao copiar uma campanha.
- No Windows, a inicialização protege as chaves legadas em texto simples com DPAPI, vinculada ao perfil do usuário. Ao transferir a instalação para outra conta ou máquina, pode ser preciso informar as credenciais novamente. A tela mostra apenas se existe uma chave. Configure chaves pelo ambiente do servidor em outros sistemas.
- Se um episódio antigo tiver `summary.md` sem registro de até onde o SCM trabalhou, a mesa mostra o resumo e permite vincular a última mensagem já processada. Faça isso antes do próximo checkpoint ou encerramento. As mensagens seguintes serão consideradas no próximo processamento.
- Um episódio concluído fica disponível para consulta. A nova versão preserva as fichas nas próximas trocas de sistema. Registros perdidos ou duplicados antes da atualização continuam exigindo revisão do histórico ou recuperação de uma cópia anterior.

---

## 1. Visão Geral & Princípios Arquiteturais

O **RolePlayingSystem** é uma engine narrativa **local-first** (Web App + Backend local + persistência em disco) construída em TypeScript para campanhas longas de RPG assistidas por IA, projetada em torno de **6 pilares**:

1. **Persistência local.** O servidor mantém arquivos JSON, JSONL, Markdown e imagens. A seção 3 descreve a recuperação das operações de jogo que alteram mais de um arquivo.
2. **4 Agentes Especializados & Roteamento Híbrido de Modelos:** **GMD**, **SCM**, **Keeper** e **Narrator** são configuráveis independentemente — podendo misturar **Antigravity CLI (`agy`)**, **Codex CLI (`codex`)**, **Claude CLI (`claude`)**, **modelos locais sem censura (Ollama / LM Studio / KoboldCpp)** e **APIs em nuvem (OpenRouter, OpenAI, Gemini, Anthropic)**.
3. **Hierarquia Narrativa Estruturada:** `Campanha (sem End Goal) → Seasons (com End Goal + Plot Seeds do jogador) → Arcos (conectados ou independentes) → Episódios (com Tema Central + Timeframe estrito)`.
4. **Contexto do narrador.** O servidor separa o plano do diretor dos dados da cena. O modo Sem Puxar Socos orienta o modelo a respeitar as consequências para todos os personagens.
5. **Agência Absoluta do Jogador:** o Narrator nunca age, fala ou rola dados pelo protagonista; testes pausam o turno via `<ROLL_REQUEST>` e passam o controle ao **Dice Roller integrado** (incluindo **Push Roll** sob escolha exclusiva do jogador).
6. **Universo Vivo & Escalável para Centenas de NPCs:** **Sistema de Facções / Atores Solo / Círculos Pessoais**, **World State Regenerator** entre Arcos/Seasons, **Relações de 6 Eixos** salvas em shards esparsos por entidade e **Recuperação Sob Demanda por Menção (`[FORA DE CENA]`)**.

---

## 2. Topologia do Sistema (Como Está Rodando)

```mermaid
flowchart TB
    USER["Navegador (http://localhost:5173)"]
    CLIENT["Frontend React + Vite + TailwindCSS (@rps/client)"]
    SERVER["Backend Express + SSE Stream (@rps/server :3001)"]
    SHARED["Schemas Zod & Regras Compartilhadas (@rps/shared)"]
    DISK[("Memória em Disco (d:/RolePlayingSystem/data/)")]

    subgraph ENGINE["Motores Determinísticos (Servidor)"]
        DICE["Dice Engine (LiteDnD d20 + Year Zero d6/Push)"]
        TIME["Time Engine (Relógio/Data Realistas)"]
        INGEST["Context Ingest (URLs, Lote JSON/MD, SillyTavern Cards)"]
        PORTRAIT["Portrait Engine (Upload + Batch SVG / AGY CLI)"]
    end

    subgraph AGENTS["Orquestrador dos 4 Agentes"]
        N["Narrator (Tempo Real / SSE + Multi-NPC)"]
        SCM["SCM (Summary + Fichas + 6 Eixos)"]
        K["Keeper (Timeline + World State + Regenerator)"]
        GMD["GMD (Seasons, Arcos, Reescrita, Rede)"]
    end

    ROUTER["Hybrid LLM Router (agy_cli / codex_cli / claude_cli / Ollama / LM Studio / OpenRouter / Gemini / Anthropic / Mock)"]

    USER <--> CLIENT
    CLIENT <-->|"REST + Proxy /api + SSE"| SERVER
    CLIENT -.-> SHARED
    SERVER -.-> SHARED
    SERVER <--> ENGINE
    SERVER <--> DISK
    SERVER <--> AGENTS
    AGENTS <--> ROUTER
```

### Workspaces do Monorepo (`npm workspaces`)
- **`shared/` (`@rps/shared`):** contratos e schemas **Zod** usados em tempo de execução tanto pelo servidor (validação de disco e de JSONs retornados pelas IAs) quanto pelo frontend:
  - [settings.ts](file:///d:/RolePlayingSystem/shared/src/settings.ts) — configuração dos 4 agentes e presets de provedores.
  - [ruleSystems.ts](file:///d:/RolePlayingSystem/shared/src/ruleSystems.ts) — definição de sistemas de regras base (`hero_world_yze`, `lite_dnd`) e extensíveis.
  - [rules.ts](file:///d:/RolePlayingSystem/shared/src/rules.ts) — fichas de protagonista dinâmicas, `RollRequest` e `RollResult`.
  - [world.ts](file:///d:/RolePlayingSystem/shared/src/world.ts) — `CharacterFile` (Ficha de Atuação), `LocationFile`, `LoreDocument`, `RelationEntry` (6 eixos + `computeRelationProfile`), `FactionState`, `WorldTurnReport`, `WorldState` e `Timeline`.
  - [campaign.ts](file:///d:/RolePlayingSystem/shared/src/campaign.ts) — `CampaignMeta`, `WorldHistoryEvent`, `Season`, `Arc`, `Episode` e `TranscriptEntry`.
  - [characterTemplates.ts](file:///d:/RolePlayingSystem/shared/src/characterTemplates.ts) — templates JSON, Markdown e prompt pronto para criação de elenco em lote.
  - [agents.ts](file:///d:/RolePlayingSystem/shared/src/agents.ts) — schemas estruturados de saída de GMD, SCM, Keeper, Gerador de Elenco, Proposta de Rede e World State Regenerator.
- **`server/` (`@rps/server`):** Express 5 + `tsx watch` na porta **`3001`**, responsável por persistência local, streaming SSE, execução de CLIs/APIs e motores determinísticos.
- **`client/` (`@rps/client`):** React 19 + Vite 6 + TailwindCSS 4 na porta **`5173`**, com proxy automático de `/api` para `http://127.0.0.1:3001`.

---

## 3. Estrutura de Memória em Disco (`data/`)

```text
d:\RolePlayingSystem\data\
├── settings.json                                  # Modelos, endpoints e parâmetros dos 4 agentes
├── systems\
│   ├── hero_world_yze.json                        # Sistema base Hero World (Year Zero Engine)
│   ├── lite_dnd.json                              # Sistema base RPG Clássico (LiteDnD)
│   └── <sistema_custom>.json                      # Sistemas clonados e estendidos pelo usuário
├── locations\                                     # Biblioteca global de Locais Agnósticos (Floresta Russa, Ilha do Pacífico, etc.)
└── campaigns\
    └── <campaign-id>\
        ├── .rps-pending.json                      # Diário temporário de uma operação confirmada
        ├── .rps\                                  # Planos, fichas arquivadas, checkpoints e recibos de comandos
        ├── campaign.json                          # Metadados, universo, sistema ativo, World History, ponteiros ativos
        ├── world\
        │   ├── player.json                        # Ficha do protagonista (atributos, perícias, poderes, recursos extras, retrato)
        │   ├── world_state.json                   # Estado global, facções/atores solo/círculos, Clocks, Boletins (worldTurns)
        │   ├── timeline.json                      # Data/hora/era atuais, local atual, história pré-campanha e eventos canônicos
        │   ├── characters\<npc-id>.json           # Fichas completas de atuação (físico, fala, exemplos, poderes, fraquezas, memórias)
        │   ├── locations\<loc-id>.json            # Locais e estado físico atual
        │   ├── lore\<doc-id>.json                 # Lore manual, arquivos subidos e textos extraídos de links/wikis
        │   ├── portraits\<arquivo>.(png|jpg|svg)  # Cabeças/retratos subidos ou gerados em lote
        │   └── relations\
        │       ├── index.json                     # Índice leve de contagem de shards
        │       └── by_entity\<entity-id>.json     # Relações indexadas pelos dois participantes
        └── seasons\
            └── season_01\
                ├── season.json                    # End Goal, condição de encerramento, Plot Seeds, notas do GMD
                └── arcs\
                    └── arc_01\
                        ├── arc.json               # Objetivo, riscos, conexões entre arcos, milestones
                        └── episodes\
                            └── ep_01\
                                ├── episode.json     # Tema Central, briefing (sem spoilers), directorSecretNotes (GMD-only), Timeframe
                                ├── transcript.jsonl # Turnos, falas multi-NPC, pedidos/resultados de dados e relógio por turno
                                └── summary.md       # Resumo canônico gerado pelo SCM
```

---

### 3.1 Gravação e recuperação por campanha

`server/src/storage/campaignTransaction.ts` prepara as alterações em memória. Etapas seguintes leem os valores preparados pelo mesmo comando. Antes de substituir os arquivos, o servidor grava o diário completo em arquivo temporário, sincroniza os dados e o renomeia. Se a operação falhar antes desse ponto, as mudanças preparadas são descartadas. Depois dele, a recuperação termina a publicação, confere os bytes de cada acréscimo na transcrição e remove o diário. Um conflito de conteúdo interrompe a recuperação para preservar o original.

A API coordena leituras e alterações da mesma campanha dentro de um processo. Uma requisição concorrente pode receber HTTP 409. Aguarde a operação em curso e atualize a mesa. O mecanismo abrange turnos, rolagens, checkpoints, encerramentos, transições de temporada, relações e trocas de sistema. Arquivos binários, criação e exclusão de campanhas e preferências globais têm ciclos próprios.

Os recibos em `.rps/turns` e `.rps/closures` reconhecem reenvios do mesmo comando. O SCM verifica um resumo SHA-256 do trecho já consumido e processa as mensagens novas em blocos de aproximadamente 24 mil caracteres, sem cortar uma mensagem. Falhas anteriores à confirmação podem exigir uma nova chamada a um provedor. Não edite o diário ou os recibos à mão.

## 4. Os 4 Agentes e o Fluxo de Execução

### 4.1 Roteamento Híbrido (`server/src/llm/llmClient.ts`)
Cada agente (`gmd`, `scm`, `keeper`, `narrator`) pode apontar para um provedor distinto:
- **`agy_cli`**: executa Antigravity CLI em modo headless (`agy -p ... --output-format text --disable-slash-commands`), detectando automaticamente `%LOCALAPPDATA%\agy\bin\agy.exe`.
- **`codex_cli`**: executa Codex CLI em modo headless (`codex exec --ephemeral --skip-git-repo-check -s read-only -o <tmp> -`), detectando `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe`.
- **`claude_cli`**: executa Claude CLI em modo headless (`claude -p --output-format json --tools "" --safe-mode --no-session-persistence`, prompt via stdin), detectando `%USERPROFILE%\.local\bin\claude.exe`.
- **`openai_compatible`**: cobre **Ollama**, **LM Studio**, **KoboldCpp** (ideais para rodar um modelo local sem censura no **Narrator**), **OpenRouter** e **OpenAI** — com streaming real via SSE.
- **`gemini`** e **`anthropic`**: APIs nativas com suporte a JSON estruturado e retry automático em caso de erro de validação Zod.
- **`mock`**: simulador offline completo para testar toda a engine sem consumir tokens.

### 4.2 Ciclo de Jogo em Tempo Real vs. Pipeline Pós-Episódio

```mermaid
sequenceDiagram
    participant P as Player (UI + Dice Roller)
    participant N as Narrator (Tempo Real)
    participant D as Disco (Context Pack / Shards)
    participant SCM as SCM
    participant K as Keeper (+ World Regenerator)
    participant GMD as GMD

    P->>N: Comando Inicial do Episódio (Tema Central + Fog-of-War)
    D-->>N: Briefing presente + Atores + 6 Eixos + [FORA DE CENA] sob menção
    N-->>P: Abertura em streaming (Multi-NPC [[NPC:id]] + avatares)

    P->>N: Declara ação (ex: investigar / viajar / lutar)
    N-->>P: Narra tensão + <SCENE_STATE> (relógio/speaker) + <ROLL_REQUEST>
    P->>P: Decide no Dice Roller (Rolar / Push Roll YZE / Mudar estratégia)
    P->>N: Confirma resultado mecânico real
    N-->>P: Resolve consequência (Sem Puxar Socos / Zero Plot Armor)

    Note over P,GMD: Encerrar episódio (alterações preparadas em conjunto)
    P->>SCM: Verifica o checkpoint e lê o trecho novo
    SCM->>D: Prepara resumo acumulado e efeitos novos
    SCM->>K: Passa summary.md
    K->>D: Avança timeline.json, Clocks, continuidade e alerts
    K->>GMD: Passa resumo + World State + Timeline + Plot Seeds
    GMD->>D: Propõe o episódio seguinte ou encerra a temporada
    opt Transição de Arco ou Season
        K->>D: World State Regenerator (Reações Diretas + Eventos Paralelos + Vida Própria)
    end
    D-->>P: Publica o conjunto e devolve o resultado confirmado
```

---

## 5. Subsistemas Críticos Implementados

### A. Fog-of-War & Anti-Plot-Armor (`contextBuilder.ts` + `prompts.ts`)
- O narrador recebe dados selecionados da cena, até 24 entradas recentes e até três resumos de episódios anteriores concluídos. Títulos internos de arcos, segredos dos NPCs e campos privados do diretor são omitidos. O filtro adicional oculta cópias literais das pistas e notas. Revise textos livres que possam revelar planos por paráfrase.
- A inspeção retorna texto e estatísticas. O editor da campanha continua recebendo os dados administrativos. Enquanto o provedor gera a resposta, a tela mostra uma prévia. Um fluxo compatível com OpenAI exige `[DONE]` ou término normal com `finish_reason: stop`.
- Temporadas planejadas guardam a proposta de abertura até a ativação. Na transição, os locais e personagens já existentes são preservados. O avanço além do último arco conclui a temporada e ativa a próxima planejada, se houver.

### B. Atuação Multi-NPC, Fichas Completas & Recuperação Sob Demanda
- Cada NPC possui **Ficha de Atuação completa** (`appearance`, `personality`, `speechStyle`, `exampleDialogue`, `powersOrTraits`, `weaknesses`, `actingSubtext`, `goals`, `secrets`, `memories`).
- **Camada dupla de segredos:** `secrets` fica restrito ao GMD/Keeper (oculto do Narrator pelo Fog-of-War para evitar vazamento de spoilers por modelos locais), enquanto `actingSubtext` envia apenas tiques e comportamentos observáveis (sem revelar o motivo oculto) para o Narrator atuar de forma sutil.
- Blocos `[[NPC:id_do_npc]]` e `[[NARRATOR]]` permitem que vários NPCs falem no mesmo turno, cada um renderizado com seu **próprio avatar (cabeça)** e nome em [PlayView.tsx](file:///d:/RolePlayingSystem/client/src/components/PlayView.tsx).
- **On-Demand Mention Retrieval:** antes de cada turno, o servidor varre as últimas 4 mensagens procurando nomes de NPCs fora de cena; se mencionados, hidrata apenas os cards e relações desses NPCs marcados como `[FORA DE CENA]` (com trava anti-teleporte), mantendo o contexto enxuto mesmo com centenas de NPCs em disco.

### C. Sistema de Relações de 6 Eixos + Sharding Esparso
- **6 Eixos:** `affinity` (`-10..+10`), `trust` (`-10..+10`), `tension` (`0..10`), `fear` (`0..10`), `respect` (`-10..+10`) e `attachment` (`0..10`, ou `0..20` quando `isRomantic = true`).
- **Arquétipos Únicos Emergentes (`computeRelationProfile`):** calcula automaticamente combos como `Rivalidade Amigável` (Respeito alto + Tensão alta + Afinidade ≥ 0), `Rivalidade Hostil` (Respeito baixo + Tensão alta), `Irmandade / Melhores Amigos` (ex: Apego 10/10), `Romance Profundo` (ex: Apego 18/20), `Inimigo Amedrontado`, `Laço Profundo em Crise`, etc.
- **Armazenamento Sharded:** gravado em `world/relations/by_entity/<id>.json` (sem pares neutros), exibido no **Header** do personagem falando e recalculado pelo **SCM** ao fim de cada episódio.

A consulta do turno usa o catálogo de nomes e locais da campanha e carrega as fichas e os arquivos de relações pertinentes. A montagem inicial do catálogo, sua reconstrução após edições, a consulta de documentos de lore e a visão administrativa ainda dependem do tamanho da campanha. O índice de relações versão 2 acompanha as escritas incrementais.

### D. Relógio & Data Realistas (`timeEngine.ts`)
- Avança automaticamente a cada turno via `<SCENE_STATE>` ou estimador determinístico em português:
  - Diálogo / combate rápido: `+1 min`
  - Trabalho / busca detalhada: `+30 min`
  - Carro na cidade: `+45 min`
  - Estrada / cidade vizinha: `+3h` (com virada automática de dia e data)
  - Dormir / descansar: `+8h`
- Ações e atalhos de avanço respeitam `timeframe.endLimit`. Informe o dia e o horário no formato `Dia 2 — 18:00`. O relógio deriva os rótulos da data, do dia e da hora numérica. O Keeper valida o deslocamento e os saltos entre temporadas admitem até 365 dias.

### E. Facções, Atores Solo, Círculos Pessoais & World State Regenerator
- Cada entrada em `worldState.factions` pode ser `faction` (grupo), `solo_actor` (1 NPC independente) ou `personal_circle` (círculo cotidiano/familiar).
- No **Campaign Creator (Passo 5)**, o GMD lê a **World History** (eventos pré-campanha + data/era inicial) e propõe as facções e a rede de conexões (com os 6 eixos calculados) para **revisão e confirmação do jogador**.
- Entre Arcos, entre Seasons ou sob comando manual (**Cofre do Mundo → Facções & Mundo Vivo**), o **World State Regenerator** gera o **Boletim do Universo** classificando cada evento em:
  - `direct_reaction` (ex: facção rival muda postura para `fearful` e evita confronto direto)
  - `indirect_ripple` (potência distante reage indiretamente)
  - `unaffected_own_life` (crises paralelas independentes ou pessoas comuns que veem no jornal e continuam vivendo seus próprios dramas cotidianos)

### F. Motores de Regras Extensíveis & Dice Roller (`diceEngine.ts` + `RuleSystemsView.tsx`)
- **2 motores de dados nativos:** `yze_pool` (pool de `d6` Base/Perícia/Poder, sucessos em `6`, `1`s como banes e **Push Roll** opcional com aplicação de trauma/stress) e `d20_lite` (`1d20` Normal/Vantagem/Desvantagem, modificadores, CD, críticos `20`/`1` e fórmulas livres).
- A troca de sistema valida a definição, arquiva a ficha e restaura os campos específicos ao retornar. Identidade, notas, inventário e condições acompanham o personagem. O usuário precisa resolver ou descartar uma rolagem em curso antes de mudar de sistema.
- O servidor guarda a rolagem pendente. O Push aplica o custo selecionado uma vez e sobrevive ao recarregamento. Descartar a rolagem após o Push mantém esse custo.

---

## 6. Mapa de Telas (Frontend) & Principais Endpoints (Backend)

### Telas em `client/src/components/`
| Tela | Arquivo | Função |
|---|---|---|
| **Mesa de Jogo** | [PlayView.tsx](file:///d:/RolePlayingSystem/client/src/components/PlayView.tsx) + [DiceRollerPanel.tsx](file:///d:/RolePlayingSystem/client/src/components/DiceRollerPanel.tsx) | Streaming do Narrator, Header com avatar/relações/relógio, Multi-NPC, Comando Inicial Fog-of-War, Dice Roller integrado, Checkpoint SCM e Pipeline de fim de episódio. |
| **Campaign Creator (6 Passos)** | [CampaignCreatorView.tsx](file:///d:/RolePlayingSystem/client/src/components/CampaignCreatorView.tsx) | Mundo/World History/Sistema → Protagonista → Lore/Arquivos/Links → Elenco/Templates/Cabeças → Facções & Rede (Confirmação) → Multi-Season (1..N). |
| **Seasons & Arcos** | [SeasonsView.tsx](file:///d:/RolePlayingSystem/client/src/components/SeasonsView.tsx) | Mapa hierárquico, Plot Seeds no meio da Season, ativação de episódios e leitura de `summary.md`. |
| **Cofre do Mundo** | [WorldVaultView.tsx](file:///d:/RolePlayingSystem/client/src/components/WorldVaultView.tsx) | Edição direta em disco: Protagonista, Elenco/NPCs (com cabeças), Facções & Mundo Vivo (World State Regenerator), Locais, Lore & Links, Relações (6 eixos) e Timeline/Clocks do Keeper. |
| **Sistemas de Regras** | [RuleSystemsView.tsx](file:///d:/RolePlayingSystem/client/src/components/RuleSystemsView.tsx) | Clonar, estender, salvar e trocar sistemas em campanhas existentes. |
| **4 Agentes (IA)** | [SettingsView.tsx](file:///d:/RolePlayingSystem/client/src/components/SettingsView.tsx) | Roteador híbrido independente por agente + presets + **Testar Conexão**. |

### Contrato do cliente local

- O servidor escuta em `127.0.0.1`. O frontend usa o proxy `/api` do Vite em `localhost:5173`. O cliente obtém o token em `GET /api/session` e o envia em `X-RPS-Session`. A sessão é renovada quando o servidor reinicia. Saúde e leitura de retratos dispensam o cabeçalho. O mecanismo presume um computador local confiável.
- Abertura, turno, confirmação de rolagem, checkpoint e encerramento recebem `expected` com `seasonId`, `arcId`, `episodeId` e `lastEntryId`. Quando a transcrição está vazia, envie `lastEntryId` vazio. Para vincular um resumo legado, o checkpoint recebe também `throughEntryId`. Nos fluxos SSE, aplique a atualização incremental apenas no evento `done`. Um evento `error` informa que a operação falhou.
- Push, confirmação e descarte recebem `rollId`. O servidor consulta o resultado salvo. `POST /api/settings/test-agent` recebe `role` junto à configuração. As respostas de configuração usam `hasApiKey`. Para substituir uma chave informe `apiKey`, e para removê-la informe `removeApiKey: true`. Uma chave de ambiente é administrada no processo do servidor.

### Principais Rotas REST & SSE (`server/src/app.ts`)
- **Configuração & Saúde:** `GET /api/health`, `GET/PUT /api/settings`, `POST /api/settings/test-agent`
- **Sistemas de Regras:** `GET/POST /api/rule-systems`, `POST /api/rule-systems/:id/clone`, `DELETE /api/rule-systems/:id`, `PUT /api/campaigns/:id/rule-system`
- **Ingestão, Templates, IA & Retratos:** `POST /api/ingest/url`, `POST /api/ingest/file`, `POST /api/ai/generate-cast`, `POST /api/ai/propose-network`, `POST /api/portraits/generate-batch`, `POST /api/campaigns/:id/portraits/upload`, `GET /api/campaigns/:id/portraits/:filename`
- **Campanhas & Cofre:** `GET/POST /api/campaigns`, `POST /api/campaigns/create-full`, `GET/DELETE /api/campaigns/:id`, `PUT /api/campaigns/:id/meta`, `PUT /api/campaigns/:id/player`, `POST /api/campaigns/:id/characters`, `POST /api/campaigns/:id/locations`, `POST /api/campaigns/:id/lore`, `POST /api/campaigns/:id/factions`, `PUT /api/campaigns/:id/relations`, `POST /api/campaigns/:id/clock/advance`
- **Jogo em Tempo Real & Dados:** `GET /api/campaigns/:id/context-pack`, `POST /api/campaigns/:id/play/start-episode/stream` (SSE), `POST /api/campaigns/:id/play/stream` (SSE), `POST /api/campaigns/:id/dice/roll`, `POST /api/campaigns/:id/dice/push`, `POST /api/campaigns/:id/dice/discard`, `POST /api/campaigns/:id/dice/commit/stream` (SSE)
- **Agentes de Retaguarda:** `POST /api/campaigns/:id/seasons/plan`, `POST /api/campaigns/:id/agents/scm-checkpoint`, `POST /api/campaigns/:id/agents/end-episode`, `POST /api/campaigns/:id/world/regenerate`

---

## 7. Como Rodar, Buildar e Testar

Todos os comandos são executados em `d:\RolePlayingSystem`:

```powershell
# 1. Instalar dependências (somente na primeira vez ou após adicionar pacotes)
npm install

# 2. Subir backend (:3001) e frontend (:5173) juntos em modo dev (hot-reload)
npm run dev
```

Depois abra no navegador: **`http://localhost:5173`**

### Comandos Úteis
```powershell
# Testes do motor, da arquitetura e da integridade de campanhas temporárias
npm test

# Validar TypeScript e build de produção de todos os workspaces
npm run build

# Rodar apenas o servidor ou apenas o frontend
npm run dev:server
npm run dev:client
```

### Variáveis de Ambiente Opcionais
- `PORT` — porta do backend (padrão: `3001`)
- `RPS_DATA_DIR` — caminho alternativo para a pasta de memória em disco (padrão: `d:\RolePlayingSystem\data`)

- `RPS_AGY_PATH`, `RPS_CODEX_PATH` e `RPS_CLAUDE_PATH` indicam executáveis administrados pelo servidor.
- `RPS_GMD_API_KEY`, `RPS_SCM_API_KEY`, `RPS_KEEPER_API_KEY` e `RPS_NARRATOR_API_KEY` fornecem credenciais por agente. Confira o destino salvo antes de configurar uma chave. O servidor usa a variável quando a chave local está vazia.

### Setup Híbrido Recomendado para Jogar
1. Abra **4 Agentes (IA)** no menu lateral.
2. Configure **GMD**, **SCM** e **Keeper** com **`Antigravity CLI (agy)`**, **`Codex CLI (codex)`** ou **`Claude CLI (claude)`** (ou APIs em nuvem como OpenRouter/Gemini/Anthropic).
3. Configure **Narrator** com **Ollama**, **LM Studio** ou **KoboldCpp** apontando para seu modelo local sem censura (ex: `http://127.0.0.1:11434/v1`).
4. Clique em **Testar Conexão** em cada card e **Salvar Configurações** (gravado em `data/settings.json`).
