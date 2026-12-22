import { execFile } from 'node:child_process';
import path from 'node:path';
import { AppSettingsSchema, type AgentModelConfig, type AgentRole, type AppSettings } from '@rps/shared';

const roles: AgentRole[] = ['gmd', 'keeper', 'scm', 'narrator'];
const prefix = 'dpapi-v1:';
const cache = new Map<string, string>();

// Pass only base64 on stdin. Neither API keys nor decrypted text go into process arguments.
async function windowsSecret(input: string, operation: 'Protect' | 'Unprotect') {
  if (process.platform !== 'win32') throw new Error('Configure a chave pela variável de ambiente do agente.');
  const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Security',
    '$bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())',
    `$result = [Security.Cryptography.ProtectedData]::${operation}($bytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)`,
    '[Console]::Out.Write([Convert]::ToBase64String($result))',
  ].join('\n');
  return new Promise<string>((resolve, reject) => {
    const child = execFile(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 15000 }, (err, value) => {
        if (err || !value) reject(new Error('O Windows não conseguiu processar a credencial deste usuário.'));
        else resolve(value.trim());
      });
    child.stdin?.on('error', () => reject(new Error('Falha ao acessar a proteção de credenciais.')));
    child.stdin?.end(input);
  });
}

function envKey(role: AgentRole) {
  return process.env['RPS_' + role.toUpperCase() + '_API_KEY']?.trim();
}

export async function encodeSettings(settings: AppSettings) {
  const disk = AppSettingsSchema.parse(settings);
  for (const role of roles) {
    const cfg = disk.agents[role];
    const key = cfg.apiKey.trim();
    delete cfg.hasApiKey;
    delete cfg.removeApiKey;
    if (!key || key === envKey(role)) cfg.apiKey = '';
    else {
      cfg.apiKey = prefix + await windowsSecret(Buffer.from(key).toString('base64'), 'Protect');
    }
  }
  cache.clear();
  return disk;
}

export async function decodeSettings(settings: AppSettings) {
  for (const role of roles) {
    const cfg = settings.agents[role];
    const cipher = cfg.apiKey;
    if (cipher.startsWith(prefix)) {
      if (!cache.has(cipher)) {
        const value = await windowsSecret(cipher.slice(prefix.length), 'Unprotect');
        cache.set(cipher, Buffer.from(value, 'base64').toString());
      }
      cfg.apiKey = cache.get(cipher)!;
    }
    if (!cfg.apiKey) cfg.apiKey = envKey(role) ?? '';
  }
  return settings;
}

export function publicSettings(settings: AppSettings) {
  const value = structuredClone(settings);
  for (const cfg of Object.values(value.agents)) {
    cfg.hasApiKey = !!cfg.apiKey;
    Reflect.deleteProperty(cfg, 'apiKey');
    delete cfg.removeApiKey;
    if (cfg.provider.endsWith('_cli')) cfg.baseUrl = '';
  }
  return value;
}

export function mergeAgent(next: AgentModelConfig, previous: AgentModelConfig, role: AgentRole) {
  const sameTarget = next.provider === previous.provider && next.baseUrl.trim() === previous.baseUrl.trim();
  if (envKey(role) && !sameTarget && !next.apiKey) {
    throw new Error('Há uma chave de ambiente para este agente. Revise o destino no servidor antes de trocar.');
  }
  const apiKey = next.removeApiKey ? '' : next.apiKey.trim() || (sameTarget ? previous.apiKey : '');
  return { ...next, apiKey, baseUrl: next.provider.endsWith('_cli') ? '' : next.baseUrl.trim() };
}

export function mergeSettings(next: AppSettings, previous: AppSettings) {
  for (const role of roles) next.agents[role] = mergeAgent(next.agents[role], previous.agents[role], role);
  return next;
}

export function hasUnprotectedKey(settings: AppSettings) {
  return Object.values(settings.agents).some(a => a.apiKey && !a.apiKey.startsWith(prefix));
}
