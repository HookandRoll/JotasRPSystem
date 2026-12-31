# Privacidade das campanhas

Estas instruções valem para o Codex, o Antigravity e demais colaboradores.

- Use dados inventados em testes, fixtures, prompts, comentários, documentação, notas de versão e mensagens de commit. Nunca copie conteúdo de campanhas privadas para arquivos publicáveis.
- Ao reproduzir um bug, preserve a condição técnica (formato das tags, ordem dos turnos, limites numéricos ou relação entre IDs). Invente outros nomes, falas, locais, datas e acontecimentos. Trocar apenas o nome do jogador pode deixar a cena reconhecível.
- Use diretórios temporários para os testes. Se precisar de uma reprodução privada, mantenha os arquivos em `server/tests/private/` ou `server/tests/fixtures/private/`. Não importe esses arquivos na suíte pública nem use `git add -f` para incluí-los.

## Antes de concluir alterações nos testes

1. Rode `npm run check:privacy` na raiz. O comando busca nos testes públicos em disco partes de nomes e codinomes do jogador com pelo menos quatro caracteres e sequências de seis palavras na mesma linha. Ele consulta fichas de jogador, conversas, resumos e notas de emergência em `data/campaigns/`. A comparação é local e só indica arquivos e linhas suspeitas.
2. Revise as coincidências e substitua os dados privados por exemplos sintéticos. Não transcreva os dados encontrados no relatório. A checagem não detecta todas as paráfrases, fatos isolados ou trechos curtos. Sem campanhas locais, ela avisa que não houve comparação.
3. Rode `npm test` e revise o conteúdo que será publicado, inclusive `git diff --cached` e arquivos novos. Confira também exemplos fora dos testes, que não entram na comparação automática.
