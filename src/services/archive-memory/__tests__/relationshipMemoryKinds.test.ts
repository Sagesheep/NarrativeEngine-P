import { describe, expect, it, vi } from 'vitest';
import { buildRelationshipMemoryPrompt, normaliseRelationshipMemoryRecords, rateRelationshipMemory } from '../relationshipMemory';
import { describeKinds, parseMemoryKind } from '../relationshipMemoryKinds';
import type { NPCEntry, RelationshipMemoryRecord } from '../../../types';

const participants = {
    presentNames: ['Lucy', 'Wilk'],
    onStageNpcs: [{ id: 'lucy', name: 'Lucy', aliases: '' } as NPCEntry],
    playerCharacter: { name: 'Wilk', aliases: '' } as never,
};

const kiss = (sceneId: string, extra: Partial<RelationshipMemoryRecord> = {}): RelationshipMemoryRecord => ({
    sceneId, subject: 'lucy', target: 'MC', mood: 'tender', impact: 'formative', kind: 'kiss',
    event: 'kissed her', outcome: 'kissed back', source: 'recorded', ...extra,
});

const raw = (extra: Record<string, unknown> = {}) => [{
    subject: 'Lucy', target: 'MC', mood: 'tender', impact: 'formative', kind: 'kiss',
    event: 'kissed her again', outcome: 'smiled', ...extra,
}];

const rate = (extra: Record<string, unknown>, earlier: RelationshipMemoryRecord[]) =>
    normaliseRelationshipMemoryRecords('100', raw(extra), participants, earlier).npcToMc[0];

const THREE_KISSES = [kiss('001'), kiss('002'), kiss('003')];

describe('memory kinds', () => {
    it('reads a label, and tells "one of a kind" from an unusable answer', () => {
        expect(parseMemoryKind('  "Kiss". ')).toBe('kiss');
        expect(parseMemoryKind('saved_their life')).toBe('saved their life');
        expect(parseMemoryKind('')).toBe('');
        expect(parseMemoryKind('none')).toBe('');
        expect(parseMemoryKind(undefined)).toBeUndefined();
        expect(parseMemoryKind('he pulled her close and kissed her hard')).toBeUndefined();
    });

    it('lists labels commonest first, counted per side', () => {
        expect(describeKinds([kiss('001', { kind: 'lie', mood: 'hostile' }), ...THREE_KISSES, kiss('004', { mood: 'fraught' }), kiss('005', { kind: '' })]))
            .toBe('kiss (3 warm, 1 hostile), lie (1 hostile)');
    });
});

describe('rating a repeat', () => {
    it('does not call a habit formative again', () => {
        expect(rate({}, THREE_KISSES).impact).toBe('remembered');
        expect(rate({}, THREE_KISSES.slice(1)).impact).toBe('formative');
    });

    it('keeps it formative when the model says what changed', () => {
        expect(rate({ changed: 'the first time she started it' }, THREE_KISSES).impact).toBe('formative');
    });

    it('never touches a carried moment, another kind, or the other side', () => {
        expect(rate({ impact: 'carried', carried: 'that he came back' }, THREE_KISSES).impact).toBe('carried');
        expect(rate({ kind: 'lie' }, THREE_KISSES).impact).toBe('formative');
        expect(rate({ mood: 'hostile' }, THREE_KISSES).impact).toBe('formative');
        expect(rate({ kind: undefined }, THREE_KISSES).impact).toBe('formative');
    });

    it('counts only this pair', () => {
        expect(rate({}, THREE_KISSES.map(r => ({ ...r, subject: 'other' }))).impact).toBe('formative');
    });

    it('shows the model what already happened, for the people present', () => {
        const prompt = buildRelationshipMemoryPrompt('A scene.', participants, [...THREE_KISSES, kiss('004', { subject: 'absent', kind: 'duel' })]);
        expect(prompt).toContain('Lucy about Wilk: kiss (3 warm)');
        expect(prompt).not.toContain('duel');
        expect(buildRelationshipMemoryPrompt('A scene.', participants)).toContain('nothing yet');
    });

    it('does not count a scene against itself when it is rated again', async () => {
        const call = vi.fn(async () => ({ content: JSON.stringify({ records: raw() }) }));
        const result = await rateRelationshipMemory('003', 'scene', participants, call, THREE_KISSES);
        expect(result.npcToMc[0].impact).toBe('formative');
    });
});
