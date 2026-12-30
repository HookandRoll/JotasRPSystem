import { describe, expect, it } from 'vitest';
import { buildNarrativeRepetitionHint } from '../src/agents/narrativeRepetition.js';

const narrator = (content: string) => ({ role: 'narrator' as const, content });
const hint = (...texts: string[]) => buildNarrativeRepetitionHint(texts.map(narrator), ['Helena Castro', 'Roberto']);

describe('Variação da prosa do Narrator', () => {
  it('reconhece a mesma abertura em duas das quatro respostas e depois expira', () => {
    const texts = ['[[NARRATOR]] O silêncio toma conta do saguão.', 'Chove.', 'Um carro para.',
      '[[NPC:helena_castro]] O silêncio toma conta da rua.'];
    expect(hint(...texts)).toContain('“o silêncio toma conta”');
    expect(hint(...texts, 'Ela sai.')).toBe('');
  });

  it('conta respostas distintas, sem misturar falas do jogador, dados e sistema', () => {
    const content = 'Ele arqueou uma sobrancelha.';
    expect(buildNarrativeRepetitionHint([
      narrator(content.repeat(4)),
      { role: 'player', content }, { role: 'system', content },
      { role: 'roll_result', content }, { role: 'roll_request', content },
      narrator('Tudo bem.'),
    ], [])).toBe('');
  });

  it('encontra expressões internas em três das dez respostas, preservando acentos', () => {
    const replies = ['Escuro. Ela cruzou os braços.', 'Um grito. Ele cruzou os braços.',
      ...Array(7).fill('Sim.'), 'Chove. Roberto cruzou os braços.'].map(narrator);
    const mixed = replies.flatMap(t => [{ role: 'player' as const, content: 'Espero.' }, t]);
    expect(buildNarrativeRepetitionHint(mixed, ['Roberto'])).toContain('“cruzou os braços”');
    expect(buildNarrativeRepetitionHint([...mixed, narrator('Já chega.')], ['Roberto'])).toBe('');
  });

  it('ignora nomes, marcadores, diretivas e JSON aninhado ou cercado', () => {
    const controls = '[[NPC:helena_castro]] Helena Castro. <SCENE_STATE>O vento corta a rua.</SCENE_STATE>' +
      JSON.stringify([{ texto: 'Ele sorri de canto. }', lista: ['Ela cruza os braços.'] }]) +
      '\n```json\n{"descricao":"A luz se apaga."}\n```';
    expect(hint(controls, controls, controls)).toBe('');
    expect(hint('[[NPC:helena_castro]] Helena arqueou uma sobrancelha.',
      '[[NPC:roberto]] Roberto arqueou uma sobrancelha.')).toContain('“arqueou uma sobrancelha”');
  });

  it('não une frases entre personagens nem inclui nomes do locutor', () => {
    const reply = { ...narrator('[[NPC:lucas]] Lucas Silva recua. [[NARRATOR]] Chove forte.'), speakerName: 'Lucas Silva' };
    expect(buildNarrativeRepetitionHint([reply, reply, reply], [])).toBe('');
  });

  it('limita a orientação a dois exemplos distintos, sem repetir fragmentos do mesmo trecho', () => {
    const text = 'A chuva escorre pela janela quebrada. Ela arqueou uma sobrancelha. Ele cruzou os braços.';
    const guidance = hint(text, text, text);
    expect(guidance.match(/“/g)).toHaveLength(2);
    expect(guidance.match(/janela/g)).toHaveLength(1);
  });
});
