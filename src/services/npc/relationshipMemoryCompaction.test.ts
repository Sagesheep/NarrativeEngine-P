import { describe, expect, it } from 'vitest';
import type { RelationshipMemoryRecord } from '../../types';
import { clashes, isPinned } from './relationshipMemoryReading';
import {
    compactRelationshipMemoryEdge,
    compactRelationshipMemoryCollections,
    mergeRepeatedMemories,
} from './relationshipMemoryCompaction';

function record(overrides: Partial<RelationshipMemoryRecord> = {}): RelationshipMemoryRecord {
    return {
        sceneId: '001',
        subject: 'npc-a',
        target: 'MC',
        mood: 'companionable',
        impact: 'passing',
        event: 'shared a quiet meal',
        outcome: 'stayed for dinner',
        source: 'recorded',
        ...overrides,
    };
}

describe('relationship memory truncation and eras', () => {
    it('keeps every pin and gives the edge its unpinned budget', () => {
        const pinned = Array.from({ length: 12 }, (_, index) => record({
            sceneId: `p${index}`,
            impact: 'formative',
        }));
        const unpinned = Array.from({ length: 188 }, (_, index) => record({
            sceneId: String(index + 20).padStart(3, '0'),
        }));
        const result = compactRelationshipMemoryEdge([...pinned, ...unpinned]);

        expect(pinned.every(item => result.records.includes(item))).toBe(true);
        expect(result.records.filter(item => item.source !== 'era' && !isPinned(item))).toHaveLength(30);
        expect(result.era?.absorbedCount).toBe(158);
    });

    it('never mutates or replaces the full log', () => {
        const fullLog = Array.from({ length: 40 }, (_, index) => record({ sceneId: String(index + 1) }));
        const snapshot = fullLog.slice();
        const result = compactRelationshipMemoryCollections(fullLog, []);

        expect(fullLog).toEqual(snapshot);
        expect(fullLog).toHaveLength(40);
        expect(result.npcToMc).not.toBe(fullLog);
        expect(result.reports.npcToMc.dropped).toHaveLength(10);
    });

    it('applies the survivor budget independently to each edge in a collection', () => {
        const firstEdge = Array.from({ length: 31 }, (_, index) => record({
            sceneId: String(index + 1),
            subject: 'npc-a',
        }));
        const secondEdge = Array.from({ length: 31 }, (_, index) => record({
            sceneId: String(index + 1),
            subject: 'npc-b',
        }));
        const result = compactRelationshipMemoryCollections([...firstEdge, ...secondEdge], []);

        expect(result.npcToMc.filter(item => item.subject === 'npc-a' && item.source !== 'era')).toHaveLength(30);
        expect(result.npcToMc.filter(item => item.subject === 'npc-b' && item.source !== 'era')).toHaveLength(30);
        expect(result.npcToMc.filter(item => item.source === 'era')).toHaveLength(2);
    });

    it('preserves an era mood so the era can clash with a hostile pin', () => {
        const tenderHistory = Array.from({ length: 40 }, (_, index) => record({
            sceneId: String(index + 1),
            mood: 'tender',
        }));
        const hostile = record({ sceneId: '200', mood: 'hostile', impact: 'formative' });
        const result = compactRelationshipMemoryEdge([...tenderHistory, hostile]);

        expect(result.era?.mood).toBe('tender');
        expect(clashes(result.records).some(([left, right]) =>
            (left.source === 'era' && right === hostile) || (right.source === 'era' && left === hostile),
        )).toBe(true);
    });

    it('gives an era the commonest themes of the memories it folds', () => {
        const folded = (count: number, themes?: RelationshipMemoryRecord['themes']) =>
            Array.from({ length: count }, (_, index) => record({ sceneId: String(index + 1), themes }));
        const recent = Array.from({ length: 30 }, (_, index) => record({ sceneId: String(index + 100) }));

        expect(compactRelationshipMemoryEdge([
            ...folded(3, ['trust']), ...folded(2, ['control']), ...folded(1, ['values']), ...recent,
        ]).era?.themes).toEqual(['trust', 'control']);
        expect(compactRelationshipMemoryEdge([...folded(2, []), ...recent]).era?.themes).toEqual([]);
        expect(compactRelationshipMemoryEdge([...folded(2), ...recent]).era?.themes).toBeUndefined();
    });

    it('is independent of scene and mood because truncation uses impact only', () => {
        const history = Array.from({ length: 40 }, (_, index) => record({ sceneId: String(index + 1) }));
        expect(compactRelationshipMemoryEdge(history)).toEqual(compactRelationshipMemoryEdge(history));
    });

    it('does not revise an existing era on a second pass', () => {
        const history = Array.from({ length: 40 }, (_, index) => record({ sceneId: String(index + 1) }));
        const first = compactRelationshipMemoryEdge(history);
        const second = compactRelationshipMemoryEdge(first.records);

        expect(second.records).toEqual(first.records);
        expect(second.era).toBeUndefined();
    });

    it('drops lowest impact first and oldest equal-impact records first', () => {
        const history = [
            record({ sceneId: '001', impact: 'passing' }),
            record({ sceneId: '002', impact: 'passing' }),
            record({ sceneId: '003', impact: 'remembered' }),
        ];
        const result = compactRelationshipMemoryEdge(history, { unpinnedRecordLimit: 1 });

        expect(result.dropped.map(item => item.sceneId)).toEqual(['001', '002']);
        expect(result.records).toContain(history[2]);
    });

    it('uses legacy outcome only when a dropped record has no event', () => {
        const legacy = record({ event: undefined, outcome: 'went quiet and left' });
        const result = compactRelationshipMemoryEdge([legacy], { unpinnedRecordLimit: 0 });

        expect(result.era?.event).toContain('went quiet and left');
    });
});

describe('merging repeats', () => {
    const kiss = (sceneId: string, extra: Partial<RelationshipMemoryRecord> = {}) => record({
        sceneId, kind: 'kiss', mood: 'tender', impact: 'formative', themes: ['affection'],
        event: `kissed her in ${sceneId}`, outcome: `reacted in ${sceneId}`, ...extra,
    });

    it('turns a kind that keeps happening into one line: first, latest and count', () => {
        const history = [kiss('061'), record({ sceneId: '070' }), kiss('146', { impact: 'remembered' }), kiss('090')];
        const before = structuredClone(history);
        const merged = mergeRepeatedMemories(history);

        expect(merged).toHaveLength(2);
        expect(merged[0]).toBe(history[1]);
        expect(merged[1]).toMatchObject({
            sceneId: '146',
            event: 'kiss ×3 (scenes 061-146), latest: kissed her in 146',
            outcome: 'reacted in 146 (first time: reacted in 061)',
            impact: 'formative',
            themes: ['affection'],
            absorbedCount: 3,
        });
        expect(history).toEqual(before);
        expect(mergeRepeatedMemories(merged)).toEqual(merged);
    });

    it('keeps the hostile ones apart from the warm ones', () => {
        const warm = [kiss('001'), kiss('002'), kiss('003')];
        const angry = kiss('004', { mood: 'hostile' });
        const merged = mergeRepeatedMemories([...warm, angry]);

        expect(merged).toHaveLength(2);
        expect(merged[1]).toBe(angry);
        expect(clashes(merged)).toEqual([[merged[0], angry]]);
    });

    it('never merges carried or hand-written memories, one-offs, or fewer than three', () => {
        const kept = [
            kiss('001'), kiss('002'),
            kiss('003', { impact: 'carried', carriedNote: 'that he came back' }),
            kiss('004', { source: 'user' }),
            ...['005', '006', '007'].map(sceneId => kiss(sceneId, { kind: '' })),
            ...['008', '009', '010'].map(sceneId => kiss(sceneId, { kind: undefined })),
            // A free-text label from before the preset list.
            ...['011', '012', '013'].map(sceneId => kiss(sceneId, { kind: 'saved their life' as never })),
        ];
        expect(mergeRepeatedMemories(kept)).toEqual(kept);
    });

    it('keeps different people apart', () => {
        const kept = [kiss('001'), kiss('002'), kiss('003', { subject: 'npc-b' })];
        expect(mergeRepeatedMemories(kept)).toEqual(kept);
    });
});
