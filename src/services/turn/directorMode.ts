// The Director's player-facing mode (Off / Light / Bold). Stored as the blocks the
// turn already reads: the `directorBrief` call, the `directorBold` strength, and the
// payload contribution that puts the brief into the story prompt. One switch keeps
// them in step, so the Director never runs without its brief being used.
import { isBlockEnabled } from './blockEnablement';
import { BUILTIN_IDS } from '../payload/contributions/builtins';
import type { AiTier } from '../../types';

export type DirectorMode = 'off' | 'light' | 'bold';

/** The Director's mode. Off when the call or its prompt block is switched off. */
export function directorModeOf(tier: AiTier | undefined, moduleEnabled: Record<string, boolean> | undefined): DirectorMode {
    if (!isBlockEnabled('directorBrief', tier, moduleEnabled)) return 'off';
    if (!isBlockEnabled(BUILTIN_IDS.directorBrief, tier, moduleEnabled)) return 'off';
    return isBlockEnabled('directorBold', tier, moduleEnabled) ? 'bold' : 'light';
}

/** Writes the mode as explicit entries for all three blocks, so it holds on every tier. */
export function withDirectorMode(moduleEnabled: Record<string, boolean> | undefined, mode: DirectorMode): Record<string, boolean> {
    return {
        ...(moduleEnabled ?? {}),
        directorBrief: mode !== 'off',
        [BUILTIN_IDS.directorBrief]: mode !== 'off',
        directorBold: mode === 'bold',
    };
}
