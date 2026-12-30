# RolePlayingSystem — Engine Narrativa 4-Agentes com Memória em Disco

Sistema **local-first** de campanhas de RPG com memória persistente em disco, 4 modelos de IA configuráveis separadamente e Dice Roller integrado que preserva 100% da iniciativa do jogador.

## Os 4 Agentes
1. **GMD (Game Master & Director):** estrutura a Season com **End Goal** a partir dos **Plot Seeds** do jogador, divide em **Arcos** e **Episódios** com *timeframe* estrito, e reescreve rumos quando as escolhas do jogador alteram a história.
2. **SCM (Summary & Character Master):** resume episódios (`summary.md`) e atualiza arquivos em disco de NPCs (`characters/`), Locais (`locations/`), Relações (`relations.json`) e notas do protagonista (`player.json`).
3. **Keeper:** mantém a `timeline.json` contínua, avança o relógio respeitando o *timeframe*, atualiza `world_state.json` (Clocks de ameaça, fatos ativos) e emite alertas de continuidade.
4. **Narrator:** narra em tempo real (SSE streaming) usando um **Context Pack cirúrgico** lido do disco, sem nunca tomar decisões ou rolar dados pelo jogador.

## Sistemas Suportados
- **RPG Clássico (`lite_dnd`):** `1d20` + atributos/perícias, Vantagem/Desvantagem, CD, críticos e fórmulas livres. Combate resolvido no servidor: ataque contra CA, dano da arma, PV da ficha e contra-ataque dos inimigos conforme o Threat Tier.
- **Hero World (`hero_world_yze` — Year Zero Engine):** pool de `d6` coloridos (Base + Perícia + Poder/Equipamento), sucessos em `6`, complicações em `1` e botão **Push Roll** sob controle exclusivo do jogador.

## Como Rodar
```bash
npm install
npm run dev
```
- **Frontend Web UI:** `http://localhost:5173`
- **Backend API:** `http://localhost:3001`
- **Memória em Disco:** `./data/` (JSON, Markdown e JSONL legíveis e editáveis)

## Testes
```bash
npm test
npm run build
```
