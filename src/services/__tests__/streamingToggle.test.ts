import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LLMProvider } from '../../types';

const state = vi.hoisted(() => ({
    activeCampaignId: null as string | null,
    context: { promptInjections: [] },
    settings: { storyTimeoutSeconds: 600, contextLimit: 8192, activePresetId: 'test', presets: [{ id: 'test' }] },
}));
vi.mock('../../store/useAppStore', () => ({ useAppStore: { getState: () => state } }));
vi.mock('../llm/llmFetch', () => ({ llmFetch: vi.fn() }));
vi.mock('../llm/llmRequestQueue', () => ({
    getQueueForEndpoint: () => ({ acquireSlot: async () => {}, releaseSlot: vi.fn(), onRateLimitHit: vi.fn() }),
}));
import { sendMessage } from '../llm/llmService';
import { llmFetch } from '../llm/llmFetch';
import { extractFullReply } from '../../utils/llmApiHelper';

const base = { id: 'p', label: 'P', endpoint: 'https://openrouter.ai/api/v1', modelName: 'm', apiKey: '', apiFormat: 'openai' } as LLMProvider;
afterEach(() => vi.clearAllMocks());

const sentBody = () => JSON.parse(vi.mocked(llmFetch).mock.calls[0][1]?.body as string);

describe('Enable Streaming toggle', () => {
    it('streams when the toggle is on or unset', async () => {
        vi.mocked(llmFetch).mockResolvedValue({ ok: true, body: new ReadableStream({ start(c) { c.close(); } }) } as Response);
        await sendMessage(base, [{ role: 'user', content: 'hi' }], vi.fn(), vi.fn(), vi.fn());
        expect(sentBody().stream).toBe(true);
    });

    it('sends stream:false and reads one JSON reply when off', async () => {
        vi.mocked(llmFetch).mockResolvedValue({
            ok: true,
            json: async () => ({ choices: [{ message: { content: 'The door creaks.', reasoning_content: 'think' } }] }),
        } as Response);
        const onChunk = vi.fn(), onDone = vi.fn(), onError = vi.fn(), onReasoning = vi.fn();
        await sendMessage({ ...base, streamingEnabled: false } as LLMProvider, [{ role: 'user', content: 'hi' }], onChunk, onDone, onError,
            undefined, undefined, undefined, undefined, undefined, onReasoning);
        const body = sentBody();
        expect(body.stream).toBe(false);
        expect(body.stream_options).toBeUndefined();
        expect(onError).not.toHaveBeenCalled();
        expect(onChunk).toHaveBeenCalledWith('The door creaks.');
        expect(onReasoning).toHaveBeenCalledWith('think');
        expect(onDone).toHaveBeenCalledWith('The door creaks.', undefined, 'think');
    });

    it('returns a tool call from a non-streamed reply', async () => {
        vi.mocked(llmFetch).mockResolvedValue({
            ok: true,
            json: async () => ({ choices: [{ message: { content: null, tool_calls: [{ id: 't1', function: { name: 'query_campaign_lore', arguments: '{"query":"x"}' } }] } }] }),
        } as Response);
        const onDone = vi.fn();
        await sendMessage({ ...base, streamingEnabled: false } as LLMProvider, [{ role: 'user', content: 'hi' }], vi.fn(), onDone, vi.fn(), [{}]);
        expect(onDone).toHaveBeenCalledWith('', { id: 't1', name: 'query_campaign_lore', arguments: '{"query":"x"}' }, undefined);
    });
});

describe('extractFullReply', () => {
    it('reads Claude text, thinking and tool_use blocks', () => {
        const r = extractFullReply({ content: [
            { type: 'thinking', thinking: 'hmm' },
            { type: 'text', text: 'Hello' },
            { type: 'tool_use', id: 'c1', name: 'roll', input: { die: 20 } },
        ] }, { ...base, apiFormat: 'claude' });
        expect(r).toEqual({ text: 'Hello', reasoning: 'hmm', toolCall: { id: 'c1', name: 'roll', arguments: '{"die":20}' } });
    });

    it('reads Gemini parts, keeping thoughts apart', () => {
        const r = extractFullReply({ candidates: [{ content: { parts: [{ text: 'plan', thought: true }, { text: 'A' }, { text: 'B' }] } }] },
            { ...base, apiFormat: 'gemini' });
        expect(r.text).toBe('AB');
        expect(r.reasoning).toBe('plan');
    });

    it('reads Ollama message and thinking', () => {
        const r = extractFullReply({ message: { content: 'ok', thinking: 't' } }, { ...base, apiFormat: 'ollama' });
        expect(r).toMatchObject({ text: 'ok', reasoning: 't' });
    });
});
