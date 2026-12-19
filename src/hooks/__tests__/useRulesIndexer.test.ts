import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';

const { store } = vi.hoisted(() => ({ store: { state: {} as Record<string, unknown> } }));

vi.mock('../../store/useAppStore', () => ({
    useAppStore: Object.assign(
        (selector: (s: Record<string, unknown>) => unknown) => selector(store.state),
        { getState: () => store.state },
    ),
}));
vi.mock('../../services/rules/rulesIndexer', () => ({
    indexRules: vi.fn(),
    computeRulesThreshold: () => 100,
}));

import { useRulesIndexer } from '../useRulesIndexer';

describe('useRulesIndexer — leftover chunks', () => {
    const updateContext = vi.fn();

    const setup = (rulesRaw: string, rulesChunks: unknown[]) => {
        store.state = {
            context: { rulesRaw, rulesChunks, rulesChunkMeta: {} },
            updateContext,
            activeCampaignId: 'camp-1',
            settings: {},
            getActiveUtilityEndpoint: () => undefined,
        };
        renderHook(() => useRulesIndexer());
        vi.advanceTimersByTime(3000);
    };

    beforeEach(() => { vi.useFakeTimers(); updateContext.mockClear(); });
    afterEach(() => { vi.useRealTimers(); });

    it.each(['', 'No magic allowed.'])('drops old chunks when the rules become %j', (rulesRaw) => {
        setup(rulesRaw, [{ id: 'old' }]);
        expect(updateContext).toHaveBeenCalledWith({ rulesChunks: [] });
    });

    it('writes nothing when there are no chunks to drop', () => {
        setup('', []);
        expect(updateContext).not.toHaveBeenCalled();
    });
});
