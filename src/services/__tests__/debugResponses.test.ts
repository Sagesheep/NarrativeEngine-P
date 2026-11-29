import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EndpointConfig } from '../../types';

const state = vi.hoisted(() => ({ settings: { debugMode: true, storyTimeoutSeconds: 900 } }));
vi.mock('../../store/useAppStore', () => ({ useAppStore: { getState: () => state } }));
vi.mock('../llm/llmRequestQueue', () => ({
    getQueueForEndpoint: () => ({ acquireSlot: async () => {}, releaseSlot: vi.fn(), onRateLimitHit: vi.fn() }),
}));
vi.mock('../llm/cacheTelemetry', () => ({ recordCacheUsage: vi.fn() }));

import { llmFetch } from '../llm/llmFetch';
import { sendMessage, formatDebugResponse } from '../llm/llmService';
import { clearHistory, getCallHistory, startUtilityCall, MAX_DEBUG_RESPONSE_CHARS } from '../llm/utilityCallTracker';

const provider = { endpoint: 'http://localhost/v1', modelName: 'test', apiKey: '', apiFormat: 'openai' } as EndpointConfig;
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

function sseResponse(lines: string[]): Response {
    const body = new ReadableStream<Uint8Array>({
        start(c) {
            for (const line of lines) c.enqueue(new TextEncoder().encode(`data: ${line}\n\n`));
            c.close();
        },
    });
    return new Response(body, { status: 200 });
}

beforeEach(() => {
    state.settings.debugMode = true;
    clearHistory();
});
afterEach(() => {
    vi.unstubAllGlobals();
});

describe('call tracker responses', () => {
    it('pairs each response with its request, even after the call settled', () => {
        const handle = startUtilityCall('pair', 'ep', 60_000);
        const first = handle.recordRequestBody('{"try":1}');
        const second = handle.recordRequestBody('{"try":2}');
        handle.recordResponseBody(first, 'one');
        handle.settleSuccess();
        handle.recordResponseBody(second, 'two');
        const call = getCallHistory().find(c => c.label === 'pair')!;
        expect(call.sentRequests).toEqual(['{"try":1}', '{"try":2}']);
        expect(call.receivedResponses).toEqual(['one', 'two']);
    });

    it('caps a huge response', () => {
        const handle = startUtilityCall('big', 'ep', 60_000);
        const index = handle.recordRequestBody('{}');
        handle.recordResponseBody(index, 'x'.repeat(MAX_DEBUG_RESPONSE_CHARS + 10));
        handle.settleSuccess();
        const response = getCallHistory().find(c => c.label === 'big')!.receivedResponses![0]!;
        expect(response.length).toBeLessThan(MAX_DEBUG_RESPONSE_CHARS + 100);
        expect(response).toContain('[truncated: 10 more characters]');
    });
});

describe('llmFetch debug capture', () => {
    it('records the raw reply without consuming the caller\'s body', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response('{"choices":[{"message":{"content":"hi"}}]}', { status: 200 })));
        const handle = startUtilityCall('picker', 'ep', 60_000);
        const res = await llmFetch('http://x', { method: 'POST', body: '{"q":1}' }, handle);
        expect(await res.json()).toEqual({ choices: [{ message: { content: 'hi' } }] });
        handle.settleSuccess();
        await flush();
        const call = getCallHistory().find(c => c.label === 'picker')!;
        expect(call.receivedResponses![0]).toContain('"content": "hi"');
    });

    it('records error bodies too', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response('rate limited', { status: 429 })));
        const handle = startUtilityCall('err', 'ep', 60_000);
        await llmFetch('http://x', { method: 'POST', body: '{}' }, handle);
        handle.settleError('error');
        await flush();
        expect(getCallHistory().find(c => c.label === 'err')!.receivedResponses).toEqual(['rate limited']);
    });

    it('records nothing when debug mode is off', async () => {
        state.settings.debugMode = false;
        vi.stubGlobal('fetch', vi.fn(async () => new Response('secret', { status: 200 })));
        const handle = startUtilityCall('off', 'ep', 60_000);
        await llmFetch('http://x', { method: 'POST', body: '{}' }, handle);
        handle.settleSuccess();
        await flush();
        const call = getCallHistory().find(c => c.label === 'off')!;
        expect(call.sentRequests).toBeUndefined();
        expect(call.receivedResponses).toBeUndefined();
    });
});

describe('streamed replies', () => {
    const stream = () => sseResponse([
        '{"choices":[{"delta":{"reasoning_content":"thinking"}}]}',
        '{"choices":[{"delta":{"content":"Hello "}}]}',
        '{"choices":[{"delta":{"content":"there"}}]}',
        '[DONE]',
    ]);

    it('records the assembled text on the tracker', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => stream()));
        await new Promise<void>((resolve, reject) => sendMessage(provider, [], () => {}, () => resolve(), reject, undefined, undefined, undefined, undefined, 'recall-picker'));
        const call = getCallHistory().find(c => c.label === 'recall-picker')!;
        expect(call.receivedResponses).toEqual(['[reasoning]\nthinking\n\n[content]\nHello there']);
    });

    it('hands the text to onResponseBody when the caller captures requests itself', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => stream()));
        const onResponse = vi.fn();
        await new Promise<void>((resolve, reject) => sendMessage(provider, [], () => {}, () => resolve(), reject, undefined, undefined, undefined, undefined, 'story-generation', undefined, vi.fn(), onResponse));
        expect(onResponse).toHaveBeenCalledWith('[reasoning]\nthinking\n\n[content]\nHello there');
        expect(getCallHistory().find(c => c.label === 'story-generation')!.receivedResponses).toBeUndefined();
    });

    it('formats tool calls and errors', () => {
        expect(formatDebugResponse({ text: '', toolCall: { name: 'roll_dice', arguments: '{"n":1}' } })).toBe('[tool call] roll_dice\n{"n":1}');
        expect(formatDebugResponse({ text: 'par', error: 'Stopped' })).toBe('[content]\npar\n\n[error]\nStopped');
        expect(formatDebugResponse({ text: '' })).toBe('[content]\n(empty)');
    });
});
