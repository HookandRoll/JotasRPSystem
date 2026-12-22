import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { CharacterTier } from '@rps/shared';
import { slugifyId } from './fileStore.js';

export interface PortraitSubject {
  name: string;
  role?: string;
  tier?: CharacterTier | 'player';
  universe?: string;
  appearance?: string;
  powersOrTraits?: string;
}

export function buildHeadshotPrompt(subject: PortraitSubject): string {
  const tierHint =
    subject.tier === 'villain'
      ? 'menacing antagonist expression, dramatic dark rim lighting'
      : subject.tier === 'player'
        ? 'heroic protagonist focus, cinematic lighting'
        : subject.tier === 'ally'
          ? 'determined trustworthy gaze, warm rim light'
          : 'expressive character focus, cinematic lighting';

  return [
    `Tight close-up headshot portrait (head and shoulders only, centered face) of ${subject.name}`,
    subject.role ? `Role: ${subject.role}` : '',
    subject.universe ? `Universe style: ${subject.universe}` : '',
    subject.powersOrTraits ? `Powers / Visual Motif: ${subject.powersOrTraits}` : '',
    subject.appearance ? `Appearance: ${subject.appearance.slice(0, 220)}` : '',
    `Style: high-detail graphic novel / tabletop RPG character token portrait, ${tierHint}, clean dark vignette background, no text.`,
  ]
    .filter(Boolean)
    .join('. ');
}

function hashCode(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

interface PowerPalette {
  bg1: string;
  bg2: string;
  accent: string;
  glow: string;
  badge: string;
  motif: 'flame' | 'lightning' | 'force' | 'shadow' | 'tech' | 'arcane' | 'steel';
}

function pickPaletteForSubject(subject: PortraitSubject): PowerPalette {
  const text = `${subject.powersOrTraits ?? ''} ${subject.role ?? ''} ${subject.appearance ?? ''} ${subject.universe ?? ''}`.toLowerCase();

  if (/(fogo|chama|solar|plasma|inferno|explos|piroc|sith|lave|carmesim)/i.test(text)) {
    return { bg1: '#2a0b0e', bg2: '#5c1414', accent: '#fb923c', glow: '#ef4444', badge: '🔥', motif: 'flame' };
  }
  if (/(raio|elétric|cinétic|veloc|centelha|pulso|trovão|tempest|energia)/i.test(text)) {
    return { bg1: '#071b2e', bg2: '#0f365c', accent: '#38bdf8', glow: '#22d3ee', badge: '⚡', motif: 'lightning' };
  }
  if (/(força|jedi|sabre|psíquic|mental|telepat|cosmos|estelar|estrela)/i.test(text)) {
    return { bg1: '#0a1f24', bg2: '#134e4a', accent: '#34d399', glow: '#2dd4bf', badge: '✦', motif: 'force' };
  }
  if (/(sombra|furtiv|noite|assass|noir|veneno|inquisidor|trevas|vamp)/i.test(text) || subject.tier === 'villain') {
    return { bg1: '#180a1f', bg2: '#3b0764', accent: '#f43f5e', glow: '#e11d48', badge: '◈', motif: 'shadow' };
  }
  if (/(tecno|cyber|hack|armadura|drone|piloto|mecân|engenh|robô)/i.test(text)) {
    return { bg1: '#0c1527', bg2: '#1e293b', accent: '#818cf8', glow: '#6366f1', badge: '⬡', motif: 'tech' };
  }
  if (/(magia|arcan|feitiç|runa|místic|elfo|anel|dragão|brux)/i.test(text)) {
    return { bg1: '#17102c', bg2: '#312e81', accent: '#c084fc', glow: '#a855f7', badge: '✧', motif: 'arcane' };
  }
  return { bg1: '#141923', bg2: '#273142', accent: '#fbbf24', glow: '#f59e0b', badge: '★', motif: 'steel' };
}

/**
 * Generates an instant, distinct, power-themed stylized SVG headshot portrait.
 * Every character gets unique facial/hair/visor/hood traits + power aura based on their powers & tier.
 */
export function generateStylizedPortraitSvg(subject: PortraitSubject): string {
  const seed = hashCode(`${subject.name}|${subject.role ?? ''}|${subject.powersOrTraits ?? ''}`);
  const pal = pickPaletteForSubject(subject);

  const skinTones = ['#f3d2b8', '#e5b899', '#cfa07e', '#a97453', '#7d5038', '#d7c9c2'];
  const hairTones = ['#18181b', '#3f2a1d', '#78350f', '#cbd5e1', '#1e293b', '#991b1b', '#312e81'];
  const skin = skinTones[seed % skinTones.length];
  const hair = hairTones[(seed >> 3) % hairTones.length];
  const hasVisor = pal.motif === 'tech' || pal.motif === 'lightning' || (seed % 7 === 0);
  const hasHood = pal.motif === 'shadow' || pal.motif === 'force' || pal.motif === 'arcane' || (seed % 5 === 0);
  const hasScar = subject.tier === 'villain' || (seed % 4 === 1);
  const eyeGlow = pal.motif === 'force' || pal.motif === 'lightning' || pal.motif === 'arcane' || subject.tier === 'villain';

  const initials = subject.name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('');

  const auraSvg =
    pal.motif === 'lightning'
      ? `<path d="M22 40 L52 78 L36 82 L68 128" stroke="${pal.accent}" stroke-width="3" fill="none" opacity="0.65"/>
         <path d="M234 36 L204 74 L218 78 L188 124" stroke="${pal.accent}" stroke-width="3" fill="none" opacity="0.65"/>`
      : pal.motif === 'flame'
        ? `<circle cx="48" cy="60" r="24" fill="${pal.accent}" opacity="0.22"/>
           <circle cx="208" cy="64" r="28" fill="${pal.glow}" opacity="0.25"/>`
        : pal.motif === 'tech'
          ? `<polygon points="128,14 234,74 234,182 128,242 22,182 22,74" fill="none" stroke="${pal.accent}" stroke-width="2" opacity="0.35"/>`
          : `<circle cx="128" cy="112" r="88" fill="none" stroke="${pal.accent}" stroke-width="2" stroke-dasharray="8 6" opacity="0.4"/>`;

  const hoodSvg = hasHood
    ? `<path d="M52 228 C52 130, 68 42, 128 38 C188 42, 204 130, 204 228 Z" fill="#0f131c" stroke="${pal.accent}" stroke-width="2.5" opacity="0.95"/>`
    : `<path d="M62 240 C66 184, 92 164, 128 164 C164 164, 190 184, 194 240 Z" fill="#182032" stroke="${pal.accent}" stroke-width="2"/>`;

  const hairSvg = !hasHood
    ? `<path d="M74 108 C72 56, 98 40, 128 40 C158 40, 184 56, 182 108 C174 80, 152 68, 128 70 C104 68, 82 80, 74 108 Z" fill="${hair}"/>`
    : '';

  const eyesSvg = hasVisor
    ? `<rect x="92" y="102" width="72" height="16" rx="8" fill="#090d16" stroke="${pal.accent}" stroke-width="2"/>
       <rect x="98" y="107" width="60" height="6" rx="3" fill="${pal.glow}" opacity="0.9"/>`
    : `<ellipse cx="107" cy="111" rx="7" ry="4.5" fill="${eyeGlow ? pal.accent : '#1e293b'}"/>
       <ellipse cx="149" cy="111" rx="7" ry="4.5" fill="${eyeGlow ? pal.accent : '#1e293b'}"/>
       <circle cx="107" cy="111" r="2.2" fill="#ffffff" opacity="${eyeGlow ? '0.95' : '0.45'}"/>
       <circle cx="149" cy="111" r="2.2" fill="#ffffff" opacity="${eyeGlow ? '0.95' : '0.45'}"/>
       <path d="M97 101 Q107 97 116 101" stroke="#111827" stroke-width="3" fill="none" stroke-linecap="round"/>
       <path d="M140 101 Q149 97 159 101" stroke="#111827" stroke-width="3" fill="none" stroke-linecap="round"/>`;

  const scarSvg = hasScar
    ? `<path d="M144 96 L154 128" stroke="#9f1239" stroke-width="2.5" stroke-linecap="round" opacity="0.75"/>`
    : '';

  const mouthPath =
    subject.tier === 'villain'
      ? 'M113 142 Q128 136 143 142'
      : 'M114 139 Q128 145 142 139';

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256">
  <defs>
    <radialGradient id="bg" cx="50%" cy="42%" r="65%">
      <stop offset="0%" stop-color="${pal.bg2}"/>
      <stop offset="100%" stop-color="${pal.bg1}"/>
    </radialGradient>
    <radialGradient id="rim" cx="50%" cy="40%" r="50%">
      <stop offset="65%" stop-color="${pal.glow}" stop-opacity="0"/>
      <stop offset="100%" stop-color="${pal.glow}" stop-opacity="0.45"/>
    </radialGradient>
  </defs>
  <rect width="256" height="256" rx="28" fill="url(#bg)"/>
  <circle cx="128" cy="116" r="102" fill="url(#rim)"/>
  ${auraSvg}
  ${hoodSvg}
  <rect x="112" y="148" width="32" height="26" rx="10" fill="${skin}" opacity="0.92"/>
  <path d="M84 106 C84 68, 102 52, 128 52 C154 52, 172 68, 172 106 C172 142, 152 162, 128 162 C104 162, 84 142, 84 106 Z" fill="${skin}"/>
  ${hairSvg}
  ${eyesSvg}
  ${scarSvg}
  <path d="M128 114 L125 129 L132 130" stroke="#000000" stroke-opacity="0.22" stroke-width="2" fill="none" stroke-linecap="round"/>
  <path d="${mouthPath}" stroke="#451a1a" stroke-width="2.8" fill="none" stroke-linecap="round"/>
  <rect x="12" y="12" width="232" height="232" rx="22" fill="none" stroke="${pal.accent}" stroke-width="3" opacity="0.55"/>
  <rect x="16" y="212" width="46" height="26" rx="8" fill="#090d16" fill-opacity="0.82" stroke="${pal.accent}" stroke-width="1.5"/>
  <text x="39" y="230" text-anchor="middle" font-family="system-ui, sans-serif" font-size="13" font-weight="800" fill="${pal.accent}">${initials}</text>
</svg>`;
}

/**
 * Attempts real AI headshot generation via Antigravity CLI (`agy`) when requested,
 * cleanly falling back to the stylized SVG generator if the CLI isn't available or doesn't emit an image file.
 */
export async function generatePortraitImage(
  subject: PortraitSubject,
  mode: 'auto' | 'agy_cli' | 'stylized_svg',
  agyBinaryHint = 'agy'
): Promise<{ buffer: Buffer; mimeType: string; ext: string; engineUsed: string; prompt: string }> {
  const prompt = buildHeadshotPrompt(subject);

  if (mode === 'agy_cli') {
    const tmpFile = path.join(os.tmpdir(), `rps-headshot-${slugifyId(subject.name, 'npc')}-${crypto.randomUUID().slice(0, 6)}.png`);
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const winDefault = path.join(localAppData, 'agy', 'bin', 'agy.exe');
    let binary = agyBinaryHint.trim() || 'agy';
    if (process.platform === 'win32' && binary === 'agy') {
      try {
        await fs.access(winDefault);
        binary = winDefault;
      } catch {
        // use PATH
      }
    }

    const cliPrompt = `Use your image generation capability to create a tight headshot portrait (head and shoulders) and save the PNG file directly to "${tmpFile}". Portrait description: ${prompt}`;
    const ok = await new Promise<boolean>((resolve) => {
      const child = spawn(
        binary,
        ['-p', cliPrompt, '--output-format', 'text', '--disable-slash-commands', '--dangerously-skip-permissions'],
        { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
      );
      const timer = setTimeout(() => {
        child.kill();
        resolve(false);
      }, 90_000);
      child.on('error', () => {
        clearTimeout(timer);
        resolve(false);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve(code === 0);
      });
    });

    if (ok) {
      try {
        const buffer = await fs.readFile(tmpFile);
        await fs.unlink(tmpFile).catch(() => {});
        if (buffer.length > 500) {
          return { buffer, mimeType: 'image/png', ext: 'png', engineUsed: 'agy_cli', prompt };
        }
      } catch {
        // fallback below
      }
    }
  }

  const svg = generateStylizedPortraitSvg(subject);
  return {
    buffer: Buffer.from(svg, 'utf-8'),
    mimeType: 'image/svg+xml',
    ext: 'svg',
    engineUsed: 'stylized_svg',
    prompt,
  };
}

export function parseDataUrlImage(dataUrl: string): { buffer: Buffer; ext: string } {
  const match = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp|svg\+xml);base64,(.+)$/i);
  if (!match) {
    throw new Error('Formato de imagem inválido. Envie PNG, JPG, WEBP ou SVG.');
  }
  const rawType = match[1].toLowerCase();
  const ext = rawType === 'jpeg' ? 'jpg' : rawType === 'svg+xml' ? 'svg' : rawType;
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length > 8 * 1024 * 1024) {
    throw new Error('Imagem muito grande (máximo 8MB).');
  }
  return { buffer, ext };
}
