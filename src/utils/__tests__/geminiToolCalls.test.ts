import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EndpointConfig } from '../../types';

vi.mock('../../services/llm/llmFetch', () => ({ llmFetch: vi.fn() }));
import { llmFetch } from '../../services/llm/llmFetch';
import { buildChatBody, extractFullReply, extractStreamToolCall } from '../llmApiHelper';
import { llmCall } from '../llmCall';

const gemini = (modelName: string): EndpointConfig => ({
    endpoint: 'https://generativelanguage.googleapis.com/v1beta', modelName, apiKey: 'k', apiFormat: 'gemini',
});
const history = (signature?: string) => [
    { role: 'user', content: 'I climb.' },
    {
        role: 'assistant', content: '',
        tool_calls: [{ id: 'c1', type: 'function', function: { name: 'roll_dice', arguments: '{"dice":"1d20"}' }, ...(signature ? { thought_signature: signature } : {}) }],
    },
    { role: 'tool', content: '17', tool_call_id: 'c1', name: 'roll_dice' },
    { role: 'user', content: 'We race down the stairs.' },
];
type Content = { role: string; parts: Record<string, unknown>[] };
const contentsOf = (model: string, messages: Parameters<typeof buildChatBody>[1]) =>
    buildChatBody(gemini(model), messages).contents as Content[];

afterEach(() => vi.clearAllMocks());

describe('Gemini tool calls', () => {
    it('sends only the roles user and model', () => {
        const contents = contentsOf('gemini-2.5-flash', history());
        expect(contents.map(c => c.role)).toEqual(['user', 'model', 'user', 'user']);
        expect(contents[2].parts).toEqual([{ functionResponse: { name: 'roll_dice', response: { content: '17' } } }]);
    });

    it('names a result from its call when the message has no name', () => {
        const messages = history().map(m => m.role === 'tool' ? { role: 'tool', content: '17', tool_call_id: 'c1' } : m);
        expect(contentsOf('gemini-2.5-flash', messages)[2].parts[0]).toMatchObject({ functionResponse: { name: 'roll_dice' } });
    });

    it('returns the signature a call came with', () => {
        expect(contentsOf('gemini-3-flash-preview', history('sig'))[1].parts[0].thoughtSignature).toBe('sig');
    });

    it('sends the documented stand-in only to models that require a signature', () => {
        for (const model of ['gemini-3-flash-preview', 'gemini-flash-latest']) {
            expect(contentsOf(model, history())[1].parts[0].thoughtSignature).toBe('skip_thought_signature_validator');
        }
        for (const model of ['gemini-2.5-flash', 'gemini-2.0-flash']) {
            expect(contentsOf(model, history())[1].parts[0]).not.toHaveProperty('thoughtSignature');
        }
    });

    it('drops a message with no parts', () => {
        expect(contentsOf('gemini-2.5-flash', [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: '' }])).toHaveLength(1);
    });

    it('reads the signature from streamed and whole replies', () => {
        const data = { candidates: [{ content: { parts: [{ functionCall: { name: 'roll_dice', args: {} }, thoughtSignature: 'sig' }] } }] };
        expect(extractStreamToolCall(data, gemini('gemini-3-flash-preview'))?.thoughtSignature).toBe('sig');
        expect(extractFullReply(data, gemini('gemini-3-flash-preview')).toolCall?.thoughtSignature).toBe('sig');
    });

    it('keeps the signature out of other providers\' requests', () => {
        const body = buildChatBody({ endpoint: 'https://api.openai.com/v1', modelName: 'm', apiKey: '', apiFormat: 'openai' }, history('sig'));
        expect(JSON.stringify(body)).not.toContain('thought_signature');
        expect(JSON.stringify(body)).toContain('roll_dice');
    });
});

describe('Gemini utility calls', () => {
    it('puts temperature in generationConfig, not at the top level', async () => {
        vi.mocked(llmFetch).mockResolvedValue({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] }) } as Response);
        await llmCall(gemini('gemini-2.5-flash'), 'Rank these.', { temperature: 0.1, maxTokens: 500 });
        const body = JSON.parse(vi.mocked(llmFetch).mock.calls[0][1]?.body as string);
        expect(body).not.toHaveProperty('temperature');
        expect(body.generationConfig).toMatchObject({ temperature: 0.1 });
        expect(body.generationConfig.maxOutputTokens).toBeGreaterThanOrEqual(500);
    });
});
