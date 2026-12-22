import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Dices,
  Plus,
  Save,
  Sliders,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { resolveProgressionMode, type ProgressionMode, type RuleSystemDefinition } from '@rps/shared';
import { api, type CampaignSnapshot } from '../api';

interface RuleSystemsViewProps {
  systems: RuleSystemDefinition[];
  activeCampaign: CampaignSnapshot | null;
  onReloadSystems: () => Promise<void>;
  onCampaignUpdated: () => Promise<void>;
}

export function RuleSystemsView({
  systems,
  activeCampaign,
  onReloadSystems,
  onCampaignUpdated,
}: RuleSystemsViewProps) {
  const [selectedId, setSelectedId] = useState<string>(systems[0]?.id ?? 'hero_world_yze');
  const [draft, setDraft] = useState<RuleSystemDefinition | null>(systems[0] ?? null);
  const [cloneName, setCloneName] = useState('');
  const [newSkill, setNewSkill] = useState('');
  const [saving, setSaving] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const found = systems.find((s) => s.id === selectedId) ?? systems[0] ?? null;
    if (found) {
      setSelectedId(found.id);
      setDraft(structuredClone(found));
    }
  }, [systems, selectedId]);

  function showToast(msg: string) {
    setToast(msg);
    setTimeout(() => setToast(null), 3500);
  }

  async function handleClone() {
    if (!draft) return;
    const name = cloneName.trim() || `${draft.name} (Custom)`;
    setError(null);
    try {
      const cloned = await api.cloneRuleSystem(draft.id, name);
      setCloneName('');
      await onReloadSystems();
      setSelectedId(cloned.id);
      showToast(`Sistema "${cloned.name}" clonado e salvo em data/systems/${cloned.id}.json!`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao clonar sistema');
    }
  }

  async function handleCreateFresh(baseEngine: 'yze_pool' | 'd20_lite') {
    const name =
      baseEngine === 'yze_pool'
        ? `Meu Year Zero Custom #${systems.length + 1}`
        : `Meu LiteDnD Custom #${systems.length + 1}`;
    const sourceId = baseEngine === 'yze_pool' ? 'hero_world_yze' : 'lite_dnd';
    const cloned = await api.cloneRuleSystem(sourceId, name);
    await onReloadSystems();
    setSelectedId(cloned.id);
    showToast(`Novo sistema "${cloned.name}" criado!`);
  }

  async function handleSave() {
    if (!draft) return;
    setSaving(true);
    setError(null);
    try {
      await api.saveRuleSystem({
        id: draft.id,
        name: draft.name,
        baseEngine: draft.baseEngine,
        progressionMode: resolveProgressionMode(draft),
        isBuiltIn: draft.isBuiltIn,
        parentSystemId: draft.parentSystemId,
        description: draft.description,
        powerDiceLabel: draft.powerDiceLabel,
        pushRollRuleNote: draft.pushRollRuleNote,
        attributes: draft.attributes,
        skills: draft.skills,
        extraResources: draft.extraResources,
        ruleModules: draft.ruleModules,
        promptGuidance: draft.promptGuidance,
      });
      await onReloadSystems();
      if (activeCampaign && activeCampaign.meta.ruleSystemId === draft.id) {
        await onCampaignUpdated();
      }
      showToast('Sistema salvo em disco!');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar sistema');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: string) {
    if (!window.confirm('Excluir este sistema customizado?')) return;
    setError(null);
    try {
      await api.deleteRuleSystem(id);
      await onReloadSystems();
      setSelectedId('hero_world_yze');
      showToast('Sistema removido.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir sistema');
    }
  }

  async function handleSwitchCampaignSystem() {
    if (!activeCampaign || !draft) return;
    if (activeCampaign.meta.system !== (draft.baseEngine === 'yze_pool' ? 'hero_world_yze' : 'lite_dnd') &&
      !window.confirm('A ficha atual será arquivada. Ao voltar, seus atributos e poderes serão restaurados. Inventário, condições e notas continuam compartilhados. Trocar de sistema?')) return;
    setSwitching(true);
    setError(null);
    try {
      await api.switchCampaignRuleSystem(activeCampaign.meta.id, draft.id);
      await onCampaignUpdated();
      showToast(
        `Campanha "${activeCampaign.meta.name}" migrada para "${draft.name}" (ficha preservada e estendida)!`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao trocar sistema da campanha');
    } finally {
      setSwitching(false);
    }
  }

  return (
    <div className="flex h-full overflow-hidden">
      {/* Systems Sidebar List */}
      <div className="flex w-72 shrink-0 flex-col border-r border-slate-800 bg-[#0e121b] p-4 space-y-4">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-bold text-slate-100">
            <Sliders className="h-4 w-4 text-cyan-400" />
            Sistemas de Regras
          </h2>
          <p className="mt-1 text-[11px] text-slate-400">
            Clone o Year Zero ou LiteDnD e adicione atributos, perícias, recursos e módulos extras.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => handleCreateFresh('yze_pool')}
            className="flex items-center justify-center gap-1 rounded-xl border border-cyan-500/30 bg-cyan-500/10 px-2 py-2 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-500/20"
          >
            <Plus className="h-3.5 w-3.5" /> + Year Zero
          </button>
          <button
            type="button"
            onClick={() => handleCreateFresh('d20_lite')}
            className="flex items-center justify-center gap-1 rounded-xl border border-amber-500/30 bg-amber-500/10 px-2 py-2 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/20"
          >
            <Plus className="h-3.5 w-3.5" /> + LiteDnD
          </button>
        </div>

        <div className="flex-1 space-y-1.5 overflow-y-auto">
          {systems.map((sys) => {
            const active = sys.id === selectedId;
            const isCampaignActive = activeCampaign?.meta.ruleSystemId === sys.id;
            return (
              <div
                key={sys.id}
                onClick={() => setSelectedId(sys.id)}
                className={`cursor-pointer rounded-xl border p-3 transition ${
                  active
                    ? 'border-indigo-500/60 bg-indigo-500/15'
                    : 'border-slate-800 bg-[#121724] hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-100 truncate">{sys.name}</span>
                  {sys.isBuiltIn && (
                    <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[9px] uppercase text-slate-400">
                      Base
                    </span>
                  )}
                </div>
                <div className="mt-1 flex items-center justify-between text-[10px] text-slate-400">
                  <span>
                    {sys.baseEngine === 'yze_pool' ? 'Year Zero (d6)' : 'LiteDnD (d20)'} ·{' '}
                    {resolveProgressionMode(sys) === 'yze_questions' ? 'XP: 5 Perguntas' : 'XP: D&D Níveis'}
                  </span>
                  <span>{sys.attributes.length} atr · {sys.skills.length} per</span>
                </div>
                {isCampaignActive && (
                  <div className="mt-1.5 inline-flex items-center gap-1 rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                    <CheckCircle2 className="h-3 w-3" /> Ativo na Campanha Atual
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* System Editor Workspace */}
      {draft && (
        <div className="flex-1 overflow-y-auto p-6">
          <div className="mx-auto max-w-4xl space-y-6">
            {/* Top Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
              <div>
                <h1 className="text-xl font-bold text-white flex items-center gap-2">
                  <Dices className="h-5 w-5 text-indigo-400" />
                  {draft.name}
                </h1>
                <p className="text-xs text-slate-400 font-mono">data/systems/{draft.id}.json</p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {activeCampaign && activeCampaign.meta.ruleSystemId !== draft.id && (
                  <button
                    type="button"
                    disabled={switching}
                    onClick={handleSwitchCampaignSystem}
                    className="flex items-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-bold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {switching ? 'Migrando...' : `Aplicar em "${activeCampaign.meta.name}"`}
                  </button>
                )}
                {!draft.isBuiltIn && (
                  <button
                    type="button"
                    onClick={() => handleDelete(draft.id)}
                    className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-2 text-rose-300 hover:bg-rose-500/20"
                    title="Excluir sistema customizado"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleSave}
                  className="flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  <Save className="h-4 w-4" />
                  {saving ? 'Salvando...' : 'Salvar Sistema'}
                </button>
              </div>
            </div>

            {toast && (
              <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-200">
                {toast}
              </div>
            )}
            {error && (
              <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-300">
                {error}
              </div>
            )}

            {/* Quick Clone & Extend Bar */}
            <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-cyan-500/30 bg-cyan-500/5 p-4">
              <div className="flex-1 min-w-[200px]">
                <div className="text-xs font-bold text-cyan-200">Clonar & Estender este Sistema</div>
                <p className="text-[11px] text-slate-400">
                  Ex: clonar Year Zero para criar &quot;Year Zero — Star Wars (Com A Força e Lado Sombrio)&quot; ou &quot;Marvel Hero World+&quot;.
                </p>
              </div>
              <input
                value={cloneName}
                onChange={(e) => setCloneName(e.target.value)}
                placeholder={`Nome da versão derivada de ${draft.name}...`}
                className="flex-1 min-w-[220px] rounded-xl border border-slate-700 bg-[#0b0f18] px-3 py-2 text-xs text-slate-100"
              />
              <button
                type="button"
                onClick={handleClone}
                className="flex items-center gap-1.5 rounded-xl bg-cyan-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-400"
              >
                <Copy className="h-3.5 w-3.5" /> Clonar Sistema
              </button>
            </div>

            {/* Identity */}
            <div className="grid gap-4 rounded-2xl border border-slate-800 bg-[#111522] p-5 md:grid-cols-2">
              <div>
                <label className="text-xs text-slate-400">Nome do Sistema</label>
                <input
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-sm text-slate-100"
                />
              </div>
              <div>
                <label className="text-xs text-slate-400">Motor de Dados Base</label>
                <select
                  value={draft.baseEngine}
                  onChange={(e) => {
                    const nextEngine = e.target.value as 'yze_pool' | 'd20_lite';
                    setDraft({
                      ...draft,
                      baseEngine: nextEngine,
                      progressionMode: nextEngine === 'd20_lite' ? 'dnd_xp' : 'yze_questions',
                    });
                  }}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-sm text-slate-100"
                >
                  <option value="yze_pool">Year Zero Engine (Pool d6 + Sucessos em 6 + Push Roll)</option>
                  <option value="d20_lite">LiteDnD (1d20 + Modificadores + Vantagem/CD)</option>
                </select>
              </div>
              <div className="md:col-span-2">
                <label className="text-xs text-slate-400">Tag de Progressão / Cálculo de XP</label>
                <select
                  value={resolveProgressionMode(draft)}
                  onChange={(e) =>
                    setDraft({ ...draft, progressionMode: e.target.value as ProgressionMode })
                  }
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-sm text-slate-100"
                >
                  <option value="yze_questions">
                    Tag: yze_questions — Year Zero (5 Perguntas por Episódio · 5 XP = +1 Perícia/Poder)
                  </option>
                  <option value="dnd_xp">
                    Tag: dnd_xp — D&D / d20 (XP Numérico por Episódio · Tabela de Níveis)
                  </option>
                </select>
              </div>
              <div className="md:col-span-2">
                <label className="text-xs text-slate-400">Descrição</label>
                <textarea
                  rows={2}
                  value={draft.description}
                  onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                />
              </div>
              <div>
                <label className="text-xs text-slate-400">Rótulo dos Dados de Poder/Equipamento</label>
                <input
                  value={draft.powerDiceLabel}
                  onChange={(e) => setDraft({ ...draft, powerDiceLabel: e.target.value })}
                  placeholder="Ex: A Força / Sabre, Poder Mutante, Magia..."
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                />
              </div>
              <div>
                <label className="text-xs text-slate-400">Regra de Push Roll / Críticos</label>
                <input
                  value={draft.pushRollRuleNote}
                  onChange={(e) => setDraft({ ...draft, pushRollRuleNote: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                />
              </div>
            </div>

            {/* Custom Attributes */}
            <div className="rounded-2xl border border-slate-800 bg-[#111522] p-5 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-slate-100">Atributos do Sistema</h3>
                  <p className="text-xs text-slate-400">
                    Adicione novos atributos (ex: &quot;A Força&quot;, &quot;Poder Cósmico&quot;, &quot;Sanidade&quot;) — aparecem automaticamente na ficha e no Dice Roller!
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setDraft({
                      ...draft,
                      attributes: [
                        ...draft.attributes,
                        {
                          key: `Atributo${draft.attributes.length + 1}`,
                          label: `Novo Atributo`,
                          defaultValue: draft.baseEngine === 'yze_pool' ? 3 : 10,
                          maxValue: draft.baseEngine === 'yze_pool' ? 6 : 20,
                          description: '',
                        },
                      ],
                    })
                  }
                  className="flex items-center gap-1 rounded-lg bg-indigo-600/20 px-3 py-1.5 text-xs font-semibold text-indigo-300 hover:bg-indigo-600/30"
                >
                  <Plus className="h-3.5 w-3.5" /> Novo Atributo
                </button>
              </div>

              <div className="space-y-2">
                {draft.attributes.map((attr, idx) => (
                  <div
                    key={idx}
                    className="grid gap-2 rounded-xl border border-slate-800 bg-[#0b0f18] p-3 md:grid-cols-12"
                  >
                    <input
                      value={attr.key}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          attributes: draft.attributes.map((a, i) =>
                            i === idx ? { ...a, key: e.target.value, label: e.target.value } : a
                          ),
                        })
                      }
                      placeholder="Nome (ex: Força)"
                      className="md:col-span-3 rounded border border-slate-700 bg-[#141926] px-2 py-1 text-xs text-slate-100"
                    />
                    <input
                      type="number"
                      value={attr.defaultValue}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          attributes: draft.attributes.map((a, i) =>
                            i === idx ? { ...a, defaultValue: Number(e.target.value) || 1 } : a
                          ),
                        })
                      }
                      title="Valor padrão"
                      className="md:col-span-2 rounded border border-slate-700 bg-[#141926] px-2 py-1 text-xs font-mono text-emerald-300"
                    />
                    <input
                      type="number"
                      value={attr.maxValue}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          attributes: draft.attributes.map((a, i) =>
                            i === idx ? { ...a, maxValue: Math.max(1, Number(e.target.value) || 5) } : a
                          ),
                        })
                      }
                      title="Valor máximo"
                      className="md:col-span-2 rounded border border-slate-700 bg-[#141926] px-2 py-1 text-xs font-mono text-amber-300"
                    />
                    <input
                      value={attr.description}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          attributes: draft.attributes.map((a, i) =>
                            i === idx ? { ...a, description: e.target.value } : a
                          ),
                        })
                      }
                      placeholder="Descrição..."
                      className="md:col-span-4 rounded border border-slate-700 bg-[#141926] px-2 py-1 text-xs text-slate-300"
                    />
                    <button
                      type="button"
                      disabled={draft.attributes.length <= 1}
                      onClick={() =>
                        setDraft({
                          ...draft,
                          attributes: draft.attributes.filter((_, i) => i !== idx),
                        })
                      }
                      className="md:col-span-1 flex items-center justify-center text-slate-500 hover:text-rose-400 disabled:opacity-30"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            {/* Custom Skills */}
            <div className="rounded-2xl border border-slate-800 bg-[#111522] p-5 space-y-3">
              <h3 className="text-sm font-bold text-slate-100">Perícias</h3>
              <div className="flex flex-wrap gap-2">
                {draft.skills.map((skill, idx) => (
                  <span
                    key={`${skill}-${idx}`}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1 text-xs text-cyan-200"
                  >
                    {skill}
                    <button
                      type="button"
                      onClick={() =>
                        setDraft({ ...draft, skills: draft.skills.filter((_, i) => i !== idx) })
                      }
                      className="text-cyan-400 hover:text-rose-300"
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
              <div className="flex gap-2">
                <input
                  value={newSkill}
                  onChange={(e) => setNewSkill(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && newSkill.trim()) {
                      e.preventDefault();
                      setDraft({ ...draft, skills: [...draft.skills, newSkill.trim()] });
                      setNewSkill('');
                    }
                  }}
                  placeholder="Adicionar perícia (ex: Sabre de Luz, Pilotagem, Ocultismo)..."
                  className="flex-1 rounded-lg border border-slate-700 bg-[#0b0f18] px-3 py-1.5 text-xs text-slate-100"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (!newSkill.trim()) return;
                    setDraft({ ...draft, skills: [...draft.skills, newSkill.trim()] });
                    setNewSkill('');
                  }}
                  className="rounded-lg bg-cyan-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-cyan-500"
                >
                  Adicionar
                </button>
              </div>
            </div>

            {/* Extra Resources (Corrupção, Fadiga, Reputação, etc.) */}
            <div className="rounded-2xl border border-slate-800 bg-[#111522] p-5 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-slate-100">Recursos & Barras Extras</h3>
                  <p className="text-xs text-slate-400">
                    Ex: Lado Sombrio / Corrupção, Reputação Pública, Fadiga, Energia Cósmica.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setDraft({
                      ...draft,
                      extraResources: [
                        ...draft.extraResources,
                        {
                          id: `res_${Date.now()}`,
                          name: 'Novo Recurso',
                          defaultValue: 0,
                          maxValue: 10,
                          description: '',
                        },
                      ],
                    })
                  }
                  className="flex items-center gap-1 rounded-lg bg-violet-600/20 px-3 py-1.5 text-xs font-semibold text-violet-300 hover:bg-violet-600/30"
                >
                  <Plus className="h-3.5 w-3.5" /> Novo Recurso
                </button>
              </div>
              <div className="space-y-2">
                {draft.extraResources.map((res, idx) => (
                  <div
                    key={res.id}
                    className="grid gap-2 rounded-xl border border-slate-800 bg-[#0b0f18] p-3 md:grid-cols-12"
                  >
                    <input
                      value={res.name}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          extraResources: draft.extraResources.map((r, i) =>
                            i === idx ? { ...r, name: e.target.value } : r
                          ),
                        })
                      }
                      className="md:col-span-3 rounded border border-slate-700 bg-[#141926] px-2 py-1 text-xs text-slate-100"
                    />
                    <input
                      type="number"
                      value={res.defaultValue}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          extraResources: draft.extraResources.map((r, i) =>
                            i === idx ? { ...r, defaultValue: Number(e.target.value) || 0 } : r
                          ),
                        })
                      }
                      title="Inicial"
                      className="md:col-span-2 rounded border border-slate-700 bg-[#141926] px-2 py-1 text-xs font-mono text-emerald-300"
                    />
                    <input
                      type="number"
                      value={res.maxValue}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          extraResources: draft.extraResources.map((r, i) =>
                            i === idx ? { ...r, maxValue: Math.max(1, Number(e.target.value) || 10) } : r
                          ),
                        })
                      }
                      title="Máximo"
                      className="md:col-span-2 rounded border border-slate-700 bg-[#141926] px-2 py-1 text-xs font-mono text-amber-300"
                    />
                    <input
                      value={res.description}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          extraResources: draft.extraResources.map((r, i) =>
                            i === idx ? { ...r, description: e.target.value } : r
                          ),
                        })
                      }
                      placeholder="Como funciona..."
                      className="md:col-span-4 rounded border border-slate-700 bg-[#141926] px-2 py-1 text-xs text-slate-300"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setDraft({
                          ...draft,
                          extraResources: draft.extraResources.filter((_, i) => i !== idx),
                        })
                      }
                      className="md:col-span-1 flex items-center justify-center text-slate-500 hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            {/* Custom Rule Modules */}
            <div className="rounded-2xl border border-slate-800 bg-[#111522] p-5 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-slate-100">Módulos & Regras Extras (Injetados nas IAs)</h3>
                  <p className="text-xs text-slate-400">
                    Adicione mecânicas novas ao Year Zero ou LiteDnD (ex: Duelo de Sabres, Ferimentos Críticos, Limite de Poder).
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setDraft({
                      ...draft,
                      ruleModules: [
                        ...draft.ruleModules,
                        { id: `mod_${Date.now()}`, title: 'Nova Regra Extra', description: '' },
                      ],
                    })
                  }
                  className="flex items-center gap-1 rounded-lg bg-amber-500/20 px-3 py-1.5 text-xs font-semibold text-amber-300 hover:bg-amber-500/30"
                >
                  <Plus className="h-3.5 w-3.5" /> Novo Módulo
                </button>
              </div>
              <div className="space-y-2">
                {draft.ruleModules.map((mod, idx) => (
                  <div key={mod.id} className="rounded-xl border border-slate-800 bg-[#0b0f18] p-3 space-y-2">
                    <div className="flex items-center gap-2">
                      <input
                        value={mod.title}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            ruleModules: draft.ruleModules.map((m, i) =>
                              i === idx ? { ...m, title: e.target.value } : m
                            ),
                          })
                        }
                        className="flex-1 rounded border border-slate-700 bg-[#141926] px-2.5 py-1 text-xs font-semibold text-amber-200"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setDraft({
                            ...draft,
                            ruleModules: draft.ruleModules.filter((_, i) => i !== idx),
                          })
                        }
                        className="text-slate-500 hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <textarea
                      rows={2}
                      value={mod.description}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          ruleModules: draft.ruleModules.map((m, i) =>
                            i === idx ? { ...m, description: e.target.value } : m
                          ),
                        })
                      }
                      placeholder="Descreva a mecânica para o Narrator e o GMD aplicarem..."
                      className="w-full rounded border border-slate-700 bg-[#141926] px-2.5 py-1.5 text-xs text-slate-200"
                    />
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
