import {
  computeLiteDnDRollModifier,
  formatDiceSpec,
  getLiteDnDAttackDamage,
  getLiteDnDEnemyStats,
  LITE_DND_DEFEND_AC_BONUS,
  LITE_DND_HEAL_DC,
  type CombatTargetTracker,
  type LiteDnDCombatResolution,
  type LiteDnDPlayerSheet,
  type LiteDnDRollResult,
} from '@rps/shared';

export function remainingHp(tracker: CombatTargetTracker): number {
  return Math.max(0, tracker.requiredSuccesses - tracker.currentSuccesses);
}

export function LiteDnDModifierBreakdown({
  modifier,
}: {
  modifier: ReturnType<typeof computeLiteDnDRollModifier>;
}) {
  const signed = (n: number): string => (n >= 0 ? `+${n}` : `${n}`);
  return (
    <span className="font-mono text-[10px] text-slate-500">
      atributo {signed(modifier.attribute)}
      {modifier.skill !== 0 && ` · perícia ${signed(modifier.skill)}`}
      {modifier.proficiency !== 0 && ` · proficiência ${signed(modifier.proficiency)}`}
      {modifier.bonus !== 0 && ` · extra ${signed(modifier.bonus)}`}
    </span>
  );
}

export function LiteDnDCombatPreview({
  roll,
  player,
  engaged,
  alive,
}: {
  roll: LiteDnDRollResult;
  player: LiteDnDPlayerSheet;
  engaged: CombatTargetTracker[];
  alive: CombatTargetTracker[];
}) {
  const action = roll.combatAction ?? 'none';
  if (action === 'none' && !roll.triggerEnemyCounterAttack) return null;
  const damage = getLiteDnDAttackDamage(player, roll.attribute);
  const damageLabel = formatDiceSpec(roll.isCriticalSuccess ? { ...damage, count: damage.count * 2 } : damage);
  const targets = roll.areaAttack
    ? engaged.length > 0
      ? engaged
      : alive
    : alive.filter((t) => t.id === roll.targetId);

  return (
    <div className="rounded-lg border border-rose-500/30 bg-rose-500/8 p-2 space-y-1 text-[10px]">
      <div className="font-bold uppercase tracking-wider text-rose-300">Prévia ao Confirmar (Servidor)</div>
      {action === 'attack' &&
        targets.map((t) => {
          const { ac } = getLiteDnDEnemyStats(t.threatLevel);
          const hit = roll.isCriticalSuccess || (!roll.isCriticalFailure && roll.total >= ac);
          return (
            <div key={t.id} className="text-slate-200">
              ⚔ {t.name} (CA {ac}):{' '}
              <strong className={hit ? 'text-emerald-300' : 'text-rose-300'}>
                {hit ? `acerta, ${damageLabel}${roll.areaAttack ? ' ÷ 2' : ''} de dano` : 'erra'}
              </strong>
            </div>
          );
        })}
      {action === 'heal' && (
        <div className="text-emerald-200">
          💚 Recuperação: {roll.success ? 'recupera PV' : `falhou (CD ${roll.dc ?? LITE_DND_HEAL_DC})`}
        </div>
      )}
      {action === 'defend' && (
        <div className="text-cyan-200">
          🛡 CA neste turno: <strong>{Math.max(player.ac + LITE_DND_DEFEND_AC_BONUS, roll.total)}</strong>
        </div>
      )}
      <div className="text-orange-200">
        🔥 Contra-ataque:{' '}
        {engaged.length > 0
          ? engaged
              .map((t) => {
                const stats = getLiteDnDEnemyStats(t.threatLevel);
                return `${t.name} (+${stats.attackBonus}, ${formatDiceSpec(stats.damage)})`;
              })
              .join(', ')
          : 'nenhum inimigo engajado'}
      </div>
      <p className="text-[9px] text-slate-400">
        Inimigo derrotado pelo seu ataque não revida. Dano e ataques inimigos só são rolados ao confirmar.
      </p>
    </div>
  );
}

const ACTION_LABELS: Record<LiteDnDCombatResolution['action'], string> = {
  attack: '⚔ ATAQUE',
  heal: '💚 RECUPERAÇÃO',
  defend: '🛡 DEFESA',
  none: '🎯 AÇÃO EM COMBATE',
};

export function LiteDnDCombatCard({ roll, combat }: { roll: LiteDnDRollResult; combat: LiteDnDCombatResolution }) {
  return (
    <div
      className={`mx-auto max-w-2xl rounded-xl border px-4 py-3 text-xs space-y-2 shadow-md text-slate-100 ${
        combat.playerDown ? 'border-rose-500/60 bg-rose-950/30' : 'border-emerald-500/35 bg-[#0e1918]'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="rounded bg-indigo-500/25 px-2 py-0.5 font-mono text-[10px] font-bold text-indigo-200">
            {ACTION_LABELS[combat.action]}
            {combat.areaAttack ? ' EM ÁREA' : ''}
          </span>
          <span className="font-semibold">{roll.reason}</span>
        </div>
        <span className="font-mono font-bold text-amber-300">
          {roll.formula} = {roll.total}
          {roll.isCriticalSuccess && ' · CRÍTICO!'}
          {roll.isCriticalFailure && ' · FALHA CRÍTICA'}
        </span>
      </div>

      <div className="space-y-1 text-[11px]">
        {combat.targetHits.map((t) => (
          <div
            key={t.targetId}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-900/70 px-2.5 py-1"
          >
            <span>
              → <strong>{t.targetName}</strong> <span className="text-slate-400">CA {t.ac}</span>{' '}
              <span className={`font-mono font-bold ${t.hit ? 'text-emerald-300' : 'text-slate-400'}`}>
                {t.hit ? `-${t.damage} PV` : 'errou'}
              </span>
            </span>
            <span className="font-mono text-[10px]">
              {t.hpAfter}/{t.hpMax} PV{' '}
              <strong className={t.defeatedNow ? 'text-emerald-300' : 'text-rose-300'}>
                ({t.defeatedNow ? 'DERROTADO!' : t.newStatus === 'staggered' ? 'Abalado' : 'De pé'})
              </strong>
            </span>
          </div>
        ))}
        {combat.effectFormula && (
          <div className="font-mono text-[10px] text-slate-400">
            {combat.action === 'heal' ? 'Cura' : 'Dano'}: {combat.effectFormula} [{combat.effectDice.join(', ')}]
          </div>
        )}
        {combat.action === 'heal' && <div className="text-emerald-200">Recuperou {combat.healedHp} PV</div>}
        {combat.action === 'defend' && <div className="text-cyan-200">CA {combat.effectiveAc} neste turno</div>}
      </div>

      {combat.enemyAttacks.length > 0 && (
        <div className="space-y-1.5 border-t border-slate-800/90 pt-2">
          <div className="text-[10px] font-bold uppercase tracking-wider text-orange-300">
            Contra-ataque Inimigo (vs CA {combat.effectiveAc})
          </div>
          {combat.enemyAttacks.map((a) => (
            <div
              key={a.targetId}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#160f1a] border border-rose-500/20 px-2.5 py-1.5"
            >
              <span className="font-semibold text-rose-100">{a.targetName}</span>
              <span className="font-mono text-[11px] text-slate-300">
                1d20 [{a.d20}] +{a.attackBonus} = {a.total} →{' '}
                <strong className={a.hit ? 'text-rose-300' : 'text-slate-400'}>
                  {a.hit
                    ? `${a.critical ? 'CRÍTICO, ' : ''}-${a.damage} PV (${a.damageFormula} [${a.damageDice.join(', ')}])`
                    : 'errou'}
                </strong>
              </span>
            </div>
          ))}
        </div>
      )}

      <div
        className={`flex flex-wrap items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 font-mono text-[11px] ${
          combat.playerDown
            ? 'border border-rose-400/60 bg-rose-500/20 text-rose-100 font-bold'
            : 'bg-slate-900/70 text-slate-200'
        }`}
      >
        {combat.playerDown ? (
          <span>💀 PV ZERADO (0/{combat.playerMaxHp}) — PROTAGONISTA INCAPACITADO!</span>
        ) : (
          <>
            <span>
              ❤️ PV: {combat.playerHpBefore} →{' '}
              <strong>
                {combat.playerHpAfter}/{combat.playerMaxHp}
              </strong>
            </span>
            <span className={combat.damageTaken > 0 ? 'text-rose-300' : 'text-emerald-300'}>
              {combat.damageTaken > 0 ? `-${combat.damageTaken} de dano` : 'Sem dano recebido'}
            </span>
          </>
        )}
      </div>
    </div>
  );
}
