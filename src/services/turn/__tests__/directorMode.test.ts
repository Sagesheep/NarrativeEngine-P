import { describe, expect, it } from 'vitest';
import { directorModeOf, withDirectorMode } from '../directorMode';

describe('Director mode', () => {
    it('follows the tier preset until the player picks a mode', () => {
        expect(directorModeOf('lite', undefined)).toBe('off');
        expect(directorModeOf('pro', undefined)).toBe('light');
        expect(directorModeOf('max', {})).toBe('light');
    });

    it('writes the call, the prompt block and the strength explicitly, so the choice holds on any tier', () => {
        expect(withDirectorMode({ other: false }, 'off')).toEqual({ other: false, directorBrief: false, 'director.brief': false, directorBold: false });
        expect(withDirectorMode({ 'director.brief': false }, 'light')).toEqual({ directorBrief: true, 'director.brief': true, directorBold: false });
        expect(withDirectorMode(undefined, 'bold')).toEqual({ directorBrief: true, 'director.brief': true, directorBold: true });
        for (const mode of ['off', 'light', 'bold'] as const) {
            expect(directorModeOf('lite', withDirectorMode(undefined, mode))).toBe(mode);
            expect(directorModeOf('max', withDirectorMode(undefined, mode))).toBe(mode);
        }
    });

    it('reads as off when the brief would never reach the story prompt', () => {
        expect(directorModeOf('max', { directorBrief: true, 'director.brief': false, directorBold: true })).toBe('off');
        expect(directorModeOf('pro', { directorBrief: false, directorBold: true })).toBe('off');
    });
});
