/**
 * Output-token limits learned from provider errors.
 *
 * Some providers cap output below what a call asks for (OpenRouter routing a model
 * to a host with a 32k cap, OpenAI's per-model completion limits, DeepSeek's 8k).
 * They answer 400 and name the limit. We read that limit, retry once at it, and
 * remember it per endpoint + model so later calls fit from the start.
 */

const learnedCaps = new Map<string, number>();

function keyOf(endpoint: string, modelName: string | undefined): string {
    return `${endpoint.trim()}|${modelName ?? ''}`;
}

export function getLearnedOutputCap(endpoint: string, modelName: string | undefined): number | undefined {
    return learnedCaps.get(keyOf(endpoint, modelName));
}

export function rememberOutputCap(endpoint: string, modelName: string | undefined, cap: number): void {
    const key = keyOf(endpoint, modelName);
    const prev = learnedCaps.get(key);
    if (prev === undefined || cap < prev) learnedCaps.set(key, cap);
}

/** Test hook. */
export function clearLearnedOutputCaps(): void {
    learnedCaps.clear();
}

const MENTIONS_OUTPUT_LIMIT = /max_tokens|max_output_tokens|maxOutputTokens|max_completion_tokens|output tokens|completion tokens/i;

/**
 * The output limit a provider names in a 400/422 error body, or undefined when the
 * error is not about the output limit. `requested` is the value we sent: the limit
 * is the largest number in the message below it (the requested value and context
 * sizes above it are skipped; tiny numbers like a range's lower bound are ignored).
 */
export function parseOutputLimitError(status: number, errBody: string, requested: number): number | undefined {
    if (status !== 400 && status !== 422) return undefined;
    if (!MENTIONS_OUTPUT_LIMIT.test(errBody)) return undefined;

    // The clearest phrasing wins outright: "Reduce max_tokens to 32768 or less".
    const explicit = /reduce\s+max_tokens\s+to\s+(\d+)/i.exec(errBody);
    if (explicit) {
        const n = Number(explicit[1]);
        return n > 0 && n < requested ? n : undefined;
    }

    let best: number | undefined;
    for (const m of errBody.matchAll(/\d+/g)) {
        const n = Number(m[0]);
        if (n >= 256 && n < requested && (best === undefined || n > best)) best = n;
    }
    return best;
}

type Body = Record<string, unknown>;

/** The output-token field of a chat body built by buildChatBody, whatever its format. */
export function getBodyMaxTokens(body: Body): number | undefined {
    if (typeof body.max_tokens === 'number') return body.max_tokens;
    const gen = body.generationConfig as Body | undefined;
    if (gen && typeof gen.maxOutputTokens === 'number') return gen.maxOutputTokens;
    return undefined;
}

export function setBodyMaxTokens(body: Body, value: number): void {
    if (typeof body.max_tokens === 'number') {
        body.max_tokens = value;
        return;
    }
    const gen = body.generationConfig as Body | undefined;
    if (gen && typeof gen.maxOutputTokens === 'number') gen.maxOutputTokens = value;
}
