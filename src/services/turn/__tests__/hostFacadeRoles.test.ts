import { describe, expect, it, vi } from 'vitest';
import type { AppSettings } from '../../../types';
import type { TurnCallbacks, TurnState } from '../turnOrchestrator';
import { buildHostFacade, hasHostModelRole, selectPostCommitModel, type HostFacade } from '../hostFacade';

const state = (utility: unknown) => ({
    input: 'x', displayInput: 'x',
    settings: { contextLimit: 8192, aiTier: 'max' } as unknown as AppSettings,
    context: {}, messages: [], condenser: { condensedUpToIndex: -1 }, loreChunks: [], npcLedger: [], archiveIndex: [],
    activeCampaignId: 'c1',
    getFreshProvider: () => ({ endpoint: 'http://story', modelName: 'story' }),
    // The getter always exists; it returns undefined when the preset has no utility model.
    getUtilityEndpoint: () => utility,
}) as unknown as TurnState;

describe('host facade — utility role availability', () => {
    it('no utility model set → the role is unavailable, so utility steps skip instead of throwing', () => {
        expect(hasHostModelRole(buildHostFacade(state(undefined), {} as TurnCallbacks), 'utility')).toBe(false);
    });

    it('a utility model set → available', () => {
        const facade = buildHostFacade(state({ endpoint: 'http://utility', modelName: 'u' }), {} as TurnCallbacks);
        expect(hasHostModelRole(facade, 'utility')).toBe(true);
    });
});

describe('post-commit extraction model selection', () => {
    it.each([
        { utility: true, summariser: true, role: 'utility' },
        { utility: false, summariser: true, role: 'raw-summariser' },
        { utility: false, summariser: false, role: 'story' },
    ])('with the cheaper choice, uses $role for the configured endpoints', async ({ utility, summariser, role }) => {
        const turn = state(utility ? { endpoint: 'http://utility', modelName: 'utility' } : undefined);
        turn.settings = { ...turn.settings, backgroundModel: 'cheaper' };
        turn.getRawSummariserProvider = () => summariser
            ? { endpoint: 'http://summariser', apiKey: '', modelName: 'summary' }
            : undefined;
        const call = vi.fn().mockResolvedValue({ content: '{}' });
        const facade = { model: { call } } as unknown as HostFacade;

        const selected = selectPostCommitModel(turn, facade, 'utility');
        expect(selected.modelCall).toBeDefined();
        await selected.modelCall?.({ prompt: 'Extract events' });
        expect(call).toHaveBeenCalledExactlyOnceWith(role, { prompt: 'Extract events' });
    });

    it.each([undefined, 'story'] as const)('with backgroundModel %s, stays on Story even when cheaper models exist', async (backgroundModel) => {
        const turn = state({ endpoint: 'http://utility', modelName: 'utility' });
        turn.settings = { ...turn.settings, backgroundModel };
        turn.getRawSummariserProvider = () => ({ endpoint: 'http://summariser', apiKey: '', modelName: 'summary' });
        const call = vi.fn().mockResolvedValue({ content: '{}' });

        await selectPostCommitModel(turn, { model: { call } } as unknown as HostFacade, 'raw-summariser').modelCall?.({ prompt: 'p' });
        expect(call).toHaveBeenCalledExactlyOnceWith('story', { prompt: 'p' });
        expect(selectPostCommitModel(turn, undefined, 'utility').provider).toMatchObject({ endpoint: 'http://story' });
    });
});
