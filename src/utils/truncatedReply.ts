import type { ApiFormat, ThinkingEffort } from '../types';

/**
 * How a non-streamed reply ended, read from the provider's own fields.
 *
 * `truncated` means the provider stopped at the output-token cap (OpenAI
 * `finish_reason: "length"`, Claude `stop_reason: "max_tokens"`, Gemini
 * `finishReason: "MAX_TOKENS"`, Ollama `done_reason: "length"`).
 * `reasoned` means the reply carries reasoning (text or a reasoning-token
 * count), so the cap may have gone to thinking rather than the answer.
 */
export type ReplyFinish = {
    truncated: boolean;
    reason?: string;
    reasoned: boolean;
    reasoningTokens?: number;
    /** A provider note about the stop, e.g. NanoGPT's `x_nanogpt_notice`. */
    notice?: string;
};

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | undefined => (v && typeof v === 'object' ? v as Obj : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const nonEmpty = (v: unknown): boolean => typeof v === 'string' && v.trim().length > 0;

function findNotice(data: Obj): string | undefined {
    for (const [key, value] of Object.entries(data)) {
        if (/notice|warning/i.test(key) && typeof value === 'string' && value.trim()) return value.trim();
    }
    return undefined;
}

export function readReplyFinish(data: unknown, format: ApiFormat): ReplyFinish {
    const root = obj(data);
    if (!root) return { truncated: false, reasoned: false };
    const notice = findNotice(root);

    if (format === 'claude') {
        const reason = typeof root.stop_reason === 'string' ? root.stop_reason : undefined;
        const blocks = Array.isArray(root.content) ? root.content as Obj[] : [];
        const reasoned = blocks.some(b => b?.type === 'thinking' || b?.type === 'redacted_thinking');
        return { truncated: reason === 'max_tokens', reason, reasoned, notice };
    }

    if (format === 'gemini') {
        const candidate = obj((root.candidates as unknown[] | undefined)?.[0]);
        const reason = typeof candidate?.finishReason === 'string' ? candidate.finishReason : undefined;
        const reasoningTokens = num(obj(root.usageMetadata)?.thoughtsTokenCount);
        return { truncated: reason === 'MAX_TOKENS', reason, reasoned: (reasoningTokens ?? 0) > 0, reasoningTokens, notice };
    }

    if (format === 'ollama') {
        const reason = typeof root.done_reason === 'string' ? root.done_reason : undefined;
        return { truncated: reason === 'length', reason, reasoned: nonEmpty(obj(root.message)?.thinking), notice };
    }

    const choice = obj((root.choices as unknown[] | undefined)?.[0]);
    const reason = typeof choice?.finish_reason === 'string' ? choice.finish_reason : undefined;
    const message = obj(choice?.message);
    const reasoningTokens = num(obj(obj(root.usage)?.completion_tokens_details)?.reasoning_tokens);
    const reasoned = nonEmpty(message?.reasoning) || nonEmpty(message?.reasoning_content) || (reasoningTokens ?? 0) > 0;
    return { truncated: reason === 'length', reason, reasoned, reasoningTokens, notice };
}

/** Highest output budget a truncation retry will ask for. */
export const TRUNCATION_RETRY_CEILING = 32768;
/** A cut-off answer under this cap is taken as deliberate (a one-word label) and kept. */
export const SMALL_CAP_TOKENS = 1024;

export type TruncationRetryPlan = { maxTokens: number; thinkingEffort: ThinkingEffort | undefined };

/**
 * Whether to retry a truncated reply, and with what. Returns undefined to keep the reply.
 *
 * - Retry when the answer came back empty, or was cut off under a cap big enough
 *   that the caller wanted a full answer (tiny label caps are left alone).
 * - The retry gets a bigger budget (double, at least +4096, up to `ceiling`).
 * - When the reply reasoned, the retry asks for low effort. That includes an
 *   "off" call that reasoned anyway: on hosts such as NanoGPT and OpenRouter
 *   leaving `reasoning_effort` out means the model's own default, not none.
 */
export function planTruncationRetry(args: {
    finish: ReplyFinish;
    content: string;
    sentMaxTokens: number | undefined;
    effort: ThinkingEffort | undefined;
    ceiling?: number;
}): TruncationRetryPlan | undefined {
    const { finish, content, sentMaxTokens, effort } = args;
    if (!finish.truncated) return undefined;
    const empty = content.trim().length === 0;
    if (!empty && sentMaxTokens !== undefined && sentMaxTokens < SMALL_CAP_TOKENS) return undefined;

    const ceiling = Math.max(args.ceiling ?? TRUNCATION_RETRY_CEILING, sentMaxTokens ?? 0);
    const base = sentMaxTokens ?? 8192;
    const maxTokens = Math.min(Math.max(base * 2, base + 4096), ceiling);

    const lowerEffort = finish.reasoned && effort !== 'low';
    const thinkingEffort: ThinkingEffort | undefined = lowerEffort ? 'low' : effort;

    if (maxTokens <= (sentMaxTokens ?? 0) && !lowerEffort) return undefined;
    return { maxTokens, thinkingEffort };
}

export function describeTruncation(finish: ReplyFinish, content: string, sentMaxTokens: number | undefined): string {
    const what = content.trim() ? 'cut off its answer' : 'returned no answer';
    const why = finish.reasoned
        ? `after spending the budget on reasoning${finish.reasoningTokens ? ` (${finish.reasoningTokens} reasoning tokens)` : ''}`
        : 'at the output cap';
    return `Model ${what} ${why} (stop: ${finish.reason ?? 'length'}, max_tokens=${sentMaxTokens ?? 'provider default'})${finish.notice ? `. Provider: ${finish.notice}` : ''}`;
}
