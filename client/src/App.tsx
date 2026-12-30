import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Database,
  FolderPlus,
  HardDrive,
  Layers,
  Shield,
  Sliders,
  Sparkles,
  Swords,
  Trash2,
  Wand2,
} from 'lucide-react';
import type { AppSettings, CampaignMeta, RuleSystemDefinition } from '@rps/shared';
import { api, type CampaignSnapshot } from './api';
const PlayView = lazy(() => import('./components/PlayView').then(m => ({ default: m.PlayView })));
const SeasonsView = lazy(() => import('./components/SeasonsView').then(m => ({ default: m.SeasonsView })));
const WorldVaultView = lazy(() => import('./components/WorldVaultView').then(m => ({ default: m.WorldVaultView })));
const SettingsView = lazy(() => import('./components/SettingsView').then(m => ({ default: m.SettingsView })));
const CampaignCreatorView = lazy(() => import('./components/CampaignCreatorView').then(m => ({ default: m.CampaignCreatorView })));
const RuleSystemsView = lazy(() => import('./components/RuleSystemsView').then(m => ({ default: m.RuleSystemsView })));

type MainTab = 'play' | 'seasons' | 'vault' | 'creator' | 'systems' | 'settings';

export function App() {
  const [campaigns, setCampaigns] = useState<CampaignMeta[]>([]);
  const [systems, setSystems] = useState<RuleSystemDefinition[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<CampaignSnapshot | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [activeTab, setActiveTab] = useState<MainTab>('play');
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('rps_sidebar_collapsed') === '1';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    try {
      window.localStorage.setItem('rps_sidebar_collapsed', sidebarCollapsed ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  }, [sidebarCollapsed]);

  const loadGlobals = useCallback(async () => {
    const [list, cfg, sysList] = await Promise.all([
      api.listCampaigns(),
      api.getSettings(),
      api.listRuleSystems(),
    ]);
    setCampaigns(list);
    setSettings(cfg);
    setSystems(sysList);
    return list;
  }, []);

  const loadSnapshot = useCallback(async (id: string) => {
    const snap = await api.getCampaign(id);
    setSnapshot(snap);
    return snap;
  }, []);

  useEffect(() => {
    loadGlobals().then((list) => {
      if (list.length > 0 && !selectedId) {
        setSelectedId(list[0].id);
      }
    });
  }, [loadGlobals, selectedId]);

  useEffect(() => {
    if (!selectedId) {
      setSnapshot(null);
      return;
    }
    loadSnapshot(selectedId).catch(() => setSnapshot(null));
  }, [selectedId, loadSnapshot]);

  async function handleDeleteCampaign(id: string) {
    if (!window.confirm('Remover esta campanha e todos os seus arquivos em disco?')) return;
    await api.deleteCampaign(id);
    const list = await loadGlobals();
    setSelectedId(list[0]?.id ?? null);
  }

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#0a0c12] text-slate-100">
      {/* Left Navigation Sidebar (Collapsible) */}
      <aside
        className={`flex shrink-0 flex-col border-r border-slate-800/80 bg-[#0d1018] transition-all duration-200 ${
          sidebarCollapsed ? 'w-14' : 'w-64'
        }`}
      >
        {/* Brand + Collapse Toggle */}
        {sidebarCollapsed ? (
          <div className="flex flex-col items-center gap-2 border-b border-slate-800/80 py-3 px-2">
            <button
              type="button"
              onClick={() => setSidebarCollapsed(false)}
              title="Abrir menu lateral"
              className="group flex flex-col items-center gap-1 rounded-xl p-1 transition hover:bg-slate-800/70"
            >
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 shadow-lg shadow-indigo-950/60 group-hover:from-indigo-400 group-hover:to-violet-500">
                <Sparkles className="h-5 w-5 text-white" />
              </div>
              <span className="flex h-5 w-7 items-center justify-center rounded-md border border-slate-700/80 bg-slate-900 text-slate-300 group-hover:border-indigo-400/60 group-hover:text-white">
                <ChevronRight className="h-3.5 w-3.5" />
              </span>
            </button>
          </div>
        ) : (
          <div className="border-b border-slate-800/80 p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 shadow-lg shadow-indigo-950/60">
                  <Sparkles className="h-5 w-5 text-white" />
                </div>
                <div className="min-w-0">
                  <div className="truncate text-sm font-bold tracking-tight text-white">RolePlayingSystem</div>
                  <div className="flex items-center gap-1 text-[10px] text-emerald-400">
                    <HardDrive className="h-2.5 w-2.5 shrink-0" /> Memória em Disco · 4 IAs
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSidebarCollapsed(true)}
                title="Esconder menu lateral"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-800 bg-slate-900/80 text-slate-400 transition hover:border-indigo-500/50 hover:bg-slate-800 hover:text-white"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {/* Campaigns List (expanded only) */}
        {!sidebarCollapsed && (
          <div className="border-b border-slate-800/80 p-3 space-y-2">
            <div className="flex items-center justify-between px-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Campanhas
              </span>
              <button
                type="button"
                onClick={() => setActiveTab('creator')}
                className="flex items-center gap-1 rounded-md bg-indigo-600/20 px-2 py-0.5 text-[11px] font-semibold text-indigo-300 hover:bg-indigo-600/30"
              >
                <FolderPlus className="h-3 w-3" /> Criar
              </button>
            </div>

            <div className="max-h-40 space-y-1 overflow-y-auto">
              {campaigns.length === 0 && (
                <div className="rounded-lg border border-dashed border-slate-800 p-3 text-center text-xs text-slate-500">
                  Nenhuma campanha ainda
                </div>
              )}
              {campaigns.map((c) => {
                const active = c.id === selectedId;
                return (
                  <div
                    key={c.id}
                    onClick={() => {
                      setSelectedId(c.id);
                      if (activeTab === 'creator') setActiveTab('play');
                    }}
                    className={`group flex cursor-pointer items-center justify-between rounded-xl px-3 py-2 text-xs transition ${
                      active
                        ? 'bg-indigo-600/20 text-white border border-indigo-500/40'
                        : 'text-slate-300 hover:bg-slate-800/60 border border-transparent'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="truncate font-semibold">{c.name}</div>
                      <div className="flex items-center gap-1 text-[10px] text-slate-400">
                        {c.system === 'hero_world_yze' ? (
                          <>
                            <Shield className="h-2.5 w-2.5 text-cyan-400" /> {c.universe || 'YZE'}
                          </>
                        ) : (
                          <>
                            <Swords className="h-2.5 w-2.5 text-amber-400" /> {c.universe || 'LiteDnD'}
                          </>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDeleteCampaign(c.id);
                      }}
                      className="opacity-0 group-hover:opacity-100 text-slate-500 hover:text-rose-400 p-1"
                      title="Excluir campanha"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Navigation Links */}
        <nav className={`flex-1 overflow-y-auto ${sidebarCollapsed ? 'p-2 space-y-1.5 flex flex-col items-center' : 'p-3 space-y-1'}`}>
          {(
            [
              { id: 'play', label: 'Mesa de Jogo', sub: 'Narrator + Dice Roller', icon: BookOpen },
              { id: 'seasons', label: 'Seasons & Arcos', sub: 'GMD + Plot Seeds', icon: Layers },
              { id: 'vault', label: 'Cofre do Mundo', sub: 'Ficha, Elenco, Lore, Keeper', icon: Database },
              { id: 'creator', label: 'Campaign Creator', sub: 'Mundo, Links, Elenco, Seasons', icon: Wand2 },
              { id: 'systems', label: 'Sistemas de Regras', sub: 'Clonar / Estender / Trocar', icon: Sliders },
              { id: 'settings', label: '4 Agentes (IA)', sub: 'AGY / Codex / Claude / Local / API', icon: Cpu },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                title={sidebarCollapsed ? `${item.label} — ${item.sub}` : undefined}
                onClick={() => setActiveTab(item.id)}
                className={
                  sidebarCollapsed
                    ? `flex h-9 w-9 items-center justify-center rounded-xl transition ${
                        active
                          ? 'bg-indigo-600 text-white shadow-md shadow-indigo-950/50'
                          : 'text-slate-400 hover:bg-slate-800/70 hover:text-slate-100'
                      }`
                    : `flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition ${
                        active
                          ? 'bg-indigo-600 text-white shadow-md shadow-indigo-950/50'
                          : 'text-slate-300 hover:bg-slate-800/70'
                      }`
                }
              >
                <Icon className="h-4 w-4 shrink-0" />
                {!sidebarCollapsed && (
                  <div>
                    <div className="text-xs font-semibold">{item.label}</div>
                    <div className={`text-[10px] ${active ? 'text-indigo-200' : 'text-slate-500'}`}>
                      {item.sub}
                    </div>
                  </div>
                )}
              </button>
            );
          })}
        </nav>

        {/* Active Models Footer Summary (expanded only) */}
        {!sidebarCollapsed && settings && (
          <div className="border-t border-slate-800/80 p-3 text-[10px] text-slate-400 space-y-1">
            <div className="font-semibold uppercase tracking-wider text-slate-500">Agentes Ativos</div>
            <div className="grid grid-cols-2 gap-1 font-mono">
              <span className="truncate">GMD: {settings.agents.gmd.provider}</span>
              <span className="truncate">SCM: {settings.agents.scm.provider}</span>
              <span className="truncate">KPR: {settings.agents.keeper.provider}</span>
              <span className="truncate">NAR: {settings.agents.narrator.provider}</span>
            </div>
          </div>
        )}
      </aside>

      {/* Main Content Area */}
      <main className="flex-1 min-w-0 overflow-hidden">
        <Suspense fallback={<div className="p-6 text-slate-300">Carregando…</div>}>
        {activeTab === 'settings' && settings ? (
          <SettingsView settings={settings} onSaved={setSettings} />
        ) : activeTab === 'systems' ? (
          <RuleSystemsView
            systems={systems}
            activeCampaign={snapshot}
            onReloadSystems={async () => {
              await loadGlobals();
            }}
            onCampaignUpdated={async () => {
              if (selectedId) await loadSnapshot(selectedId);
            }}
          />
        ) : activeTab === 'creator' && systems.length > 0 ? (
          <CampaignCreatorView
            systems={systems}
            onOpenSystemsStudio={() => setActiveTab('systems')}
            onCreated={async (createdSnap) => {
              await loadGlobals();
              setSelectedId(createdSnap.meta.id);
              setSnapshot(createdSnap);
              setActiveTab('play');
            }}
          />
        ) : !snapshot ? (
          <div className="flex h-full flex-col items-center justify-center p-8 text-center">
            <div className="max-w-lg space-y-5 rounded-3xl border border-slate-800 bg-[#111522] p-10 shadow-2xl">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-500/20 text-indigo-400">
                <Wand2 className="h-7 w-7" />
              </div>
              <h1 className="text-2xl font-bold text-white">Bem-vindo ao RolePlayingSystem</h1>
              <p className="text-sm leading-relaxed text-slate-400">
                Abra o <strong>Campaign Creator Studio</strong> para montar seu universo (Marvel, DC, Star Wars, Senhor dos Anéis ou Original), subir links/arquivos, criar vilões e aliados, customizar sistemas de regras e planejar múltiplas Seasons.
              </p>
              <button
                type="button"
                onClick={() => setActiveTab('creator')}
                className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-6 py-3 text-sm font-bold text-white shadow-lg hover:from-indigo-500 hover:to-violet-500"
              >
                <Wand2 className="h-4 w-4" /> Abrir Campaign Creator Studio
              </button>
            </div>
          </div>
        ) : activeTab === 'play' ? (
          <PlayView
            key={snapshot.meta.id}
            snapshot={snapshot}
            onTurn={update => setSnapshot(previous => {
              const ep = update.episode;
              if (!previous || previous.meta.id !== snapshot.meta.id ||
                  previous.meta.activeSeasonId !== ep.seasonId || previous.meta.activeArcId !== ep.arcId ||
                  previous.meta.activeEpisodeId !== ep.id) return previous;
              return {
                ...previous,
                timeline: { ...previous.timeline, ...update.timeline },
                seasons: previous.seasons.map(s => s.season.id !== ep.seasonId ? s : {
                  ...s, arcs: s.arcs.map(a => a.arc.id !== ep.arcId ? a : {
                    ...a, episodes: a.episodes.map(e => e.id === ep.id ? ep : e),
                  }),
                }),
              };
            })}
            onRefresh={() => loadSnapshot(snapshot.meta.id).then(() => undefined)}
            onGoToSeasons={() => setActiveTab('seasons')}
          />
        ) : activeTab === 'seasons' ? (
          <SeasonsView
            snapshot={snapshot}
            onRefresh={() => loadSnapshot(snapshot.meta.id).then(() => undefined)}
            onJumpToPlay={() => setActiveTab('play')}
          />
        ) : (
          <WorldVaultView
            snapshot={snapshot}
            onRefresh={() => loadSnapshot(snapshot.meta.id).then(() => undefined)}
          />
        )}
        </Suspense>
      </main>
    </div>
  );
}
