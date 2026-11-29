import { describe, it, expect } from 'vitest';
import { rollbackNotebook } from '../notebookRollback';
import type { ChatMessage, NotebookNote } from '../../../types';

const note = (id: string): NotebookNote => ({ id, text: `note ${id}`, timestamp: 1 });
const user = (id: string): ChatMessage => ({ id, role: 'user', content: id, timestamp: 1 });
const gm = (id: string, notebookBefore?: NotebookNote[]): ChatMessage =>
    ({ id, role: 'assistant', content: id, timestamp: 1, ...(notebookBefore ? { notebookBefore } : {}) });

describe('rollbackNotebook', () => {
    it('returns null when no removed turn touched the notebook', () => {
        const msgs = [user('u1'), gm('g1'), user('u2'), gm('g2')];
        expect(rollbackNotebook(msgs, new Set(['u2', 'g2']), [note('a')])).toBeNull();
    });

    it('rewinding two turns restores the notebook from before the earlier one', () => {
        // g1 added b, g2 removed a and added c.
        const msgs = [user('u0'), gm('g0'), user('u1'), gm('g1', [note('a')]), user('u2'), gm('g2', [note('a'), note('b')])];
        const out = rollbackNotebook(msgs, new Set(['u1', 'g1', 'u2', 'g2']), [note('b'), note('c')]);
        expect(out?.notebook.map(n => n.id)).toEqual(['a']);
        expect(out?.survivors.map(m => m.id)).toEqual(['u0', 'g0']);
    });

    it('deleting the last GM turn brings back a note it removed', () => {
        const msgs = [user('u1'), gm('g1', [note('a'), note('b')])];
        const out = rollbackNotebook(msgs, new Set(['g1']), [note('b')]);
        expect(out?.notebook.map(n => n.id)).toEqual(['a', 'b']);
    });

    it('deleting a middle turn removes only its added notes, here and in later stamps', () => {
        // g1 added b; g2 (kept) added c.
        const msgs = [user('u1'), gm('g1', [note('a')]), user('u2'), gm('g2', [note('a'), note('b')])];
        const out = rollbackNotebook(msgs, new Set(['g1']), [note('a'), note('b'), note('c')]);
        expect(out?.notebook.map(n => n.id)).toEqual(['a', 'c']);
        const g2 = out?.survivors.find(m => m.id === 'g2');
        expect(g2?.notebookBefore?.map(n => n.id)).toEqual(['a']);
    });
});
