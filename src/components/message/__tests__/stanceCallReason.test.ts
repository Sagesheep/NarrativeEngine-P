import { describe, expect, it } from 'vitest';
import type { RelationshipStance } from '../../../types';
import { stanceNoCallReason } from '../stanceCallReason';

function entry(over: Partial<RelationshipStance> = {}): RelationshipStance {
    return {
        npcId: 'n1', npcName: 'Rin', targetName: 'Kael', sceneId: '004', sceneKey: 'k',
        statuses: 'ok', nonNegotiables: 'none', tier: 'cheap', tierScore: 0,
        clashCount: 0, pinCount: 0, forcedDeep: false, topRecords: [],
        ...over,
    };
}

const slots = { wantsNow: 'a', hiding: 'b', wont: 'c', inTension: [], believes: 'd', manner: 'e', strain: 'f', considered: [], readRoomAs: 'g' };

describe('stanceNoCallReason', () => {
    it('is null when the stance came back', () => {
        const deep = entry({ tier: 'deep', stance: slots });
        expect(stanceNoCallReason(deep, [deep])).toBeNull();
    });

    it('blames the tier when no NPC got a deep slot', () => {
        const a = entry();
        expect(stanceNoCallReason(a, [a])).toMatch(/no deep slots \(Lite\)/);
    });

    it('says the NPC was outranked when others took the slots', () => {
        const cheap = entry({ npcId: 'n2', clashCount: 1, tierScore: 1.5 });
        const deep = entry({ tier: 'deep', tierScore: 3, stance: slots });
        expect(stanceNoCallReason(cheap, [deep, cheap])).toMatch(/1 deep slot went to other NPCs; its score \(1\.50\) was lower/);
    });

    it('names the missing memories when the score is empty', () => {
        const cheap = entry({ npcId: 'n2' });
        const deep = entry({ tier: 'deep', stance: slots });
        expect(stanceNoCallReason(cheap, [deep, cheap])).toMatch(/no clashing or pinned memories with Kael/);
    });

    it('points at the faults when a deep call was dropped', () => {
        const deep = entry({ tier: 'deep' });
        expect(stanceNoCallReason(deep, [deep], [{ sceneId: '004', message: 'stance dropped — call failed' }]))
            .toMatch(/see the faults above/);
        expect(stanceNoCallReason(deep, [deep])).toMatch(/no utility model is set/);
    });
});
