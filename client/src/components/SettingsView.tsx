import { useEffect, useState } from 'react';
import {
  Bot,
  CheckCircle2,
  Cpu,
  Save,
  Sparkles,
  Wifi,
  XCircle,
} from 'lucide-react';
import {
  PROVIDER_PRESETS,
  type AgentModelConfig,
  type AgentRole,
  type AppSettings,
} from '@rps/shared';
import { api } from '../api';

interface SettingsViewProps {
  settings: AppSettings;
  onSaved: (settings: AppSettings) => void;
}

const AGENT_META: Record<
  AgentRole,
  { name: string; subtitle: string; badge: string; accent: string }
> = {
  gmd: {
    name: 'GMD — Game Master & Director',
    subtitle: 'Planeja Seasons, define End Goal, cria Arcos/Episódios e reescreve a história quando necessário.',
    badge: 'Direção Macro',
    accent: 'border-amber-500/30',
  },
  scm: {
    name: 'SCM — Summary & Character Master',
    subtitle: 'Resume sessões para o GMD e atualiza arquivos de NPCs, Locais, Relações e Protagonista em disco.',
    badge: 'Memória & Fichas',
    accent: 'border-cyan-500/30',
  },
  keeper: {
    name: 'Keeper — Timeline & World State',
    subtitle: 'Mantém a linha do tempo contínua, avança relógios de ameaça e garante coerência causal.',
    badge: 'Continuidade',
    accent: 'border-emerald-500/30',
  },
  narrator: {
    name: 'Narrator — Real-Time Storytelling',
    subtitle: 'Narra em tempo real enquanto você joga, respeitando o timeframe do episódio e sua iniciativa.',
    badge: 'Tempo Real',
    accent: 'border-violet-500/30',
  },
};

type CliName = 'agy' | 'codex' | 'claude';

const CLI_PROVIDERS: Partial<Record<AgentModelConfig['provider'], { name: CliName; envVar: string }>> = {
  agy_cli: { name: 'agy', envVar: 'RPS_AGY_PATH' },
  codex_cli: { name: 'codex', envVar: 'RPS_CODEX_PATH' },
  claude_cli: { name: 'claude', envVar: 'RPS_CLAUDE_PATH' },
};

export function SettingsView({ settings, onSaved }: SettingsViewProps) {
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState(false);
  const [cliAvailability, setCliAvailability] = useState<Record<CliName, boolean> | null>(null);
  const [testResults, setTestResults] = useState<
    Partial<Record<AgentRole, { loading?: boolean; ok?: boolean; message?: string; latencyMs?: number }>>
  >({});

  useEffect(() => {
    void api
      .getHealth()
      .then((h) => {
        if (h.cliAvailability) setCliAvailability(h.cliAvailability);
      })
      .catch(() => {});
  }, []);

  function updateAgent(role: AgentRole, patch: Partial<AgentModelConfig>) {
    setDraft((prev) => ({
      ...prev,
      agents: {
        ...prev.agents,
        [role]: { ...prev.agents[role], ...patch },
      },
    }));
  }

  function applyPreset(role: AgentRole, presetId: string) {
    const preset = PROVIDER_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    updateAgent(role, {
      apiKey: '',
      hasApiKey: false,
      removeApiKey: false,
      provider: preset.provider,
      baseUrl: preset.baseUrl,
      model: preset.defaultModel,
    });
  }

  function cloneConfigToAll(sourceRole: AgentRole) {
    const src = draft.agents[sourceRole];
    setDraft((prev) => ({
      ...prev,
      agents: {
        gmd: { ...src },
        scm: { ...src },
        keeper: { ...src },
        narrator: { ...src },
      },
    }));
  }

  async function handleTest(role: AgentRole) {
    setTestResults((prev) => ({ ...prev, [role]: { loading: true } }));
    try {
      const res = await api.testAgent(role, draft.agents[role]);
      setTestResults((prev) => ({
        ...prev,
        [role]: { loading: false, ok: res.ok, message: res.message, latencyMs: res.latencyMs },
      }));
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [role]: {
          loading: false,
          ok: false,
          message: err instanceof Error ? err.message : 'Erro ao testar conexão',
        },
      }));
    }
  }

  async function handleSave() {
    setSaving(true);
    setSavedToast(false);
    try {
      const saved = await api.saveSettings(draft);
      onSaved(saved);
      setDraft(saved);
      setSaveError('');
      setSavedToast(true);
      setTimeout(() => setSavedToast(false), 3000);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Falha ao salvar as preferências.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="h-full overflow-y-auto p-6">
      {saveError && <p role="alert" className="mb-4 text-rose-300">{saveError}</p>}
      <div className="mx-auto max-w-5xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div>
            <h1 className="flex items-center gap-2 text-xl font-bold text-slate-100">
              <Cpu className="h-5 w-5 text-indigo-400" />
              Roteador Híbrido — 4 Modelos de IA
            </h1>
            <p className="mt-1 text-sm text-slate-400">
              Configure cada agente separadamente (nuvem + local) ou use o mesmo modelo para todos. Salvo em{' '}
              <code className="rounded bg-slate-800 px-1.5 py-0.5 text-xs text-slate-200">data/settings.json</code>.
            </p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={handleSave}
            className="flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
          >
            <Save className="h-4 w-4" />
            {saving ? 'Salvando...' : savedToast ? 'Salvo em Disco!' : 'Salvar Configurações'}
          </button>
        </div>

        <div className="rounded-2xl border border-indigo-500/30 bg-indigo-500/10 p-4 text-xs text-indigo-100 leading-relaxed">
          <strong className="text-indigo-300">Setup Híbrido Recomendado:</strong> Use{' '}
          <strong>Antigravity CLI (agy)</strong>, <strong>Codex CLI (codex)</strong> ou <strong>Claude CLI (claude)</strong> nos agentes de planejamento/memória (
          <strong>GMD</strong>, <strong>SCM</strong>, <strong>Keeper</strong>) para aproveitar suas contas sem API extra, e rode um{' '}
          <strong>modelo local sem censura</strong> (Ollama / LM Studio / KoboldCpp) no <strong>Narrator</strong> para cenas{' '}
          <em>Sem Puxar Socos</em>.
        </div>

        <div className="grid gap-5 md:grid-cols-2">
          {(['gmd', 'scm', 'keeper', 'narrator'] as AgentRole[]).map((role) => {
            const meta = AGENT_META[role];
            const cfg = draft.agents[role];
            const cli = CLI_PROVIDERS[cfg.provider];
            const test = testResults[role];
            return (
              <div
                key={role}
                className={`rounded-2xl border ${meta.accent} bg-[#111622] p-5 space-y-4`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <Bot className="h-4 w-4 text-indigo-400" />
                      <h2 className="font-semibold text-slate-100">{meta.name}</h2>
                    </div>
                    <p className="mt-1 text-xs text-slate-400">{meta.subtitle}</p>
                  </div>
                  <span className="shrink-0 rounded-full bg-slate-800 px-2.5 py-0.5 text-[11px] font-medium text-slate-300">
                    {meta.badge}
                  </span>
                </div>

                {/* Preset quick selector */}
                <div>
                  <label className="text-[11px] font-medium text-slate-400">Preset Rápido</label>
                  <select
                    defaultValue=""
                    onChange={(e) => {
                      if (e.target.value) applyPreset(role, e.target.value);
                    }}
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-200"
                  >
                    <option value="">Escolher preset (OpenRouter, Gemini, Ollama, Mock...)</option>
                    {PROVIDER_PRESETS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-[11px] text-slate-400">Provedor</label>
                    <select
                      value={cfg.provider}
                      onChange={(e) =>
                        updateAgent(role, { provider: e.target.value as AgentModelConfig['provider'], baseUrl: '', apiKey: '', hasApiKey: false, removeApiKey: false })
                      }
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                    >
                      <option value="mock">Mock (Offline)</option>
                      <option value="agy_cli">Antigravity CLI (agy — headless)</option>
                      <option value="codex_cli">Codex CLI (codex — headless)</option>
                      <option value="claude_cli">Claude CLI (claude — headless)</option>
                      <option value="openai_compatible">OpenAI-Compatible (Ollama/LM Studio/OpenRouter)</option>
                      <option value="gemini">Google Gemini (API Nativa)</option>
                      <option value="anthropic">Anthropic Claude (API Nativa)</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-[11px] text-slate-400">
                      {cli
                        ? 'Modelo (vazio = padrão do CLI)'
                        : 'Modelo'}
                    </label>
                    <input
                      value={cfg.model}
                      onChange={(e) => updateAgent(role, { model: e.target.value })}
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                      placeholder={
                        cli
                          ? '(opcional — usa padrão da CLI)'
                          : 'ex: google/gemini-2.5-flash'
                      }
                    />
                  </div>
                </div>

                {cli && (() => {
                  const detected = cliAvailability ? cliAvailability[cli.name] : null;
                  return (
                    <div className="rounded-lg border border-slate-800 bg-[#0b0f18] p-2.5 text-xs space-y-1">
                      <div className="flex items-center gap-1.5">
                        {detected === true ? (
                          <span className="font-medium text-emerald-300">
                            Executável {cli.name} detectado no servidor.
                          </span>
                        ) : detected === false ? (
                          <span className="font-medium text-amber-300">
                            Executável {cli.name} não encontrado no PATH/local padrão.
                          </span>
                        ) : (
                          <span className="text-slate-300">O servidor seleciona o executável automaticamente.</span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-400">
                        Por segurança, caminhos de CLI não são editáveis pela UI. Se estiver em outra pasta, defina{' '}
                        <code className="rounded bg-slate-800 px-1 py-0.5 text-slate-200">{cli.envVar}</code> no ambiente antes de subir o servidor.
                      </p>
                    </div>
                  );
                })()}

                {cfg.provider !== 'mock' && !cli && (
                  <>
                    <div>
                      <label className="text-[11px] text-slate-400">Base URL / Endpoint</label>
                      <input
                        value={cfg.baseUrl}
                        onChange={(e) => updateAgent(role, { baseUrl: e.target.value, apiKey: '', hasApiKey: false, removeApiKey: false })}
                        className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs font-mono text-slate-200"
                        placeholder="http://127.0.0.1:11434/v1"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] text-slate-400">
                        API Key (vazio para Ollama/LM Studio local)
                      </label>
                      <input
                        type="password"
                        value={cfg.apiKey ?? ''}
                        onChange={(e) => updateAgent(role, { apiKey: e.target.value, removeApiKey: false })}
                        className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs font-mono text-slate-200"
                        placeholder={cfg.hasApiKey && !cfg.removeApiKey ? 'Chave configurada. Digite para substituir.' : 'Chave opcional'}
                        autoComplete="off"
                      />
                      {cfg.hasApiKey && <button type="button" className="mt-1 text-xs text-amber-300"
                        onClick={() => updateAgent(role, { apiKey: '', removeApiKey: !cfg.removeApiKey })}>
                        {cfg.removeApiKey ? 'Desfazer remoção' : 'Remover chave ao salvar'}
                      </button>}
                      <p className="mt-1 text-xs text-slate-400">O contexto vai para este endereço. Ao trocar de destino, informe a chave do novo provedor.</p>
                    </div>
                  </>
                )}

                {(() => {
                  const isCliProvider = Boolean(cli);
                  return (
                    <div className="space-y-1.5">
                      <div className={`grid grid-cols-2 gap-3 ${isCliProvider ? 'opacity-50' : ''}`}>
                        <div>
                          <label className="text-[11px] text-slate-400">
                            Temperatura ({cfg.temperature}){isCliProvider ? ' · gerenciado pelo CLI' : ''}
                          </label>
                          <input
                            type="range"
                            min={0}
                            max={1.5}
                            step={0.05}
                            disabled={isCliProvider}
                            value={cfg.temperature}
                            onChange={(e) => updateAgent(role, { temperature: Number(e.target.value) })}
                            className="mt-1.5 w-full accent-indigo-500 disabled:cursor-not-allowed"
                          />
                        </div>
                        <div>
                          <label className="text-[11px] text-slate-400">
                            Max Tokens{isCliProvider ? ' · gerenciado pelo CLI' : ''}
                          </label>
                          <input
                            type="number"
                            min={256}
                            max={32768}
                            disabled={isCliProvider}
                            value={cfg.maxTokens}
                            onChange={(e) => updateAgent(role, { maxTokens: Number(e.target.value) || 2048 })}
                            className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1 text-xs text-slate-100 disabled:cursor-not-allowed"
                          />
                        </div>
                      </div>
                      {isCliProvider && (
                        <p className="text-[10px] text-amber-300/85">
                          O adaptador <code className="rounded bg-slate-800 px-1 py-0.5 text-amber-200">{cfg.provider}</code> envia apenas o modelo e o prompt; temperatura e limite de tokens são controlados pelo próprio CLI.
                        </p>
                      )}
                    </div>
                  );
                })()}

                <div>
                  <label className="text-[11px] text-slate-400">Instrução Extra (Opcional)</label>
                  <textarea
                    rows={2}
                    value={cfg.systemPromptExtra}
                    onChange={(e) => updateAgent(role, { systemPromptExtra: e.target.value })}
                    placeholder="Estilo de escrita, regras extras para este agente..."
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0b0f18] px-2.5 py-1.5 text-xs text-slate-100"
                  />
                </div>

                <div className="flex items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => handleTest(role)}
                    disabled={test?.loading}
                    className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                  >
                    <Wifi className="h-3.5 w-3.5 text-indigo-400" />
                    {test?.loading ? 'Testando...' : 'Testar Conexão'}
                  </button>
                  <button
                    type="button"
                    onClick={() => cloneConfigToAll(role)}
                    className="flex items-center gap-1 text-[11px] text-slate-400 hover:text-indigo-300"
                  >
                    <Sparkles className="h-3 w-3" />
                    Copiar p/ os 4 agentes
                  </button>
                </div>

                {test && !test.loading && (
                  <div
                    className={`flex items-start gap-2 rounded-lg p-2.5 text-xs ${
                      test.ok
                        ? 'border border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                        : 'border border-rose-500/30 bg-rose-500/10 text-rose-300'
                    }`}
                  >
                    {test.ok ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                    ) : (
                      <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
                    )}
                    <span>
                      {test.message} {test.latencyMs !== undefined ? `(${test.latencyMs}ms)` : ''}
                    </span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
