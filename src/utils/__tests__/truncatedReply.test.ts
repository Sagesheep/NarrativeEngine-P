import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EndpointConfig } from '../../types';

vi.mock('../../services/llm/llmFetch', () => ({ llmFetch: vi.fn() }));
vi.mock('../../services/llm/llmRequestQueue', () => ({
    getQueueForEndpoint: () => ({
        acquireSlot: async () => {},
        releaseSlot: vi.fn(),
        onRateLimitHit: vi.fn(),
    }),
}));
vi.mock('../../services/llm/cacheTelemetry', () => ({ recordCacheUsage: vi.fn() }));

import { llmFetch } from '../../services/llm/llmFetch';
import { llmCall } from '../llmCall';
import { clearLearnedOutputCaps } from '../outputTokenLimit';
import { planTruncationRetry, readReplyFinish } from '../truncatedReply';
import { clearHistory, getCallHistory } from '../../services/llm/utilityCallTracker';

const NANOGPT_NOTICE = 'The model used the whole max_tokens budget on reasoning and stopped before writing a response. Raise max_tokens or lower the reasoning effort.';

/** The reply from the incident: all reasoning, no content, stopped at the cap. */
function starvedReply() {
    return {
        choices: [{ finish_reason: 'length', message: { content: '', reasoning: 'Wilk wróci wieczorem... Event 1: Wilk hires Mina' } }],
        usage: { completion_tokens: 2000, completion_tokens_details: { reasoning_tokens: 2000 } },
        x_nanogpt_notice: NANOGPT_NOTICE,
    };
}
const okReply = (content: string) => ({ choices: [{ finish_reason: 'stop', message: { content } }] });

describe('readReplyFinish', () => {
    it('reads an OpenAI-style reply starved by reasoning', () => {
        expect(readReplyFinish(starvedReply(), 'openai')).toMatchObject({
            truncated: true, reason: 'length', reasoned: true, reasoningTokens: 2000, notice: NANOGPT_NOTICE,
        });
    });
    it('reads Claude, Gemini and Ollama stops', () => {
        expect(readReplyFinish({ stop_reason: 'max_tokens', content: [{ type: 'thinking' }] }, 'claude')).toMatchObject({ truncated: true, reasoned: true });
        expect(readReplyFinish({ stop_reason: 'end_turn', content: [] }, 'claude').truncated).toBe(false);
        expect(readReplyFinish({ candidates: [{ finishReason: 'MAX_TOKENS' }], usageMetadata: { thoughtsTokenCount: 900 } }, 'gemini')).toMatchObject({ truncated: true, reasoned: true });
        expect(readReplyFinish({ done_reason: 'length', message: { content: 'x' } }, 'ollama')).toMatchObject({ truncated: true, reasoned: false });
    });
    it('treats a normal stop as complete', () => {
        expect(readReplyFinish(okReply('{}'), 'openai').truncated).toBe(false);
        expect(readReplyFinish(null, 'openai').truncated).toBe(false);
    });
});

describe('planTruncationRetry', () => {
    const finish = { truncated: true, reasoned: true };
    it('raises the budget and lowers effort when an "off" call reasoned anyway', () => {
        expect(planTruncationRetry({ finish, content: '', sentMaxTokens: 2000, effort: 'off' }))
            .toEqual({ maxTokens: 6096, thinkingEffort: 'low' });
    });
    it('leaves a tiny deliberate cap alone when it produced text', () => {
        expect(planTruncationRetry({ finish: { truncated: true, reasoned: false }, content: 'high', sentMaxTokens: 20, effort: 'off' })).toBeUndefined();
    });
    it('still retries a tiny cap that came back empty', () => {
        expect(planTruncationRetry({ finish: { truncated: true, reasoned: false }, content: '', sentMaxTokens: 20, effort: 'off' }))
            .toEqual({ maxTokens: 4116, thinkingEffort: 'off' });
    });
    it('stays within the ceiling and gives up when nothing would change', () => {
        expect(planTruncationRetry({ finish: { truncated: true, reasoned: false }, content: 'x', sentMaxTokens: 32768, effort: 'off' })).toBeUndefined();
        expect(planTruncationRetry({ finish, content: '', sentMaxTokens: 8192, effort: 'high', ceiling: 8192 }))
            .toEqual({ maxTokens: 8192, thinkingEffort: 'low' });
    });
    it('does nothing for a complete reply', () => {
        expect(planTruncationRetry({ finish: { truncated: false, reasoned: true }, content: '', sentMaxTokens: 2000, effort: 'off' })).toBeUndefined();
    });
});

describe('llmCall truncation retry', () => {
    const provider = { endpoint: 'https://nano-gpt.com/api/v1', modelName: 'glm-thinking', apiKey: '', apiFormat: 'openai' } as EndpointConfig;
    const sent: Record<string, unknown>[] = [];
    let warn: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        clearLearnedOutputCaps();
        clearHistory();
        sent.length = 0;
        warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    });
    afterEach(() => {
        vi.mocked(llmFetch).mockReset();
        warn.mockRestore();
    });

    const replies = (...bodies: unknown[]) => vi.mocked(llmFetch).mockImplementation(async (_url, init) => {
        sent.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify(bodies[Math.min(sent.length - 1, bodies.length - 1)]), { status: 200 });
    });

    it('retries a reasoning-starved reply with more room and low effort', async () => {
        replies(starvedReply(), okReply('{"events":[]}'));
        await expect(llmCall(provider, 'p', { maxTokens: 2000, thinkingEffort: 'off' })).resolves.toBe('{"events":[]}');
        expect(sent).toHaveLength(2);
        expect(sent[0].max_tokens).toBe(2000);
        expect(sent[0].reasoning_effort).toBeUndefined();
        // The plan's 6096, or more once buildChatBody adds the low-effort thinking reserve.
        expect(sent[1].max_tokens as number).toBeGreaterThanOrEqual(6096);
        expect(sent[1].reasoning_effort).toBe('low');
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('returned no answer after spending the budget on reasoning'));
    });

    it('retries only once, then warns and returns what came back', async () => {
        replies(starvedReply());
        await expect(llmCall(provider, 'p', { maxTokens: 2000, thinkingEffort: 'off' })).resolves.toBe('');
        expect(sent).toHaveLength(2);
        expect(warn).toHaveBeenLastCalledWith(expect.stringContaining('The retry was cut off too'));
    });

    it('does not retry a complete reply', async () => {
        replies(okReply('fine'));
        await expect(llmCall(provider, 'p', { maxTokens: 2000, thinkingEffort: 'off' })).resolves.toBe('fine');
        expect(sent).toHaveLength(1);
        expect(warn).not.toHaveBeenCalled();
    });

    it('records the warning on the tracked call', async () => {
        replies(starvedReply(), okReply('{}'));
        await llmCall(provider, 'p', { maxTokens: 2000, thinkingEffort: 'off', trackingLabel: 'scene-event-extract', timeoutMs: 60_000 });
        const [record] = getCallHistory();
        expect(record.label).toBe('scene-event-extract');
        expect(record.status).toBe('success');
        expect(record.warnings).toHaveLength(1);
        expect(record.warnings?.[0]).toContain(NANOGPT_NOTICE);
    });
});
