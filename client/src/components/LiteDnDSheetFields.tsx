import {
  DND_LEVEL_XP_THRESHOLDS,
  getLiteDnDConstitution,
  LITE_DND_WEAPON_DICE,
  liteDnDProficiencyForLevel,
  liteDnDSuggestedMaxHp,
  type LiteDnDPlayerSheet,
} from '@rps/shared';

interface LiteDnDSheetFieldsProps {
  sheet: LiteDnDPlayerSheet;
  onChange: (sheet: LiteDnDPlayerSheet) => void;
  isNewCharacter?: boolean;
}

const INPUT_CLASS = 'mt-1 w-20 rounded border border-slate-700 bg-[#141926] px-2 py-1 text-sm font-mono';
const CARD_CLASS = 'rounded-xl border border-slate-800 bg-[#0b0f18] p-3';
const LABEL_CLASS = 'text-[11px] text-slate-400';

export function LiteDnDSheetFields({ sheet, onChange, isNewCharacter = false }: LiteDnDSheetFieldsProps) {
  const suggestedHp = liteDnDSuggestedMaxHp(sheet.level, getLiteDnDConstitution(sheet.attributes));
  const weaponOptions: string[] = (LITE_DND_WEAPON_DICE as readonly string[]).includes(sheet.weaponDamage)
    ? [...LITE_DND_WEAPON_DICE]
    : [sheet.weaponDamage, ...LITE_DND_WEAPON_DICE];

  function changeLevel(raw: string) {
    const level = Math.max(1, Math.min(20, Math.trunc(Number(raw)) || 1));
    onChange({
      ...sheet,
      level,
      proficiencyBonus: liteDnDProficiencyForLevel(level),
      ...(isNewCharacter ? { totalXpEarned: DND_LEVEL_XP_THRESHOLDS[level - 1] } : {}),
    });
  }

  function changeMaxHp(max: number) {
    const current = isNewCharacter ? max : Math.min(sheet.hp.current, max);
    onChange({ ...sheet, hp: { current, max } });
  }

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <div className={CARD_CLASS}>
          <label className={LABEL_CLASS}>Nível</label>
          <input
            type="number"
            min={1}
            max={20}
            value={sheet.level}
            onChange={(e) => changeLevel(e.target.value)}
            className={`${INPUT_CLASS} text-indigo-300`}
          />
        </div>
        <div className={CARD_CLASS}>
          <label className={LABEL_CLASS}>{isNewCharacter ? 'PV Máximo' : 'PV Atual / Máx'}</label>
          <div className="mt-1 flex items-center gap-1.5">
            {!isNewCharacter && (
              <>
                <input
                  type="number"
                  min={0}
                  value={sheet.hp.current}
                  onChange={(e) =>
                    onChange({ ...sheet, hp: { ...sheet.hp, current: Math.max(0, Math.trunc(Number(e.target.value)) || 0) } })
                  }
                  className="w-14 rounded border border-slate-700 bg-[#141926] px-1.5 py-1 text-sm font-mono text-emerald-300"
                />
                <span className="text-slate-500">/</span>
              </>
            )}
            <input
              type="number"
              min={1}
              value={sheet.hp.max}
              onChange={(e) => changeMaxHp(Math.max(1, Math.trunc(Number(e.target.value)) || 1))}
              className="w-14 rounded border border-slate-700 bg-[#141926] px-1.5 py-1 text-sm font-mono text-emerald-300"
            />
          </div>
          {isNewCharacter && sheet.hp.max !== suggestedHp && (
            <button
              type="button"
              onClick={() => changeMaxHp(suggestedHp)}
              className="mt-1 text-[10px] text-emerald-300 hover:underline"
            >
              Usar {suggestedHp} (nível + CON)
            </button>
          )}
        </div>
        <div className={CARD_CLASS}>
          <label className={LABEL_CLASS}>Classe de Armadura (CA)</label>
          <input
            type="number"
            min={1}
            value={sheet.ac}
            onChange={(e) => onChange({ ...sheet, ac: Math.max(1, Math.trunc(Number(e.target.value)) || 1) })}
            className={`${INPUT_CLASS} text-amber-300`}
          />
        </div>
        <div className={CARD_CLASS}>
          <label className={LABEL_CLASS}>Proficiência</label>
          <input
            type="number"
            min={0}
            value={sheet.proficiencyBonus}
            onChange={(e) =>
              onChange({ ...sheet, proficiencyBonus: Math.max(0, Math.trunc(Number(e.target.value)) || 0) })
            }
            className={`${INPUT_CLASS} text-cyan-300`}
          />
        </div>
        <div className={CARD_CLASS}>
          <label className={LABEL_CLASS}>Dano da Arma</label>
          <select
            value={sheet.weaponDamage}
            onChange={(e) => onChange({ ...sheet, weaponDamage: e.target.value })}
            className={`${INPUT_CLASS} text-rose-300`}
          >
            {weaponOptions.map((dice) => (
              <option key={dice} value={dice}>
                {dice}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className={CARD_CLASS}>
        <label className={LABEL_CLASS}>Habilidades (uma por linha)</label>
        <textarea
          rows={3}
          value={sheet.abilities.join('\n')}
          onChange={(e) => onChange({ ...sheet, abilities: e.target.value === '' ? [] : e.target.value.split('\n') })}
          onBlur={() => onChange({ ...sheet, abilities: sheet.abilities.map((a) => a.trim()).filter(Boolean) })}
          placeholder="Golpe Preciso (1x por cena: +2 no ataque)"
          className="mt-1 w-full rounded border border-slate-700 bg-[#141926] px-2 py-1 text-xs text-slate-200"
        />
      </div>
    </div>
  );
}
