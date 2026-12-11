import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../useAppStore';
import { markRelationshipMemoriesLoaded, resetRelationshipMemoryWriterForTests } from '../relationshipMemoryStore';
import { THEME_SORT_BATCH } from '../../services/archive-memory/relationshipMemoryThemes';
import { queueThemeSort, resetThemeSortForTests } from '../../services/turn/tracks/postCommit/relationshipThemeSort';
import type { RelationshipMemoryRecord } from '../../types';

const CAMPAIGN = 'camp-1';

const rec = (event: string, extra: Partial<RelationshipMemoryRecord> = {}): RelationshipMemoryRecord => ({
    sceneId: '001', subject: 'npc-1', target: 'MC', mood: 'tender', impact: 'formative',
    event, outcome: 'nodded', source: 'recorded', ...extra,
});

const stored = () => useAppStore.getState().relationshipMemoriesNpcToMc;
const load = (records: RelationshipMemoryRecord[]) => useAppStore.setState({ relationshipMemoriesNpcToMc: records } as never);
const answering = (content: string) => vi.fn(async (_request: { prompt: string }) => ({ content }));

beforeEach(() => {
    resetThemeSortForTests();
    resetRelationshipMemoryWriterForTests();
    markRelationshipMemoriesLoaded(CAMPAIGN);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })));
    useAppStore.setState({ activeCampaignId: CAMPAIGN, relationshipMemoriesNpcToNpc: [] } as never);
});

afterEach(() => vi.unstubAllGlobals());

describe('sorting older memories into themes', () => {
    it('asks only about unsorted pinned memories of the people on stage, and saves the answer', async () => {
        load([
            rec('kept her secret'),
            rec('already sorted', { themes: ['control'], kind: 'order' }),
            rec('bought bread', { impact: 'passing' }),
            rec('someone elsewhere', { subject: 'npc-2' }),
            rec('passed the salt'),
        ]);
        const call = answering('{"1":{"themes":["trust"],"kind":"Comfort"},"2":{"themes":[],"kind":""}}');
        await queueThemeSort(CAMPAIGN, ['npc-1'], call);

        const { prompt } = call.mock.calls[0][0];
        expect(prompt).toContain('1. kept her secret — nodded [tender]');
        expect(prompt).toContain('2. passed the salt — nodded [tender]');
        expect(prompt).not.toMatch(/already sorted|bought bread|someone elsewhere/);
        expect(stored().map(r => r.kind)).toEqual(['comfort', 'order', undefined, undefined, '']);
        expect(stored().map(r => r.themes)).toEqual([['trust'], ['control'], undefined, undefined, []]);
        expect(fetch).toHaveBeenCalledTimes(1);

        await queueThemeSort(CAMPAIGN, ['npc-1'], call);
        expect(call).toHaveBeenCalledTimes(1);
    });

    it('labels a memory that only has themes, keeping the themes it has', async () => {
        load([rec('kissed her', { themes: ['control'] })]);
        const call = answering('{"1":{"themes":["affection"],"kind":"kiss"}}');
        await queueThemeSort(CAMPAIGN, ['npc-1'], call);

        expect(stored()[0]).toMatchObject({ themes: ['control'], kind: 'kiss' });
    });

    it('relabels a memory whose label is not on the list', async () => {
        load([rec('kissed her', { themes: ['affection'], kind: 'goodnight kiss' as never })]);
        await queueThemeSort(CAMPAIGN, ['npc-1'], answering('{"1":{"themes":["affection"],"kind":"kiss"}}'));

        expect(stored()[0].kind).toBe('kiss');
    });

    it('does not ask again about a memory the model gave no label', async () => {
        load([rec('kissed her'), rec('hit him')]);
        // The second is the bare list that an older copy of the prompt still asks for.
        const call = answering('{"1":{"themes":["affection"]},"2":["safety"]}');
        await queueThemeSort(CAMPAIGN, ['npc-1'], call);
        await queueThemeSort(CAMPAIGN, ['npc-1'], call);

        expect(call).toHaveBeenCalledTimes(1);
        expect(stored().map(r => [r.themes, r.kind])).toEqual([[['affection'], ''], [['safety'], '']]);
    });

    it('works through a long history one batch per turn', async () => {
        load(Array.from({ length: THEME_SORT_BATCH + 5 }, (_, index) => rec(`moment ${index}`)));
        const all = Object.fromEntries(Array.from({ length: THEME_SORT_BATCH }, (_, index) => [index + 1, ['trust']]));
        const call = answering(JSON.stringify(all));

        await queueThemeSort(CAMPAIGN, ['npc-1'], call);
        expect(stored().filter(r => r.themes)).toHaveLength(THEME_SORT_BATCH);
        await queueThemeSort(CAMPAIGN, ['npc-1'], call);
        expect(stored().every(r => r.themes)).toBe(true);
    });

    it.each([
        ['an unreadable answer', async () => ({ content: 'sorry' })],
        ['a failed call', async () => { throw new Error('offline'); }],
    ])('stops paying after %s', async (_name, answer) => {
        load([rec('kept her secret')]);
        const call = vi.fn(answer);
        await queueThemeSort(CAMPAIGN, ['npc-1'], call);
        await queueThemeSort(CAMPAIGN, ['npc-1'], call);

        expect(call).toHaveBeenCalledTimes(1);
        expect(stored()[0].themes).toBeUndefined();
    });

    it('leaves a memory edited while the call ran alone', async () => {
        load([rec('kept her secret'), rec('broke a promise')]);
        const edited = rec('kept her secret for a year', { source: 'user' });
        await queueThemeSort(CAMPAIGN, ['npc-1'], async () => {
            load([edited, stored()[1]]);
            return { content: '{"1":["trust"],"2":["loyalty"]}' };
        });

        expect(stored()[0]).toBe(edited);
        expect(stored()[1].themes).toEqual(['loyalty']);
    });

    it('writes nothing when the campaign was switched meanwhile', async () => {
        load([rec('kept her secret')]);
        await queueThemeSort(CAMPAIGN, ['npc-1'], async () => {
            useAppStore.setState({ activeCampaignId: 'camp-2' } as never);
            return { content: '{"1":["trust"]}' };
        });

        expect(stored()[0].themes).toBeUndefined();
        expect(fetch).not.toHaveBeenCalled();
    });
});
