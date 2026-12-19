import { useAppStore } from '../../store/useAppStore';
import { useTranslation } from '../../i18n/useTranslation';
import { directorModeOf, withDirectorMode, type DirectorMode } from '../../services/turn/directorMode';
import { setRoleModuleEnabled } from '../../services/roles';
import type { AiTier } from '../../types';
import type { TranslationKey } from '../../i18n/locales/en';

const MODES = [
    { id: 'off', label: 'director.mode.off', help: 'director.mode.off.help' },
    { id: 'light', label: 'director.mode.light', help: 'director.mode.light.help' },
    { id: 'bold', label: 'director.mode.bold', help: 'director.mode.bold.help' },
] as const satisfies ReadonlyArray<{ id: DirectorMode; label: TranslationKey; help: TranslationKey }>;

/** Off / Light / Bold switch for the Director Brief, in the drawer's Story group. */
export function DirectorModeControl() {
    const settings = useAppStore((s) => s.settings);
    const updateSettings = useAppStore((s) => s.updateSettings);
    const { t } = useTranslation();
    const mode = directorModeOf(settings?.aiTier as AiTier | undefined, settings?.moduleEnabled);

    const choose = (next: DirectorMode) => {
        if (next === mode) return;
        const moduleEnabled = withDirectorMode(settings?.moduleEnabled, next);
        updateSettings({ moduleEnabled });
        setRoleModuleEnabled(moduleEnabled);
    };

    return (
        <div className="px-4 pt-1 pb-2" role="group" aria-label={t('director.mode.label')}>
            <div className="mb-1.5 text-[11px] text-text-dim">{t('director.mode.label')}</div>
            <div className="grid grid-cols-3 gap-1 rounded-lg border border-border p-0.5">
                {MODES.map((m) => (
                    <button
                        key={m.id}
                        type="button"
                        aria-pressed={mode === m.id}
                        onClick={() => choose(m.id)}
                        className={`rounded-md px-2 py-1 text-[10px] uppercase tracking-wider transition-colors ${mode === m.id ? 'bg-terminal/15 text-terminal font-bold' : 'text-text-dim hover:text-terminal hover:bg-terminal/5'}`}
                    >
                        {t(m.label)}
                    </button>
                ))}
            </div>
            <p className="mt-1.5 text-[9px] leading-snug text-text-dim">{t(MODES.find((m) => m.id === mode)!.help)}</p>
        </div>
    );
}
