import type { EndpointConfig, ProviderConfig, ThinkingEffort } from '../types';
import { getQueueForEndpoint, type LLMCallPriority } from '../services/llm/llmRequestQueue';
import { getApiFormat, getChatUrl, buildChatHeaders, buildChatBody, extractContent, serviceTierHostOf } from './llmApiHelper';
import { startUtilityCall, type UtilityCallHandle } from '../services/llm/utilityCallTracker';
import { routeProvider } from '../services/llm/stepRouting';
import { recordCacheUsage, type LLMUsage } from '../services/llm/cacheTelemetry';
import { llmFetch } from '../services/llm/llmFetch';
import { getBodyMaxTokens, getLearnedOutputCap, parseOutputLimitError, rememberOutputCap, setBodyMaxTokens } from './outputTokenLimit';
import { describeTruncation, planTruncationRetry, readReplyFinish } from './truncatedReply';

const MAX_RETRIES = 3;
const DEFAULT_RETRY_DELAY_MS = 300;

export type { LLMCallPriority };

export class UtilityTimeoutError extends Error {
    elapsedMs: number;
    label: string;
    constructor(elapsedMs: number, label: string) {
        super(`Utility call "${label}" exceeded deadline (${elapsedMs}ms)`);
        this.name = 'UtilityTimeoutError';
        this.elapsedMs = elapsedMs;
        this.label = label;
    }
}

type LlmCallOptions = {
    signal?: AbortSignal;
    maxTokens?: number;
    temperature?: number;
    priority?: LLMCallPriority;
    thinkingEffort?: ThinkingEffort;
    /** If set, registers this call with utilityCallTracker so UI can show countdown + EXTEND. */
    trackingLabel?: string;
    /** Soft deadline in ms. On expiry, rejects with UtilityTimeoutError. Caller should fall back. */
    timeoutMs?: number;
    /**
     * The deadline a retry gets, counted from when it starts, after a reply was cut
     * off by its token budget (a model that reasoned past `maxTokens`). Missing means
     * a fresh `timeoutMs`. The retry used to get only what the first try left, so
     * a 5 s call that spent 4 s reasoning was cancelled a second into its retry.
     */
    retryTimeoutMs?: number;
    /**
     * How many times to ask again, with a fresh `timeoutMs`, after the deadline passes.
     * Default 0: many calls wait minutes, and asking again doubles that. A call that
     * already used its cut-off retry is not asked again.
     */
    timeoutRetries?: number;
    onResponse?: (data: unknown) => void;
};

export async function llmCall(
    provider: EndpointConfig | ProviderConfig,
    prompt: string,
    opts?: LlmCallOptions,
): Promise<string> {
    let retriesLeft = opts?.timeoutRetries ?? 0;
    for (;;) {
        let cutOffRetried = false;
        try {
            return await llmCallOnce(provider, prompt, opts, () => { cutOffRetried = true; });
        } catch (e) {
            if (!(e instanceof UtilityTimeoutError) || cutOffRetried || retriesLeft <= 0 || opts?.signal?.aborted) throw e;
            retriesLeft--;
            console.warn(`[llmCall] ${e.label}: no answer within ${e.elapsedMs} ms; asking again.`);
        }
    }
}

async function llmCallOnce(
    provider: EndpointConfig | ProviderConfig,
    prompt: string,
    opts: LlmCallOptions | undefined,
    onCutOffRetry: () => void,
): Promise<string> {
    // The preset may send this step to another slot's model (Settings > Presets > Step routing).
    provider = routeProvider(opts?.trackingLabel, provider);
    if (!opts?.trackingLabel || !opts?.timeoutMs) {
        return runInner(provider, prompt, opts);
    }

    const label = opts.trackingLabel;
    const trackingName = (provider as EndpointConfig).modelName || provider.endpoint;
    const format = getApiFormat(provider);
    const handle = startUtilityCall(label, trackingName, opts.timeoutMs, {
        costProvider: format === 'openai' || format === 'openrouter' ? serviceTierHostOf(provider.endpoint) : undefined,
    });
    const startedAt = Date.now();

    // Wire abort: when the deadline elapses, cancel the in-flight fetch too.
    const ownAbort = new AbortController();
    const combinedSignal = opts.signal
        ? AbortSignal.any([opts.signal, ownAbort.signal])
        : ownAbort.signal;

    const retryMs = opts.retryTimeoutMs ?? opts.timeoutMs;
    const inner = runInner(provider, prompt, { ...opts, signal: combinedSignal }, handle, () => {
        onCutOffRetry();
        handle.resetDeadline(retryMs);
    });

    try {
        const result = await Promise.race([
            inner.then(v => ({ kind: 'ok' as const, value: v })),
            handle.deadlinePromise.then(() => ({ kind: 'timeout' as const })),
        ]);

        if (result.kind === 'timeout') {
            ownAbort.abort();
            handle.settleError('timeout');
            throw new UtilityTimeoutError(Date.now() - startedAt, label);
        }

        handle.settleSuccess();
        return result.value;
    } catch (e) {
        // If inner threw before deadline, record it.
        if (!(e instanceof UtilityTimeoutError)) {
            const msg = e instanceof Error ? e.message : String(e);
            handle.settleError('error', msg);
        }
        throw e;
    }
}

async function runInner(
    provider: EndpointConfig | ProviderConfig,
    prompt: string,
    opts?: {
        signal?: AbortSignal;
        maxTokens?: number;
        temperature?: number;
        priority?: LLMCallPriority;
        thinkingEffort?: ThinkingEffort;
        trackingLabel?: string;
        onResponse?: (data: unknown) => void;
    },
    call?: UtilityCallHandle,
    /** Called as a cut-off reply is retried, to give the retry its own deadline. */
    onTruncationRetry?: () => void,
): Promise<string> {
    const url = getChatUrl(provider);
    const headers = buildChatHeaders(provider);
    const format = getApiFormat(provider);
    const resolvedEffort = opts?.thinkingEffort !== undefined ? opts.thinkingEffort : (provider as EndpointConfig).thinkingEffort;

    const buildBody = (maxTokens: number | undefined, effort: ThinkingEffort | undefined) => {
        const built = buildChatBody(
            provider,
            [{ role: 'user', content: prompt }],
            { stream: false, max_tokens: maxTokens, thinkingEffort: effort }
        );
        if (opts?.temperature !== undefined) {
            // Gemini rejects a top-level `temperature`; it belongs in generationConfig.
            if (format === 'gemini') {
                built.generationConfig = { ...(built.generationConfig as Record<string, unknown> | undefined), temperature: opts.temperature };
            } else {
                built.temperature = opts.temperature;
            }
        }
        return built;
    };
    let body = buildBody(opts?.maxTokens, resolvedEffort);
    let sentEffort = resolvedEffort;

    const priority = opts?.priority ?? 'normal';
    const queue = getQueueForEndpoint(provider.endpoint);

    let fetchUrl = url;
    if (format === 'gemini' && provider.apiKey) {
        const sep = fetchUrl.includes('?') ? '&' : '?';
        fetchUrl = `${fetchUrl}${sep}key=${provider.apiKey}`;
    }

    const modelName = (provider as EndpointConfig).modelName;
    const learnedCap = getLearnedOutputCap(provider.endpoint, modelName);
    const initialMax = getBodyMaxTokens(body);
    if (learnedCap !== undefined && initialMax !== undefined && initialMax > learnedCap) {
        setBodyMaxTokens(body, learnedCap);
    }
    let outputLimitRetried = false;
    let truncationRetried = false;
    const label = opts?.trackingLabel ?? modelName ?? provider.endpoint;
    const warn = (message: string) => {
        console.warn(`[llmCall] ${label}: ${message}`);
        call?.recordWarning(message);
    };

    // Rate-limit retries are counted on their own: an output-cap or truncation
    // retry must not use one up.
    let attempt = 0;
    for (;;) {
        await queue.acquireSlot(priority);

        let res: Response;
        try {
            res = await llmFetch(fetchUrl, {
                method: 'POST',
                headers,
                body: JSON.stringify(body),
                signal: opts?.signal,
            }, call);
        } catch (e) {
            queue.releaseSlot();
            throw e;
        }

        const retryable = res.status === 429 || res.status === 503 || res.status === 529;
        if (!retryable) {
            queue.releaseSlot();
            if (!res.ok) {
                const errBody = await res.text();
                const sentMax = getBodyMaxTokens(body);
                const limit = !outputLimitRetried && sentMax !== undefined
                    ? parseOutputLimitError(res.status, errBody, sentMax)
                    : undefined;
                if (limit !== undefined && sentMax !== undefined) {
                    // The provider named its output cap: retry once at it and remember it.
                    outputLimitRetried = true;
                    rememberOutputCap(provider.endpoint, modelName, limit);
                    setBodyMaxTokens(body, limit);
                    console.warn(`[llmCall] ${modelName ?? provider.endpoint} caps output at ${limit} tokens (asked ${sentMax}); retrying at ${limit}.`);
                    continue;
                }
                throw new Error(`LLM API error ${res.status}: ${errBody} (max_tokens=${sentMax ?? opts?.maxTokens ?? 'default'}, thinkingEffort=${resolvedEffort ?? 'default'})`);
            }
            const data = await res.json();
            call?.recordResponseCost(data);
            opts?.onResponse?.(data);
            if (opts?.trackingLabel) {
                recordCacheUsage(opts.trackingLabel, (data as { usage?: LLMUsage }).usage);
            }
            const content = extractContent(data, provider);
            const finish = readReplyFinish(data, format);
            if (!finish.truncated) return content;

            const sentMaxTokens = getBodyMaxTokens(body);
            const plan = truncationRetried ? undefined : planTruncationRetry({
                finish,
                content,
                sentMaxTokens,
                effort: sentEffort,
                ceiling: getLearnedOutputCap(provider.endpoint, modelName),
            });
            const problem = describeTruncation(finish, content, sentMaxTokens);
            if (!plan) {
                warn(truncationRetried ? `${problem}. The retry was cut off too; using what came back.` : `${problem}.`);
                return content;
            }
            // Retry once with more room and, if it reasoned, low effort, instead of
            // handing the caller an empty or half-written answer.
            truncationRetried = true;
            warn(`${problem}. Retrying with max_tokens=${plan.maxTokens}, thinking effort ${plan.thinkingEffort ?? 'default'}.`);
            onTruncationRetry?.();
            sentEffort = plan.thinkingEffort;
            body = buildBody(plan.maxTokens, plan.thinkingEffort);
            // buildChatBody may add a thinking reserve on top; never go below the plan.
            const builtMax = getBodyMaxTokens(body);
            if (builtMax === undefined) body.max_tokens = plan.maxTokens;
            else if (builtMax < plan.maxTokens) setBodyMaxTokens(body, plan.maxTokens);
            continue;
        }

        queue.onRateLimitHit();
        queue.releaseSlot();

        if (attempt >= MAX_RETRIES) {
            const errBody = await res.text();
            throw new Error(`LLM API error ${res.status} (retries exhausted): ${errBody} (max_tokens=${opts?.maxTokens ?? 'default'}, thinkingEffort=${resolvedEffort ?? 'default'})`);
        }

        const retryAfter = res.headers.get('Retry-After');
        const delay = retryAfter
            ? parseFloat(retryAfter) * 1000
            : DEFAULT_RETRY_DELAY_MS;

        console.warn(
            `[LLMQueue] ${res.status} (attempt ${attempt + 1}/${MAX_RETRIES + 1}, priority=${priority}). ` +
            `Waiting ${delay}ms then re-queuing for next open slot...`
        );
        await new Promise(resolve => setTimeout(resolve, delay));
        attempt++;
    }
}
