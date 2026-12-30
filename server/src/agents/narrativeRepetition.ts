import type { TranscriptEntry } from '@rps/shared';

type Reply = Pick<TranscriptEntry, 'role' | 'content' | 'speakerName'>;
const WINDOW = 10;
const OPENING_WINDOW = 4;
const OPENING_THRESHOLD = 2;
const PHRASE_THRESHOLD = 3;
const MAX_HINTS = 2;
const MAX_EXCERPT_CHARS = 64;

const common = new Set(
  'a o as os um uma uns umas ao aos à às com da das de do dos e em na nas no nos ou para por que se sem sob sobre como mas ele ela eles elas eu você seu sua seus suas não'.split(' ')
);

// The transcript normally contains parsed prose. Also handle old entries with
// embedded directives, code fences or raw JSON, including nested arrays/objects.
function proseOnly(content: string): string {
  const text = content.normalize('NFC')
    .replace(/```[\s\S]*?(?:```|$)/g, '\n')
    .replace(/<(SCENE_STATE|ROLL_REQUEST|COMBAT_UPDATE|COMBAT_STATE|INTERNAL_STATE)>[\s\S]*?(?:<\/\1>|$)/gi, '\n')
    .replace(/\[\[\s*(?:NARRATOR|NPC:[^\]\n]+)\s*\]\]|<[^>\n]+>/gi, '\n');
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '\\') i++;
      else if (ch === '"') quoted = false;
    } else if (depth && ch === '"') {
      quoted = true;
    } else if (ch === '{' || ch === '[') {
      if (depth++ === 0) parts.push(text.slice(start, i));
    } else if (depth && (ch === '}' || ch === ']')) {
      if (--depth === 0) start = i + 1;
    }
  }
  if (!depth) parts.push(text.slice(start));
  return parts.join('\n');
}

// Keep sentence, speaker and name boundaries. Never join fragments across them.
function* phrases(content: string, names: Set<string>) {
  let opening = true;
  for (const clause of proseOnly(content).split(/[.!?…;:,\n—–"“”]+/u)) {
    const words = clause.match(/\p{L}+(?:-\p{L}+)*/gu) ?? [];
    const run: string[] = [];
    let firstWord = -1;
    for (const [i, raw] of words.entries()) {
      const word = raw.toLowerCase();
      if (names.has(word) || (i > 0 && raw !== word) || word.length > 32) {
        run.length = 0;
        continue;
      }
      if (firstWord < 0) firstWord = i;
      run.push(word);
      if (run.length > 6) run.shift();
      if (common.has(word)) continue;
      for (let size = 3; size <= run.length; size++) {
        const span = run.slice(-size);
        if (span.filter(w => !common.has(w)).length < 2) continue;
        const text = span.join(' ');
        if (text.length <= MAX_EXCERPT_CHARS) {
          yield { text, opening: opening && i - firstWord + 1 === size };
        }
      }
    }
    if (firstWord >= 0) opening = false;
  }
}

/** Pure, episode-local guidance. Recompute after Undo/Redo without saving a separate cursor. */
export function buildNarrativeRepetitionHint(transcript: Reply[], knownNames: string[]): string {
  const replies = transcript.filter(t => t.role === 'narrator').slice(-WINDOW);
  if (replies.length < OPENING_THRESHOLD) return '';
  const names = new Set<string>();
  for (const name of [...knownNames, ...replies.map(r => r.speakerName ?? '')]) {
    for (const part of name.normalize('NFC').toLowerCase().match(/\p{L}+(?:-\p{L}+)*/gu) ?? []) {
      if (!common.has(part)) names.add(part);
    }
  }

  const counts = new Map<string, { replies: number; openings: number; last: number }>();
  for (const [index, reply] of replies.entries()) {
    for (const { text, opening } of phrases(reply.content, names)) {
      const count = counts.get(text) ?? { replies: 0, openings: 0, last: -1 };
      if (count.last === index) continue;
      count.last = index;
      count.replies++;
      if (opening && index >= replies.length - OPENING_WINDOW) count.openings++;
      counts.set(text, count);
    }
  }

  const repeated = [...counts].filter(([, c]) =>
    c.openings >= OPENING_THRESHOLD || c.replies >= PHRASE_THRESHOLD
  ).sort(([a, x], [b, y]) =>
    y.openings - x.openings || y.replies - x.replies || y.last - x.last || b.length - a.length
  );
  const selected: string[] = [];
  const usedWords = new Set<string>();
  for (const [text] of repeated) {
    // Several overlapping windows can describe the same gesture.
    const words = text.split(' ').filter(w => !common.has(w));
    if (words.some(w => usedWords.has(w))) continue;
    for (const word of words) usedWords.add(word);
    selected.push(text);
    if (selected.length === MAX_HINTS) break;
  }
  if (!selected.length) return '';
  const examples = selected.map(s => `“${s}”`).join(' e ');
  return `Variação narrativa só neste turno. Evite repetir ${examples}. Varie a abertura ou o gesto com uma ação, fala ou detalhe sensorial da cena. Preserve nomes, vozes e tags.`;
}
