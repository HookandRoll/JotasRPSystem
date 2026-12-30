import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_APP_SETTINGS, type AgentModelConfig } from '@rps/shared';

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn }));

import { completeText } from '../src/llm/llmClient.js';

let stdin = '';

function respond(stdout: string, code = 0): void {
  spawn.mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: vi.fn(),
    });
    child.stdin.on('data', (chunk: Buffer) => {
      stdin += chunk.toString('utf-8');
    });
    child.stdin.on('finish', () => {
      child.stdout.write(stdout);
      setImmediate(() => child.emit('close', code));
    });
    return child;
  });
}

function config(provider: AgentModelConfig['provider'], model: string): AgentModelConfig {
  return { ...DEFAULT_APP_SETTINGS.agents.gmd, provider, model };
}

const messages = [{ role: 'user' as const, content: 'Descreva a praia.' }];

beforeEach(() => {
  stdin = '';
  vi.stubEnv('RPS_CLAUDE_PATH', '/bin/claude-teste');
  vi.stubEnv('RPS_CODEX_PATH', '/bin/codex-teste');
});

afterEach(() => {
  vi.unstubAllEnvs();
  spawn.mockReset();
});

describe('Provedores de CLI', () => {
  it('Claude CLI usa RPS_CLAUDE_PATH, recebe o prompt por stdin e devolve o campo result', async () => {
    respond(JSON.stringify({ is_error: false, stop_reason: 'end_turn', result: ' Maré baixa. ' }));
    await expect(completeText(config('claude_cli', 'sonnet'), messages)).resolves.toBe('Maré baixa.');
    const [binary, args] = spawn.mock.calls[0] as [string, string[]];
    expect(binary).toBe('/bin/claude-teste');
    expect(args.slice(args.indexOf('--model'))).toEqual(['--model', 'sonnet']);
    expect(args[args.indexOf('--tools') + 1]).toBe('');
    expect(args.join(' ')).not.toContain('Descreva a praia.');
    expect(stdin).toContain('Descreva a praia.');
  });

  it.each([
    ['erro informado pelo CLI', JSON.stringify({ is_error: true, result: 'Limite atingido' }), 1, 'Limite atingido'],
    ['saída que não é JSON', 'falha', 1, 'exit 1'],
    ['resposta cortada', JSON.stringify({ stop_reason: 'max_tokens', result: 'Mar' }), 0, 'incompleta'],
    ['resposta vazia', JSON.stringify({ stop_reason: 'end_turn', result: ' ' }), 0, 'vazia'],
  ])('Claude CLI rejeita %s', async (_case, stdout, code, message) => {
    respond(stdout, code);
    await expect(completeText(config('claude_cli', ''), messages)).rejects.toThrow(message);
  });

  it('Codex CLI continua usando o próprio executável', async () => {
    respond('Vento forte.');
    await expect(completeText(config('codex_cli', ''), messages)).resolves.toBe('Vento forte.');
    const [binary, args] = spawn.mock.calls[0] as [string, string[]];
    expect(binary).toBe('/bin/codex-teste');
    expect(args[0]).toBe('exec');
  });
});
