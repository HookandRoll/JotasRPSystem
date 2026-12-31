import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const root = 'data/campaigns';
const words = text => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const matches = new Set();
const phrases = new Map();
const width = 6;

function* windows(tokens) {
  for (let i = 0; i <= tokens.length - width; i++) {
    yield tokens.slice(i, i + width).join(' ');
  }
}

// Index only public test lines. Never save or print the campaign text.
function indexTests() {
  const files = execFileSync('git', [
    'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'server/tests/',
  ], { encoding: 'utf8' }).split('\0').filter(Boolean);
  for (const file of files) {
    if (!existsSync(file) || !lstatSync(file).isFile()) continue;
    const contents = readFileSync(file, 'utf8');
    if (contents.includes('\0')) continue;
    for (const [i, line] of contents.split('\n').entries()) {
      const tokens = words(line);
      const ref = file + ':' + (i + 1);
      for (const key of [...tokens, ...windows(tokens)]) {
        if (!phrases.has(key)) phrases.set(key, new Set());
        phrases.get(key).add(ref);
      }
    }
  }
}

function flag(key) {
  for (const ref of phrases.get(key) ?? []) matches.add(ref);
}

function compare(text) {
  if (typeof text === 'string') {
    for (const key of windows(words(text))) flag(key);
  }
}

function scan() {
  const files = existsSync(root)
    ? readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
    : [];
  indexTests();
  let compared = 0;
  for (const entry of files) {
    if (!['player.json', 'transcript.jsonl', 'summary.md', 'episode.json'].includes(entry.name)) continue;
    if (entry.name === 'player.json' && basename(entry.parentPath) !== 'world') continue;
    const file = join(entry.parentPath, entry.name);
    const data = readFileSync(file, 'utf8');
    if (entry.name === 'player.json') {
      const player = JSON.parse(data);
      for (const token of words([player.name, player.codename].join(' '))) {
        if (token.length >= 4) flag(token);
      }
      compare(player.biography);
      player.inventory?.forEach(compare);
      player.conditions?.forEach(compare);
      player.latestDayMemories?.forEach(compare);
    } else if (entry.name === 'episode.json') {
      compare(JSON.parse(data).emergencyNotes);
    } else if (entry.name === 'summary.md') {
      compare(data);
    } else {
      for (const line of data.split('\n')) {
        if (line.trim()) compare(JSON.parse(line).content);
      }
    }
    compared++;
  }
  if (!compared) {
    console.warn('Sem dados locais de campanha. Comparação não realizada.');
  } else if (matches.size) {
    console.error('Revise possíveis coincidências nos testes públicos:');
    for (const ref of [...matches].sort()) console.error(ref);
    process.exitCode = 1;
  } else {
    console.log('Nenhuma coincidência detectada nos testes públicos (' + compared + ' fontes locais).');
  }
}

try {
  scan();
} catch {
  console.error('Comparação incompleta. Verifique o Git, as permissões e o formato dos dados locais.');
  process.exitCode = 2;
}
