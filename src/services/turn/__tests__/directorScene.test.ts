import { describe, expect, it } from 'vitest';
import type { ArchiveChapter, ArchiveIndexEntry, ChatMessage, NPCEntry, SceneHook } from '../../../types';
import { buildOpenThreads, buildPastMoves, buildStorySoFar, isQuietBrief, npcIdsNamedIn } from '../directorScene';

const scene = (n: number, over: Partial<ArchiveIndexEntry> = {}): ArchiveIndexEntry => ({
    sceneId: String(n).padStart(3, '0'), timestamp: n, keywords: [], npcsMentioned: [], witnesses: [], userSnippet: '', ...over,
});
const hook = (what: string, withNames: string[], over: Partial<SceneHook> = {}): SceneHook =>
    ({ id: what, type: 'promise', with: withNames, what, status: 'open', ...over });

describe('buildStorySoFar', () => {
    it('gives the last six scenes oldest first, strongest tags first', () => {
        const index = Array.from({ length: 8 }, (_, i) => scene(i + 1, { definition: `Scene text ${i + 1}`, tags: { downtime: 1, tense: 3 }, importance: 4 }));
        const lines = buildStorySoFar(index, 'tense').split('\n');
        expect(lines).toHaveLength(7);
        expect(lines[0]).toBe('- Scene 003 [tense 3, downtime 1, importance 4/10]: Scene text 3');
        expect(lines[6]).toBe('Stakes right now: tense');
    });

    it('falls back to the biggest events when a scene has no summary', () => {
        const events = [3, 9, 6].map(importance => ({ eventType: 'other' as const, importance, text: `E${importance}.` }));
        expect(buildStorySoFar([scene(1, { events })])).toBe('- Scene 001: E9. E6.');
    });

    it('says so when nothing is recorded', () => {
        expect(buildStorySoFar(undefined)).toBe('(nothing recorded yet)');
        expect(buildStorySoFar([scene(1)])).toBe('(nothing recorded yet)');
    });
});

describe('buildOpenThreads', () => {
    it('puts threads about the people present first and leaves closed ones out', () => {
        const out = buildOpenThreads([
            scene(1, { hooks: [hook('Owes Therese a report', ['Therese Soll']), hook('Done', ['Rin'], { status: 'closed' })] }),
            scene(2, { hooks: [hook('Who sent the broker?', ['Fenner'], { type: 'question' })] }),
        ], [], ['Therese Soll'], 'I wait.');
        expect(out.split('\n')).toEqual([
            '- promise with Therese Soll (1 scene ago): Owes Therese a report',
            '- question with Fenner (latest scene): Who sent the broker?',
        ]);
    });

    it('matches someone the player names by first name', () => {
        const index = [scene(1, { hooks: [hook('A', ['Helena Broadmarsh'])] }), scene(2, { hooks: [hook('B', ['Fenner'])] })];
        expect(buildOpenThreads(index, [], [], 'I look for Helena.').split('\n')[0]).toContain('Helena Broadmarsh');
    });

    it('keeps room for an old important thread and for threads elsewhere', () => {
        const index = [
            scene(1, { importance: 9, hooks: [hook('OLD DEBT', ['Rin'])] }),
            ...Array.from({ length: 30 }, (_, i) => scene(i + 2, { importance: 3, hooks: [hook(`recent ${i}`, ['Rin'])] })),
            scene(40, { hooks: [hook('ELSEWHERE', ['Fenner'])] }),
        ];
        const out = buildOpenThreads(index, [], ['Rin'], '');
        expect(out.split('\n')).toHaveLength(8);
        expect(out).toContain('OLD DEBT');
        expect(out).toContain('ELSEWHERE');
    });

    it('uses the last chapter with unresolved threads when scenes have no hooks', () => {
        const chapters = [{ unresolvedThreads: ['The red circle'] }, { unresolvedThreads: [] }] as unknown as ArchiveChapter[];
        expect(buildOpenThreads([scene(1)], chapters, [], '')).toBe('- from the last chapter: The red circle');
        expect(buildOpenThreads([], [], [], '')).toBe('(none recorded)');
    });
});

describe('buildPastMoves', () => {
    it('lists its own last five briefs without the header', () => {
        const messages = Array.from({ length: 7 }, (_, i): ChatMessage => ({
            id: `${i}`, role: 'assistant', content: 'x', timestamp: i, directorBrief: `WRITER BRIEF\n- [MOVE: HOLD] Move ${i}.`,
        }));
        const lines = buildPastMoves(messages).split('\n');
        expect(lines).toHaveLength(5);
        expect(lines[4]).toBe('- [MOVE: HOLD] Move 6.');
        expect(buildPastMoves([])).toBe('(none yet)');
    });
});

describe('npcIdsNamedIn', () => {
    it('finds NPCs the player names who are not on stage yet', () => {
        const npc = (id: string, name: string) => ({ id, name, aliases: '' }) as NPCEntry;
        const ledger = [npc('h', 'Helena Broadmarsh'), npc('r', 'Rin Holmes'), npc('d', 'Maren Duskbane')];
        expect(npcIdsNamedIn('I wave Helena over to Rin.', ledger, ['r'])).toEqual(['h']);
    });
});

describe('isQuietBrief', () => {
    it('is quiet only when every line asks for nothing', () => {
        expect(isQuietBrief('WRITER BRIEF\n- [SUGGESTION] Proceed naturally.')).toBe(true);
        expect(isQuietBrief('WRITER BRIEF')).toBe(true);
        expect(isQuietBrief('WRITER BRIEF\n- [MOVE: HOLD] Let the silence sit.')).toBe(false);
        expect(isQuietBrief('WRITER BRIEF\n- [MANDATORY] Fix it.\n- [SUGGESTION] Proceed naturally.')).toBe(false);
    });
});
