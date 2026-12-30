import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ZodType, ZodTypeDef } from 'zod';
import type { AgentModelConfig } from '@rps/shared';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface StreamOptions {
  onToken: (chunk: string) => void;
  signal?: AbortSignal;
}

function normalizeBaseUrl(url: string, fallback: string): string {
  const clean = (url || fallback).trim().replace(/\/+$/, '');
  return clean;
}

export function extractJsonString(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced && fenced[1]) {
    return fenced[1].trim();
  }
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

async function callOpenAICompatible(
  config: AgentModelConfig,
  messages: ChatMessage[],
  jsonMode: boolean
): Promise<string> {
  const baseUrl = normalizeBaseUrl(config.baseUrl, 'https://openrouter.ai/api/v1');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (config.apiKey.trim()) {
    headers['Authorization'] = `Bearer ${config.apiKey.trim()}`;
  }
  if (baseUrl.includes('openrouter.ai')) {
    headers['HTTP-Referer'] = 'http://localhost:5173';
    headers['X-Title'] = 'RolePlayingSystem';
  }

  const body: Record<string, unknown> = {
    model: config.model,
    messages,
    temperature: config.temperature,
    max_tokens: config.maxTokens,
  };
  if (jsonMode) {
    body.response_format = { type: 'json_object' };
  }

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(180_000),
    headers,
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`OpenAI-compatible error (${res.status}).`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
  };
  const reason = data.choices?.[0]?.finish_reason;
  if (reason && reason !== 'stop') throw new Error('Resposta incompleta do provedor OpenAI-compatible.');
  const content = data.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error('Resposta vazia do provedor OpenAI-compatible.');
  }
  return content;
}

async function streamOpenAICompatible(
  config: AgentModelConfig,
  messages: ChatMessage[],
  opts: StreamOptions
): Promise<string> {
  const baseUrl = normalizeBaseUrl(config.baseUrl, 'https://openrouter.ai/api/v1');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (config.apiKey.trim()) {
    headers['Authorization'] = `Bearer ${config.apiKey.trim()}`;
  }
  if (baseUrl.includes('openrouter.ai')) {
    headers['HTTP-Referer'] = 'http://localhost:5173';
    headers['X-Title'] = 'RolePlayingSystem';
  }

  const isLocalLlamaServer = /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$)/i.test(baseUrl);
  const body: Record<string, unknown> = {
    model: config.model,
    messages,
    temperature: config.temperature,
    max_tokens: config.maxTokens,
    stream: true,
  };
  if (isLocalLlamaServer) {
    // RP / Creative Writing sampler stack for llama-server calibrated for Portuguese subword tokens
    // (DRY and XTC disabled: both corrupt PT-BR subwords like "brilmo"/"silênmcio" and [[NPC:...]] IDs)
    body.top_k = 40;
    body.top_p = 0.95;
    body.min_p = 0.05;
    body.dry_multiplier = 0;
    body.xtc_probability = 0;
  }

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    redirect: 'error',
    headers,
    signal: opts.signal ? AbortSignal.any([opts.signal, AbortSignal.timeout(180_000)]) : AbortSignal.timeout(180_000),
    body: JSON.stringify(body),
  });

  if (!res.ok || !res.body) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`OpenAI-compatible stream error (${res.status}).`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';
  let finished = false;
  function frame(line: string) {
    if (!line.trim().startsWith('data:')) return;
    const payload = line.trim().slice(5).trim();
    if (!payload) return;
    if (payload === '[DONE]') { finished = true; return; }
    const response = JSON.parse(payload);
    if (response.error) throw new Error('Erro no fluxo do provedor.');
    const choice = response.choices?.[0];
    if (choice?.finish_reason && choice.finish_reason !== 'stop') {
      throw new Error('Geração interrompida pelo provedor. Tente novamente.');
    }
    const delta = choice?.delta?.content;
    if (typeof delta === 'string') {
      full += delta;
      opts.onToken(delta);
    }
    if (choice?.finish_reason === 'stop') finished = true;
  }
  try {
    while (!finished) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) frame(line);
      if (done) { frame(buffer); break; }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  if (!finished || !full.trim()) throw new Error('Resposta incompleta. O turno não foi confirmado.');
  return full;
}

async function callGemini(
  config: AgentModelConfig,
  messages: ChatMessage[],
  jsonMode: boolean
): Promise<string> {
  if (!config.apiKey.trim()) {
    throw new Error('API Key do Google Gemini não configurada.');
  }
  const baseUrl = normalizeBaseUrl(config.baseUrl, 'https://generativelanguage.googleapis.com/v1beta');
  const systemText = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');
  const contents = messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));

  const body: Record<string, unknown> = {
    contents,
    generationConfig: {
      temperature: config.temperature,
      maxOutputTokens: config.maxTokens,
      ...(jsonMode ? { responseMimeType: 'application/json' } : {}),
    },
  };
  if (systemText) {
    body.systemInstruction = { parts: [{ text: systemText }] };
  }

  const url = `${baseUrl}/models/${encodeURIComponent(config.model)}:generateContent`;
  const res = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(180_000),
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.apiKey.trim() },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`Gemini API error (${res.status}).`);
  }

  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const reason = (data.candidates?.[0] as { finishReason?: string } | undefined)?.finishReason;
  if (reason && reason !== 'STOP') throw new Error('Resposta incompleta da Gemini API.');
  const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
  if (!text) {
    throw new Error('Resposta vazia da Gemini API.');
  }
  return text;
}

async function callAnthropic(
  config: AgentModelConfig,
  messages: ChatMessage[]
): Promise<string> {
  if (!config.apiKey.trim()) {
    throw new Error('API Key da Anthropic não configurada.');
  }
  const baseUrl = normalizeBaseUrl(config.baseUrl, 'https://api.anthropic.com/v1');
  const systemText = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');
  const anthropicMessages = messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: m.content,
    }));

  const res = await fetch(`${baseUrl}/messages`, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(180_000),
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': config.apiKey.trim(),
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: config.model,
      max_tokens: config.maxTokens,
      temperature: config.temperature,
      system: systemText || undefined,
      messages: anthropicMessages,
    }),
  });

  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`Anthropic API error (${res.status}).`);
  }

  const data = (await res.json()) as {
    content?: Array<{ type: string; text?: string }>;
  };
  if ((data as { stop_reason?: string }).stop_reason === 'max_tokens') throw new Error('Resposta incompleta da Anthropic API.');
  const text = data.content?.filter((c) => c.type === 'text').map((c) => c.text ?? '').join('') ?? '';
  if (!text) {
    throw new Error('Resposta vazia da Anthropic API.');
  }
  return text;
}

function formatMessagesForCli(messages: ChatMessage[], jsonMode: boolean): string {
  const parts: string[] = [];
  for (const m of messages) {
    const label = m.role === 'system' ? 'SYSTEM' : m.role === 'assistant' ? 'ASSISTANT' : 'USER';
    parts.push(`[${label}]\n${m.content}`);
  }
  if (jsonMode) {
    parts.push(
      '[OUTPUT REQUIREMENT]\nRetorne APENAS o objeto JSON válido solicitado, sem explicações extras e sem chamar ferramentas.'
    );
  }
  return parts.join('\n\n---\n\n');
}

async function findOnSystemPath(binaryName: string): Promise<boolean> {
  const pathEnv = process.env.PATH || process.env.Path || '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const exts =
    process.platform === 'win32'
      ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
      : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, binaryName.endsWith(ext) ? binaryName : `${binaryName}${ext}`);
      try {
        await fs.access(candidate);
        return true;
      } catch {
        // continue
      }
    }
  }
  return false;
}

const CLAUDE_WIN_CANDIDATES: string[] = [path.join(os.homedir(), '.local', 'bin', 'claude.exe')];

type CliName = 'agy' | 'codex' | 'claude';

const CLI_PATH_ENV: Record<CliName, string> = {
  agy: 'RPS_AGY_PATH',
  codex: 'RPS_CODEX_PATH',
  claude: 'RPS_CLAUDE_PATH',
};

async function resolveCliBinary(fallbackName: CliName, winCandidatePaths: string[]): Promise<string> {
  const configuredPath = process.env[CLI_PATH_ENV[fallbackName]];
  if (configuredPath) return configuredPath;
  if (process.platform === 'win32') {
    for (const candidate of winCandidatePaths) {
      try {
        await fs.access(candidate);
        return candidate;
      } catch {
        // continue checking fallback paths
      }
    }
  }
  return fallbackName;
}

export async function getCliAvailability(): Promise<Record<CliName, boolean>> {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const check = async (name: CliName, candidates: string[]) => {
    const envPath = process.env[CLI_PATH_ENV[name]]?.trim();
    if (envPath) {
      try {
        await fs.access(envPath);
        return true;
      } catch {
        return false;
      }
    }
    if (process.platform === 'win32') {
      for (const candidate of candidates) {
        try {
          await fs.access(candidate);
          return true;
        } catch {
          // continue
        }
      }
    }
    return findOnSystemPath(name);
  };

  const [agy, codex, claude] = await Promise.all([
    check('agy', [path.join(localAppData, 'agy', 'bin', 'agy.exe')]),
    check('codex', [path.join(localAppData, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe')]),
    check('claude', CLAUDE_WIN_CANDIDATES),
  ]);
  return { agy, codex, claude };
}

function runSpawnCapture(
  binary: string,
  args: string[],
  stdinText?: string,
  timeoutMs = 180_000,
  cwd?: string
): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      cwd,
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        reject(new Error(`Timeout executando CLI (${binary}) após ${Math.round(timeoutMs / 1000)}s.`));
      }
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf-8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf-8');
    });
    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`Não foi possível executar "${binary}": ${err.message}`));
      }
    });
    child.on('close', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ stdout, stderr, code });
      }
    });

    if (stdinText !== undefined) {
      child.stdin.write(stdinText, 'utf-8');
    }
    child.stdin.end();
  });
}

async function callAgyCli(
  config: AgentModelConfig,
  messages: ChatMessage[],
  jsonMode: boolean
): Promise<string> {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const binary = await resolveCliBinary('agy', [
    path.join(localAppData, 'agy', 'bin', 'agy.exe'),
  ]);
  const prompt = formatMessagesForCli(messages, jsonMode);
  // Pipe prompt via stdin NDJSON (`stream-json`) to avoid Windows CreateProcess 32KB command-line limit (ENAMETOOLONG)
  const args = [
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--disable-slash-commands',
  ];
  if (config.model.trim() && !config.model.startsWith('mock')) {
    args.push('--model', config.model.trim());
  }
  const stdinPayload = `${JSON.stringify({ event: 'user', message: { content: prompt } })}\n`;

  const res = await runSpawnCapture(binary, args, stdinPayload, 240_000);
  if (res.code !== 0) {
    throw new Error(
      `Antigravity CLI (agy) falhou (exit ${res.code}).`
    );
  }

  let resultText = '';
  let streamedDeltas = '';
  let resultError = '';
  for (const rawLine of res.stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      const ev = JSON.parse(line) as {
        event?: string;
        step_update?: { step_type?: string; text_delta?: string };
        result?: { status?: string; response?: string; error?: string };
      };
      if (ev.event === 'step_update' && ev.step_update?.step_type === 'agent_response' && typeof ev.step_update.text_delta === 'string') {
        streamedDeltas += ev.step_update.text_delta;
      } else if (ev.event === 'result' && ev.result) {
        if (ev.result.status && ev.result.status !== 'SUCCESS') {
          resultError = ev.result.error || `status=${ev.result.status}`;
        }
        if (typeof ev.result.response === 'string') {
          resultText = ev.result.response;
        }
      }
    } catch {
      // ignore non-JSON diagnostic lines
    }
  }

  if (resultError && !resultText.trim()) {
    throw new Error(`Antigravity CLI (agy) retornou erro: ${resultError}`);
  }
  const text = (resultText || streamedDeltas).trim();
  if (!text) {
    throw new Error('Resposta vazia do Antigravity CLI (agy).');
  }
  return text;
}

async function callCodexCli(
  config: AgentModelConfig,
  messages: ChatMessage[],
  jsonMode: boolean
): Promise<string> {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const binary = await resolveCliBinary('codex', [
    path.join(localAppData, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe'),
  ]);
  const prompt = formatMessagesForCli(messages, jsonMode);
  const outPath = path.join(os.tmpdir(), `rps-codex-${crypto.randomUUID().slice(0, 8)}.txt`);

  const args = [
    'exec',
    '--ephemeral',
    '--skip-git-repo-check',
    '-s',
    'read-only',
    '-C',
    os.tmpdir(),
    '-c',
    'model_reasoning_effort="medium"',
    '-c',
    'approval_policy="never"',
    '-o',
    outPath,
  ];
  if (config.model.trim() && !config.model.startsWith('mock')) {
    args.push('-m', config.model.trim());
  }
  args.push('-');

  try {
    const res = await runSpawnCapture(binary, args, prompt, 300_000);
    if (res.code !== 0) {
      throw new Error(
        `Codex CLI (codex) falhou (exit ${res.code}).`
      );
    }
    let text = '';
    try {
      text = (await fs.readFile(outPath, 'utf-8')).trim();
    } catch {
      text = res.stdout.trim();
    }
    if (!text) {
      throw new Error('Resposta vazia do Codex CLI (codex).');
    }
    return text;
  } finally {
    await fs.unlink(outPath).catch(() => {});
  }
}

async function callClaudeCli(
  config: AgentModelConfig,
  messages: ChatMessage[],
  jsonMode: boolean
): Promise<string> {
  const binary = await resolveCliBinary('claude', CLAUDE_WIN_CANDIDATES);
  const prompt = formatMessagesForCli(messages, jsonMode);
  const args = [
    '-p',
    '--output-format',
    'json',
    '--effort',
    'medium',
    '--tools',
    '',
    '--safe-mode',
    '--strict-mcp-config',
    '--disable-slash-commands',
    '--no-session-persistence',
    '--system-prompt',
    'Você é o motor de texto de um RPG. Siga as instruções do bloco [SYSTEM] e responda somente com o conteúdo pedido.',
  ];
  if (config.model.trim() && !config.model.startsWith('mock')) {
    args.push('--model', config.model.trim());
  }

  const res = await runSpawnCapture(binary, args, prompt, 300_000, os.tmpdir());
  let result: { is_error?: boolean; stop_reason?: string; result?: string };
  try {
    result = JSON.parse(res.stdout) as typeof result;
  } catch {
    throw new Error(`Claude CLI (claude) falhou (exit ${res.code}).`);
  }
  if (res.code !== 0 || result.is_error) {
    throw new Error(`Claude CLI (claude) retornou erro: ${result.result?.trim() || `exit ${res.code}`}`);
  }
  if (result.stop_reason === 'max_tokens') {
    throw new Error('Resposta incompleta do Claude CLI (claude).');
  }
  const text = result.result?.trim();
  if (!text) {
    throw new Error('Resposta vazia do Claude CLI (claude).');
  }
  return text;
}

export async function completeText(
  config: AgentModelConfig,
  messages: ChatMessage[],
  jsonMode = false
): Promise<string> {
  switch (config.provider) {
    case 'openai_compatible':
      return callOpenAICompatible(config, messages, jsonMode);
    case 'gemini':
      return callGemini(config, messages, jsonMode);
    case 'anthropic':
      return callAnthropic(config, messages);
    case 'agy_cli':
      return callAgyCli(config, messages, jsonMode);
    case 'codex_cli':
      return callCodexCli(config, messages, jsonMode);
    case 'claude_cli':
      return callClaudeCli(config, messages, jsonMode);
    case 'mock':
      throw new Error('Mock provider deve ser tratado pela função chamadora com mockFallback.');
  }
}

export async function streamText(
  config: AgentModelConfig,
  messages: ChatMessage[],
  opts: StreamOptions,
  mockResponse?: () => string
): Promise<string> {
  if (config.provider === 'mock') {
    const text = mockResponse ? mockResponse() : 'Modo simulado ativo.';
    const isTestEnv = Boolean(process.env.VITEST);
    if (isTestEnv) {
      opts.onToken(text);
      return text;
    }
    const tokens = text.split(/(\s+)/);
    for (let i = 0; i < tokens.length; i += 3) {
      if (opts.signal?.aborted) break;
      opts.onToken(tokens.slice(i, i + 3).join(''));
      await new Promise((r) => setTimeout(r, 12));
    }
    return text;
  }

  if (config.provider === 'openai_compatible') {
    return streamOpenAICompatible(config, messages, opts);
  }

  // Gemini & Anthropic clean fallback streaming (delivers full response cleanly via callback)
  const text = await completeText(config, messages, false);
  opts.onToken(text);
  return text;
}

export async function completeStructuredJson<T>(
  config: AgentModelConfig,
  messages: ChatMessage[],
  schema: ZodType<T, ZodTypeDef, unknown>,
  mockFallback: () => T
): Promise<T> {
  if (config.provider === 'mock') {
    return schema.parse(mockFallback());
  }

  let lastError: unknown;
  const workingMessages = [...messages];

  for (let attempt = 0; attempt < 2; attempt++) {
    let lastRaw = '';
    try {
      lastRaw = await completeText(config, workingMessages, true);
      const jsonStr = extractJsonString(lastRaw);
      const parsed = JSON.parse(jsonStr);
      return schema.parse(parsed);
    } catch (err) {
      if (!(err instanceof SyntaxError) && !(err instanceof Error && err.name === 'ZodError')) throw err;
      lastError = err;
      const errMsg = err instanceof Error ? err.message : String(err);
      const trimmedRaw = lastRaw.trim();
      if (trimmedRaw) {
        const snippet =
          trimmedRaw.length > 2500
            ? `${trimmedRaw.slice(0, 2200)}\n...[truncado]...\n${trimmedRaw.slice(-250)}`
            : trimmedRaw;
        workingMessages.push({
          role: 'assistant',
          content: snippet,
        });
      }
      workingMessages.push({
        role: 'user',
        content: `Sua resposta anterior falhou na validação JSON/Schema com o erro: ${errMsg}. Corrija o JSON acima e retorne APENAS um objeto JSON válido seguindo exatamente o schema solicitado, sem texto fora do JSON.`,
      });
    }
  }

  throw new Error(
    `Falha ao obter JSON estruturado do agente (${config.provider}/${config.model}): ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`
  );
}

export async function testAgentConnection(config: AgentModelConfig): Promise<{ ok: boolean; latencyMs: number; message: string }> {
  const started = Date.now();
  if (config.provider === 'mock') {
    return {
      ok: true,
      latencyMs: 1,
      message: 'Modo Simulado (Offline) pronto — sem necessidade de API.',
    };
  }

  try {
    const reply = await completeText(
      { ...config, maxTokens: 64, temperature: 0 },
      [
        { role: 'system', content: 'Responda apenas: OK' },
        { role: 'user', content: 'Teste de conexão.' },
      ],
      false
    );
    return {
      ok: true,
      latencyMs: Date.now() - started,
      message: `Conectado (${config.model}): "${reply.trim().slice(0, 60)}"`,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}
