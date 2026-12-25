/**
 * Looks up a player-supplied Hugging Face model and works out how to run it.
 *
 * The embedder runs ONNX files through transformers.js, but the page a player
 * pastes is usually the original PyTorch repo (google/embeddinggemma-300m), which
 * has none and may be gated. When that happens this looks for a public ONNX
 * conversion of the same model and reports it, so the settings screen can show
 * what will really be downloaded before anything is.
 *
 * Only huggingface.co is ever contacted.
 */

const HUB = 'https://huggingface.co';
const TIMEOUT_MS = 15_000;
const PREFIX_MAX = 500;

/** transformers.js dtypes that run on the CPU, best trade-off first, and their file. */
const WEIGHTS = Object.freeze([
    ['q8', 'onnx/model_quantized.onnx'],
    ['int8', 'onnx/model_int8.onnx'],
    ['uint8', 'onnx/model_uint8.onnx'],
    ['q4', 'onnx/model_q4.onnx'],
    ['fp32', 'onnx/model.onnx'],
]);

/** Tasks an embedding model is published under. Untagged repos are let through. */
const EMBEDDING_TASKS = new Set(['feature-extraction', 'sentence-similarity', 'fill-mask']);

/** Publishers whose conversions are made for transformers.js; preferred over others. */
const TRUSTED_CONVERTERS = ['onnx-community', 'Xenova'];

/**
 * Prefixes for well-known families whose repos do not publish them in a readable
 * file (gated, or documented only in the model card).
 */
const KNOWN_PREFIXES = [
    [/embeddinggemma/i, 'task: search result | query: ', 'title: none | text: '],
    [/(^|[-/])e5-(small|base|large)/i, 'query: ', 'passage: '],
    [/nomic-embed-text/i, 'search_query: ', 'search_document: '],
    [/bge-(small|base|large)-en/i, 'Represent this sentence for searching relevant passages: ', ''],
];

export class HubModelError extends Error {
    constructor(message, status = 400) {
        super(message);
        this.status = status;
    }
}

/** A plain `owner/name`. It becomes a folder path, so dot-only parts are refused. */
export function isValidModelId(id) {
    if (typeof id !== 'string' || id.length > 200) return false;
    const parts = id.split('/');
    return parts.length === 2 && parts.every(p => /^[A-Za-z0-9_][\w.-]*$/.test(p) && !p.includes('..') && !p.endsWith('.'));
}

/** `owner/name` from a Hugging Face URL or a bare id; null for anything else. */
export function parseHubModelId(input) {
    let text = String(input ?? '').trim();
    if (/^(www\.)?(huggingface\.co|hf\.co)\//i.test(text)) text = `https://${text}`;
    if (/^https?:\/\//i.test(text)) {
        let url;
        try { url = new URL(text); } catch { return null; }
        if (!/^(www\.)?(huggingface\.co|hf\.co)$/i.test(url.hostname)) return null;
        const parts = url.pathname.split('/').filter(Boolean);
        if (['datasets', 'spaces', 'docs', 'api', 'collections', 'papers'].includes(parts[0])) return null;
        text = parts.slice(0, 2).join('/');
    }
    return isValidModelId(text) ? text : null;
}

async function hubFetch(path) {
    try {
        return await fetch(HUB + path, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (err) {
        throw new HubModelError(`Could not reach Hugging Face: ${err.message}`, 502);
    }
}

async function fetchModelInfo(id) {
    const res = await hubFetch(`/api/models/${id}?blobs=true`);
    // Hugging Face answers 401, not 404, for a repo that does not exist.
    if (res.status === 401 || res.status === 403 || res.status === 404) return null;
    if (!res.ok) throw new HubModelError(`Hugging Face returned an error (${res.status}).`, 502);
    return res.json();
}

async function fetchRepoJson(id, file) {
    const res = await hubFetch(`/${id}/resolve/main/${file}`);
    if (!res.ok) return null;
    return res.json().catch(() => null);
}

/** The files to run from this repo, or null when the embedder cannot run it. */
export function pickWeights(info) {
    if (!info || info.gated || info.private) return null;
    const sizes = new Map((info.siblings ?? []).map(f => [f.rfilename, f.size ?? 0]));
    if (!['config.json', 'tokenizer.json', 'tokenizer_config.json'].every(f => sizes.has(f))) return null;
    for (const [dtype, weightsFile] of WEIGHTS) {
        if (!sizes.has(weightsFile)) continue;
        // Large models keep their weights beside the graph: x.onnx_data, x.onnx_data_1, …
        const dataFiles = [...sizes.keys()].filter(f => f === `${weightsFile}_data` || f.startsWith(`${weightsFile}_data_`));
        const bytes = [weightsFile, ...dataFiles, 'tokenizer.json'].reduce((sum, f) => sum + sizes.get(f), 0);
        return { dtype, weightsFile, dataFiles, approxDownloadMB: Math.max(1, Math.round(bytes / 1e6)) };
    }
    return null;
}

/** Public ONNX conversions of `baseId`, best first. Fine-tunes (other names) are left out. */
export function rankConversions(baseId, models) {
    const name = baseId.split('/')[1].toLowerCase();
    const rank = (id) => {
        const i = TRUSTED_CONVERTERS.indexOf(id.split('/')[0]);
        return i < 0 ? TRUSTED_CONVERTERS.length : i;
    };
    return models
        .filter(m => isValidModelId(m.id) && [name, `${name}-onnx`].includes(m.id.split('/')[1].toLowerCase()))
        .sort((a, b) => rank(a.id) - rank(b.id) || (b.downloads ?? 0) - (a.downloads ?? 0))
        .map(m => m.id);
}

async function findConversion(baseId) {
    const res = await hubFetch(`/api/models?filter=${encodeURIComponent(`base_model:${baseId}`)}&filter=transformers.js&sort=downloads&limit=50`);
    if (!res.ok) return null;
    const found = await res.json().catch(() => []);
    for (const id of rankConversions(baseId, Array.isArray(found) ? found : []).slice(0, 4)) {
        const info = await fetchModelInfo(id);
        const weights = pickWeights(info);
        if (weights) return { info, weights };
    }
    return null;
}

/** transformers.js pooling name from a sentence-transformers 1_Pooling/config.json. */
export function poolingFromConfig(config) {
    if (config?.pooling_mode_cls_token) return 'cls';
    if (config?.pooling_mode_lasttoken) return 'last_token';
    if (config?.pooling_mode_mean_tokens) return 'mean';
    return null;
}

/** Query / passage prefixes: what the repo publishes, else the known family's, else none. */
export function detectPrefixes(ids, config) {
    const prompts = config?.prompts ?? {};
    const pick = (names) => names.map(n => prompts[n]).find(p => typeof p === 'string' && p) ?? '';
    const queryPrefix = pick(['query', 'search_query', 'Retrieval-query']);
    const passagePrefix = pick(['document', 'passage', 'search_document', 'Retrieval-document']);
    if (queryPrefix || passagePrefix) {
        return { queryPrefix: queryPrefix.slice(0, PREFIX_MAX), passagePrefix: passagePrefix.slice(0, PREFIX_MAX) };
    }
    const known = KNOWN_PREFIXES.find(([re]) => ids.some(id => re.test(id)));
    return { queryPrefix: known?.[1] ?? '', passagePrefix: known?.[2] ?? '' };
}

/**
 * Work out how to run the model at `input` (a URL or `owner/name`).
 * `pooling` is the published setting, or null when the repo does not say.
 * Throws HubModelError with a message meant for the player.
 */
export async function inspectHubModel(input) {
    const requestedId = parseHubModelId(input);
    if (!requestedId) {
        throw new HubModelError('That is not a Hugging Face model. Paste a link like https://huggingface.co/owner/model.');
    }
    let info = await fetchModelInfo(requestedId);
    if (!info) throw new HubModelError(`No public model "${requestedId}" on Hugging Face.`, 404);
    if (!isValidModelId(info.id)) throw new HubModelError(`Unsupported model name: ${info.id}`);
    if (info.pipeline_tag && !EMBEDDING_TASKS.has(info.pipeline_tag)) {
        throw new HubModelError(`"${info.id}" is a ${info.pipeline_tag} model, not an embedding model.`);
    }

    const originalId = info.id;
    let weights = pickWeights(info);
    // Full precision is several times the download and slower on a CPU, so a
    // compressed conversion is worth using even when the original would run.
    if (!weights || weights.dtype === 'fp32') {
        const conversion = await findConversion(originalId);
        if (conversion && (!weights || conversion.weights.dtype !== 'fp32')) ({ info, weights } = conversion);
    }
    if (!weights) {
        throw new HubModelError(`"${originalId}" has no ONNX files this app can run, and no public ONNX conversion was found.`);
    }

    // A conversion often drops the pooling and prompt files; the original has them.
    const base = info.cardData?.base_model;
    const ids = [...new Set([info.id, originalId, ...(Array.isArray(base) ? base : [base])])].filter(isValidModelId).slice(0, 3);
    let pooling = null;
    let prompts = null;
    for (const id of ids) {
        const [poolingConfig, promptConfig] = await Promise.all([
            pooling ? null : fetchRepoJson(id, '1_Pooling/config.json'),
            prompts ? null : fetchRepoJson(id, 'config_sentence_transformers.json'),
        ]);
        pooling ??= poolingFromConfig(poolingConfig);
        if (promptConfig?.prompts && Object.values(promptConfig.prompts).some(Boolean)) prompts ??= promptConfig;
    }

    return { requestedId, id: info.id, ...weights, pooling, ...detectPrefixes(ids, prompts) };
}

export const CUSTOM_POOLINGS = Object.freeze(['auto', 'mean', 'cls', 'last_token']);

/** The player's edits on top of what `inspectHubModel` found, checked. */
export function applyCustomOptions(found, { pooling = 'auto', queryPrefix, passagePrefix } = {}) {
    if (!CUSTOM_POOLINGS.includes(pooling)) throw new HubModelError(`Unknown pooling: ${pooling}`);
    const text = (value, fallback) => {
        if (value === undefined) return fallback;
        if (typeof value !== 'string' || value.length > PREFIX_MAX) {
            throw new HubModelError(`A prefix must be text of at most ${PREFIX_MAX} characters.`);
        }
        return value;
    };
    return {
        ...found,
        // null = decide once the model is loaded (see loadCustomModel).
        forcedPooling: pooling === 'auto' ? null : pooling,
        queryPrefix: text(queryPrefix, found.queryPrefix),
        passagePrefix: text(passagePrefix, found.passagePrefix),
    };
}
