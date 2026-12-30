import { z } from 'zod';

export const AgentRoleSchema = z.enum(['gmd', 'scm', 'keeper', 'narrator']);
export type AgentRole = z.infer<typeof AgentRoleSchema>;

export const LLMProviderTypeSchema = z.enum([
  'mock',
  'openai_compatible',
  'gemini',
  'anthropic',
  'agy_cli',
  'codex_cli',
  'claude_cli',
]);
export type LLMProviderType = z.infer<typeof LLMProviderTypeSchema>;

export const AgentModelConfigSchema = z.object({
  provider: LLMProviderTypeSchema.default('mock'),
  baseUrl: z.string().default(''),
  apiKey: z.string().default(''),
  hasApiKey: z.boolean().optional(),
  removeApiKey: z.boolean().optional(),
  model: z.string().default('mock-storyteller'),
  temperature: z.number().min(0).max(2).default(0.7),
  maxTokens: z.number().int().min(128).max(32768).default(2048),
  systemPromptExtra: z.string().default(''),
});
export type AgentModelConfig = z.infer<typeof AgentModelConfigSchema>;

export const AppSettingsSchema = z.object({
  agents: z.object({
    gmd: AgentModelConfigSchema,
    scm: AgentModelConfigSchema,
    keeper: AgentModelConfigSchema,
    narrator: AgentModelConfigSchema,
  }),
  language: z.string().default('pt-BR'),
  autoRunPipelineOnEpisodeEnd: z.boolean().default(true),
});
export type AppSettings = z.infer<typeof AppSettingsSchema>;

export const DEFAULT_APP_SETTINGS: AppSettings = {
  language: 'pt-BR',
  autoRunPipelineOnEpisodeEnd: true,
  agents: {
    gmd: {
      provider: 'mock',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: '',
      model: 'mock-gmd',
      temperature: 0.7,
      maxTokens: 3000,
      systemPromptExtra: '',
    },
    scm: {
      provider: 'mock',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: '',
      model: 'mock-scm',
      temperature: 0.3,
      maxTokens: 2500,
      systemPromptExtra: '',
    },
    keeper: {
      provider: 'mock',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: '',
      model: 'mock-keeper',
      temperature: 0.25,
      maxTokens: 2500,
      systemPromptExtra: '',
    },
    narrator: {
      provider: 'mock',
      baseUrl: 'http://127.0.0.1:11434/v1',
      apiKey: '',
      model: 'mock-narrator',
      temperature: 0.85,
      maxTokens: 1600,
      systemPromptExtra: '',
    },
  },
};

export interface ProviderPreset {
  id: string;
  label: string;
  provider: LLMProviderType;
  baseUrl: string;
  defaultModel: string;
  requiresKey: boolean;
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'mock',
    label: 'Modo Simulado (Offline / Sem API)',
    provider: 'mock',
    baseUrl: '',
    defaultModel: 'mock-engine',
    requiresKey: false,
  },
  {
    id: 'agy_cli',
    label: 'Antigravity CLI (agy — sua conta AGY)',
    provider: 'agy_cli',
    baseUrl: 'agy',
    defaultModel: '',
    requiresKey: false,
  },
  {
    id: 'codex_cli',
    label: 'Codex CLI (codex — sua conta OpenAI)',
    provider: 'codex_cli',
    baseUrl: 'codex',
    defaultModel: '',
    requiresKey: false,
  },
  {
    id: 'claude_cli',
    label: 'Claude CLI (claude — sua conta Claude)',
    provider: 'claude_cli',
    baseUrl: 'claude',
    defaultModel: 'sonnet',
    requiresKey: false,
  },
  {
    id: 'ollama',
    label: 'Ollama Local (Ideal p/ Narrator sem censura)',
    provider: 'openai_compatible',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'llama3.1:8b',
    requiresKey: false,
  },
  {
    id: 'lmstudio',
    label: 'LM Studio Local (Ideal p/ Narrator sem censura)',
    provider: 'openai_compatible',
    baseUrl: 'http://127.0.0.1:1234/v1',
    defaultModel: 'local-model',
    requiresKey: false,
  },
  {
    id: 'koboldcpp',
    label: 'KoboldCpp Local (Ideal p/ Narrator sem censura)',
    provider: 'openai_compatible',
    baseUrl: 'http://127.0.0.1:5001/v1',
    defaultModel: 'koboldcpp',
    requiresKey: false,
  },
  {
    id: 'openrouter',
    label: 'OpenRouter (Nuvem)',
    provider: 'openai_compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'google/gemini-2.5-flash',
    requiresKey: true,
  },
  {
    id: 'openai',
    label: 'OpenAI API',
    provider: 'openai_compatible',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1-mini',
    requiresKey: true,
  },
  {
    id: 'gemini',
    label: 'Google Gemini API (Nativa)',
    provider: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-2.5-flash',
    requiresKey: true,
  },
  {
    id: 'anthropic',
    label: 'Anthropic Claude API (Nativa)',
    provider: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-sonnet-4-20250514',
    requiresKey: true,
  },
];
