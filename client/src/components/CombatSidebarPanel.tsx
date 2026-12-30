import { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Crosshair,
  Flame,
  Heart,
  Pause,
  Plus,
  RotateCcw,
  Shield,
  Sparkles,
  Swords,
  Trash2,
} from 'lucide-react';
import {
  computeTrackerCapacity,
  formatDiceSpec,
  getLiteDnDEnemyStats,
  computeYzeCombatMaxHp,
  resolveThreatLevel,
  type BestiaryEntry,
  type CharacterFile,
  type CombatTargetTracker,
  type PlayerSheet,
  type SceneMode,
} from '@rps/shared';
import { api } from '../api';
import { remainingHp } from './LiteDnDCombat';

interface CombatSidebarPanelProps {
  campaignId: string;
  player: PlayerSheet;
  sceneMode: SceneMode;
  trackers: CombatTargetTracker[];
  playerCombatHp?: number;
  combatAdvantageDice?: number;
  characters: CharacterFile[];
  bestiary: BestiaryEntry[];
  selectedTargetId: string | null;
  onSelectTarget: (targetId: string | null) => void;
  open: boolean;
  onToggleOpen: () => void;
  disabled: boolean;
  onRefresh: () => Promise<void>;
  onError: (msg: string) => void;
}

export function CombatSidebarPanel({
  campaignId,
  player,
  sceneMode,
  trackers,
  playerCombatHp,
  combatAdvantageDice = 0,
  characters,
  bestiary,
  selectedTargetId,
  onSelectTarget,
  open,
  onToggleOpen,
  disabled,
  onRefresh,
  onError,
}: CombatSidebarPanelProps) {
  const [busy, setBusy] = useState(false);
  const [addFormOpen, setAddFormOpen] = useState(false);
  const [presetPick, setPresetPick] = useState('');
  const [customName, setCustomName] = useState('');
  const [customTier, setCustomTier] = useState(4);
  const [customCon, setCustomCon] = useState(4);

  const isYze = player.system === 'hero_world_yze';
  const hpSpec = isYze ? computeYzeCombatMaxHp(player) : null;
  const sheetHp = player.system === 'lite_dnd' ? player.hp : null;
  const maxHp = hpSpec?.maxHp ?? sheetHp?.max ?? 12;
  const currentHp = sheetHp
    ? Math.max(0, sheetHp.current)
    : playerCombatHp !== undefined ? Math.min(maxHp, Math.max(0, playerCombatHp)) : maxHp;
  const hpPct = Math.min(100, Math.round((currentHp / Math.max(1, maxHp)) * 100));
  const conAttr = isYze && hpSpec ? player.attributes[hpSpec.constitutionKey] : undefined;

  const aliveTrackers = trackers.filter((t) => t.status !== 'defeated' && t.status !== 'retreated');
  const engagedCount = aliveTrackers.filter((t) => t.engaged !== false).length;

  async function persistTrackers(next: CombatTargetTracker[]) {
    setBusy(true);
    try {
      await api.saveCombatTrackers(campaignId, next);
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Erro ao atualizar inimigos de combate');
    } finally {
      setBusy(false);
    }
  }

  async function persistCombatState(payload: { playerCombatHp?: number | null; combatAdvantageDice?: number | null }) {
    setBusy(true);
    try {
      await api.saveCombatState(campaignId, payload);
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Erro ao atualizar HP de combate');
    } finally {
      setBusy(false);
    }
  }

  function updateDelta(id: string, delta: number) {
    const next = trackers.map((t) => {
      if (t.id !== id) return t;
      const moved = Math.max(0, t.currentSuccesses + delta);
      const currentSuccesses = isYze ? moved : Math.min(t.requiredSuccesses, moved);
      const status: CombatTargetTracker['status'] =
        currentSuccesses >= t.requiredSuccesses
          ? 'defeated'
          : currentSuccesses >= Math.ceil(t.requiredSuccesses / 2)
            ? 'staggered'
            : 'active';
      return { ...t, currentSuccesses, status };
    });
    void persistTrackers(next);
  }

  function toggleEngaged(id: string) {
    const next = trackers.map((t) =>
      t.id === id ? { ...t, engaged: t.engaged === false ? true : false } : t
    );
    void persistTrackers(next);
  }

  function removeCondition(id: string, cond: string) {
    const next = trackers.map((t) =>
      t.id === id
        ? { ...t, conditions: (t.conditions ?? []).filter((c) => c !== cond) }
        : t
    );
    void persistTrackers(next);
  }

  function handleAddTarget() {
    let name = customName.trim();
    let threatLevel = customTier;
    let constitution: number | undefined = customCon;
    let characterId: string | undefined;

    if (presetPick.startsWith('npc:')) {
      const char = characters.find((c) => c.id === presetPick.slice(4));
      if (char) {
        characterId = char.id;
        name = name || char.name;
        threatLevel = resolveThreatLevel(char) ?? customTier;
        const conEntry = char.stats
          ? Object.entries(char.stats).find(([k]) => k.toLowerCase().includes('const') || k.toLowerCase().includes('vigor'))
          : undefined;
        constitution = conEntry ? conEntry[1] : threatLevel;
      }
    } else if (presetPick.startsWith('mook:')) {
      const mook = bestiary.find((b) => b.id === presetPick.slice(5));
      if (mook) {
        name = name || mook.name;
        threatLevel = resolveThreatLevel(mook) ?? customTier;
        constitution = mook.constitution ?? threatLevel;
      }
    }

    if (!name) return;
    const requiredSuccesses = computeTrackerCapacity(player.system, threatLevel, constitution);
    const newTarget: CombatTargetTracker = {
      id: `cmb_${Date.now().toString(36)}`,
      characterId,
      name,
      threatLevel,
      constitution,
      currentSuccesses: 0,
      requiredSuccesses,
      status: 'active',
      engaged: true,
      notes: '',
    };
    setCustomName('');
    setPresetPick('');
    setAddFormOpen(false);
    onSelectTarget(newTarget.id);
    void persistTrackers([...trackers, newTarget]);
  }

  const showBody = open || trackers.length > 0 || sceneMode !== 'normal';

  return (
    <div className="border-b border-rose-500/30 bg-[#120d17] shrink-0">
      {/* Compact Combat Header Bar */}
      <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 border-b border-slate-800/80">
        <button
          type="button"
          onClick={onToggleOpen}
          className="flex items-center gap-2 text-left min-w-0"
        >
          <Swords className={`h-4 w-4 shrink-0 ${aliveTrackers.length > 0 ? 'text-rose-400' : 'text-slate-400'}`} />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-bold tracking-wide text-rose-100 truncate">
                Combate & Alvos
              </span>
              {aliveTrackers.length > 0 && (
                <span className="rounded-full bg-rose-500/20 px-1.5 py-0.5 font-mono text-[10px] font-bold text-rose-300">
                  {aliveTrackers.length} ativo{aliveTrackers.length > 1 ? 's' : ''}
                </span>
              )}
            </div>
          </div>
          {showBody ? (
            <ChevronUp className="h-3.5 w-3.5 text-slate-400 shrink-0" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 text-slate-400 shrink-0" />
          )}
        </button>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={busy || disabled}
            onClick={() => {
              if (!open) onToggleOpen();
              setAddFormOpen((v) => !v);
            }}
            className="inline-flex items-center gap-1 rounded-md border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-[10px] font-semibold text-rose-200 hover:bg-rose-500/25 disabled:opacity-40"
          >
            <Plus className="h-3 w-3" />
            Alvo
          </button>
          {trackers.length > 0 && (
            <button
              type="button"
              disabled={busy || disabled}
              onClick={() => {
                onSelectTarget(null);
                void persistTrackers([]);
              }}
              className="rounded-md px-1.5 py-0.5 text-[10px] text-slate-400 hover:text-rose-300 disabled:opacity-40"
              title="Limpar todos os inimigos do placar"
            >
              Limpar
            </button>
          )}
        </div>
      </div>

      {showBody && (
        <div className="max-h-[38vh] overflow-y-auto px-3 py-2.5 space-y-2.5">
          {/* Protagonist Combat Vitality Bar */}
          {(hpSpec || sheetHp) && (
            <div className="rounded-lg border border-slate-800 bg-[#0b0f18] p-2 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <div
                  className="flex items-center gap-1.5 font-semibold text-slate-200"
                  title={!hpSpec ? 'PV da ficha do protagonista. Com 0 PV ele fica incapacitado.' : `Vida Total = 2×${hpSpec.constitutionKey} (${hpSpec.constitutionMax}) + ${hpSpec.secondAttrKey} (${hpSpec.secondAttrMax}) + 2×Vigor (${hpSpec.vigorSkill}) = ${maxHp} HP. Se zerar (0 HP), você morre ou fica incapacitado!`}
                >
                  <Heart className={`h-3.5 w-3.5 ${hpPct <= 25 ? 'text-rose-400' : hpPct <= 50 ? 'text-amber-400' : 'text-emerald-400'}`} />
                  <span>{hpSpec ? 'HP Combate' : 'PV'}</span>
                  <strong className="font-mono text-white">
                    {currentHp}/{maxHp}
                  </strong>
                </div>
                <div className="flex items-center gap-1 font-mono text-[10px]">
                  {conAttr && hpSpec && (
                    <span
                      className={`rounded px-1.5 py-0.5 font-bold ${
                        conAttr.current <= 1
                          ? 'bg-rose-500/25 text-rose-200'
                          : conAttr.current < conAttr.max
                            ? 'bg-amber-500/20 text-amber-200'
                            : 'bg-slate-800 text-slate-300'
                      }`}
                      title={`${hpSpec.constitutionKey} atual/máximo — se chegar a 0 você cai desacordado`}
                    >
                      CON {conAttr.current}/{conAttr.max}
                    </span>
                  )}
                  <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-rose-300">
                    {player.system === 'lite_dnd' ? `CA ${player.ac}` : `STR ${player.stress}`}
                  </span>
                </div>
              </div>

              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                <div
                  className={`h-full rounded-full transition-all ${
                    hpPct <= 25 ? 'bg-rose-500' : hpPct <= 50 ? 'bg-amber-400' : 'bg-emerald-400'
                  }`}
                  style={{ width: `${hpPct}%` }}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
                <span className="text-slate-400 font-mono">
                  {hpSpec && `2×${hpSpec.constitutionMax}+${hpSpec.secondAttrMax}+2×${hpSpec.vigorSkill}=${maxHp}`}
                  {engagedCount > 0 ? `${hpSpec ? ' · ' : ''}${engagedCount} contra-atacando` : ''}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={busy || disabled || currentHp <= 0}
                    onClick={() => void persistCombatState({ playerCombatHp: Math.max(0, currentHp - 1) })}
                    className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-slate-300 hover:bg-slate-700 disabled:opacity-35"
                  >
                    -1
                  </button>
                  <button
                    type="button"
                    disabled={busy || disabled || currentHp >= maxHp}
                    onClick={() => void persistCombatState({ playerCombatHp: Math.min(maxHp, currentHp + 1) })}
                    className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-emerald-300 hover:bg-slate-700 disabled:opacity-35"
                  >
                    +1
                  </button>
                  {currentHp < maxHp && (
                    <button
                      type="button"
                      disabled={busy || disabled}
                      onClick={() => void persistCombatState({ playerCombatHp: maxHp })}
                      className="inline-flex items-center gap-0.5 rounded bg-emerald-500/20 px-1.5 py-0.5 text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-35"
                      title="Restaurar HP de combate para o máximo"
                    >
                      <RotateCcw className="h-2.5 w-2.5" />
                      Full
                    </button>
                  )}
                </div>
              </div>

              {combatAdvantageDice > 0 && (
                <div className="flex items-center justify-between rounded border border-cyan-500/35 bg-cyan-500/10 px-2 py-1 text-[10px] text-cyan-200">
                  <span className="flex items-center gap-1 font-semibold">
                    <Sparkles className="h-3 w-3 text-cyan-300" />
                    Vantagem Tática: +{combatAdvantageDice}d6 próx. rolagem
                  </span>
                  <button
                    type="button"
                    disabled={busy || disabled}
                    onClick={() => void persistCombatState({ combatAdvantageDice: 0 })}
                    className="text-cyan-300/70 hover:text-cyan-100"
                    title="Limpar vantagem pendente"
                  >
                    limpar
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Quick Add Enemy Form */}
          {addFormOpen && (
            <div className="rounded-lg border border-rose-500/30 bg-[#0d111a] p-2 space-y-1.5 text-[11px]">
              <select
                value={presetPick}
                onChange={(e) => {
                  const val = e.target.value;
                  setPresetPick(val);
                  if (val.startsWith('npc:')) {
                    const char = characters.find((c) => c.id === val.slice(4));
                    if (char) {
                      const tl = resolveThreatLevel(char) ?? 3;
                      const con = char.stats
                        ? Object.entries(char.stats).find(([k]) => k.toLowerCase().includes('const') || k.toLowerCase().includes('vigor'))?.[1]
                        : undefined;
                      setCustomName(char.name);
                      setCustomTier(tl);
                      setCustomCon(con ?? tl);
                    }
                  } else if (val.startsWith('mook:')) {
                    const mook = bestiary.find((b) => b.id === val.slice(5));
                    if (mook) {
                      const tl = resolveThreatLevel(mook) ?? 2;
                      setCustomName(mook.name);
                      setCustomTier(tl);
                      setCustomCon(mook.constitution ?? tl);
                    }
                  }
                }}
                className="w-full rounded border border-slate-700 bg-[#090d16] px-2 py-1 text-[11px] text-slate-200"
              >
                <option value="">Escolher NPC / Bestiário...</option>
                {characters.map((c) => (
                  <option key={c.id} value={`npc:${c.id}`}>
                    NPC: {c.name} (T{resolveThreatLevel(c) ?? 2})
                  </option>
                ))}
                {bestiary.map((b) => (
                  <option key={b.id} value={`mook:${b.id}`}>
                    Bestiário: {b.name} (T{resolveThreatLevel(b) ?? 2})
                  </option>
                ))}
              </select>
              <input
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
                placeholder="Nome do inimigo (ex: Juggernaut)"
                className="w-full rounded border border-slate-700 bg-[#090d16] px-2 py-1 text-[11px] text-slate-100"
              />
              <div className="flex items-center justify-between gap-1.5">
                <div className="flex items-center gap-1.5">
                  <label className="flex items-center gap-1 text-[10px] text-slate-300">
                    Tier
                    <input
                      type="number"
                      min={1}
                      max={10}
                      value={customTier}
                      onChange={(e) => setCustomTier(Math.max(1, Math.min(10, Number(e.target.value) || 1)))}
                      className="w-10 rounded border border-slate-700 bg-[#090d16] px-1 py-0.5 text-center font-mono text-rose-300"
                    />
                  </label>
                  {isYze && <label className="flex items-center gap-1 text-[10px] text-slate-300">
                    CON
                    <input
                      type="number"
                      min={1}
                      max={10}
                      value={customCon}
                      onChange={(e) => setCustomCon(Math.max(1, Math.min(10, Number(e.target.value) || 1)))}
                      className="w-10 rounded border border-slate-700 bg-[#090d16] px-1 py-0.5 text-center font-mono text-amber-300"
                    />
                  </label>}
                  <span className="font-mono text-[10px] text-slate-400">
                    {isYze
                      ? `= ${computeTrackerCapacity(player.system, customTier, customCon)} suc.`
                      : `CA ${getLiteDnDEnemyStats(customTier).ac} · ${getLiteDnDEnemyStats(customTier).hp} PV`}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={busy || !customName.trim()}
                  onClick={handleAddTarget}
                  className="rounded bg-rose-600 px-2.5 py-1 text-[10px] font-semibold text-white hover:bg-rose-500 disabled:opacity-40"
                >
                  Adicionar
                </button>
              </div>
            </div>
          )}

          {/* Enemy Target Cards — Click to highlight active target! */}
          {trackers.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-800 px-3 py-2 text-center text-[11px] text-slate-500">
              Nenhum inimigo no placar. Clique em <strong className="text-slate-300">+ Alvo</strong> para cadastrar.
            </div>
          ) : (
            <div className="space-y-1.5">
              {aliveTrackers.length > 0 && (
                <p className="text-[10px] text-slate-400 px-0.5">
                  Clique em um inimigo para destacá-lo como <strong className="text-rose-200">Alvo Ativo</strong> no Dice Roller:
                </p>
              )}
              {trackers.map((t) => {
                const pct = Math.min(100, Math.round((t.currentSuccesses / Math.max(1, t.requiredSuccesses)) * 100));
                const defeated = t.status === 'defeated' || t.currentSuccesses >= t.requiredSuccesses;
                const staggered = !defeated && (t.status === 'staggered' || pct >= 50);
                const isSelected = selectedTargetId === t.id && !defeated;
                const isEngaged = t.engaged !== false;
                const enemyStats = getLiteDnDEnemyStats(t.threatLevel);
                const counterLabel = isYze
                  ? `${t.threatLevel + 2}d6`
                  : `+${enemyStats.attackBonus} · ${formatDiceSpec(enemyStats.damage)}`;

                return (
                  <div
                    key={t.id}
                    onClick={() => {
                      if (!defeated) {
                        onSelectTarget(t.id);
                      }
                    }}
                    className={`rounded-lg border p-2 space-y-1.5 text-xs transition ${
                      defeated
                        ? 'border-emerald-500/35 bg-emerald-500/8 opacity-75'
                        : isSelected
                          ? 'cursor-pointer border-rose-400 bg-rose-500/15 ring-2 ring-rose-500/35 shadow-md shadow-rose-950/30'
                          : staggered
                            ? 'cursor-pointer border-amber-500/40 bg-amber-500/10 hover:border-rose-400/60'
                            : 'cursor-pointer border-slate-800 bg-[#0b0f18] hover:border-rose-400/60'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-1.5">
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1">
                          {isSelected && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-rose-500 px-1.5 py-0.5 text-[9px] font-black uppercase text-white">
                              <Crosshair className="h-2.5 w-2.5" />
                              Alvo
                            </span>
                          )}
                          <span className="font-bold text-slate-100 truncate">{t.name}</span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1 text-[10px]">
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-rose-300">
                            T{t.threatLevel}
                            {isYze ? (t.constitution ? ` · CON ${t.constitution}` : '') : ` · CA ${enemyStats.ac}`}
                          </span>
                          <span
                            className={`rounded px-1.5 py-0.5 font-bold uppercase text-[9px] ${
                              defeated
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : staggered
                                  ? 'bg-amber-500/20 text-amber-200'
                                  : 'bg-rose-500/20 text-rose-200'
                            }`}
                          >
                            {defeated ? 'Derrotado' : staggered ? 'Abalado' : 'De pé'}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                        {!defeated && (
                          <button
                            type="button"
                            disabled={busy || disabled}
                            onClick={() => toggleEngaged(t.id)}
                            title={
                              isEngaged
                                ? `Contra-ataque LIGADO: rola ${counterLabel} ao confirmar sua ação. Clique para pausar.`
                                : `Contra-ataque PAUSADO neste turno. Clique para reativar (${counterLabel}).`
                            }
                            className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-semibold transition ${
                              isEngaged
                                ? 'border-orange-500/50 bg-orange-500/15 text-orange-200 hover:bg-orange-500/25'
                                : 'border-slate-700 bg-slate-800/80 text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            {isEngaged ? (
                              <>
                                <Flame className="h-2.5 w-2.5 text-orange-400" />
                                {counterLabel}
                              </>
                            ) : (
                              <>
                                <Pause className="h-2.5 w-2.5" />
                                Pausa
                              </>
                            )}
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy || disabled}
                          onClick={() => {
                            if (selectedTargetId === t.id) onSelectTarget(null);
                            void persistTrackers(trackers.filter((x) => x.id !== t.id));
                          }}
                          className="p-0.5 text-slate-500 hover:text-rose-300"
                          title="Remover inimigo"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Stunt Tactical Conditions */}
                    {t.conditions && t.conditions.length > 0 && (
                      <div className="flex flex-wrap gap-1" onClick={(e) => e.stopPropagation()}>
                        {t.conditions.map((cond) => (
                          <span
                            key={cond}
                            className="inline-flex items-center gap-1 rounded bg-violet-500/20 border border-violet-500/35 px-1.5 py-0.5 text-[9px] font-semibold text-violet-200"
                          >
                            <Shield className="h-2.5 w-2.5" />
                            {cond}
                            <button
                              type="button"
                              onClick={() => removeCondition(t.id, cond)}
                              className="text-violet-300/70 hover:text-white"
                              title="Remover condição"
                            >
                              ×
                            </button>
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Success Bar + Quick Adjust */}
                    <div className="space-y-1">
                      <div className="flex items-center justify-between font-mono text-[10px]">
                        <span className="text-slate-300">
                          {isYze ? 'Sucessos' : 'PV'}:{' '}
                          <strong className={defeated ? 'text-emerald-300' : 'text-amber-300'}>
                            {isYze ? t.currentSuccesses : remainingHp(t)}/{t.requiredSuccesses}
                          </strong>
                        </span>
                        <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            disabled={busy || disabled || t.currentSuccesses <= 0}
                            onClick={() => updateDelta(t.id, -1)}
                            className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300 hover:bg-slate-700 disabled:opacity-35"
                          >
                            {isYze ? '-1' : '+1'}
                          </button>
                          <button
                            type="button"
                            disabled={busy || disabled}
                            onClick={() => updateDelta(t.id, 1)}
                            className="rounded bg-rose-600/80 px-1.5 py-0.5 font-semibold text-white hover:bg-rose-500 disabled:opacity-40"
                          >
                            {isYze ? '+1' : '-1'}
                          </button>
                          <button
                            type="button"
                            disabled={busy || disabled}
                            onClick={() => updateDelta(t.id, isYze ? 2 : 5)}
                            className="rounded bg-rose-600/80 px-1.5 py-0.5 font-semibold text-white hover:bg-rose-500 disabled:opacity-40"
                          >
                            {isYze ? '+2' : '-5'}
                          </button>
                        </div>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                        <div
                          className={`h-full rounded-full transition-all ${
                            defeated ? 'bg-emerald-400' : staggered ? 'bg-amber-400' : 'bg-rose-500'
                          }`}
                          style={{ width: `${isYze ? pct : 100 - pct}%` }}
                        />
                      </div>
                    </div>

                    {/* Compact Tactical Note */}
                    <input
                      defaultValue={t.notes}
                      onClick={(e) => e.stopPropagation()}
                      onBlur={(e) => {
                        const nextNote = e.target.value.trim();
                        if (nextNote !== t.notes) {
                          void persistTrackers(
                            trackers.map((x) => (x.id === t.id ? { ...x, notes: nextNote } : x))
                          );
                        }
                      }}
                      placeholder="Nota tática..."
                      className="w-full rounded border border-slate-800/90 bg-[#121726] px-2 py-0.5 text-[10px] text-slate-300 placeholder-slate-500"
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
