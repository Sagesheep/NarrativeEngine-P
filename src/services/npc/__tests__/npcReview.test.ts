import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runNPCReview } from '../npcReview';
import { llmCall } from '../../../utils/llmCall';
import type { EndpointConfig, NPCEntry } from '../../../types';

vi.mock('../../../utils/llmCall', () => ({ llmCall: vi.fn() }));
vi.mock('../../prompts/promptRegistry', () => ({ renderPrompt: () => 'Review' }));

const mockLlmCall = vi.mocked(llmCall);
const provider = {} as EndpointConfig;
const npc = (storyRelevance: string) => ({
    id: 'npc1', name: 'Aldric', storyRelevance,
} as NPCEntry);

beforeEach(() => mockLlmCall.mockReset());

describe('runNPCReview text shortening', () => {
    it.each([
        ['short', 'short text', 'short text'],
        ['whitespace', '  first\n second  ', 'first second'],
        ['at limit', 'a'.repeat(80), 'a'.repeat(80)],
        ['over limit', 'a'.repeat(81), 'a'.repeat(80) + '…'],
        ['long', 'a'.repeat(10000), 'a'.repeat(80) + '…'],
        ['split pair', 'a'.repeat(79) + '😀xyz', 'a'.repeat(79) + '…'],
        ['whole pair', 'a'.repeat(78) + '😀xyz', 'a'.repeat(78) + '😀…'],
        ['pair at end', 'a'.repeat(78) + '😀', 'a'.repeat(78) + '😀'],
    ])('formats relevance: %s', async (_label, input, expected) => {
        mockLlmCall.mockResolvedValueOnce('{"notNpc":[]}');
        await runNPCReview([npc(input)], provider, { cancelled: false }, () => {});
        const prompt = mockLlmCall.mock.calls[0][1];
        expect(prompt.split('\n').find(line => line.startsWith('npc1 | ')))
            .toBe(`npc1 | Aldric | ${expected}`);
    });

    it.each([
        ['short', 'brief', 'brief'],
        ['at limit', 'b'.repeat(60), 'b'.repeat(60)],
        ['over limit', 'b'.repeat(61), 'b'.repeat(60) + '…'],
        ['long', 'b'.repeat(10000), 'b'.repeat(60) + '…'],
        ['split pair', 'b'.repeat(59) + '😀xyz', 'b'.repeat(59) + '…'],
        ['whole pair', 'b'.repeat(58) + '😀xyz', 'b'.repeat(58) + '😀…'],
        ['empty fallback', '', 'not a named character'],
    ])('formats reason: %s', async (_label, reason, expected) => {
        mockLlmCall.mockResolvedValueOnce(JSON.stringify({ notNpc: [{ id: 'npc1', reason }] }));
        const result = await runNPCReview([npc('short')], provider, { cancelled: false }, () => {});
        expect(result.candidates).toEqual([{ id: 'npc1', name: 'Aldric', reason: expected }]);
    });
});
