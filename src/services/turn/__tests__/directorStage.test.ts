/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../utils/llmCall', () => ({ llmCall: vi.fn(), UtilityTimeoutError: class extends Error {} }));

import { llmCall } from '../../../utils/llmCall';
import { clearDirectorBriefCache } from '../directorBrief';
import { runDirectorStage } from '../turnStages';

const mockLlm = vi.mocked(llmCall);
const npc = (id: string, name: string) => ({ id, name, aliases: '', faction: '', storyRelevance: '', pcRelation: 0 });

function run(moduleEnabled: Record<string, boolean> = {}) {
    const ctx = { finalInput: 'I look for Helena.\n[DICE OUTCOMES: X]', historyInput: 'I look for Helena.', locationLedger: [] } as any;
    const state = {
        settings: { aiTier: 'pro', moduleEnabled },
        context: { playerCharacter: { ...npc('old', 'Grey Holmes') } },
        provider: { modelName: 'm' },
        messages: [
            { id: '1', role: 'assistant', content: 'A.', timestamp: 1, directorBrief: 'WRITER BRIEF\n- [MOVE: PRESS] Duskbane waits.' },
            { id: '2', role: 'user', content: 'x', timestamp: 2 },
            ...['B.', 'C.', 'D.'].map((content, i) => ({ id: `g${i}`, role: 'assistant', content, timestamp: 3 + i })),
        ],
        npcLedger: [npc('grey', 'Grey Holmes'), npc('rin', 'Rin Holmes'), npc('hel', 'Helena Broadmarsh'), npc('far', 'Cao Cao')],
        onStageNpcIds: ['grey', 'rin'],
        archiveIndex: [{ sceneId: '007', definition: 'A letter arrives.', tags: { tense: 2 }, hooks: [{ id: 'h', type: 'debt', with: ['Helena Broadmarsh'], what: 'Grey owes her the truth.', status: 'open' }] }],
        chapters: [],
        activeCampaignId: 'c',
    } as any;
    return runDirectorStage(ctx, state, {} as any, new AbortController()).then(() => ctx);
}

describe('runDirectorStage — flow director', () => {
    beforeEach(() => { vi.clearAllMocks(); clearDirectorBriefCache(); });

    it('gives the Director the rhythm, threads, past moves and scene, and keeps the PC out of the NPC list', async () => {
        mockLlm.mockResolvedValue('WRITER BRIEF\n- [MOVE: HOLD] Let Rin sit with it.');
        const ctx = await run();
        const prompt = mockLlm.mock.calls[0][1] as string;
        expect(prompt).toContain('- Scene 007 [tense 2]: A letter arrives.');
        expect(prompt).toContain('Grey owes her the truth.');
        expect(prompt).toContain('- [MOVE: PRESS] Duskbane waits.');
        expect(prompt).toContain('<player_character>\nGrey Holmes\n</player_character>');
        const npcs = prompt.slice(prompt.indexOf('<active_npcs>'), prompt.indexOf('</active_npcs>'));
        expect(npcs).toContain('- Rin Holmes');
        expect(npcs).toContain('- Helena Broadmarsh');
        expect(npcs).not.toContain('Grey Holmes');
        expect(npcs).not.toContain('Cao Cao');
        expect(prompt).toContain('STRENGTH: LIGHT.');
        expect(ctx.directorBrief).toContain('Let Rin sit with it.');
    });

    it('sends the Bold rule only when the player turned it on', async () => {
        mockLlm.mockResolvedValue('WRITER BRIEF\n- [MOVE: HOLD] x');
        await run({ directorBold: true });
        expect(mockLlm.mock.calls[0][1]).toContain('STRENGTH: BOLD.');
    });

    it('lets the watchdog speak when the Director asks for nothing', async () => {
        mockLlm.mockResolvedValue('WRITER BRIEF\n- [SUGGESTION] Proceed naturally.');
        const ctx = await run();
        expect(ctx.directorBrief).toBeUndefined();
        expect(ctx.watchdogNudge).toContain('STAGE NOTE');
    });
});
