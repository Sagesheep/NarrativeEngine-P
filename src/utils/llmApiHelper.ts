import type { EndpointConfig, ProviderConfig, ApiFormat, SamplingConfig, ThinkingEffort } from '../types';

type AnyProvider = EndpointConfig | ProviderConfig;

type ClaudeSystemBlock = { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } };

// WO-09c: local content-block type for Claude text/tool_use/tool_result blocks
// carrying an optional cache_control marker. Kept local so unrelated public
// types are not widened.
type ClaudeContentBlock = { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }
    | { type: 'tool_use'; id: string; name: string; input: unknown; cache_control?: { type: 'ephemeral' } }
    | { type: 'tool_result'; tool_use_id: string; content: string; cache_control?: { type: 'ephemeral' } };

const OPENAI_EFFORT_MAP: Record<ThinkingEffort, string | undefined> = {
    off: undefined, low: 'low', medium: 'medium', high: 'high', max: 'high'
};
// DeepSeek's own API accepts `max` (verified 2026-10-01 against deepseek-v4-flash).
const DEEPSEEK_EFFORT_MAP: Record<ThinkingEffort, string | undefined> = {
    off: undefined, low: 'low', medium: 'medium', high: 'high', max: 'max'
};
const CLAUDE_BUDGET_MAP: Record<ThinkingEffort, number | undefined> = {
    off: undefined, low: 1024, medium: 4096, high: 8192, max: 16384
};
const GEMINI_LEVEL_MAP: Record<ThinkingEffort, number | undefined> = {
    off: undefined, low: 512, medium: 2048, high: 4096, max: 8192
};
const OPENAI_THINKING_RESERVE: Record<ThinkingEffort, number> = {
    off: 0, low: 4096, medium: 8192, high: 16384, max: 32768,
};

export function withThinkingReserve(
    format: ApiFormat,
    effort: ThinkingEffort | undefined,
    answerTokens: number,
    declaredCeiling: number | undefined,
): number {
    if (!effort || effort === 'off' || format === 'ollama') return answerTokens;

    const exactBudget = format === 'claude'
        ? CLAUDE_BUDGET_MAP[effort]
        : format === 'gemini'
            ? GEMINI_LEVEL_MAP[effort]
            : undefined;
    if (exactBudget !== undefined) return answerTokens + exactBudget;

    const reserve = OPENAI_THINKING_RESERVE[effort];
    const ceiling = typeof declaredCeiling === 'number'
        && Number.isFinite(declaredCeiling)
        && declaredCeiling > 0
        ? declaredCeiling
        : 8192;
    return Math.max(answerTokens, Math.min(answerTokens + reserve, ceiling));
}

export function getApiFormat(provider: AnyProvider): ApiFormat {
    return (provider as EndpointConfig).apiFormat || 'openai';
}

/** The host that sells service tiers behind this endpoint, if any. */
export function serviceTierHostOf(endpoint: string): 'nanogpt' | 'openrouter' | undefined {
    try {
        const { hostname } = new URL(endpoint.trim());
        if (hostname === 'nano-gpt.com' || hostname.endsWith('.nano-gpt.com')) return 'nanogpt';
        if (hostname === 'openrouter.ai' || hostname.endsWith('.openrouter.ai')) return 'openrouter';
    } catch { /* invalid URL */ }
    return undefined;
}

/** Whether this provider can take a service tier: an OpenAI-style body on NanoGPT or OpenRouter. */
export function supportsServiceTier(provider: AnyProvider): boolean {
    const format = getApiFormat(provider);
    return (format === 'openai' || format === 'openrouter') && serviceTierHostOf(provider.endpoint) !== undefined;
}

/**
 * The `service_tier` value for this provider, or undefined to send none.
 * NanoGPT calls priority `fast` (`priority` is its legacy alias); OpenRouter
 * calls it `priority`. Both route a tiered request only to providers that offer it.
 */
export function serviceTierFor(provider: AnyProvider): string | undefined {
    const tier = (provider as EndpointConfig).serviceTier;
    if (!tier || !supportsServiceTier(provider)) return undefined;
    if (serviceTierHostOf(provider.endpoint) === 'nanogpt') return tier === 'priority' ? 'fast' : 'flex';
    return tier;
}

function isBareHost(url: string): boolean {
    try {
        return new URL(url).pathname.replace(/\/+$/, '') === '';
    } catch {
        const pathPart = url.replace(/^https?:\/\/[^/]+/, '').replace(/\/+$/, '');
        return pathPart === '';
    }
}

export function detectFormatFromEndpoint(endpoint: string): ApiFormat | null {
    try {
        const { hostname } = new URL(endpoint);
        if (hostname.includes('api.anthropic.com')) return 'claude';
        if (hostname.includes('generativelanguage.googleapis.com')) return 'gemini';
        if (/^(localhost|127\.0\.0\.1):11434$/.test(hostname)) return 'ollama';
    } catch { /* invalid URL */ }
    return null;
}

export function getBaseUrl(provider: AnyProvider): string {
    let base = provider.endpoint.replace(/\/+$/, '');
    const format = getApiFormat(provider);
    if ((format === 'openai' || format === 'claude') && isBareHost(base)) {
        base += '/v1';
    }
    return base;
}

export function getChatUrl(provider: AnyProvider, options?: { stream?: boolean }): string {
    const base = getBaseUrl(provider);
    const format = getApiFormat(provider);
    if (format === 'ollama') return `${base}/api/chat`;
    if (format === 'claude') return `${base}/messages`;
    if (format === 'gemini') {
        const stream = options?.stream ?? false;
        const model = provider.modelName;
        return stream
            ? `${base}/models/${model}:streamGenerateContent?alt=sse`
            : `${base}/models/${model}:generateContent`;
    }
    return `${base}/chat/completions`;
}

export function getModelsUrl(provider: AnyProvider): string {
    const base = getBaseUrl(provider);
    const format = getApiFormat(provider);
    if (format === 'ollama') return `${base}/api/tags`;
    if (format === 'gemini') return `${base}/models`;
    if (format === 'claude') return `${base}/models`;
    return `${base}/models`;
}

export function buildChatHeaders(provider: AnyProvider): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const format = getApiFormat(provider);
    if (format === 'claude') {
        if (provider.apiKey) {
            headers['x-api-key'] = provider.apiKey;
            headers['anthropic-version'] = '2023-06-01';
        }
    } else if (format === 'gemini') {
        // Gemini auth goes in URL param, not headers — remove Content-Type for GET-style endpoints
    } else if (provider.apiKey) {
        headers['Authorization'] = `Bearer ${provider.apiKey}`;
    }
    return headers;
}

function transformClaudeMessages(messages: { role: string; content: string | null; name?: string; tool_calls?: unknown[]; tool_call_id?: string; reasoning_content?: string; cache_control?: { type: 'ephemeral' } }[]): { system?: string | ClaudeSystemBlock[]; messages: { role: string; content: string | ClaudeContentBlock[] }[] } {
    const systemBlocks: { text: string; cache_control?: { type: 'ephemeral' } }[] = [];
    const transformed: { role: string; content: string | ClaudeContentBlock[] }[] = [];

    for (const m of messages) {
        if (m.role === 'system') {
            systemBlocks.push({ text: m.content || '', ...(m.cache_control ? { cache_control: m.cache_control } : {}) });
            continue;
        }

        if (m.role === 'assistant') {
            const tc = (m as { tool_calls?: { id: string; function: { name: string; arguments: string } }[] }).tool_calls;
            if (tc && tc.length > 0) {
                // WO-09c: when the assistant message carries cache_control, the
                // breakpoint covers the COMPLETE message — put the marker on the
                // FINAL emitted content block only, so the breakpoint includes all
                // text and tool_use blocks. Do not duplicate the marker across blocks.
                const content: ClaudeContentBlock[] = [];
                if (m.content) content.push({ type: 'text', text: m.content });
                for (const t of tc) {
                    let input: unknown = {};
                    try { input = JSON.parse(t.function.arguments); } catch { input = { _raw: t.function.arguments }; }
                    content.push({ type: 'tool_use', id: t.id, name: t.function.name, input });
                }
                if (m.cache_control && content.length > 0) {
                    const lastBlock = content[content.length - 1];
                    (lastBlock as { cache_control?: { type: 'ephemeral' } }).cache_control = m.cache_control;
                }
                transformed.push({ role: 'assistant', content });
            } else {
                // WO-09c: a stamped plain assistant message emits as a single text
                // content block carrying the marker. An unstamped assistant message
                // retains the current plain-string representation.
                if (m.cache_control) {
                    transformed.push({
                        role: 'assistant',
                        content: [{ type: 'text', text: m.content || '', cache_control: m.cache_control }],
                    });
                } else {
                    transformed.push({ role: 'assistant', content: m.content || '' });
                }
            }
            continue;
        }

        if (m.role === 'tool') {
            // WO-09c: tool-role history messages are not stamped by payloadBuilder
            // (WO-09c §1 corrects the prior wording — tool-role stamping was not
            // authorized, not that the type cannot carry the marker). The tool
            // transformation is unchanged.
            transformed.push({
                role: 'user',
                content: [{
                    type: 'tool_result',
                    tool_use_id: (m as { tool_call_id?: string }).tool_call_id || '',
                    content: m.content || '',
                }],
            });
            continue;
        }

        // WO-09c: a stamped `user` message (non-tool) emits as a single text
        // content block carrying the marker. An unstamped user message retains
        // the current plain-string representation. The final volatile user
        // message has no marker in the assembled payload, so it stays plain.
        if (m.cache_control) {
            transformed.push({
                role: m.role,
                content: [{ type: 'text', text: m.content || '', cache_control: m.cache_control }],
            });
        } else {
            transformed.push({ role: m.role, content: m.content || '' });
        }
    }

    const result: { system?: string | ClaudeSystemBlock[]; messages: { role: string; content: string | ClaudeContentBlock[] }[] } = { messages: transformed };
    if (systemBlocks.length > 0) {
        const hasCacheControl = systemBlocks.some(b => b.cache_control);
        if (hasCacheControl) {
            result.system = systemBlocks.map(b => ({
                type: 'text' as const,
                text: b.text,
                ...(b.cache_control ? { cache_control: b.cache_control } : {}),
            }));
        } else {
            result.system = systemBlocks.map(b => b.text).join('\n\n');
        }
    }
    return result;
}

/**
 * Gemini 3 and later reject a tool call sent back without the signature it came
 * with. Google documents this value for calls that have none, such as saved
 * history or a call another provider made.
 */
const GEMINI_SKIP_SIGNATURE = 'skip_thought_signature_validator';

/** Gemini 1 and 2 (and Gemma) do not require signatures, so they are sent no stand-in. */
function requiresThoughtSignature(modelName: string): boolean {
    return /gemini/i.test(modelName) && !/gemini-[12](?!\d)/i.test(modelName);
}

function transformGeminiMessages(modelName: string, messages: { role: string; content: string | null; tool_calls?: unknown[]; tool_call_id?: string; name?: string; reasoning_content?: string; cache_control?: { type: 'ephemeral' } }[]): { systemInstruction?: { parts: { text: string }[] }; contents: { role: string; parts: unknown[] }[] } {
    const systemParts: string[] = [];
    const contents: { role: string; parts: unknown[] }[] = [];
    const toolNames = new Map<string, string>();

    for (const m of messages) {
        if (m.role === 'system') {
            systemParts.push(m.content || '');
            continue;
        }

        if (m.role === 'assistant') {
            const tc = (m as { tool_calls?: { id: string; thought_signature?: string; function: { name: string; arguments: string } }[] }).tool_calls;
            const parts: unknown[] = [];
            if (m.content) parts.push({ text: m.content });
            if (tc && tc.length > 0) {
                for (const t of tc) {
                    let args: Record<string, unknown> = {};
                    try { args = JSON.parse(t.function.arguments); } catch { args = { _raw: t.function.arguments }; }
                    toolNames.set(t.id, t.function.name);
                    const signature = t.thought_signature
                        ?? (requiresThoughtSignature(modelName) ? GEMINI_SKIP_SIGNATURE : undefined);
                    parts.push({
                        functionCall: { name: t.function.name, args },
                        ...(signature ? { thoughtSignature: signature } : {}),
                    });
                }
            }
            // Gemini rejects a message with no parts.
            if (parts.length > 0) contents.push({ role: 'model', parts });
            continue;
        }

        if (m.role === 'tool') {
            const fName = m.name || toolNames.get(m.tool_call_id ?? '') || '';
            // Gemini knows only the roles user and model; a tool result is a user turn.
            contents.push({
                role: 'user',
                parts: [{ functionResponse: { name: fName, response: { content: m.content || '' } } }],
            });
            continue;
        }

        contents.push({ role: m.role, parts: [{ text: m.content || '' }] });
    }

    const result: { systemInstruction?: { parts: { text: string }[] }; contents: { role: string; parts: unknown[] }[] } = { contents };
    if (systemParts.length > 0) result.systemInstruction = { parts: [{ text: systemParts.join('\n\n') }] };
    return result;
}

function transformGeminiTools(tools: unknown[]): unknown[] {
    const openaiTools = tools as { type: string; function: { name: string; description: string; parameters: unknown } }[];
    const declarations = openaiTools.map(t => ({
        name: t.function.name,
        description: t.function.description,
        parameters: t.function.parameters,
    }));
    return [{ functionDeclarations: declarations }];
}

/** Claude takes a flat tool with `input_schema`; it rejects OpenAI's `type: 'function'` wrapper. */
function transformClaudeTools(tools: unknown[]): unknown[] {
    return (tools as { function: { name: string; description: string; parameters: unknown } }[]).map(t => ({
        name: t.function.name,
        description: t.function.description,
        input_schema: t.function.parameters,
    }));
}

/**
 * Claude Opus 4.7+, every Claude 5 model, Fable and Mythos think adaptively: they
 * return a 400 for `budget_tokens` and for custom temperature / top_p / top_k.
 */
export function isAdaptiveClaude(modelName: string): boolean {
    if (/claude-(fable|mythos)/i.test(modelName)) return true;
    const m = /claude-(?:opus|sonnet|haiku)-(\d{1,2})(?:[-.](\d{1,2}))?(?!\d)/i.exec(modelName);
    if (!m) return false;
    const major = Number(m[1]);
    return major >= 5 || (major === 4 && Number(m[2] ?? 0) >= 7);
}

// These models cannot switch thinking off, so 'off' asks for the least of it.
const CLAUDE_EFFORT_MAP: Record<ThinkingEffort, string> = {
    off: 'low', low: 'low', medium: 'medium', high: 'high', max: 'max'
};
// Thinking counts against max_tokens. Without headroom a short utility call can spend it all and return nothing.
const CLAUDE_ADAPTIVE_RESERVE: Record<ThinkingEffort, number> = {
    off: 4096, low: 4096, medium: 8192, high: 16384, max: 32768
};

/** Fields the app reads the reply by; a custom body may not change them. */
const PROTECTED_BODY_FIELDS = new Set(['messages', 'contents', 'stream']);

/**
 * Parses a provider's custom body text. Returns the object, `{}` when blank,
 * or an error message when the text is not a JSON object.
 */
export function parseCustomBody(text: string | undefined): { fields: Record<string, unknown> } | { error: string } {
    if (!text || !text.trim()) return { fields: {} };
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch (err) {
        return { error: err instanceof Error ? err.message : 'Invalid JSON' };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { error: 'Must be a JSON object, like {"top_a": 0.2}' };
    }
    return { fields: parsed as Record<string, unknown> };
}

/** Merges a custom body over the built one: `null` removes a field, protected fields are kept. */
export function mergeCustomBody<T extends object>(body: T, customBody: string | undefined, protectedFields: ReadonlySet<string>): T {
    const parsed = parseCustomBody(customBody);
    if ('error' in parsed) {
        console.warn(`[llmApiHelper] Custom body ignored: ${parsed.error}`);
        return body;
    }
    const target = body as Record<string, unknown>;
    for (const [key, value] of Object.entries(parsed.fields)) {
        if (protectedFields.has(key)) continue;
        if (value === null) delete target[key];
        else target[key] = value;
    }
    return body;
}

function applyCustomBody(provider: AnyProvider, body: Record<string, unknown>): Record<string, unknown> {
    return mergeCustomBody(body, (provider as EndpointConfig).customBody, PROTECTED_BODY_FIELDS);
}

type ChatBodyMessage = { role: string; content: string | null; name?: string; tool_calls?: unknown[]; tool_call_id?: string; reasoning_content?: string; cache_control?: { type: 'ephemeral' } };
type ChatBodyOptions = { stream?: boolean; max_tokens?: number; temperature?: number; tools?: unknown[]; sampling?: SamplingConfig; thinkingEffort?: ThinkingEffort };

export function buildChatBody(
    provider: AnyProvider,
    messages: ChatBodyMessage[],
    options?: ChatBodyOptions
): Record<string, unknown> {
    return applyCustomBody(provider, buildBaseChatBody(provider, messages, options));
}

function buildBaseChatBody(
    provider: AnyProvider,
    messages: ChatBodyMessage[],
    options?: ChatBodyOptions
): Record<string, unknown> {
    const format = getApiFormat(provider);
    const stream = options?.stream ?? false;
    const effort = options?.thinkingEffort ?? (provider as EndpointConfig).thinkingEffort;

    if (format === 'claude') {
        const { system, messages: convMessages } = transformClaudeMessages(messages);
        const answerTokens = options?.sampling?.max_tokens ?? options?.max_tokens ?? 16384;
        const adaptive = isAdaptiveClaude(provider.modelName);
        const maxTokens = adaptive
            ? answerTokens + CLAUDE_ADAPTIVE_RESERVE[effort ?? 'medium']
            : withThinkingReserve(format, effort, answerTokens, (provider as EndpointConfig).maxOutputTokens);
        const body: Record<string, unknown> = {
            model: provider.modelName,
            messages: convMessages,
            max_tokens: maxTokens,
            stream,
        };
        if (system) body.system = system;

        if (adaptive) {
            if (effort) body.output_config = { effort: CLAUDE_EFFORT_MAP[effort] };
        } else {
            if (effort && effort !== 'off') {
                const budget = CLAUDE_BUDGET_MAP[effort];
                if (budget !== undefined) {
                    body.thinking = { type: 'enabled', budget_tokens: budget };
                }
            }

            if (options?.temperature !== undefined) body.temperature = options.temperature;
            else if (options?.sampling?.temperature !== undefined) body.temperature = options.sampling.temperature;
            if (options?.sampling?.top_p !== undefined) body.top_p = options.sampling.top_p;
            if (options?.sampling?.top_k !== undefined) body.top_k = options.sampling.top_k;
        }

        if (options?.tools && options.tools.length > 0) {
            body.tools = transformClaudeTools(options.tools);
            // The turn loop answers one tool call per reply.
            body.tool_choice = { type: 'auto', disable_parallel_tool_use: true };
        }
        return body;
    }

    if (format === 'gemini') {
        const { systemInstruction, contents } = transformGeminiMessages(provider.modelName, messages);
        const body: Record<string, unknown> = {
            contents,
        };
        if (systemInstruction) body.systemInstruction = systemInstruction;

        const genConfig: Record<string, unknown> = {};
        const answerTokens = options?.sampling?.max_tokens ?? options?.max_tokens ?? 8192;
        genConfig.maxOutputTokens = withThinkingReserve(format, effort, answerTokens, (provider as EndpointConfig).maxOutputTokens);
        if (options?.temperature !== undefined) genConfig.temperature = options.temperature;
        else if (options?.sampling?.temperature !== undefined) genConfig.temperature = options.sampling.temperature;
        if (options?.sampling?.top_p !== undefined) genConfig.topP = options.sampling.top_p;
        if (options?.sampling?.top_k !== undefined) genConfig.topK = options.sampling.top_k;
        if (options?.sampling?.frequency_penalty !== undefined) genConfig.frequencyPenalty = options.sampling.frequency_penalty;
        if (options?.sampling?.presence_penalty !== undefined) genConfig.presencePenalty = options.sampling.presence_penalty;

        if (effort && effort !== 'off') {
            const budget = GEMINI_LEVEL_MAP[effort];
            if (budget !== undefined) {
                genConfig.thinkingConfig = { thinkingBudget: budget };
            }
        }

        body.generationConfig = genConfig;

        if (options?.tools && options.tools.length > 0) {
            body.tools = transformGeminiTools(options.tools);
        }
        return body;
    }

    // OpenAI / Ollama / DeepSeek — strip cache_control (Anthropic-specific)
    const isOllama = format === 'ollama';
    const sanitizedMessages = messages.map((m) => {
        const rest = { ...m };
        delete (rest as Record<string, unknown>).cache_control;
        // Gemini-only; other providers may reject the unknown field.
        if (rest.tool_calls) {
            rest.tool_calls = rest.tool_calls.map((call) => {
                const cleanCall = { ...(call as Record<string, unknown>) };
                delete cleanCall.thought_signature;
                return cleanCall;
            });
        }
        return rest;
    });
    const body: Record<string, unknown> = {
        model: provider.modelName,
        messages: sanitizedMessages,
        stream,
    };

    // Ask OpenAI-compatible providers to emit a final usage chunk while streaming
    // (DeepSeek reports prompt-cache hit/miss here). Harmless for servers that
    // ignore it; skipped for Ollama which has its own usage fields.
    if (stream && !isOllama) {
        body.stream_options = { include_usage: true };
    }

    const answerTokens = options?.sampling?.max_tokens ?? options?.max_tokens;
    if (answerTokens !== undefined) {
        body.max_tokens = isOllama
            ? answerTokens
            : withThinkingReserve(format, effort, answerTokens, (provider as EndpointConfig).maxOutputTokens);
    }

    if (options?.temperature !== undefined) body.temperature = options.temperature;
    else if (options?.sampling?.temperature !== undefined) body.temperature = options.sampling.temperature;

    if (options?.sampling) {
        const s = options.sampling;
        if (s.top_p !== undefined) body.top_p = s.top_p;
        if (s.top_k !== undefined) body.top_k = s.top_k;
        if (s.min_p !== undefined) body.min_p = s.min_p;
        if (s.frequency_penalty !== undefined) body.frequency_penalty = s.frequency_penalty;
        if (s.presence_penalty !== undefined) body.presence_penalty = s.presence_penalty;
        if (s.repetition_penalty !== undefined) body.repetition_penalty = s.repetition_penalty;
        if (s.dry_multiplier !== undefined) body.dry_multiplier = s.dry_multiplier;
        if (s.dry_base !== undefined) body.dry_base = s.dry_base;
        if (s.dry_allowed_length !== undefined) body.dry_allowed_length = s.dry_allowed_length;
    }

    // DeepSeek's own API, judged by host: DeepSeek models served elsewhere (NanoGPT,
    // OpenRouter) take that host's controls, not these.
    const isDeepSeekApi = !isOllama && (() => { try { return new URL(provider.endpoint.replace(/\/+$/, '')).hostname.includes('deepseek'); } catch { return false; } })();

    if (effort === 'off' && isDeepSeekApi) {
        // DeepSeek thinks by default (effort high), so leaving the field out is not
        // "off": the reasoning is billed against max_tokens and a small answer budget
        // comes back empty. Only an explicit disable turns it off.
        body.thinking = { type: 'disabled' };
    } else if (effort && effort !== 'off') {
        if (isOllama) {
            const ollamaThinkBudget: Record<ThinkingEffort, number | undefined> = {
                off: undefined, low: 2048, medium: 2048, high: 8192, max: 8192
            };
            const thinkBudget = ollamaThinkBudget[effort];
            if (thinkBudget !== undefined) {
                body.think = true;
                (body as Record<string, unknown>).options = { ...(body.options || {}), num_predict: thinkBudget };
            }
        } else {
            const effortMap = isDeepSeekApi ? DEEPSEEK_EFFORT_MAP : OPENAI_EFFORT_MAP;
            const mapped = effortMap[effort];
            if (mapped !== undefined) {
                body.reasoning_effort = mapped;
            }
        }
    }

    if (!isOllama && options?.tools && options.tools.length > 0) {
        body.tools = options.tools;
    }

    const serviceTier = serviceTierFor(provider);
    if (serviceTier) body.service_tier = serviceTier;

    return body;
}

export function extractContent(data: unknown, provider: AnyProvider): string {
    const format = getApiFormat(provider);

    if (format === 'ollama') {
        const ollama = data as { message?: { content?: string } };
        return ollama?.message?.content ?? '';
    }

    if (format === 'claude') {
        const claude = data as { content?: { type: string; text?: string }[] };
        const textBlocks = claude?.content?.filter(b => b.type === 'text');
        return textBlocks?.map(b => b.text ?? '').join('') ?? '';
    }

    if (format === 'gemini') {
        const gemini = data as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
        return gemini?.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    }

    const openai = data as { choices?: { message?: { content?: string } }[] };
    return openai?.choices?.[0]?.message?.content ?? '';
}

/** A whole (non-streamed) reply: text, reasoning and the first tool call, per format. */
export function extractFullReply(data: unknown, provider: AnyProvider): {
    text: string;
    reasoning: string;
    toolCall?: { id: string; name: string; arguments: string; thoughtSignature?: string };
} {
    const format = getApiFormat(provider);
    const args = (a: unknown) => (typeof a === 'string' ? a : JSON.stringify(a ?? {}));

    if (format === 'ollama') {
        const m = (data as { message?: { content?: string; thinking?: string; tool_calls?: { function?: { name?: string; arguments?: unknown } }[] } })?.message;
        const tc = m?.tool_calls?.[0]?.function;
        return {
            text: m?.content ?? '',
            reasoning: m?.thinking ?? '',
            toolCall: tc?.name ? { id: '', name: tc.name, arguments: args(tc.arguments) } : undefined,
        };
    }

    if (format === 'claude') {
        const blocks = (data as { content?: { type: string; text?: string; thinking?: string; id?: string; name?: string; input?: unknown }[] })?.content ?? [];
        const tool = blocks.find(b => b.type === 'tool_use');
        return {
            text: blocks.filter(b => b.type === 'text').map(b => b.text ?? '').join(''),
            reasoning: blocks.filter(b => b.type === 'thinking').map(b => b.thinking ?? '').join(''),
            toolCall: tool?.name ? { id: tool.id || '', name: tool.name, arguments: args(tool.input) } : undefined,
        };
    }

    if (format === 'gemini') {
        const parts = (data as { candidates?: { content?: { parts?: { text?: string; thought?: boolean; thoughtSignature?: string; functionCall?: { name: string; args: unknown } }[] } }[] })
            ?.candidates?.[0]?.content?.parts ?? [];
        const fcPart = parts.find(p => p.functionCall);
        const fc = fcPart?.functionCall;
        return {
            text: parts.filter(p => !p.thought).map(p => p.text ?? '').join(''),
            reasoning: parts.filter(p => p.thought).map(p => p.text ?? '').join(''),
            toolCall: fc ? { id: `gemini_${Date.now()}`, name: fc.name, arguments: args(fc.args), ...(fcPart?.thoughtSignature ? { thoughtSignature: fcPart.thoughtSignature } : {}) } : undefined,
        };
    }

    const m = (data as { choices?: { message?: { content?: string | null; reasoning_content?: string; reasoning?: string; tool_calls?: { id?: string; function?: { name?: string; arguments?: unknown } }[] } }[] })
        ?.choices?.[0]?.message;
    const tc = m?.tool_calls?.[0];
    return {
        text: m?.content ?? '',
        reasoning: m?.reasoning_content ?? m?.reasoning ?? '',
        toolCall: tc?.function?.name ? { id: tc.id || '', name: tc.function.name, arguments: args(tc.function.arguments) } : undefined,
    };
}

export function extractStreamDelta(data: unknown, provider: AnyProvider): string {
    const format = getApiFormat(provider);

    if (format === 'claude') {
        const claude = data as { type?: string; delta?: { type?: string; text?: string } };
        if (claude.type === 'content_block_delta' && claude.delta?.type === 'text_delta') {
            return claude.delta.text ?? '';
        }
        return '';
    }

    if (format === 'gemini') {
        const gemini = data as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
        return gemini?.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    }

    const openai = data as { choices?: { delta?: { content?: string } }[] };
    return openai?.choices?.[0]?.delta?.content ?? '';
}

export function extractStreamToolCall(data: unknown, provider: AnyProvider): { id: string; name: string; arguments: string; thoughtSignature?: string } | null {
    const format = getApiFormat(provider);

    if (format === 'claude') {
        const claude = data as { type?: string; content_block?: { type?: string; id?: string; name?: string }; delta?: { type?: string; partial_json?: string } };
        if (claude.type === 'content_block_start' && claude.content_block?.type === 'tool_use') {
            return { id: claude.content_block.id || '', name: claude.content_block.name || '', arguments: '' };
        }
        if (claude.type === 'content_block_delta' && claude.delta?.type === 'input_json_delta' && claude.delta.partial_json) {
            return { id: '', name: '', arguments: claude.delta.partial_json };
        }
        return null;
    }

    if (format === 'gemini') {
        const gemini = data as { candidates?: { content?: { parts?: { functionCall?: { name: string; args: Record<string, unknown> } }[] } }[] };
        const fc = gemini?.candidates?.[0]?.content?.parts?.find(p => (p as { functionCall?: unknown }).functionCall);
        if (fc) {
            const { functionCall: fCall, thoughtSignature } = fc as { functionCall: { name: string; args: Record<string, unknown> }; thoughtSignature?: string };
            return { id: `gemini_${Date.now()}`, name: fCall.name, arguments: JSON.stringify(fCall.args ?? {}), ...(thoughtSignature ? { thoughtSignature } : {}) };
        }
        return null;
    }

    const openai = data as { choices?: { delta?: { tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[] } }[] };
    const tc = openai?.choices?.[0]?.delta?.tool_calls?.[0];
    if (!tc) return null;
    return { id: tc.id || '', name: tc.function?.name || '', arguments: tc.function?.arguments || '' };
}