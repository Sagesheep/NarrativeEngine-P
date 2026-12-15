import { afterEach, describe, expect, it, vi } from 'vitest';

// Real timers on a scaled-down clock (100 ms here stands for 1 s): the call path
// has awaits that fake timers do not drive. Gaps are kept wide for coarse timers.
const answers: { delayMs: number; body: unknown }[] = [];
const sent: string[] = [];
vi.mock('../../services/llm/llmFetch', () => ({
    llmFetch: vi.fn((_url: string, init?: RequestInit) => {
        sent.push(String(init?.body));
        const next = answers.shift()!;
        return new Promise<Response>((resolve, reject) => {
            const timer = setTimeout(() => resolve(new Response(JSON.stringify(next.body), { status: 200 })), next.delayMs);
            init?.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('aborted')); });
        });
    }),
}));

import { llmCall, UtilityTimeoutError } from '../llmCall';
import type { EndpointConfig } from '../../types';

const provider = { endpoint: 'https://api.example.test/v1', apiKey: 'k', modelName: 'glm-flash' } as unknown as EndpointConfig;

// A reply that spent its whole budget on reasoning: empty, stopped for length.
const cutOff = { choices: [{ message: { content: '' }, finish_reason: 'length' }], usage: { completion_tokens_details: { reasoning_tokens: 60 } } };
const answered = { choices: [{ message: { content: '[1]' }, finish_reason: 'stop' }] };

afterEach(() => {
    answers.length = 0;
    sent.length = 0;
    vi.restoreAllMocks();
});

describe('llmCall retry deadline', () => {
    it('gives the retry of a cut-off reply its own deadline, not what the first try left', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        // First try uses most of its 500 ms; the retry needs 600 ms more. Under the
        // old rule the retry was cancelled at the 500 ms mark.
        answers.push({ delayMs: 300, body: cutOff }, { delayMs: 600, body: answered });
        const out = await llmCall(provider, 'pick', { maxTokens: 60, trackingLabel: 'retry-deadline-test', timeoutMs: 500, retryTimeoutMs: 1500 });
        expect(out).toBe('[1]');
        expect(sent).toHaveLength(2);
    });

    it('still times out a retry that runs past its own deadline', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        answers.push({ delayMs: 100, body: cutOff }, { delayMs: 5000, body: answered });
        const startedAt = Date.now();
        await expect(llmCall(provider, 'pick', { maxTokens: 60, trackingLabel: 'retry-deadline-test', timeoutMs: 500, retryTimeoutMs: 800 }))
            .rejects.toBeInstanceOf(UtilityTimeoutError);
        expect(Date.now() - startedAt).toBeLessThan(2500);
    });

    it('without retryTimeoutMs, gives the retry a fresh timeoutMs', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        answers.push({ delayMs: 300, body: cutOff }, { delayMs: 400, body: answered });
        const out = await llmCall(provider, 'pick', { maxTokens: 60, trackingLabel: 'retry-deadline-test', timeoutMs: 500 });
        expect(out).toBe('[1]');
    });
});

describe('llmCall timeout retry', () => {
    const ask = (opts: Record<string, unknown> = {}) =>
        llmCall(provider, 'pick', { maxTokens: 60, trackingLabel: 'timeout-retry-test', timeoutMs: 200, ...opts });

    it('asks again after a timeout when the call allows it', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        answers.push({ delayMs: 5000, body: answered }, { delayMs: 10, body: answered });
        expect(await ask({ timeoutRetries: 1 })).toBe('[1]');
        expect(sent).toHaveLength(2);
    });

    it('gives up after the allowed retry', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        answers.push({ delayMs: 5000, body: answered }, { delayMs: 5000, body: answered }, { delayMs: 10, body: answered });
        await expect(ask({ timeoutRetries: 1 })).rejects.toBeInstanceOf(UtilityTimeoutError);
        expect(sent).toHaveLength(2);
    });

    it('does not ask again by default', async () => {
        answers.push({ delayMs: 5000, body: answered }, { delayMs: 10, body: answered });
        await expect(ask()).rejects.toBeInstanceOf(UtilityTimeoutError);
        expect(sent).toHaveLength(1);
    });

    it('does not ask a third time when the cut-off retry was the one that timed out', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        answers.push({ delayMs: 10, body: cutOff }, { delayMs: 5000, body: answered }, { delayMs: 10, body: answered });
        await expect(ask({ timeoutRetries: 1, retryTimeoutMs: 200 })).rejects.toBeInstanceOf(UtilityTimeoutError);
        expect(sent).toHaveLength(2);
    });
});
