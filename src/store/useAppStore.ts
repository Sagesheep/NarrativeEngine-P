import { create } from 'zustand';

import { createSettingsSlice, type SettingsSlice } from './slices/settingsSlice';
import { createCampaignSlice, type CampaignSlice } from './slices/campaignSlice';
import { createChatSlice, type ChatSlice } from './slices/chatSlice';
import { createUISlice, type UISlice } from './slices/uiSlice';
import { createMapSlice, type MapSlice } from './slices/mapSlice';
import { createWorldLoreSlice, type WorldLoreSlice } from './slices/worldLoreSlice';
import { createCombatSlice, type CombatSlice } from './slices/combatSlice';
import { setPromptOverrideSource } from '../services/prompts/promptRegistry';
import { setStepRouteSource } from '../services/llm/stepRouting';

// Re-export DEFAULT_* constants for backward compatibility
export {
    DEFAULT_SURPRISE_TYPES,
    DEFAULT_SURPRISE_TONES,
    DEFAULT_ENCOUNTER_TYPES,
    DEFAULT_ENCOUNTER_TONES,
    DEFAULT_WORLD_WHO,
    DEFAULT_WORLD_WHERE,
    DEFAULT_WORLD_WHY,
    DEFAULT_WORLD_WHAT,
} from './slices/settingsSlice';

// ── Combined store type ────────────────────────────────────────────────

type AppState = SettingsSlice & CampaignSlice & ChatSlice & UISlice & MapSlice & WorldLoreSlice & CombatSlice;

// ── Store ──────────────────────────────────────────────────────────────

export const useAppStore = create<AppState>()((...a) => ({
    ...createSettingsSlice(...a),
    ...createCampaignSlice(...a),
    ...createChatSlice(...a),
    ...createUISlice(...a),
    ...createMapSlice(...a),
    ...createWorldLoreSlice(...a),
    ...createCombatSlice(...a),
}));

// Prompt Modification: built-in prompts read the active campaign's overrides.
setPromptOverrideSource(() => useAppStore.getState().context?.promptOverrides);

// Per-step model routing: a preset can send any AI step to another slot.
setStepRouteSource((label) => {
    const s = useAppStore.getState();
    const slot = s.getActivePreset()?.stepRoutes?.[label];
    return slot ? s.getActiveSlotEndpoint(slot) : undefined;
});
