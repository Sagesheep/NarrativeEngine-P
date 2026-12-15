// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReasoningViewer } from '../../../components/message/ReasoningViewer';
import { markRelationshipMemoriesLoaded, resetRelationshipMemoryWriterForTests } from '../../../store/relationshipMemoryStore';
import { useAppStore } from '../../../store/useAppStore';
import type { NPCEntry } from '../../../types';
import { UtilityTimeoutError } from '../../../utils/llmCall';
import type { ModelRequest, ModelResponse } from '../hostFacade';
import { queueRelationshipMemoryRating, retryRelationshipMemoryRating, type RelationshipMemoryRatingJob } from '../tracks/postCommit/relationshipMemoryRating';

const CAMPAIGN = 'camp-retry';
const answer: ModelResponse = {
    content: JSON.stringify({ records: [{ subject: 'Rin', target: 'MC', mood: 'tender', impact: 'remembered', event: 'shared a meal', outcome: 'smiled' }] }),
};
const timeout = () => new UtilityTimeoutError(60_000, 'relationship-memory');

const job = (modelCall: RelationshipMemoryRatingJob['modelCall']): RelationshipMemoryRatingJob => ({
    campaignId: CAMPAIGN,
    sceneId: '012',
    sceneText: 'A meal.',
    archivedAt: 1000,
    participants: { presentNames: ['Rin'], onStageNpcs: [{ id: 'npc-1', name: 'Rin' } as NPCEntry], playerCharacter: null },
    modelCall,
});
const faults = () => useAppStore.getState().relationshipMemoryFaults;
const events = () => useAppStore.getState().relationshipMemoriesNpcToMc.map(r => r.event);

beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ ok: true }) })));
    resetRelationshipMemoryWriterForTests();
    markRelationshipMemoriesLoaded(CAMPAIGN);
    useAppStore.setState({
        activeCampaignId: CAMPAIGN,
        relationshipMemoriesNpcToMc: [],
        relationshipMemoriesNpcToNpc: [],
        relationshipMemoryFaults: [],
        archiveIndex: [{ sceneId: '012', timestamp: 1000 }],
    } as never);
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('relationship memory rating', () => {
    it('gives the call 60 s and one timeout retry', async () => {
        const modelCall = vi.fn(async (_request: ModelRequest) => answer);
        await queueRelationshipMemoryRating(job(modelCall));
        expect(modelCall.mock.calls[0][0]).toMatchObject({ timeoutMs: 60_000, timeoutRetries: 1 });
        expect(events()).toEqual(['shared a meal']);
        expect(faults()).toEqual([]);
    });

    it('a failed retry leaves one fault, and the scene can be retried again', async () => {
        const modelCall = vi.fn<RelationshipMemoryRatingJob['modelCall']>()
            .mockRejectedValueOnce(timeout()).mockRejectedValueOnce(timeout()).mockResolvedValueOnce(answer);
        await queueRelationshipMemoryRating(job(modelCall));
        expect(faults()).toEqual([{ sceneId: '012', message: 'Relationship memory rating timed out.', ratingFailed: true }]);
        expect(await retryRelationshipMemoryRating('012')).toBe(true);
        expect(faults()).toHaveLength(1);
        expect(await retryRelationshipMemoryRating('012')).toBe(true);
        expect(faults()).toEqual([]);
        expect(events()).toEqual(['shared a meal']);
    });

    it('two clicks at once run one rating', async () => {
        const modelCall = vi.fn<RelationshipMemoryRatingJob['modelCall']>().mockRejectedValueOnce(timeout()).mockResolvedValue(answer);
        await queueRelationshipMemoryRating(job(modelCall));
        await Promise.all([retryRelationshipMemoryRating('012'), retryRelationshipMemoryRating('012')]);
        expect(modelCall).toHaveBeenCalledTimes(2);
    });

    it('does not rate a scene whose number now belongs to a newer scene', async () => {
        const modelCall = vi.fn<RelationshipMemoryRatingJob['modelCall']>().mockRejectedValue(timeout());
        await queueRelationshipMemoryRating(job(modelCall));
        useAppStore.setState({ archiveIndex: [{ sceneId: '012', timestamp: 2000 }] } as never);
        expect(await retryRelationshipMemoryRating('012')).toBe(false);
        expect(modelCall).toHaveBeenCalledTimes(1);
        expect(faults()).toEqual([]);
    });

    it('the Retry button on the fault records the memories', async () => {
        const modelCall = vi.fn<RelationshipMemoryRatingJob['modelCall']>().mockRejectedValueOnce(timeout()).mockResolvedValueOnce(answer);
        await queueRelationshipMemoryRating(job(modelCall));
        render(<ReasoningViewer thinkingBlock="" spinning={false} relationshipMemoryFaults={[...faults(), { sceneId: '012', message: 'record rejected — no event' }]} />);
        // Only the fault that lost the whole scene offers a retry.
        const buttons = screen.getAllByText('Retry');
        expect(buttons).toHaveLength(1);
        await act(async () => { fireEvent.click(buttons[0]); });
        await waitFor(() => expect(events()).toEqual(['shared a meal']));
        expect(faults()).toEqual([]);
    });
});
