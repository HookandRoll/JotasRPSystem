# Release `v0.2.0` — Crônica Hierárquica, Combate YZE & Endurecimento do Narrator

Segunda release do **RolePlayingSystem** (`v0.2.0`), consolidando a evolução de regras/combate/XP, a **crônica hierárquica em 3 camadas (Episódios → Arcos → Seasons)**, blindagem de checkpoints e deduplicação do SCM, além de ajustes de estilo e samplers para LLMs locais em português (**67 testes automatizados passando**).

---

## Novidades da `v0.2.0`

### 1. Crônica Hierárquica em 3 Camadas (`Episódios → Arcos → Seasons`)
- **Resumo Completo de Arco (`seasons/<sId>/arcs/<aId>/summary.md`):** ao concluir um arco, o SCM consolida todos os episódios do arco em um único resumo datado (teto de **10.000 caracteres**, orçamento proporcional por episódio e enxugamento automático sem cortar o desfecho).
- **Compactação Automática de Arcos Antigos (`summary_compact.md`):** ao concluir um novo arco dentro da mesma Season, os arcos anteriores são condensados automaticamente em **bullet points com datas** (teto de **3.300 caracteres**).
- **Resumo Consolidado de Season (`seasons/<sId>/summary.md`):** ao encerrar uma Season, o SCM gera um resumo único da temporada inteira (teto de **6.200 caracteres**). Nas temporadas seguintes, o Narrator recebe **apenas** esse resumo da Season anterior, sem carregar episódios ou arcos soltos antigos.
- **Carregamento no Context Pack (`server/src/storage/scene.ts`, `contextBuilder.ts`):** substitui os 3 episódios truncados por `Crônica de Temporadas Anteriores` + `Arcos Anteriores (Tópicos com Datas)` + `Resumo Completo do Arco Anterior` + `Últimos Episódios do Arco Atual` + `Resumo do Episódio em Andamento (Checkpoint SCM)`.

### 2. Resiliência de Checkpoints, Deduplicação do SCM & Limpeza de Contexto
- **Digest SHA-256 imune ao Timekeeper (`checkpointTranscriptDigest`):** o hash de verificação de checkpoints agora considera apenas conteúdo narrativo imutável (`id`, `role`, `content`, `speakerId`, `rollRequestId`, `rollResultId`), ignorando atualizações assíncronas de `clockProvisional`/`inWorldClock` e impedindo que checkpoints no meio do episódio quebrem.
- **Resumo de checkpoint ativo no Narrator:** quando há checkpoint no meio do episódio, o `summary.md` do episódio atual passa a entrar no Context Pack para preservar o início da sessão após 24+ turnos.
- **Anti-duplicação de NPCs e relações no SCM (`server/src/storage/characterMatcher.ts`):** `applyScmUpdates` e `runScm` casam IDs abreviados/variantes (incluindo prefixo em fronteira `_`) contra o elenco existente antes de gravar fichas e shards de relação, preservando retratos e históricos.
- **Filtro de NPCs mortos e falsos positivos sob demanda:** personagens com `status: "dead"` não entram mais automaticamente como "presentes" ou `[FORA DE CENA]`; `findMentionedOffScreenCharacters` e `findMentionedOffScreenLocations` ganharam stop-words PT-BR/EN, exclusão de tokens de personagens já presentes em cena e match adjacente para nomes compostos genéricos.

### 3. Regras, Combate, XP Progressivo & Dice Roller Completo (YZE / Escala 1–10)
- **Dice Roller Year Zero Engine completo (`DiceRollerPanel.tsx`, `diceEngine.ts`, `rollSession.ts`):** pool interativo de `d6` Base/Perícia/Poder, gasto de **Pontos Heroicos** (+1 sucesso garantido), seleção de **Stunts** em sucessos extras e **Push Roll** com custo persistido no servidor.
- **XP Progressivo automático (`server/src/rules/xpEngine.ts`, `WorldVaultView.tsx`):** avaliação automática de XP ao fim de cada episódio (modo perguntas YZE ou LiteDnD), histórico em `xpHistory` e evolução de atributos/perícias/poderes com custo progressivo.
- **Threat Tiers 1–10 & Placar de Combate (`<COMBAT_UPDATE>`):** escala assimétrica 1–10 com cálculo de sucessos necessários para derrubar (`computeRequiredSuccesses`), rastreador de alvos persistido por episódio e painel tático integrado em `PlayView.tsx`.

### 4. Narrator Local (PT-BR), Refazer Guiado & Higiene de Tags
- **Calibração de samplers para `llama-server` em português (`llmClient.ts`, `package.json`):** `dry_multiplier: 0.5`, `dry_allowed_length: 4`, `dry_penalty_last_n: 2048` e `xtc_probability: 0` para evitar quebra de palavras subword em PT-BR mantendo proteção contra loops.
- **Estilo do Narrator & Author's Note reforçados (`prompts.ts`, `orchestrator.ts`):** ponto de vista fixo em 2ª pessoa (`você`), proibição de menus de múltipla escolha no fim do turno, ban de aberturas clichê repetitivas, condução ativa dos `focusBeats` sem esfriar conflitos e combate/treino viscerais.
- **Higiene automática de tags (`parseNarratorDirectives`):** normaliza tags quebradas de LLMs locais (`[[NARR...]]` e `[[NPC:...)]`) para `[[NARRATOR]]` e `[[NPC:id]]`.
- **Refazer com Instrução ampliado (`app.ts`, `PlayView.tsx`):** limite elevado de `1.000` para **`8.000` caracteres**, com `textarea` redimensionável e contador ao vivo.

---

# Release `v0.1.0` — JotasRPSystem (RolePlayingSystem)

Primeira release pública do **RolePlayingSystem**, uma engine narrativa **local-first** de campanhas longas de RPG em TypeScript (`@rps/shared`, `@rps/server`, `@rps/client`) com memória persistente em disco, 4 agentes especializados configuráveis separadamente, Dice Roller integrado e universo vivo.

---

## 1. O que foi construído e endurecido antes do upload para o GitHub

Antes da publicação no repositório, o projeto passou por uma rodada completa de **arquitetura, integridade de dados, segurança local e atualização de presets** (validada por **59 testes automatizados** em `memoria.test.ts`, `engine.test.ts`, `arquitetura.test.ts` e `integridade.test.ts`):

### Segurança & Credenciais
- **Proteção DPAPI no Windows (`server/src/storage/secrets.ts`):** chaves de API salvas em `data/settings.json` são criptografadas automaticamente com o escopo do usuário atual (`dpapi-v1:`). Chaves legadas em texto puro são migradas na inicialização.
- **API sem vazamento de segredos:** `GET /api/settings` retorna apenas `hasApiKey: boolean`, nunca a chave em si. Para substituir, envie `apiKey`; para apagar, envie `removeApiKey: true`. Trocar o `provider` ou `baseUrl` de um agente limpa a chave anterior para evitar envio acidental de credencial para outro endpoint.
- **Variáveis de ambiente por agente:** suporte a `RPS_GMD_API_KEY`, `RPS_SCM_API_KEY`, `RPS_KEEPER_API_KEY` e `RPS_NARRATOR_API_KEY` (usadas quando a chave local está vazia — obrigatório fora do Windows).
- **Trava de acesso local (`server/src/localAccess.ts`):** o backend escuta em `127.0.0.1`, valida `Host`/`Origin`/`Sec-Fetch-Site` e exige token de sessão rotativo (`GET /api/session` → header `X-RPS-Session`) em rotas autenticadas.
- **Caminhos de CLI travados no servidor:** a UI não permite mais editar executáveis de CLI; caminhos personalizados de `agy` ou `codex` são controlados exclusivamente por `RPS_AGY_PATH` e `RPS_CODEX_PATH`.

### Transações, Concorrência e Integridade em Disco
- **Transações atômicas com diário de recuperação (`server/src/storage/campaignTransaction.ts`):** operações multi-arquivo (turnos, rolagens, checkpoints, encerramento de episódio, transições de Season, relações e troca de sistema) preparam todas as mudanças em memória, gravam `.rps-pending.json` com flush + rename atômico e só então publicam os arquivos. Quedas no meio da escrita são recuperadas automaticamente na inicialização ou antes da próxima leitura, validando o offset em bytes de acréscimos no `transcript.jsonl`.
- **Controle de concorrência por campanha (`campaignAccess`):** leituras e escritas na mesma campanha são coordenadas com read/write leases; requisições concorrentes retornam `HTTP 409` para evitar corrupção.
- **Idempotência e versão otimista (`server/src/agents/gameCommands.ts`):** abertura, turnos, confirmação de rolagem, checkpoints e encerramentos exigem `expected` (`seasonId`, `arcId`, `episodeId`, `lastEntryId`) e gravam recibos SHA-256 em `.rps/turns` e `.rps/closures`, permitindo reenvio seguro após queda de rede sem duplicar turnos ou encerramentos.
- **Sessão de rolagem server-side (`server/src/rules/rollSession.ts`):** rolagens ficam registradas em `episode.stagedRoll`; o **Push Roll** do Year Zero Engine aplica trauma/Stress exatamente uma vez (mesmo após recarregar a página ou descartar a rolagem depois do push).
- **Preservação de fichas na troca de sistema:** trocar de sistema de regras valida limites do motor, arquiva a ficha anterior em `.rps/sheets/<ruleSystemId>.json` (+ histórico em `.rps/sheet_history/`) e restaura campos específicos ao voltar.

### Escala, Memória em 3 Camadas & Fog-of-War
- **Leituras O(k) por turno:** o servidor usa catálogo leve de nomes/locais e shards esparsos de relações em `world/relations/by_entity/<id>.json` (mantendo leitura constante mesmo em campanhas com centenas de NPCs).
- **Fog-of-War reforçado (`contextBuilder.ts`):** `season.endGoal`, `plotSeeds`, `directorNotes`, `episode.directorSecretNotes`, `character.secrets` e `location.secrets` são removidos fisicamente do contexto do Narrator, além do filtro adicional `filterPrivate` que mascara cópias literais de notas privadas.
- **Estabilidade para GPU KV-Cache:** o Context Pack organiza blocos estáticos do episódio no início e blocos voláteis/sob demanda (menções `[FORA DE CENA]`, locais mencionados, bestiário e relações dinâmicas) no final, maximizando reaproveitamento de prefixo em `llama-server`.
- **Memória em 3 níveis + Diário do Protagonista:**
  - NPCs mantêm 5 memórias recentes completas, resumo de médio prazo (20 anteriores) e resumo de longo prazo (tudo anterior às últimas 25).
  - Protagonista ganha `latestDayMemories` e `diary` (resumo compactado por dia).
- **Deduplicação inteligente de elenco (`seasonLifecycle.ts`):** `matchExistingCharacter` reconhece apelidos, codinomes e parênteses (ex.: `Emma Frost (Rainha Branca)` vs. `npc_emma_frost`) ao iniciar novas Seasons, evitando criar fichas duplicadas.
- **Higiene do repositório GitHub:** `.gitignore` configurado para manter `data/`, `imports/`, `pictures/`, `images/`, `dist/`, `*.tsbuildinfo`, `.env*` e `*.log` estritamente locais.

---

## 2. Como Cada Um dos 4 Agentes Funciona

O sistema divide a responsabilidade de mestrar um RPG longo em **4 agentes independentes**, cada um com seu próprio provedor, modelo, temperatura, limite de tokens e prompt:

### 1. GMD — Game Master & Director (Direção Macro)
- **Quando atua:** criação de elenco original (`/api/ai/generate-cast`), proposta de facções e rede inicial de 6 eixos (`/api/ai/propose-network`), planejamento de novas Seasons (`/api/campaigns/:id/seasons/plan`) e fechamento de episódio para gerar o próximo (`/api/campaigns/:id/agents/end-episode`).
- **O que produz:**
  - Estrutura `Season (End Goal + endCondition + Plot Seeds) → 2 a 4 Arcos (milestones + conexões) → Episódios (centralTheme + briefing sem spoilers + directorSecretNotes privado + timeframe estrito)`.
  - **Gate rigoroso de avanço de Arco (`evaluateArcAdvancementGate`):** o GMD só pode avançar para o próximo Arco quando **100% dos Plot Seeds `must_happen`** vinculados ao arco estiverem resolvidos **E** pelo menos **50% dos milestones** (arredondado para cima) estiverem concluídos. Milestones opcionais pendentes relevantes são transferidos via `carryOverMilestoneTitles`.
  - **Reescrita sem Plot Armor (`rewriteNeeded`):** se o jogador matar, capturar ou desviar de um antagonista planejado, o GMD aceita o fato canônico e reescreve os rumos futuros.
  - **Agendamento obrigatório:** integra no próximo episódio quaisquer eventos `mandatory` do calendário previstos para aquela janela de dias.

### 2. SCM — Summary & Character Master (Memória & Fichas em Disco)
- **Quando atua:** em **Checkpoints manuais** no meio de um episódio (`/api/campaigns/:id/agents/scm-checkpoint`) e no **encerramento do episódio** (1ª etapa do pipeline).
- **Como lê o histórico:** verifica o hash SHA-256 do trecho já consumido (evitando reprocessar mensagens antigas) e processa o trecho novo em blocos de ~24.000 caracteres sem cortar nenhuma mensagem ao meio.
- **O que atualiza em disco:**
  - `summary.md`: resumo factual e conciso (sem suavizar mortes, derrotas ou fugas).
  - `world/characters/*.json`: status (`active`/`injured`/`missing`/`dead`/`retired`), `subStatus` + `subStatusNote`, localização, objetivos, segredos e memórias atemporais (carimbadas automaticamente com data do jogo). **Nunca sobrescreve `appearance` ou `personality` permanentes** de NPCs já existentes.
  - `world/locations/*.json`: locais relevantes e **sub-locais/salas** (`subLocationUpserts`), incluindo objetos deixados em cômodos (`addNotableObjects` / `removeNotableObjects`) e ocupantes frequentes.
  - `world/relations/by_entity/*.json`: recalcula os **6 eixos** (`affinity`, `trust`, `tension`, `fear`, `respect`, `attachment` + `isRomantic`) com **trava de progressão realista**: ganhos positivos acumulados são limitados a **+3 por episódio** (e alívio de tensão/medo a **-3**), enquanto traições, ataques e quedas negativas não possuem trava.
  - `world/player.json`: notas do dia (compactadas no Diário quando o dia vira), inventário e limpeza automática de condições temporárias já curadas/descansadas.

### 3. Keeper — Timeline, World State, Timekeeper & World Regenerator (Continuidade)
O Keeper desempenha **3 papéis coordenados**:
1. **Timekeeper em tempo real (durante o jogo):**
   - A cada turno, o Narrator emite `<SCENE_STATE>` com uma categoria provisória (`dialogue` +1m, `quick_action` +5m, `short_activity` +15m, `work_or_search` +30m, `city_travel` +45m, `long_activity` +120m, `sleep` +420m).
   - Em lotes (padrão a cada 5 turnos, ou sob demanda), o Timekeeper revisa o bloco real de ações (diferenciando fala de ação entre hífens `- ação -`) e confirma os minutos exatos sem violar `timeframe.endLimit`.
2. **Guardião de Continuidade (2ª etapa do pipeline pós-episódio):**
   - Atualiza `timeline.json` (data/hora/eventos canônicos), consolida `activeFacts` removendo versões obsoletas (anti-spam), avança `clocks` de ameaça, registra ou conclui `scheduledEvents` (públicos ou secretos) e emite `continuityAlerts` + `continuityBrief`.
3. **World State Regenerator (entre Arcos, entre Seasons ou manual em `/world/regenerate`):**
   - Gera o **Boletim do Universo** classificando os desdobramentos em:
     - `direct_reaction`: facções/rivais reagindo diretamente ao protagonista (ex.: mudando postura para `fearful`);
     - `indirect_ripple`: terceiros aproveitando vácuos de poder;
     - `unaffected_own_life`: acontecimentos paralelos e dramas cotidianos que mostram um mundo que gira de forma independente.

### 4. Narrator — Real-Time Storytelling (Tempo Real via SSE)
- **Quando atua:** abertura do episódio (`/play/start-episode/stream`), turnos do jogador (`/play/stream`) e resolução de rolagens (`/dice/commit/stream`).
- **O que recebe:** apenas o **Context Pack com Fog-of-War**, histórico recente (até 24 turnos), últimos 3 resumos concluídos, fichas dos NPCs presentes, sub-locais do ambiente atual, `<INTERNAL_STATE>` silencioso (hora oficial, sala atual e `sceneMode`) e hidratação sob demanda de:
  - NPCs mencionados nas últimas 4 mensagens (`[FORA DE CENA]`, com trava anti-teleporte);
  - Locais mencionados na conversa;
  - Arquétipos do Bestiário relevantes à cena/facção.
- **Regras embutidas no prompt:**
  - **Agência absoluta do jogador:** nunca narra falas, pensamentos, ações ou rolagens pelo protagonista; pausa via `<ROLL_REQUEST>` quando há risco real.
  - **Convenção de input:** texto entre hífens/travessões (`- ação -` ou `— ação —`) é ação física, nunca fala em voz alta.
  - **Multi-NPC com avatares:** usa blocos `[[NPC:id]]` e `[[NARRATOR]]` para renderizar cada personagem com sua cabeça/avatar e atualizar o Header de relações automaticamente.
  - **Anti-Slop & Atrito Real:** proíbe clichês repetitivos de IA, moral no final do turno e NPCs "puxa-saco"; exige fidelidade física e temporal.

---

## 3. Como Cada Setting Muda o Comportamento do Sistema

### A. Configurações Globais dos 4 Agentes (`data/settings.json` / Tela *4 Agentes (IA)*)

| Configuração | Escopo | O que muda na prática |
|---|---|---|
| `provider` | Por agente (`gmd`, `scm`, `keeper`, `narrator`) | Define o motor de inferência: **`mock`** (offline determinístico sem API), **`agy_cli`** (Antigravity CLI via stdin NDJSON `stream-json`, sem limite de 32KB no Windows), **`codex_cli`** (Codex CLI em modo `read-only` efêmero), **`openai_compatible`** (Ollama, LM Studio, KoboldCpp, llama-server, OpenRouter, OpenAI com SSE real), **`gemini`** (API nativa Google) e **`anthropic`** (API nativa Claude). |
| `baseUrl` | Por agente (APIs HTTP) | Endpoint da API. **Comportamento especial:** quando `provider === 'openai_compatible'` e `baseUrl` aponta para `localhost` ou `127.0.0.1`, o servidor injeta automaticamente a pilha de samplers anti-loop/anti-slop para `llama-server` (`top_k=40`, `top_p=0.95`, `min_p=0.05`, `dry_multiplier=0.8`, `dry_base=1.75`, `dry_allowed_length=2`, `dry_penalty_last_n=4096`, `xtc_probability=0.15`, `xtc_threshold=0.10`). Em `agy_cli` e `codex_cli`, `baseUrl` é ignorado/limpo por segurança. |
| `apiKey` / `hasApiKey` / `removeApiKey` | Por agente | Credencial da API (opcional para servidores locais). Criptografada com DPAPI no Windows; se vazia, faz fallback para `RPS_<ROLE>_API_KEY`. Trocar `provider` ou `baseUrl` limpa a chave salva para evitar vazamento entre hosts. |
| `model` | Por agente | ID do modelo (ex.: `google/gemini-2.5-flash`, `gemma4-heretic`, `claude-sonnet-4-20250514`). Em `agy_cli` e `codex_cli`, deixar vazio usa o modelo padrão configurado na CLI. |
| `temperature` | Por agente (`0.0`–`1.5` na UI; até `2.0` no schema) | Controla variabilidade: valores baixos (**SCM `0.3`**, **Keeper `0.25`**) garantem extração factual e JSON rigoroso; valores médios (**GMD `0.7`**) equilibram criatividade e estrutura; valores mais altos (**Narrator `0.85`**) deixam prosa e diálogos mais naturais. |
| `maxTokens` | Por agente (`256`–`32768`) | Limite máximo de tokens da resposta (padrão: GMD `3000`, SCM `2500`, Keeper `2500`, Narrator `1600`). Se um provedor truncar a saída (`finish_reason !== 'stop'` / `stop_reason === 'max_tokens'`), o servidor rejeita a resposta incompleta em vez de gravar dados cortados. |
| `systemPromptExtra` | Por agente | Texto anexado ao final do prompt de sistema daquele agente específico (ex.: regras de estilo narrativo no Narrator ou prioridades editoriais no GMD). |
| `language` | Global | Idioma padrão dos prompts e respostas (padrão: `pt-BR`). |
| `autoRunPipelineOnEpisodeEnd` | Global | Controla se o encerramento do episódio dispara automaticamente o pipeline completo `SCM → Keeper → GMD`. |

> **Retry estruturado:** para GMD, SCM e Keeper, o `completeStructuredJson` executa até **2 tentativas** quando ocorre erro de sintaxe JSON ou validação Zod, reenviando a mensagem de erro exata ao modelo para autocorreção.

### B. Configurações de Campanha (`campaign.json`) e Cena (`episode.json`)

| Configuração | O que muda na prática |
|---|---|
| `noPullingPunches` (`true`/`false`) | Quando **ativo** (padrão), injeta no Narrator a doutrina **Sem Puxar Socos & Zero Plot Armor**: ferimentos, mortes, capturas e derrotas são definitivos e nenhum vilão/NPC é salvo artificialmente. Quando **desativado**, suaviza o tom mantendo respeito aos dados. |
| `ruleSystemId` / `system` | Alterna entre os dois motores nativos (**`hero_world_yze`** = pool de `d6` Base + Perícia + Poder com sucessos em `6`, banes em `1` e **Push Roll**; **`lite_dnd`** = `1d20` + modificadores, Vantagem/Desvantagem, CD e críticos `20`/`1`) ou qualquer sistema clonado/customizado criado no *RuleSystemsView* (incluindo atributos, perícias, `powerDiceLabel`, `extraResources`, `ruleModules` e `promptGuidance`). |
| `universe`, `genre`, `tone`, `premise` | Injetados no GMD, Narrator e geradores de elenco/rede para calibrar vocabulário, nível de poder e atmosfera. |
| `startEraLabel`, `startDateISO`, `startTimeOfDay`, `worldHistory` | Inicializam o calendário da `timeline.json`, semeiam eventos pré-campanha (`day: 0`) e servem de base para o GMD calcular os 6 eixos iniciais das relações. |
| `episode.sceneMode` | Muda a diretriz imediata enviada em `<INTERNAL_STATE>` ao Narrator sem invalidar o KV-Cache do início do contexto:<br>• **`normal`**: diálogo, cotidiano, investigação sem forçar combates.<br>• **`training`**: sparring/treino controlado e não-letal.<br>• **`combat`**: luta letal real, dano/fadiga/morte definitivos.<br>• **`simulation`**: simulação holográfica (ex.: Sala de Perigo) — inimigos e civis são projeções não-letais. |
| `episode.timeframe` | Define `startTime`, `endLimit`, `durationLabel` e `hardBoundaryNote`. Trava tanto o avanço automático quanto os atalhos manuais de relógio para que o episódio nunca ultrapasse a janela definida. |

### C. Variáveis de Ambiente do Servidor

| Variável | Função |
|---|---|
| `PORT` | Porta do servidor Express (padrão: `3001`, sempre em `127.0.0.1`). |
| `RPS_DATA_DIR` | Diretório alternativo para persistência local (padrão: `./data`). |
| `RPS_AGY_PATH` / `RPS_CODEX_PATH` | Caminho explícito para os binários `agy` / `codex` (quando fora do `PATH` ou pasta padrão do Windows). |
| `RPS_GMD_API_KEY`, `RPS_SCM_API_KEY`, `RPS_KEEPER_API_KEY`, `RPS_NARRATOR_API_KEY` | Chaves de API por agente gerenciadas fora do disco (fallback quando `apiKey` local está vazia). |

---

## 4. Presets de Personagens, Bestiário e Locais (Atualizados para Template v3)

Os templates em [`shared/src/characterTemplates.ts`](shared/src/characterTemplates.ts), [`shared/src/locationTemplates.ts`](shared/src/locationTemplates.ts) e o importador em [`server/src/storage/contextIngest.ts`](server/src/storage/contextIngest.ts) foram **atualizados nesta release** para acompanhar todas as mudanças recentes de schema:

### O que mudou nos Presets & Importador nesta Release (`v3`)
1. **`CHARACTER_BATCH_JSON_TEMPLATE` (`rps_template_version: 3`):**
   - Passa a incluir os campos novos de estado operacional de NPC: `status`, `subStatus`, `subStatusNote` e `currentLocationId` (além de `threatTier`, `actingSubtext`, `secrets`, `factions` e `relations` de 6 eixos).
   - **100% retrocompatível** com arquivos JSON `v1`, `v2`, arrays simples `[...]` e **SillyTavern Character Cards v1/v2** (`chara_card_v2` com `mes_example`).
2. **`CHARACTER_MARKDOWN_TEMPLATE`:**
   - Atualizado com os cabeçalhos `Nível de Ameaça:`, `Status:`, `Substatus:`, `Nota de Substatus:` e `Local Inicial:`.
   - O parser Markdown (`parseMarkdownCharacterTemplate`) agora reconhece todos esses campos em português e inglês.
3. **`CHARACTER_AI_PROMPT_TEMPLATE`:**
   - Atualizado para instruir qualquer IA externa (ChatGPT, Gemini, Claude) a preencher `threatTier`, `status`, `subStatus`, `subStatusNote`, `currentLocationId`, `appearance` permanente, separação `actingSubtext` vs. `secrets`, além de `factions`, `relations`, `bestiary` e `locations` com `subLocations`.
4. **Suporte a `subLocations` na importação JSON de Locais:**
   - `parseJsonLocationObject` agora importa integralmente o array `subLocations` (salas/alas, `floorOrWing`, `accessLevel`, `status`, `notableObjects`, `typicalOccupants`) em vez de descartá-lo.
5. **Persistência completa no Campaign Creator (`POST /api/campaigns/create-full`):**
   - `status`, `subStatus`, `subStatusNote` e `currentLocationId` vindos de arquivos importados agora são preservados ao criar a campanha (antes eram sobrescritos para `active`/`available`/vazio).

### Referência Rápida dos Campos de Preset de Personagem (`CharacterFile`)

| Campo | Valores / Formato | Como o sistema usa |
|---|---|---|
| `tier` | `villain` · `secondary` · `tertiary` · `ally` · `neutral` | Papel narrativo no elenco e filtros da UI. |
| `threatTier` | `civilian` (0) · `minion` (1) · `trained` (2) · `elite` (3) · `boss` (4) · `omega` (5) | Calibra dificuldade sugerida nos dados: YZE `+1` até `-4` / LiteDnD CD `8` até `20`. |
| `status` | `active` · `injured` · `missing` · `dead` · `retired` | Estado vital/ativo exibido no Context Pack e respeitado por Keeper/Narrator. |
| `subStatus` + `subStatusNote` | `available` · `training` · `on_mission` · `recovering` · `captured` · `in_hiding` · `busy` · `unconscious` · `patrolling` | Situação momentânea do NPC sem poluir `appearance`/`personality`. |
| `currentLocationId` | Slug em `snake_case` (ex.: `mansao_xmen`) | Determina se o NPC já está fisicamente presente no local ativo da cena. |
| `appearance`, `personality`, `speechStyle`, `exampleDialogue` | Texto livre | Núcleo imutável da Ficha de Atuação (preservado pelo SCM contra sobrescrita). |
| `powersOrTraits`, `weaknesses`, `backstory`, `goals` | Texto / Lista | Usados em combate, tática e motivação dos NPCs. |
| `actingSubtext` | Texto (apenas sinais observáveis) | Enviado ao **Narrator** para atuação sutil **sem spoiler**. |
| `secrets` | Lista de strings | Restrito a **GMD e Keeper** — bloqueado pelo Fog-of-War do Narrator. |

### Outros Presets Embutidos
- **Bestiário (`BESTIARY_JSON_TEMPLATE`):** arquétipos de tropas/capangas vinculados por `factionId` (auto-linkados em `faction.minionIds`) e hidratados sob demanda no Context Pack.
- **Locais Agnósticos (`BUILT_IN_AGNOSTIC_LOCATIONS`):** 6 cenários reutilizáveis semeados automaticamente em `data/locations/` (*Floresta Russa*, *Ilha Remota do Pacífico*, *Galpão Portuário Abandonado*, *Base Subterrânea Clandestina*, *Estrada Noturna Chuvosa*, *Navio Cargueiro em Alto-Mar*).
- **Exemplos de Locais Canônicos (`CANONICAL_LOCATION_EXAMPLES`):** 3 templates prontos de QGs editáveis em 1 clique (*Base Secreta da S.H.I.E.L.D.*, *Mansão dos X-Men*, *Avengers Tower*).

### Guia de Atualização para seus Arquivos de Preset Antigos (`imports/*.json` ou `.md`)
Se você já possui arquivos de personagens criados antes desta release:
- Eles **continuam funcionando** sem quebrar (campos novos são opcionais e assumem padrões seguros: `status: "active"`, `subStatus: "available"`).
- Para aproveitar os novos recursos ao importar em novas campanhas, vale adicionar opcionalmente nos seus arquivos:
  - `threatTier` em cada personagem (`civilian`..`omega`);
  - `status`, `subStatus`, `subStatusNote` e `currentLocationId` nos personagens que começam em missão, feridos, escondidos ou em uma base específica;
  - `subLocations` nos arquivos de locais importantes (salas, alas, objetos e ocupantes) para ativar o rastreamento de cômodo em tempo real.

---

## 5. Como Rodar

```bash
npm install
npm run dev
```

- **Frontend:** `http://localhost:5173`
- **Backend:** `http://127.0.0.1:3001`
- **Testes e Build:** `npm test` e `npm run build`
