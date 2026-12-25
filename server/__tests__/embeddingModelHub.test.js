import { describe, it, expect, vi, afterEach } from 'vitest';
import {
    parseHubModelId, isValidModelId, pickWeights, rankConversions, poolingFromConfig,
    detectPrefixes, inspectHubModel, applyCustomOptions,
} from '../lib/embeddingModelHub.js';

const files = (...names) => names.map(n => ({ rfilename: n, size: 100e6 }));
const TOKENIZER = ['config.json', 'tokenizer.json', 'tokenizer_config.json'];

describe('parseHubModelId', () => {
    it.each([
        ['google/embeddinggemma-300m', 'google/embeddinggemma-300m'],
        [' https://huggingface.co/google/embeddinggemma-300m ', 'google/embeddinggemma-300m'],
        ['huggingface.co/Xenova/bge-m3/tree/main/onnx?x=1#y', 'Xenova/bge-m3'],
        ['https://hf.co/nomic-ai/nomic-embed-text-v1.5', 'nomic-ai/nomic-embed-text-v1.5'],
    ])('reads %s', (input, id) => expect(parseHubModelId(input)).toBe(id));

    it.each([
        '', null, 'embeddinggemma', 'https://evil.com/a/b', 'https://huggingface.co.evil.com/a/b',
        'https://huggingface.co/datasets/a/b', 'https://huggingface.co/google', '../..', 'a/..', 'a\\b/c',
    ])('refuses %s', (input) => expect(parseHubModelId(input)).toBeNull());

    it('never lets an id climb out of the cache folder', () => {
        for (const id of ['a/..', '../a', './a', 'a/b/c', 'a/b..c', 'C:/x']) expect(isValidModelId(id)).toBe(false);
    });
});

describe('pickWeights', () => {
    it('prefers q8 and counts weights kept beside the graph', () => {
        const info = { siblings: files(...TOKENIZER, 'onnx/model.onnx', 'onnx/model_quantized.onnx', 'onnx/model_quantized.onnx_data') };
        expect(pickWeights(info)).toEqual({
            dtype: 'q8', weightsFile: 'onnx/model_quantized.onnx', dataFiles: ['onnx/model_quantized.onnx_data'], approxDownloadMB: 300,
        });
    });
    it('falls back to full precision, and refuses gated or ONNX-less repos', () => {
        expect(pickWeights({ siblings: files(...TOKENIZER, 'onnx/model.onnx') }).dtype).toBe('fp32');
        expect(pickWeights({ siblings: files(...TOKENIZER, 'model.safetensors') })).toBeNull();
        expect(pickWeights({ gated: 'manual', siblings: files(...TOKENIZER, 'onnx/model.onnx') })).toBeNull();
    });
});

it('ranks trusted conversions first and drops fine-tunes', () => {
    expect(rankConversions('BAAI/bge-m3', [
        { id: 'someone/BGE-m3-ko', downloads: 999 },
        { id: 'someone/bge-m3-ONNX', downloads: 500 },
        { id: 'Xenova/bge-m3', downloads: 5 },
        { id: 'onnx-community/bge-m3-ONNX', downloads: 1 },
    ])).toEqual(['onnx-community/bge-m3-ONNX', 'Xenova/bge-m3', 'someone/bge-m3-ONNX']);
});

it('reads pooling and prefixes', () => {
    expect(poolingFromConfig({ pooling_mode_lasttoken: true })).toBe('last_token');
    expect(poolingFromConfig(null)).toBeNull();
    expect(detectPrefixes(['a/b'], { prompts: { query: 'Q\n:', document: '' } })).toEqual({ queryPrefix: 'Q\n:', passagePrefix: '' });
    expect(detectPrefixes(['google/embeddinggemma-300m'], null)).toEqual({
        queryPrefix: 'task: search result | query: ', passagePrefix: 'title: none | text: ',
    });
    expect(detectPrefixes(['a/plain'], null)).toEqual({ queryPrefix: '', passagePrefix: '' });
});

it('checks the player’s options', () => {
    const found = { queryPrefix: 'a', passagePrefix: 'b' };
    expect(applyCustomOptions(found, { queryPrefix: '', pooling: 'cls' })).toMatchObject({ queryPrefix: '', passagePrefix: 'b', forcedPooling: 'cls' });
    expect(() => applyCustomOptions(found, { pooling: 'max' })).toThrow(/pooling/);
    expect(() => applyCustomOptions(found, { queryPrefix: 'x'.repeat(501) })).toThrow(/500/);
});

describe('inspectHubModel', () => {
    afterEach(() => vi.unstubAllGlobals());
    const hub = (routes) => vi.stubGlobal('fetch', vi.fn(async (url) => {
        const hit = Object.entries(routes).find(([k]) => String(url).includes(k));
        return hit ? new Response(JSON.stringify(hit[1])) : new Response('no', { status: 401 });
    }));

    it('swaps a gated original for its public conversion', async () => {
        hub({
            '/api/models/google/embeddinggemma-300m?': { id: 'google/embeddinggemma-300m', gated: 'manual', pipeline_tag: 'sentence-similarity', siblings: files('config.json') },
            '/api/models?filter=': [{ id: 'onnx-community/embeddinggemma-300m-ONNX' }],
            '/api/models/onnx-community/': { id: 'onnx-community/embeddinggemma-300m-ONNX', siblings: files(...TOKENIZER, 'onnx/model_quantized.onnx') },
        });
        expect(await inspectHubModel('https://huggingface.co/google/embeddinggemma-300m')).toMatchObject({
            requestedId: 'google/embeddinggemma-300m', id: 'onnx-community/embeddinggemma-300m-ONNX',
            dtype: 'q8', pooling: null, passagePrefix: 'title: none | text: ',
        });
    });

    it('prefers a compressed conversion over a full-precision original', async () => {
        const original = { id: 'BAAI/bge-m3', siblings: files(...TOKENIZER, 'onnx/model.onnx') };
        const conversion = { id: 'Xenova/bge-m3', siblings: files(...TOKENIZER, 'onnx/model_quantized.onnx') };
        hub({ '/api/models/BAAI/': original, '/api/models?filter=': [{ id: 'Xenova/bge-m3' }], '/api/models/Xenova/': conversion });
        expect(await inspectHubModel('BAAI/bge-m3')).toMatchObject({ id: 'Xenova/bge-m3', dtype: 'q8' });
        hub({ '/api/models/BAAI/': original, '/api/models?filter=': [] });
        expect(await inspectHubModel('BAAI/bge-m3')).toMatchObject({ id: 'BAAI/bge-m3', dtype: 'fp32' });
    });

    it('explains an unknown repo, a chat model, and being offline', async () => {
        hub({ '/api/models/a/chat': { id: 'a/chat', pipeline_tag: 'text-generation' } });
        await expect(inspectHubModel('a/none')).rejects.toMatchObject({ status: 404 });
        await expect(inspectHubModel('a/chat')).rejects.toThrow(/not an embedding model/);
        vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
        await expect(inspectHubModel('a/b')).rejects.toMatchObject({ status: 502 });
    });
});
