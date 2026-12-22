import { useEffect, useMemo, useState } from 'react';
import {
  Dices,
  Flame,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Star,
  Users,
  X,
  Zap,
} from 'lucide-react';
import {
  liteDnDModifier,
  YZE_STUNT_OPTIONS,
  type LiteDnDRollResult,
  type PlayerSheet,
  type RollRequest,
  type RollResult,
  type RuleSystemDefinition,
  type YzeRollResult,
} from '@rps/shared';
import { api } from '../api';

interface DiceRollerPanelProps {
  campaignId: string;
  player: PlayerSheet;
  ruleSystem?: RuleSystemDefinition;
  pendingRequest: RollRequest | null;
  savedRoll?: RollResult;
  disabled: boolean;
  onCommitRoll: (result: RollResult, resolveWithNarrator: boolean) => Promise<void>;
  onPlayerUpdated: () => Promise<void>;
}

export function DiceRollerPanel({
  campaignId,
  player,
  ruleSystem,
  pendingRequest,
  savedRoll,
  disabled,
  onCommitRoll,
  onPlayerUpdated,
}: DiceRollerPanelProps) {
  const attrKeys = useMemo(() => Object.keys(player.attributes), [player.attributes]);
  const [reason, setReason] = useState('Teste de Ação');
  const [rolling, setRolling] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stagedRoll, setStagedRoll] = useState<RollResult | null>(savedRoll ?? null);
  useEffect(() => { setStagedRoll(savedRoll ?? null); }, [savedRoll?.id, savedRoll?.timestamp, pendingRequest?.id]);

  // LiteDnD state
  const [dndAttr, setDndAttr] = useState<string>(attrKeys[0] ?? 'DES');
  const [dndSkill, setDndSkill] = useState<string>('');
  const [dndAdvantage, setDndAdvantage] = useState<'normal' | 'advantage' | 'disadvantage'>('normal');
  const [dndDc, setDndDc] = useState<string>('');
  const [dndBonus, setDndBonus] = useState<number>(0);
  const [dndFormula, setDndFormula] = useState<string>('');

  // YZE state
  const [yzeAttr, setYzeAttr] = useState<string>(attrKeys[0] ?? 'Agilidade');
  const [yzeSkill, setYzeSkill] = useState<string>('');
  const [yzePowerId, setYzePowerId] = useState<string>('');
  const [yzeExtraPowerDice, setYzeExtraPowerDice] = useState<number>(0);
  const [yzeMod, setYzeMod] = useState<number>(0);
  const [yzeHelpDice, setYzeHelpDice] = useState<number>(0);
  const [yzeIncludeStress, setYzeIncludeStress] = useState<boolean>(false);
  const [yzeHeroSpend, setYzeHeroSpend] = useState<number>(0);
  const [selectedStunts, setSelectedStunts] = useState<string[]>([]);
  const [applyTrauma, setApplyTrauma] = useState<boolean>(true);

  useEffect(() => {
    if (attrKeys.length > 0) {
      if (!attrKeys.includes(dndAttr)) setDndAttr(attrKeys[0]);
      if (!attrKeys.includes(yzeAttr)) setYzeAttr(attrKeys[0]);
    }
  }, [attrKeys, dndAttr, yzeAttr]);

  // Sync form automatically when Narrator emits a pending roll request (never auto-rolls!)
  useEffect(() => {
    if (!pendingRequest) {
      setReason('Teste de Ação');
      return;
    }
    setReason(pendingRequest.reason);
    setError(null);

    if (pendingRequest.system === 'lite_dnd' && player.system === 'lite_dnd') {
      if (pendingRequest.attribute && pendingRequest.attribute in player.attributes) {
        setDndAttr(pendingRequest.attribute);
      }
      if (pendingRequest.skill && pendingRequest.skill in player.skills) {
        setDndSkill(pendingRequest.skill);
      } else {
        setDndSkill('');
      }
      setDndAdvantage(pendingRequest.advantage ?? 'normal');
      setDndDc(pendingRequest.dc ? String(pendingRequest.dc) : '');
      setDndFormula('');
    } else if (pendingRequest.system === 'hero_world_yze' && player.system === 'hero_world_yze') {
      if (pendingRequest.attribute && pendingRequest.attribute in player.attributes) {
        setYzeAttr(pendingRequest.attribute);
      }
      if (pendingRequest.skill && pendingRequest.skill in player.skills) {
        setYzeSkill(pendingRequest.skill);
      } else {
        setYzeSkill('');
      }
      if (pendingRequest.suggestedPowerName) {
        const match = player.powers.find((p) =>
          p.name.toLowerCase().includes(pendingRequest.suggestedPowerName!.toLowerCase())
        );
        setYzePowerId(match?.id ?? '');
      } else {
        setYzePowerId('');
      }
      setYzeMod(pendingRequest.modifier ?? 0);
      setYzeExtraPowerDice(0);
      setYzeHelpDice(0);
      setYzeHeroSpend(0);
      setSelectedStunts([]);
    }
  }, [pendingRequest, player]);

  useEffect(() => {
    if (!stagedRoll) {
      setSelectedStunts([]);
    } else if (stagedRoll.system === 'hero_world_yze') {
      const maxStunts = Math.max(0, stagedRoll.successes - 1);
      setSelectedStunts((prev) => prev.slice(0, maxStunts));
    }
  }, [stagedRoll]);

  useEffect(() => {
    if (player.system === 'hero_world_yze' && yzeHeroSpend > player.heroPoints) {
      setYzeHeroSpend(player.heroPoints);
    }
  }, [player, yzeHeroSpend]);

  const dndTotalMod = useMemo(() => {
    if (player.system !== 'lite_dnd') return 0;
    const attrMod = liteDnDModifier(player.attributes[dndAttr] ?? 10);
    const skillMod = dndSkill ? player.skills[dndSkill] ?? 0 : 0;
    return attrMod + skillMod + dndBonus;
  }, [player, dndAttr, dndSkill, dndBonus]);

  const yzePool = useMemo(() => {
    if (player.system !== 'hero_world_yze') {
      return { base: 0, skill: 0, power: 0, powerName: undefined as string | undefined };
    }
    const base = player.attributes[yzeAttr]?.current ?? 0;
    const skill = yzeSkill ? player.skills[yzeSkill] ?? 0 : 0;
    const selectedPower = player.powers.find((p) => p.id === yzePowerId);
    const power = (selectedPower?.dice ?? 0) + yzeExtraPowerDice;
    return { base, skill, power, powerName: selectedPower?.name };
  }, [player, yzeAttr, yzeSkill, yzePowerId, yzeExtraPowerDice]);

  async function handleRoll() {
    setError(null);
    setRolling(true);
    try {
      if (player.system === 'lite_dnd') {
        const res = await api.rollDice(campaignId, {
          system: 'lite_dnd',
          reason: reason.trim() || 'Teste LiteDnD',
          attribute: dndAttr,
          skill: dndSkill || undefined,
          modifier: dndTotalMod,
          advantage: dndAdvantage,
          dc: dndDc ? Number(dndDc) : undefined,
          formula: dndFormula.trim() || undefined,
          requestId: pendingRequest?.id,
        });
        setStagedRoll(res);
      } else {
        const spend = Math.min(yzeHeroSpend, player.heroPoints);
        const stressDice = yzeIncludeStress ? Math.min(10, Math.max(0, player.stress)) : 0;
        const res = await api.rollDice(campaignId, {
          system: 'hero_world_yze',
          reason: reason.trim() || 'Teste Hero World',
          attribute: yzeAttr,
          skill: yzeSkill || undefined,
          powerName: yzePool.powerName,
          baseDice: yzePool.base,
          skillDice: yzePool.skill,
          powerDice: yzePool.power,
          stressDice,
          helpDice: yzeHelpDice,
          modifier: yzeMod,
          heroPointsSpent: spend,
          requestId: pendingRequest?.id,
        });
        setStagedRoll(res);
        setYzeHeroSpend(0);
        setSelectedStunts([]);
        if (spend > 0) {
          await onPlayerUpdated();
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao rolar dados');
    } finally {
      setRolling(false);
    }
  }

  async function handlePushYze() {
    if (!stagedRoll || stagedRoll.system !== 'hero_world_yze') return;
    setError(null);
    setRolling(true);
    try {
      const pushed = await api.pushYzeRoll(campaignId, stagedRoll, applyTrauma);
      setStagedRoll(pushed);
      if (applyTrauma && (pushed.baseBanes > 0 || pushed.powerBanes > 0)) {
        await onPlayerUpdated();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao forçar rolagem');
    } finally {
      setRolling(false);
    }
  }

  async function handleSpendHeroPoint() {
    if (!stagedRoll || stagedRoll.system !== 'hero_world_yze') return;
    setError(null);
    setRolling(true);
    try {
      const updated = await api.spendHeroPoint(campaignId, stagedRoll.id, 1);
      setStagedRoll(updated);
      await onPlayerUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao gastar Ponto Heroico');
    } finally {
      setRolling(false);
    }
  }

  async function handleNegateBanes() {
    if (!stagedRoll || stagedRoll.system !== 'hero_world_yze') return;
    setError(null);
    setRolling(true);
    try {
      const updated = await api.negatePushBanes(campaignId, stagedRoll.id);
      setStagedRoll(updated);
      await onPlayerUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao absorver complicações do Push');
    } finally {
      setRolling(false);
    }
  }

  function toggleStunt(stunt: string, maxStunts: number) {
    setSelectedStunts((prev) => {
      if (prev.includes(stunt)) return prev.filter((s) => s !== stunt);
      if (prev.length >= maxStunts) return prev;
      return [...prev, stunt];
    });
  }

  async function discardRoll() {
    if (!stagedRoll) return;
    setCommitting(true);
    try {
      await api.discardRoll(campaignId, stagedRoll.id);
      setStagedRoll(null);
      await onPlayerUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao descartar.');
    } finally {
      setCommitting(false);
    }
  }

  async function handleCommit(resolveWithNarrator: boolean) {
    if (!stagedRoll) return;
    setCommitting(true);
    setError(null);
    try {
      const toCommit: RollResult =
        stagedRoll.system === 'hero_world_yze' && selectedStunts.length > 0
          ? { ...stagedRoll, selectedStunts }
          : stagedRoll;
      const choseStressRelief = selectedStunts.some((s) => s.includes('-1 Stress'));
      await onCommitRoll(toCommit, resolveWithNarrator);
      setStagedRoll(null);
      setSelectedStunts([]);
      if (choseStressRelief) {
        await onPlayerUpdated();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao registrar rolagem');
    } finally {
      setCommitting(false);
    }
  }

  return (
    <aside className="flex h-full flex-col border-l border-slate-800/80 bg-[#0f131d] w-full lg:w-[360px] shrink-0">
      <div className="flex items-center justify-between border-b border-slate-800/80 px-4 py-3">
        <div className="flex items-center gap-2">
          <Dices className="h-4 w-4 text-amber-400" />
          <h2 className="text-sm font-semibold tracking-wide text-slate-100 truncate">
            Dice Roller — {ruleSystem?.name ?? (player.system === 'hero_world_yze' ? 'Year Zero' : 'LiteDnD')}
          </h2>
        </div>
        <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[11px] font-medium text-slate-300">
          Iniciativa do Player
        </span>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* Pending Narrator Roll Request Banner */}
        {pendingRequest && (
          <div className="rounded-xl border border-amber-500/50 bg-amber-500/10 p-3 space-y-1.5 shadow-lg shadow-amber-950/20">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-amber-300">
              <Sparkles className="h-3.5 w-3.5" />
              Teste Sugerido pelo Narrator
            </div>
            <p className="text-sm font-medium text-slate-100">{pendingRequest.reason}</p>
            {pendingRequest.stakes && (
              <p className="text-xs text-amber-200/80">
                <span className="font-semibold">Em jogo:</span> {pendingRequest.stakes}
              </p>
            )}
            <p className="text-[11px] text-slate-400 pt-1">
              A decisão é sua: role abaixo, ajuste seus dados ou escreva outra abordagem no chat.
            </p>
          </div>
        )}

        {/* Reason */}
        <div className="space-y-1">
          <label className="text-xs font-medium text-slate-400">Motivo / Ação</label>
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="w-full rounded-lg border border-slate-700/80 bg-[#151a27] px-3 py-1.5 text-sm text-slate-100 focus:border-indigo-500 focus:outline-none"
            placeholder="Descreva o teste..."
          />
        </div>

        {/* LiteDnD Controls */}
        {player.system === 'lite_dnd' && (
          <div className="space-y-3 rounded-xl border border-slate-800 bg-[#131826] p-3">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[11px] text-slate-400">Atributo</label>
                <select
                  value={dndAttr}
                  onChange={(e) => setDndAttr(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0d111a] px-2 py-1.5 text-xs text-slate-100"
                >
                  {Object.entries(player.attributes).map(([attr, score]) => {
                    const mod = liteDnDModifier(score);
                    return (
                      <option key={attr} value={attr}>
                        {attr} ({score} / {mod >= 0 ? `+${mod}` : mod})
                      </option>
                    );
                  })}
                </select>
              </div>
              <div>
                <label className="text-[11px] text-slate-400">Perícia</label>
                <select
                  value={dndSkill}
                  onChange={(e) => setDndSkill(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0d111a] px-2 py-1.5 text-xs text-slate-100"
                >
                  <option value="">Nenhuma (+0)</option>
                  {Object.entries(player.skills).map(([k, v]) => (
                    <option key={k} value={k}>
                      {k} ({v >= 0 ? `+${v}` : v})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              {(['normal', 'advantage', 'disadvantage'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setDndAdvantage(mode)}
                  className={`rounded-lg px-2 py-1.5 text-xs font-medium transition ${
                    dndAdvantage === mode
                      ? 'bg-amber-500 text-slate-950'
                      : 'bg-slate-800/80 text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  {mode === 'normal' ? 'Normal' : mode === 'advantage' ? 'Vantagem' : 'Desvant.'}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="text-[11px] text-slate-400">Bônus Extra</label>
                <input
                  type="number"
                  value={dndBonus}
                  onChange={(e) => setDndBonus(Number(e.target.value) || 0)}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0d111a] px-2 py-1 text-xs text-slate-100"
                />
              </div>
              <div>
                <label className="text-[11px] text-slate-400">CD (Opcional)</label>
                <input
                  type="number"
                  value={dndDc}
                  onChange={(e) => setDndDc(e.target.value)}
                  placeholder="ex: 12"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0d111a] px-2 py-1 text-xs text-slate-100"
                />
              </div>
              <div>
                <label className="text-[11px] text-slate-400">Fórmula Livre</label>
                <input
                  value={dndFormula}
                  onChange={(e) => setDndFormula(e.target.value)}
                  placeholder="2d6+3"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0d111a] px-2 py-1 text-xs text-slate-100"
                />
              </div>
            </div>

            <div className="flex items-center justify-between rounded-lg bg-[#0b0f18] px-3 py-2 text-xs">
              <span className="text-slate-400">Modificador Total:</span>
              <span className="font-mono font-bold text-amber-400">
                {dndTotalMod >= 0 ? `+${dndTotalMod}` : dndTotalMod}
              </span>
            </div>
          </div>
        )}

        {/* Hero World (Year Zero Engine) Controls */}
        {player.system === 'hero_world_yze' && (
          <div className="space-y-3 rounded-xl border border-slate-800 bg-[#131826] p-3">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[11px] text-amber-300">Atributo (Base d6)</label>
                <select
                  value={yzeAttr}
                  onChange={(e) => setYzeAttr(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0d111a] px-2 py-1.5 text-xs text-slate-100"
                >
                  {Object.entries(player.attributes).map(([attr, val]) => (
                    <option key={attr} value={attr}>
                      {attr} ({val.current}/{val.max}d6)
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-[11px] text-cyan-300">Perícia (Skill d6)</label>
                <select
                  value={yzeSkill}
                  onChange={(e) => setYzeSkill(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0d111a] px-2 py-1.5 text-xs text-slate-100"
                >
                  <option value="">Nenhuma (0d6)</option>
                  {Object.entries(player.skills).map(([k, v]) => (
                    <option key={k} value={k}>
                      {k} ({v}d6)
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[11px] text-violet-300">
                  {ruleSystem?.powerDiceLabel ?? 'Poder / Equip.'}
                </label>
                <select
                  value={yzePowerId}
                  onChange={(e) => setYzePowerId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0d111a] px-2 py-1.5 text-xs text-slate-100"
                >
                  <option value="">Nenhum (0d6)</option>
                  {player.powers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.dice}d6)
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <div>
                  <label className="text-[11px] text-slate-400">Mod d6</label>
                  <input
                    type="number"
                    value={yzeMod}
                    onChange={(e) => setYzeMod(Number(e.target.value) || 0)}
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0d111a] px-2 py-1.5 text-xs text-slate-100"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-violet-300">+Poder</label>
                  <input
                    type="number"
                    min={0}
                    max={6}
                    value={yzeExtraPowerDice}
                    onChange={(e) => setYzeExtraPowerDice(Math.max(0, Number(e.target.value) || 0))}
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-[#0d111a] px-2 py-1.5 text-xs text-slate-100"
                  />
                </div>
              </div>
            </div>

            {/* YZE Difficulty Presets */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-[11px] text-slate-400">Dificuldade YZE (Mod de Perícia)</label>
                <span className="font-mono text-[11px] text-slate-300">
                  {yzeMod >= 0 ? `+${yzeMod}d6` : `${yzeMod}d6`}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1">
                {[
                  { label: 'Fácil +2', val: 2 },
                  { label: 'Fav. +1', val: 1 },
                  { label: 'Normal 0', val: 0 },
                  { label: 'Difícil -1', val: -1 },
                  { label: 'M. Dif. -2', val: -2 },
                  { label: 'Extremo -3', val: -3 },
                ].map((opt) => (
                  <button
                    key={opt.val}
                    type="button"
                    disabled={!!stagedRoll}
                    onClick={() => setYzeMod(opt.val)}
                    className={`rounded-md px-1.5 py-1 text-[10px] font-semibold transition ${
                      yzeMod === opt.val
                        ? 'bg-cyan-500 text-slate-950'
                        : 'bg-slate-800/80 text-slate-300 hover:bg-slate-700 disabled:opacity-40'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* YZE Ally Help + Stress Dice */}
            <div className="grid grid-cols-1 gap-2 rounded-lg border border-slate-800 bg-[#0d111a] p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-[11px] text-slate-300">
                  <Users className="h-3.5 w-3.5 text-cyan-400" />
                  Ajuda de Aliados (YZE):
                </span>
                <div className="flex items-center gap-1">
                  {[0, 1, 2, 3].map((h) => (
                    <button
                      key={h}
                      type="button"
                      disabled={!!stagedRoll}
                      onClick={() => setYzeHelpDice(h)}
                      className={`rounded-md px-2 py-0.5 font-mono text-[11px] font-semibold transition ${
                        yzeHelpDice === h
                          ? 'bg-cyan-400 text-slate-950'
                          : 'bg-slate-800 text-slate-300 hover:bg-slate-700 disabled:opacity-40'
                      }`}
                    >
                      +{h}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 border-t border-slate-800/80 pt-2">
                <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={!!stagedRoll || player.stress < 1}
                    checked={yzeIncludeStress && player.stress > 0}
                    onChange={(e) => setYzeIncludeStress(e.target.checked)}
                    className="rounded border-slate-600 bg-slate-900"
                  />
                  <span className="flex items-center gap-1">
                    <Zap className="h-3 w-3 text-rose-400" />
                    Dados de Stress (6=Sucesso, 1=Pânico)
                  </span>
                </label>
                <span className="rounded-full bg-rose-500/15 px-2 py-0.5 font-mono text-[11px] font-bold text-rose-300">
                  Stress {player.stress}
                </span>
              </div>
            </div>

            {/* Heroic Points Resource Bar */}
            <div className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-300">
                  <Star className="h-3.5 w-3.5 fill-amber-400/30 text-amber-400" />
                  Pontos Heroicos
                </div>
                <span className="rounded-full bg-amber-500/20 px-2 py-0.5 font-mono text-xs font-bold text-amber-200">
                  {player.heroPoints} disp.
                </span>
              </div>
              <p className="text-[11px] leading-snug text-slate-400">
                1 Ponto = <strong className="text-amber-200">+1 sucesso garantido</strong> ou <strong className="text-amber-200">absorver trauma/Stress</strong> de um Push Roll.
              </p>
              <div className="flex items-center justify-between gap-2 pt-0.5">
                <span className="text-[11px] text-slate-300">Garantir já nesta rolagem:</span>
                <div className="flex items-center gap-1">
                  {[0, 1, 2].map((n) => {
                    const unavailable = n > player.heroPoints || !!stagedRoll;
                    return (
                      <button
                        key={n}
                        type="button"
                        disabled={unavailable}
                        onClick={() => setYzeHeroSpend(n)}
                        className={`rounded-md px-2 py-0.5 font-mono text-[11px] font-semibold transition ${
                          yzeHeroSpend === n
                            ? 'bg-amber-400 text-slate-950'
                            : 'bg-slate-800/90 text-slate-300 hover:bg-slate-700 disabled:opacity-35'
                        }`}
                      >
                        {n === 0 ? '0' : `+${n}★`}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between rounded-lg bg-[#0b0f18] px-3 py-2 text-xs">
              <span className="text-slate-400">Pool Total:</span>
              <div className="flex flex-wrap items-center gap-2 font-mono font-semibold">
                <span className="text-amber-400">{Math.max(0, yzePool.base + Math.min(0, yzePool.skill + yzeMod + yzeHelpDice))}B</span>
                <span className="text-cyan-400">{Math.max(0, yzePool.skill + yzeMod + yzeHelpDice)}P</span>
                <span className="text-violet-400">{yzePool.power}E</span>
                {yzeIncludeStress && player.stress > 0 && (
                  <span className="text-rose-400">{Math.min(10, player.stress)}S</span>
                )}
                {yzeHeroSpend > 0 && (
                  <span className="text-yellow-300">+{yzeHeroSpend}★</span>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Roll Trigger */}
        <button
          type="button"
          disabled={disabled || rolling || committing || !!stagedRoll}
          onClick={handleRoll}
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-indigo-950/50 transition hover:from-indigo-500 hover:to-violet-500 disabled:opacity-50"
        >
          <Dices className="h-4 w-4" />
          {rolling ? 'Rolando...' : stagedRoll ? 'Rolagem pendente' : 'Rolar Dados'}
        </button>

        {error && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-2.5 text-xs text-rose-300">
            {error}
          </div>
        )}

        {/* Staged Result Display */}
        {stagedRoll && (
          <div className="space-y-3 rounded-xl border border-indigo-500/40 bg-[#141a2b] p-3.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-indigo-300">
                Resultado da Rolagem
              </span>
              <button
                type="button"
                disabled={disabled || rolling || committing}
                onClick={discardRoll}
                className="text-slate-500 hover:text-slate-300"
                title="Descartar rolagem. Custos de Push ou Pontos Heroicos já gastos são mantidos."
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {stagedRoll.system === 'lite_dnd' ? (
              <LiteDnDResultCard result={stagedRoll} />
            ) : (
              <YzeResultCard
                result={stagedRoll}
                heroPointsAvailable={player.system === 'hero_world_yze' ? player.heroPoints : 0}
                selectedStunts={selectedStunts}
                onToggleStunt={toggleStunt}
                applyTrauma={applyTrauma}
                onToggleTrauma={setApplyTrauma}
                onPush={handlePushYze}
                onSpendHeroPoint={handleSpendHeroPoint}
                onNegateBanes={handleNegateBanes}
                disabled={rolling || committing}
              />
            )}

            <div className="flex flex-col gap-2 pt-1">
              <button
                type="button"
                disabled={committing || disabled}
                onClick={() => handleCommit(true)}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                {committing ? 'Narrando consequência...' : 'Confirmar e Narrar Desfecho'}
              </button>
              <button
                type="button"
                disabled={committing || disabled}
                onClick={() => handleCommit(false)}
                className="w-full rounded-lg border border-slate-700 bg-slate-800/60 px-3 py-1.5 text-xs text-slate-300 transition hover:bg-slate-800 disabled:opacity-50"
              >
                Apenas Registrar no Log (Sem Narrar)
              </button>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}

function LiteDnDResultCard({ result }: { result: LiteDnDRollResult }) {
  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between">
        <span className="text-xs text-slate-400">{result.formula}</span>
        <span
          className={`text-2xl font-black font-mono ${
            result.isCriticalSuccess
              ? 'text-emerald-400'
              : result.isCriticalFailure
                ? 'text-rose-400'
                : 'text-slate-100'
          }`}
        >
          {result.total}
        </span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {result.rolls.map((r, i) => (
          <span
            key={i}
            className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border font-mono text-sm font-bold ${
              r === result.chosenRoll
                ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                : 'border-slate-700 bg-slate-900 text-slate-500 line-through'
            }`}
          >
            {r}
          </span>
        ))}
        {result.modifier !== 0 && (
          <span className="inline-flex items-center px-1.5 font-mono text-xs text-slate-300">
            {result.modifier >= 0 ? `+${result.modifier}` : result.modifier}
          </span>
        )}
      </div>
      {result.dc !== undefined && (
        <div
          className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold ${
            result.success
              ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
              : 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
          }`}
        >
          vs CD {result.dc} → {result.success ? 'SUCESSO' : 'FALHA'}
          {result.isCriticalSuccess && ' (CRÍTICO NATURAL 20!)'}
          {result.isCriticalFailure && ' (FALHA CRÍTICA 1!)'}
        </div>
      )}
    </div>
  );
}

function YzeResultCard({
  result,
  heroPointsAvailable,
  selectedStunts,
  onToggleStunt,
  applyTrauma,
  onToggleTrauma,
  onPush,
  onSpendHeroPoint,
  onNegateBanes,
  disabled,
}: {
  result: YzeRollResult;
  heroPointsAvailable: number;
  selectedStunts: string[];
  onToggleStunt: (stunt: string, maxStunts: number) => void;
  applyTrauma: boolean;
  onToggleTrauma: (val: boolean) => void;
  onPush: () => void;
  onSpendHeroPoint: () => void;
  onNegateBanes: () => void;
  disabled: boolean;
}) {
  const heroicSuccesses = result.heroicSuccesses ?? 0;
  const maxStunts = Math.max(0, result.successes - 1);
  const hasStressDice = result.dice.some((d) => d.kind === 'stress');
  const stressBanes = result.stressBanes ?? 0;
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-slate-400">Sucessos:</span>
          <span
            className={`text-lg font-black font-mono ${
              result.successes > 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}
          >
            {result.successes}
          </span>
          {heroicSuccesses > 0 && (
            <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200">
              +{heroicSuccesses}★ Heroico
            </span>
          )}
          {maxStunts > 0 && (
            <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
              +{maxStunts} Stunt{maxStunts > 1 ? 's' : ''}
            </span>
          )}
        </div>
        {result.pushed && (
          <span className="rounded-full bg-orange-500/20 px-2 py-0.5 text-[10px] font-bold uppercase text-orange-300">
            Pushed!
          </span>
        )}
      </div>

      {/* Color-coded d6 dice grid + guaranteed Heroic tokens */}
      <div className="flex flex-wrap gap-1.5">
        {result.dice.map((die) => {
          const isSix = die.value === 6;
          const isBane = die.value === 1 && (die.kind === 'base' || die.kind === 'power' || die.kind === 'stress');
          const kindStyles =
            die.kind === 'base'
              ? 'border-amber-500/60 bg-amber-500/15 text-amber-200'
              : die.kind === 'skill'
                ? 'border-cyan-500/60 bg-cyan-500/15 text-cyan-200'
                : die.kind === 'stress'
                  ? 'border-rose-500/70 bg-rose-500/20 text-rose-200'
                  : 'border-violet-500/60 bg-violet-500/15 text-violet-200';
          return (
            <div
              key={die.id}
              title={`${die.kind.toUpperCase()} d6 = ${die.value}${die.locked ? ' (Travado)' : ''}`}
              className={`relative flex h-9 w-9 items-center justify-center rounded-lg border font-mono text-sm font-bold ${kindStyles} ${
                isSix ? 'ring-2 ring-emerald-400' : isBane ? 'ring-2 ring-rose-500' : ''
              }`}
            >
              {die.value}
              {isSix && (
                <span className="absolute -right-1 -top-1 text-[10px] text-emerald-300">✦</span>
              )}
              {isBane && (
                <span className="absolute -right-1 -top-1 text-[10px] text-rose-400">⚠</span>
              )}
            </div>
          );
        })}
        {Array.from({ length: heroicSuccesses }).map((_, idx) => (
          <div
            key={`heroic_${idx}`}
            title="Sucesso Garantido por Ponto Heroico"
            className="relative flex h-9 w-9 items-center justify-center rounded-lg border border-yellow-400/80 bg-yellow-400/20 font-mono text-sm font-black text-yellow-200 ring-2 ring-amber-400"
          >
            6
            <span className="absolute -right-1 -top-1 text-[10px] text-yellow-300">★</span>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
        <span className="flex items-center gap-1">
          <span className="h-2 w-2 rounded-full bg-amber-400" /> Base
        </span>
        <span className="flex items-center gap-1">
          <span className="h-2 w-2 rounded-full bg-cyan-400" /> Perícia
        </span>
        <span className="flex items-center gap-1">
          <span className="h-2 w-2 rounded-full bg-violet-400" /> Poder
        </span>
        {hasStressDice && (
          <span className="flex items-center gap-1 text-rose-300">
            <span className="h-2 w-2 rounded-full bg-rose-400" /> Stress
          </span>
        )}
        {heroicSuccesses > 0 && (
          <span className="flex items-center gap-1 text-amber-300">
            <span className="h-2 w-2 rounded-full bg-yellow-300" /> Heroico
          </span>
        )}
      </div>

      {/* Stress panic warning */}
      {stressBanes > 0 && (
        <div className="flex items-start gap-2 rounded-lg border border-rose-500/50 bg-rose-500/15 p-2 text-xs text-rose-200">
          <Zap className="h-4 w-4 shrink-0 text-rose-400 mt-0.5" />
          <div>
            <strong>Sobrecarga / Pânico de Stress!</strong> ({stressBanes}× 1 em dado de Stress — o Narrator aplicará pressão/reação dramática.)
          </div>
        </div>
      )}

      {/* YZE Stunts Selector when player has extra successes */}
      {maxStunts > 0 && (
        <div className="space-y-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-2.5">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-semibold text-emerald-300">
              Escolher Stunts YZE ({selectedStunts.length}/{maxStunts})
            </span>
            <span className="text-slate-400">Enviados ao Narrator</span>
          </div>
          <div className="flex flex-wrap gap-1">
            {YZE_STUNT_OPTIONS.map((stunt) => {
              const active = selectedStunts.includes(stunt);
              const capped = !active && selectedStunts.length >= maxStunts;
              return (
                <button
                  key={stunt}
                  type="button"
                  disabled={disabled || capped}
                  onClick={() => onToggleStunt(stunt, maxStunts)}
                  className={`rounded-md border px-2 py-0.5 text-[10px] font-medium transition ${
                    active
                      ? 'border-emerald-400 bg-emerald-500/25 text-emerald-100'
                      : 'border-slate-700 bg-slate-900/70 text-slate-300 hover:border-emerald-500/40 disabled:opacity-35'
                  }`}
                >
                  {active ? '✓ ' : '+ '}
                  {stunt}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Post-roll Heroic Point spending */}
      <button
        type="button"
        disabled={disabled || heroPointsAvailable < 1}
        onClick={onSpendHeroPoint}
        className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/25 disabled:opacity-40"
      >
        <Star className="h-3.5 w-3.5 fill-amber-400/40 text-amber-300" />
        Gastar 1 Ponto Heroico (+1 Sucesso Garantido · {heroPointsAvailable} disp.)
      </button>

      {result.pushed && (result.baseBanes > 0 || result.powerBanes > 0) && (
        result.banesNegated ? (
          <div className="flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-2 text-xs text-emerald-200">
            <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400" />
            Complicações do Push absorvidas com Ponto Heroico (trauma/Stress revertidos!).
          </div>
        ) : (
          <div className="space-y-2 rounded-lg border border-rose-500/40 bg-rose-500/10 p-2 text-xs text-rose-200">
            <div className="flex items-start gap-2">
              <ShieldAlert className="h-4 w-4 shrink-0 text-rose-400 mt-0.5" />
              <div>
                Complicações do Push Roll: <strong>{result.baseBanes}</strong> dano(s) em Base,{' '}
                <strong>{result.powerBanes}</strong> Stress/desgaste de Poder.
              </div>
            </div>
            <button
              type="button"
              disabled={disabled || heroPointsAvailable < 1}
              onClick={onNegateBanes}
              className="flex w-full items-center justify-center gap-1.5 rounded-md border border-amber-400/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-200 transition hover:bg-amber-500/25 disabled:opacity-40"
            >
              <ShieldCheck className="h-3.5 w-3.5 text-amber-300" />
              Gastar 1 Ponto Heroico (Absorver Trauma/Stress · {heroPointsAvailable} disp.)
            </button>
          </div>
        )
      )}

      {result.canPush && !result.pushed && (
        <div className="space-y-2 rounded-lg border border-orange-500/30 bg-orange-500/5 p-2.5">
          <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={applyTrauma}
              onChange={(e) => onToggleTrauma(e.target.checked)}
              className="rounded border-slate-600 bg-slate-900"
            />
            Aplicar trauma/stress de 1s automaticamente na ficha
          </label>
          <button
            type="button"
            disabled={disabled}
            onClick={onPush}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-orange-600/90 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-orange-500 disabled:opacity-50"
          >
            <Flame className="h-3.5 w-3.5" />
            <RefreshCw className="h-3 w-3" />
            PUSH ROLL (Forçar Rolagem)
          </button>
        </div>
      )}
    </div>
  );
}
