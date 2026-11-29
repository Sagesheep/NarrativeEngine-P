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
import { clearLearnedOutputCaps, getLearnedOutputCap, parseOutputLimitError } from '../outputTokenLimit';

const OPENROUTER_ERR = '{"error":{"message":"No provider your routing settings allow for this model supports more than 32768 output tokens. Reduce max_tokens to 32768 or less, or allow another provider.","type":"invalid_request_error","code":"model_parameter_incompatible","param":"max_tokens"}}';

describe('parseOutputLimitError', () => {
    it('reads the OpenRouter limit', () => {
        expect(parseOutputLimitError(400, OPENROUTER_ERR, 52992)).toBe(32768);
    });
    it('reads the OpenAI limit, skipping the requested value', () => {
        const err = 'max_tokens is too large: 52992. This model supports at most 16384 completion tokens, whereas you provided 52992.';
        expect(parseOutputLimitError(400, err, 52992)).toBe(16384);
    });
    it('reads the DeepSeek range, ignoring its lower bound', () => {
        expect(parseOutputLimitError(400, 'Invalid max_tokens value, the valid range of max_tokens is [1, 8192]', 20000)).toBe(8192);
    });
    it('ignores errors that are not about output length', () => {
        expect(parseOutputLimitError(400, 'Invalid API key 12345', 52992)).toBeUndefined();
        expect(parseOutputLimitError(401, OPENROUTER_ERR, 52992)).toBeUndefined();
    });
    it('gives nothing when the named limit is not below what was asked', () => {
        expect(parseOutputLimitError(400, OPENROUTER_ERR, 32768)).toBeUndefined();
    });
});

describe('llmCall output-limit retry', () => {
    const provider = { endpoint: 'https://openrouter.ai/api/v1', modelName: 'gemma', apiKey: '', apiFormat: 'openai' } as EndpointConfig;
    const sent: number[] = [];

    beforeEach(() => {
        clearLearnedOutputCaps();
        sent.length = 0;
        vi.mocked(llmFetch).mockImplementation(async (_url, init) => {
            const max = JSON.parse(String(init?.body)).max_tokens as number;
            sent.push(max);
            if (max > 32768) return new Response(OPENROUTER_ERR, { status: 400 });
            return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 });
        });
    });
    afterEach(() => vi.mocked(llmFetch).mockReset());

    it('retries once at the named cap and remembers it', async () => {
        await expect(llmCall(provider, 'p', { maxTokens: 52992, thinkingEffort: 'off' })).resolves.toBe('ok');
        expect(sent).toEqual([52992, 32768]);
        expect(getLearnedOutputCap(provider.endpoint, provider.modelName)).toBe(32768);

        await llmCall(provider, 'p', { maxTokens: 52992, thinkingEffort: 'off' });
        expect(sent).toEqual([52992, 32768, 32768]);
    });

    it('does not touch a request already under the cap', async () => {
        await llmCall(provider, 'p', { maxTokens: 2000, thinkingEffort: 'off' });
        expect(sent).toEqual([2000]);
    });

    it('throws when the retry also fails', async () => {
        vi.mocked(llmFetch).mockImplementation(async (_url, init) => {
            sent.push(JSON.parse(String(init?.body)).max_tokens as number);
            return new Response(OPENROUTER_ERR, { status: 400 });
        });
        await expect(llmCall(provider, 'p', { maxTokens: 52992, thinkingEffort: 'off' })).rejects.toThrow(/LLM API error 400/);
        expect(sent).toEqual([52992, 32768]);
    });
});
