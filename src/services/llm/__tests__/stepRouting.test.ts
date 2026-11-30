import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../store/slices/settingsHelpers', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../../store/slices/settingsHelpers')>()),
    debouncedSaveSettings: vi.fn(),
}));

import { migrateSettings } from '../../../store/slices/settingsHelpers';
import { useAppStore } from '../../../store/useAppStore';
import { ROUTABLE_STEPS, normalizeStepRoutes, routeProvider } from '../stepRouting';
import type { AIPreset, LLMProvider } from '../../../types';

const provider = (id: string): LLMProvider => ({
    id, label: id, endpoint: `https://${id}.example/v1`, apiKey: 'k', modelName: id, apiFormat: 'openai',
});

function preset(over: Partial<AIPreset> = {}): AIPreset {
    return {
        id: 'pr', name: 'P',
        storyAIProviderId: 'big', summarizerAIProviderId: 'small',
        utilityAIProviderId: '', auxiliaryAIProviderId: '',
        imageAIProviderId: '', visionAIProviderId: '',
        customAI1ProviderId: 'sealer', customAI2ProviderId: '',
        ...over,
    };
}

function load(p: AIPreset) {
    const settings = migrateSettings({
        settings: { providers: [provider('big'), provider('small'), provider('sealer')], presets: [p], activePresetId: 'pr' },
    });
    useAppStore.setState({ settings });
}

describe('step routing', () => {
    beforeEach(() => load(preset({
        stepRoutes: { 'chapter-seal': 'custom1', 'story-generation': 'summarizer', 'npc-validate': 'custom2' },
        slotThinking: { custom1: 'high' },
    })));

    it('sends a routed step to its slot\'s model, with that slot\'s thinking level', () => {
        const caller = provider('small');
        const routed = routeProvider('chapter-seal', caller);
        expect(routed.modelName).toBe('sealer');
        expect((routed as LLMProvider).thinkingEffort).toBe('high');
        expect(routeProvider('story-generation', provider('big')).modelName).toBe('small');
    });

    it('leaves unrouted steps, unlabelled calls and routes to an empty slot alone', () => {
        const caller = provider('small');
        expect(routeProvider('chapter-seal-merge', caller)).toBe(caller);
        expect(routeProvider(undefined, caller)).toBe(caller);
        expect(routeProvider('npc-validate', caller)).toBe(caller); // custom2 has no model
    });

    it('follows the active preset', () => {
        load(preset({ stepRoutes: {} }));
        const caller = provider('small');
        expect(routeProvider('chapter-seal', caller)).toBe(caller);
    });

    it('removing a provider clears the custom slot that used it', () => {
        useAppStore.getState().removeProvider('sealer');
        const p = useAppStore.getState().getActivePreset();
        expect(p.customAI1ProviderId).toBe('');
        const caller = provider('small');
        expect(routeProvider('chapter-seal', caller)).toBe(caller);
    });

    it('normalizes stored routes and keeps image steps out', () => {
        expect(normalizeStepRoutes({ a: 'custom1', b: 'nope', '': 'story', 'vision-describe': 'story' })).toEqual({ a: 'custom1' });
        expect(normalizeStepRoutes(null)).toEqual({});
        expect(ROUTABLE_STEPS[0].label).toBe('story-generation');
        expect(ROUTABLE_STEPS.some(s => s.label === 'chapter-seal')).toBe(true);
        expect(ROUTABLE_STEPS.some(s => s.label.startsWith('vision-'))).toBe(false);
    });
});
