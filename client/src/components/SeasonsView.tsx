import { useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  Clock,
  Compass,
  Cpu,
  FileText,
  Layers,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  Target,
  Trash2,
} from 'lucide-react';
import type { TranscriptEntry } from '@rps/shared';
import { api, type CampaignSnapshot } from '../api';

interface SeasonsViewProps {
  snapshot: CampaignSnapshot;
  onRefresh: () => Promise<void>;
  onJumpToPlay: () => void;
}

export function SeasonsView({ snapshot, onRefresh, onJumpToPlay }: SeasonsViewProps) {
  const [creating, setCreating] = useState(snapshot.seasons.length === 0);
  const [seasonTitle, setSeasonTitle] = useState('');
  const [seasonPremise, setSeasonPremise] = useState(snapshot.meta.premise || '');
  const [seeds, setSeeds] = useState<
    Array<{ title: string; description: string; priority: 'must_happen' | 'may_happen' }>
  >([
    { title: '', description: '', priority: 'must_happen' },
  ]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Mid-season plot seed input
  const [newSeedSeasonId, setNewSeedSeasonId] = useState<string | null>(null);
  const [newSeedTitle, setNewSeedTitle] = useState('');
  const [newSeedDesc, setNewSeedDesc] = useState('');
  const [newSeedPriority, setNewSeedPriority] = useState<'must_happen' | 'may_happen'>('must_happen');

  // Episode summary, EpXContext & full transcript drawers
  const [summaryModal, setSummaryModal] = useState<{ title: string; content: string } | null>(null);
  const [contextModal, setContextModal] = useState<{
    seasonId: string;
    arcId: string;
    episodeId: string;
    epNumber: number;
    title: string;
    content: string;
    editing: boolean;
    draft: string;
  } | null>(null);
  const [contextBusy, setContextBusy] = useState(false);
  const [transcriptModal, setTranscriptModal] = useState<{ title: string; entries: TranscriptEntry[] } | null>(null);

  async function handlePlanSeason(e: React.FormEvent) {
    e.preventDefault();
    if (!seasonPremise.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const validSeeds = seeds.filter((s) => s.title.trim().length > 0);
      await api.planSeason(snapshot.meta.id, {
        title: seasonTitle.trim() || undefined,
        premise: seasonPremise.trim(),
        plotSeeds: validSeeds,
      });
      await onRefresh();
      setCreating(false);
      onJumpToPlay();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao planejar Season com o GMD');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleAddMidSeasonSeed(seasonId: string) {
    if (!newSeedTitle.trim()) return;
    await api.addPlotSeed(snapshot.meta.id, seasonId, {
      title: newSeedTitle.trim(),
      description: newSeedDesc.trim(),
      priority: newSeedPriority,
    });
    setNewSeedTitle('');
    setNewSeedDesc('');
    setNewSeedSeasonId(null);
    await onRefresh();
  }

  async function handleUpdateSeedStatus(
    seasonId: string,
    seedId: string,
    status: 'pending' | 'resolved' | 'discarded'
  ) {
    try {
      setError(null);
      await api.updatePlotSeed(snapshot.meta.id, seasonId, seedId, { status });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar Plot Seed.');
    }
  }

  async function handleActivateEpisode(seasonId: string, arcId: string, episodeId: string) {
    try {
      await api.setActiveEpisode(snapshot.meta.id, seasonId, arcId, episodeId);
      await onRefresh();
      onJumpToPlay();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao ativar o episódio.');
    }
  }

  async function handleOpenSummary(seasonId: string, arcId: string, episodeId: string, title: string) {
    const { summary } = await api.getEpisodeSummary(snapshot.meta.id, seasonId, arcId, episodeId);
    setSummaryModal({
      title,
      content: summary || 'Nenhum summary.md gerado pelo SCM para este episódio ainda.',
    });
  }

  async function handleOpenEpisodeContext(
    seasonId: string,
    arcId: string,
    episodeId: string,
    epNumber: number,
    title: string
  ) {
    try {
      const { context } = await api.getEpisodeContext(snapshot.meta.id, seasonId, arcId, episodeId);
      setContextModal({
        seasonId,
        arcId,
        episodeId,
        epNumber,
        title,
        content: context,
        editing: false,
        draft: context,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar EpContext do episódio.');
    }
  }

  async function handleGenerateEpisodeContext() {
    if (!contextModal) return;
    setContextBusy(true);
    setError(null);
    try {
      const { context } = await api.generateEpisodeContext(
        snapshot.meta.id,
        contextModal.seasonId,
        contextModal.arcId,
        contextModal.episodeId
      );
      setContextModal((prev) => (prev ? { ...prev, content: context, draft: context, editing: false } : null));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao gerar EpContext a partir do summary.md.');
    } finally {
      setContextBusy(false);
    }
  }

  async function handleSaveEpisodeContext() {
    if (!contextModal) return;
    setContextBusy(true);
    setError(null);
    try {
      const { context } = await api.saveEpisodeContext(
        snapshot.meta.id,
        contextModal.seasonId,
        contextModal.arcId,
        contextModal.episodeId,
        contextModal.draft
      );
      setContextModal((prev) => (prev ? { ...prev, content: context, draft: context, editing: false } : null));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar EpContext.');
    } finally {
      setContextBusy(false);
    }
  }

  async function handleOpenTranscript(seasonId: string, arcId: string, episodeId: string, title: string) {
    try {
      const entries = await api.getTranscript(snapshot.meta.id, seasonId, arcId, episodeId);
      setTranscriptModal({ title, entries });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar transcrição do episódio.');
    }
  }

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="mx-auto max-w-5xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div>
            <h1 className="flex items-center gap-2 text-xl font-bold text-slate-100">
              <Layers className="h-5 w-5 text-amber-400" />
              Seasons, Arcos & Episódios (GMD)
            </h1>
            <p className="mt-1 text-sm text-slate-400">
              A Campanha engloba tudo. Cada Season possui um <strong>End Goal</strong>, <strong>Plot Seeds</strong> inseridos por você, Arcos bem definidos e Episódios com timeframe estrito.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setCreating((v) => !v)}
            className="flex items-center gap-2 rounded-xl bg-amber-500 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-amber-400"
          >
            <Plus className="h-4 w-4" />
            {creating ? 'Fechar Planejador' : 'Nova Season com GMD'}
          </button>
        </div>

        {/* Season Planner Wizard */}
        {creating && (
          <form
            onSubmit={handlePlanSeason}
            className="rounded-2xl border border-amber-500/40 bg-[#121725] p-6 space-y-5 shadow-xl"
          >
            <div className="flex items-center gap-2 text-amber-300">
              <Sparkles className="h-5 w-5" />
              <h2 className="text-base font-bold">
                Planejar Season {snapshot.seasons.length + 1} com o GMD (Game Master & Director)
              </h2>
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              <div>
                <label className="text-xs font-medium text-slate-300">Título da Season (Opcional — o GMD pode criar)</label>
                <input
                  value={seasonTitle}
                  onChange={(e) => setSeasonTitle(e.target.value)}
                  placeholder="ex: Temporada 1 — Sombras sobre o Distrito"
                  className="mt-1 w-full rounded-xl border border-slate-700 bg-[#0b0f18] px-3 py-2 text-sm text-slate-100"
                />
              </div>
              <div>
                <label className="text-xs font-medium text-slate-300">Premissa & Conflito Central *</label>
                <input
                  required
                  value={seasonPremise}
                  onChange={(e) => setSeasonPremise(e.target.value)}
                  placeholder="O que move esta Season?"
                  className="mt-1 w-full rounded-xl border border-slate-700 bg-[#0b0f18] px-3 py-2 text-sm text-slate-100"
                />
              </div>
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                    Plot Seeds do Jogador (Acontecimentos que devem ou podem ocorrer)
                  </h3>
                  <p className="text-xs text-slate-400">
                    O GMD vai costurar todos esses pontos nos Arcos e definir o End Goal da Season.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setSeeds((prev) => [...prev, { title: '', description: '', priority: 'may_happen' }])
                  }
                  className="flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700"
                >
                  <Plus className="h-3.5 w-3.5" /> Adicionar Seed
                </button>
              </div>

              {seeds.map((seed, idx) => (
                <div
                  key={idx}
                  className="grid gap-2 rounded-xl border border-slate-800 bg-[#0d111b] p-3 md:grid-cols-12"
                >
                  <input
                    value={seed.title}
                    onChange={(e) =>
                      setSeeds((prev) =>
                        prev.map((s, i) => (i === idx ? { ...s, title: e.target.value } : s))
                      )
                    }
                    placeholder="Ex: Traição de um aliado próximo"
                    className="md:col-span-4 rounded-lg border border-slate-700 bg-[#141926] px-2.5 py-1.5 text-xs text-slate-100"
                  />
                  <input
                    value={seed.description}
                    onChange={(e) =>
                      setSeeds((prev) =>
                        prev.map((s, i) => (i === idx ? { ...s, description: e.target.value } : s))
                      )
                    }
                    placeholder="Detalhes ou contexto (opcional)"
                    className="md:col-span-5 rounded-lg border border-slate-700 bg-[#141926] px-2.5 py-1.5 text-xs text-slate-100"
                  />
                  <select
                    value={seed.priority}
                    onChange={(e) =>
                      setSeeds((prev) =>
                        prev.map((s, i) =>
                          i === idx
                            ? { ...s, priority: e.target.value as 'must_happen' | 'may_happen' }
                            : s
                        )
                      )
                    }
                    className="md:col-span-2 rounded-lg border border-slate-700 bg-[#141926] px-2 py-1.5 text-xs text-slate-100"
                  >
                    <option value="must_happen">Vai Acontecer</option>
                    <option value="may_happen">Pode Acontecer</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => setSeeds((prev) => prev.filter((_, i) => i !== idx))}
                    className="md:col-span-1 flex items-center justify-center rounded-lg text-slate-500 hover:bg-rose-500/10 hover:text-rose-400"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>

            {error && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="flex items-center gap-2 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 px-5 py-2.5 text-sm font-bold text-slate-950 transition hover:from-amber-400 hover:to-orange-400 disabled:opacity-50"
            >
              <Compass className="h-4 w-4" />
              {submitting ? 'GMD escrevendo End Goal, Arcos e Episódio 1...' : 'Gerar Season, Arcos e Episódio 1 com GMD'}
            </button>
          </form>
        )}

        {/* Existing Seasons List */}
        {snapshot.seasons.length === 0 && !creating && (
          <div className="rounded-2xl border border-dashed border-slate-700 p-10 text-center text-slate-400">
            Nenhuma Season criada ainda. Clique em <strong>Nova Season com GMD</strong> para começar.
          </div>
        )}

        {snapshot.seasons.map(({ season, arcs }) => (
          <section
            key={season.id}
            className="rounded-2xl border border-slate-800 bg-[#111521] p-6 space-y-5"
          >
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="rounded-md bg-amber-500/20 px-2 py-0.5 text-xs font-bold text-amber-300">
                    SEASON {season.number}
                  </span>
                  <h2 className="text-lg font-bold text-slate-100">{season.title}</h2>
                </div>
                <p className="text-sm text-slate-300 flex items-start gap-2 pt-1">
                  <Target className="h-4 w-4 shrink-0 text-amber-400 mt-0.5" />
                  <span>
                    <strong className="text-amber-200">End Goal:</strong> {season.endGoal}
                  </span>
                </p>
                {season.endCondition && (
                  <p className="text-xs text-slate-400 pl-6">
                    Condição de encerramento: {season.endCondition}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setNewSeedSeasonId(newSeedSeasonId === season.id ? null : season.id)}
                className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
              >
                <Plus className="h-3.5 w-3.5" /> Inserir Plot Seed
              </button>
            </div>

            {/* Plot Seeds Chips */}
            <div className="space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Plot Seeds da Season
              </div>
              <div className="flex flex-wrap gap-2">
                {season.plotSeeds.length === 0 && (
                  <span className="text-xs text-slate-500">Nenhum seed registrado.</span>
                )}
                {season.plotSeeds.map((seed) => {
                  const isResolved = seed.status === 'resolved';
                  const isDiscarded = seed.status === 'discarded';
                  return (
                    <div
                      key={seed.id}
                      className={`inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
                        isDiscarded
                          ? 'border-slate-700 bg-slate-900/60 text-slate-400 line-through'
                          : isResolved
                            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                            : seed.priority === 'must_happen'
                              ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                              : 'border-indigo-500/30 bg-indigo-500/10 text-indigo-200'
                      }`}
                    >
                      <span className="font-semibold">{seed.title}</span>
                      <span className="text-[10px] opacity-75">
                        ({seed.priority === 'must_happen' ? 'Obrigatório' : 'Possível'}
                        {isResolved ? ' · Resolvido' : isDiscarded ? ' · Cancelado' : ''})
                      </span>
                      {!isResolved && !isDiscarded ? (
                        <span className="ml-1 inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => void handleUpdateSeedStatus(season.id, seed.id, 'resolved')}
                            title="Marcar Plot Seed como resolvido"
                            className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] text-emerald-200 hover:bg-emerald-500/35"
                          >
                            Resolver
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleUpdateSeedStatus(season.id, seed.id, 'discarded')}
                            title="Cancelar / descartar Plot Seed"
                            className="rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] text-rose-200 hover:bg-rose-500/30"
                          >
                            Cancelar
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleUpdateSeedStatus(season.id, seed.id, 'pending')}
                          title="Reabrir Plot Seed como pendente"
                          className="ml-1 rounded bg-slate-700/60 px-1.5 py-0.5 text-[10px] text-slate-200 hover:bg-slate-600/80"
                        >
                          Reabrir
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>

              {newSeedSeasonId === season.id && (
                <div className="mt-2 flex flex-wrap gap-2 rounded-xl border border-slate-700 bg-[#0b0f18] p-3">
                  <input
                    value={newSeedTitle}
                    onChange={(e) => setNewSeedTitle(e.target.value)}
                    placeholder="Novo acontecimento..."
                    className="flex-1 min-w-[180px] rounded-lg border border-slate-700 bg-[#141926] px-2.5 py-1.5 text-xs text-slate-100"
                  />
                  <input
                    value={newSeedDesc}
                    onChange={(e) => setNewSeedDesc(e.target.value)}
                    placeholder="Descrição..."
                    className="flex-1 min-w-[180px] rounded-lg border border-slate-700 bg-[#141926] px-2.5 py-1.5 text-xs text-slate-100"
                  />
                  <select
                    value={newSeedPriority}
                    onChange={(e) => setNewSeedPriority(e.target.value as 'must_happen' | 'may_happen')}
                    className="rounded-lg border border-slate-700 bg-[#141926] px-2 py-1.5 text-xs text-slate-100"
                  >
                    <option value="must_happen">Vai Acontecer</option>
                    <option value="may_happen">Pode Acontecer</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => handleAddMidSeasonSeed(season.id)}
                    className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950"
                  >
                    Salvar Seed
                  </button>
                </div>
              )}
            </div>

            {/* Arcs Grid */}
            <div className="space-y-3">
              {arcs.map(({ arc, episodes }) => (
                <div
                  key={arc.id}
                  className="rounded-xl border border-slate-800 bg-[#0d111b] p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-indigo-400">ARCO {arc.number}</span>
                        <h3 className="font-semibold text-slate-100">{arc.title}</h3>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                            arc.status === 'active'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : arc.status === 'completed'
                                ? 'bg-slate-700 text-slate-300'
                                : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          {arc.status}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-slate-300">{arc.objective}</p>
                      {arc.stakes && (
                        <p className="mt-0.5 text-xs text-slate-400">Riscos: {arc.stakes}</p>
                      )}
                    </div>
                  </div>

                  {/* Milestones & Guaranteed Seeds Blocker */}
                  {(arc.milestones.length > 0 || arc.linkedSeedIds.length > 0) && (() => {
                    const doneCount = arc.milestones.filter((m) => m.completed).length;
                    const minRequired = arc.milestones.length > 0 ? Math.ceil(arc.milestones.length / 2) : 0;
                    const linkedGuaranteed = season.plotSeeds.filter(
                      (s) =>
                        s.priority === 'must_happen' &&
                        s.status !== 'discarded' &&
                        arc.linkedSeedIds.includes(s.id)
                    );
                    const doneGuaranteed = linkedGuaranteed.filter((s) => s.status === 'resolved').length;
                    const guaranteedBlocked = doneGuaranteed < linkedGuaranteed.length;
                    const readyToAdvance = doneCount >= minRequired && !guaranteedBlocked;
                    return (
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2 text-[11px]">
                          {arc.milestones.length > 0 && (
                            <span className="font-medium text-slate-400">
                              Checklist do Arco: {doneCount}/{arc.milestones.length}
                            </span>
                          )}
                          {linkedGuaranteed.length > 0 && (
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                guaranteedBlocked
                                  ? 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
                                  : 'bg-emerald-500/15 text-emerald-300'
                              }`}
                            >
                              Garantidos: {doneGuaranteed}/{linkedGuaranteed.length}
                              {guaranteedBlocked ? ' (bloqueia avanço)' : ' ✓'}
                            </span>
                          )}
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                              readyToAdvance
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : 'bg-amber-500/15 text-amber-300'
                            }`}
                          >
                            {guaranteedBlocked
                              ? 'Bloqueado: falta evento garantido'
                              : readyToAdvance
                                ? `Pronto p/ avançar (mín. ${minRequired}/${arc.milestones.length})`
                                : `Mín. ${minRequired}/${arc.milestones.length} (50%) p/ próximo arco`}
                          </span>
                        </div>
                        {linkedGuaranteed.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {linkedGuaranteed.map((s) => (
                              <span
                                key={s.id}
                                className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] border ${
                                  s.status === 'resolved'
                                    ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300 line-through'
                                    : 'bg-rose-500/10 border-rose-500/25 text-rose-200'
                                }`}
                              >
                                <CheckCircle2 className="h-3 w-3" />
                                [Garantido] {s.title}
                              </span>
                            ))}
                          </div>
                        )}
                        <div className="flex flex-wrap gap-2">
                          {arc.milestones.map((m) => (
                            <span
                              key={m.id}
                              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] ${
                                m.completed
                                  ? 'bg-emerald-500/15 text-emerald-300 line-through'
                                  : 'bg-slate-800/80 text-slate-300'
                              }`}
                            >
                              <CheckCircle2 className="h-3 w-3" />
                              {m.title}
                            </span>
                          ))}
                        </div>
                      </div>
                    );
                  })()}

                  {/* Episodes */}
                  {episodes.length > 0 && (
                    <div className="space-y-2 pt-2 border-t border-slate-800/80">
                      {episodes.map((ep) => {
                        const isActive =
                          snapshot.meta.activeSeasonId === season.id &&
                          snapshot.meta.activeArcId === arc.id &&
                          snapshot.meta.activeEpisodeId === ep.id;
                        return (
                          <div
                            key={ep.id}
                            className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3 py-2.5 ${
                              isActive
                                ? 'border-indigo-500/60 bg-indigo-500/10'
                                : 'border-slate-800 bg-[#121724]'
                            }`}
                          >
                            <div className="space-y-0.5">
                              <div className="flex items-center gap-2">
                                <span className="text-xs font-mono font-bold text-slate-400">
                                  EP {ep.number}
                                </span>
                                <span className="text-sm font-medium text-slate-100">{ep.title}</span>
                                {isActive && (
                                  <span className="rounded bg-indigo-500 px-1.5 py-0.5 text-[10px] font-bold text-white">
                                    ATIVO
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                                <Clock className="h-3 w-3 text-amber-400" />
                                {ep.timeframe.startTime} → {ep.timeframe.endLimit} ({ep.timeframe.durationLabel})
                              </div>
                            </div>

                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => handleOpenTranscript(season.id, arc.id, ep.id, ep.title)}
                                className="flex items-center gap-1 rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-2.5 py-1 text-xs text-indigo-200 hover:bg-indigo-500/20"
                              >
                                <BookOpen className="h-3.5 w-3.5" /> Transcrição
                              </button>
                              <button
                                type="button"
                                onClick={() => handleOpenSummary(season.id, arc.id, ep.id, ep.title)}
                                className="flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700"
                              >
                                <FileText className="h-3.5 w-3.5" /> Summary
                              </button>
                              <button
                                type="button"
                                onClick={() => handleOpenEpisodeContext(season.id, arc.id, ep.id, ep.number, ep.title)}
                                title={`Ver ou gerar Ep${ep.number}Context (resumo enxuto enviado à LLM Narrator)`}
                                className="flex items-center gap-1 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1 text-xs font-medium text-cyan-200 hover:bg-cyan-500/20"
                              >
                                <Cpu className="h-3.5 w-3.5" /> Ep{ep.number}Context
                              </button>
                              <button
                                type="button"
                                disabled={ep.status === 'completed'}
                                onClick={() => handleActivateEpisode(season.id, arc.id, ep.id)}
                                className="flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                              >
                                <Play className="h-3 w-3" /> {ep.status === 'completed' ? 'Concluído' : isActive ? 'Ir p/ Mesa' : 'Jogar'}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>

      {/* Summary Modal */}
      {summaryModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="max-h-[80vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-700 bg-[#121725] p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-slate-100">Resumo em Disco (SCM) — {summaryModal.title}</h3>
              <button
                type="button"
                onClick={() => setSummaryModal(null)}
                className="rounded-lg bg-slate-800 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-700"
              >
                Fechar
              </button>
            </div>
            <pre className="whitespace-pre-wrap rounded-xl border border-slate-800 bg-[#0b0f18] p-4 font-sans text-sm text-slate-200">
              {summaryModal.content}
            </pre>
          </div>
        </div>
      )}

      {/* EpXContext Modal (Surgical Context sent to Narrator LLM) */}
      {contextModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-2xl border border-cyan-500/40 bg-[#121725] p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="flex items-center gap-2 font-bold text-cyan-100">
                  <Cpu className="h-4 w-4 text-cyan-400" />
                  Ep{contextModal.epNumber}Context — {contextModal.title}
                </h3>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  Resumo cirúrgico gerado a partir do <code>summary.md</code> e enviado à LLM Narrator ({contextModal.editing ? contextModal.draft.length : contextModal.content.length} / 7.000 chars).
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={contextBusy}
                  onClick={() => void handleGenerateEpisodeContext()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-40"
                >
                  {contextBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                  {contextModal.content ? 'Regerar do Summary' : 'Gerar do Summary'}
                </button>
                {!contextModal.editing ? (
                  <button
                    type="button"
                    disabled={contextBusy}
                    onClick={() => setContextModal((prev) => (prev ? { ...prev, editing: true, draft: prev.content } : null))}
                    className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700"
                  >
                    Editar
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={contextBusy}
                    onClick={() => void handleSaveEpisodeContext()}
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-40"
                  >
                    <Save className="h-3.5 w-3.5" /> Salvar
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setContextModal(null)}
                  className="rounded-lg bg-slate-800 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-700"
                >
                  Fechar
                </button>
              </div>
            </div>
            {contextModal.editing ? (
              <textarea
                rows={16}
                maxLength={12000}
                value={contextModal.draft}
                onChange={(e) => setContextModal((prev) => (prev ? { ...prev, draft: e.target.value } : null))}
                placeholder="Escreva ou ajuste o EpContext enviado à LLM..."
                className="flex-1 resize-y rounded-xl border border-cyan-500/30 bg-[#0b0f18] p-4 font-sans text-sm text-slate-200 focus:border-cyan-400 focus:outline-none"
              />
            ) : (
              <pre className="flex-1 overflow-y-auto whitespace-pre-wrap rounded-xl border border-slate-800 bg-[#0b0f18] p-4 font-sans text-sm text-slate-200 leading-relaxed">
                {contextModal.content ||
                  `Nenhum Ep${contextModal.epNumber}Context (context.md) gerado ainda. Clique em "Gerar do Summary" acima para criar a versão enxuta (<= 7.000 chars) para a LLM (enquanto não existe, a LLM usa o summary.md normalmente).`}
              </pre>
            )}
          </div>
        </div>
      )}

      {/* Full Episode Transcript Modal */}
      {transcriptModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="flex max-h-[85vh] w-full max-w-4xl flex-col rounded-2xl border border-slate-700 bg-[#121725] p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h3 className="font-bold text-slate-100">Transcrição Completa — {transcriptModal.title}</h3>
                <p className="text-xs text-slate-400">{transcriptModal.entries.length} registro(s) salvos em disco</p>
              </div>
              <button
                type="button"
                onClick={() => setTranscriptModal(null)}
                className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
              >
                Fechar
              </button>
            </div>
            <div className="flex-1 overflow-y-auto space-y-3 pr-1">
              {transcriptModal.entries.length === 0 && (
                <div className="rounded-xl border border-slate-800 bg-[#0b0f18] p-6 text-center text-xs text-slate-400">
                  Nenhuma mensagem registrada neste episódio ainda.
                </div>
              )}
              {transcriptModal.entries.map((entry) => {
                if (entry.role === 'system') {
                  return (
                    <div
                      key={entry.id}
                      className="rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-2 text-center text-xs text-slate-400"
                    >
                      {entry.content}
                    </div>
                  );
                }
                if (entry.role === 'player') {
                  return (
                    <div key={entry.id} className="flex justify-end">
                      <div className="max-w-2xl rounded-2xl rounded-br-sm border border-indigo-500/30 bg-indigo-600/20 px-4 py-3 text-sm text-slate-100 space-y-1">
                        <div className="text-[11px] font-semibold text-indigo-300">{snapshot.player.name}</div>
                        <p className="whitespace-pre-wrap leading-relaxed">{entry.content}</p>
                      </div>
                    </div>
                  );
                }
                if (entry.role === 'roll_request' || entry.role === 'roll_result') {
                  return (
                    <div
                      key={entry.id}
                      className={`mx-auto max-w-2xl rounded-xl border px-4 py-2 font-mono text-xs ${
                        entry.role === 'roll_result'
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                          : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                      }`}
                    >
                      {entry.content}
                    </div>
                  );
                }
                const cleaned = entry.content.replace(/\[\[(?:NPC:[a-zA-Z0-9_-]+|NARRATOR)\]\]\s*/gi, '');
                return (
                  <div
                    key={entry.id}
                    className="max-w-3xl rounded-2xl rounded-bl-sm border border-slate-800 bg-[#0d1220] px-5 py-3.5 text-sm text-slate-200 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="font-semibold uppercase tracking-wider text-violet-300">
                        {entry.speakerName || 'Narrator'}
                      </span>
                      {entry.inWorldClock && (
                        <span className="font-mono text-[10px] text-slate-400">{entry.inWorldClock}</span>
                      )}
                    </div>
                    <p className="whitespace-pre-wrap leading-relaxed">{cleaned}</p>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
