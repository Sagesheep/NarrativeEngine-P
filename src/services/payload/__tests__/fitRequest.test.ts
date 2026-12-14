import { describe, expect, it } from 'vitest';
import type { AppSettings, ChatMessage, GameContext, PromptInjection } from '../../../types';
import type { OpenAIMessage } from '../../llm/llmService';
import { requestTokens, trimOldestHistory } from '../fitRequest';
import { buildPayload } from '../payloadBuilder';
import { applyInjections } from '../promptInjections';

const card: PromptInjection = {
    id: 'a', name: 'Reminder', content: 'Remember the rain. '.repeat(20), enabled: true,
    role: 'system', depth: 0, mode: 'message', triggers: ['reply', 'swipe', 'continue'],
};

describe('a full history stays inside the pre-send budget check', () => {
    it.each([[8192, 15], [8192, 50], [32000, 15], [32000, 50]])('limit %s, reply length %s', (contextLimit, repeats) => {
        const history = Array.from({ length: 800 }, (_, i): ChatMessage => ({
            id: String(i), role: i % 2 ? 'assistant' : 'user', timestamp: i,
            content: `${i} ${'the dark hall waits '.repeat(i % 2 ? repeats : 4)}`,
        }));
        const { messages } = buildPayload({
            settings: { contextLimit, presets: [] } as unknown as AppSettings,
            context: { promptInjections: [card] } as unknown as GameContext,
            history, userMessage: 'I go and check', npcLedger: [],
        } as unknown as Parameters<typeof buildPayload>[0]);
        const total = requestTokens(applyInjections(messages, [card], 'reply'));
        expect(total).toBeLessThanOrEqual(contextLimit);
        expect(total).toBeGreaterThan(contextLimit * 0.9);
    });
});

describe('trimOldestHistory', () => {
    const messages: OpenAIMessage[] = [
        { role: 'system', content: 'Rules' },
        { role: 'user', content: 'u1' },
        { role: 'assistant', content: '', tool_calls: [{ id: 't' }] },
        { role: 'tool', content: 'result', tool_call_id: 't' },
        { role: 'assistant', content: 'a1' },
        { role: 'system', content: 'Scene note' },
        { role: 'user', content: 'now' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'n' }] },
        { role: 'tool', content: 'live', tool_call_id: 'n' },
    ];
    it('returns the same array when nothing is over', () => {
        expect(trimOldestHistory(messages, 0, 'reply')).toBe(messages);
    });
    it('drops a tool result together with its call', () => {
        expect(trimOldestHistory(messages, 11, 'reply').map(m => m.content)).toEqual(['Rules', 'a1', 'Scene note', 'now', '', 'live']);
    });
    it('never drops system context or the current turn', () => {
        expect(trimOldestHistory(messages, 1e6, 'reply').map(m => m.content)).toEqual(['Rules', 'Scene note', 'now', '', 'live']);
    });
});
