import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';

/**
 * The model switch as the settings screen drives it: download with progress,
 * then switch, re-open the store and re-index. A failed download (offline, a
 * dropped connection) must leave the running model and the saved choice alone.
 */

const state = vi.hoisted(() => ({
    active: 'english',
    downloaded: { english: true, multilingual: false },
    download: null,
    jobs: [],
}));

vi.mock('../lib/embedder.js', async (importOriginal) => {
    const real = await importOriginal();
    return {
        ...real,
        getActiveModelKey: () => state.active,
        isModelDownloaded: (k) => !!state.downloaded[k],
        downloadModel: (...args) => state.download(...args),
        loadCustomModel: (...args) => state.loadCustom(...args),
        setActiveModel: vi.fn((k) => { state.active = k; }),
        warmup: vi.fn(async () => true),
    };
});
vi.mock('../lib/vectorStore.js', () => ({
    initDb: vi.fn(),
    getDb: vi.fn(() => null),
    markVectorStoreUnavailable: vi.fn(),
    EMBEDDING_VERSIONS: { scene: 2, lore: 1, rule: 1 },
}));
vi.mock('../lib/embeddingModelHub.js', async (importOriginal) => ({
    ...(await importOriginal()),
    inspectHubModel: (...args) => state.inspect(...args),
}));
vi.mock('../lib/embedJobs.js', () => ({ getActiveJobs: () => state.jobs }));
vi.mock('../services/archiveService.js', () => ({ reindexEmbeddings: vi.fn(async () => ({})) }));
vi.mock('../routes/rules.js', () => ({ reindexCampaignRules: vi.fn(async () => ({ status: 'success' })) }));

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'embed-model-svc-'));
process.env.DATA_DIR = tmpDir;

const { SETTINGS_FILE } = await import('../lib/fileStore.js');
const svc = await import('../services/embeddingModelService.js');
const vectorStore = await import('../lib/vectorStore.js');
const embedder = await import('../lib/embedder.js');

const savedChoice = () => {
    try { return JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf-8')).settings?.embeddingModelKey; } catch { return undefined; }
};
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0)); };

beforeEach(() => {
    state.active = 'english';
    state.downloaded = { english: true, multilingual: false };
    state.jobs = [];
    svc._resetEmbeddingModelState();
    vi.clearAllMocks();
    fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify({ settings: { theme: 'dark' } }), 'utf-8');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterAll(() => {
    vi.restoreAllMocks();
    fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('embedding model service', () => {
    it('reports every model and which is running', () => {
        const s = svc.getEmbeddingModelStatus();
        expect(s.active).toBe('english');
        expect(s.selected).toBe('english');
        expect(s.models.map(m => [m.key, m.downloaded])).toEqual([
            ['english', true],
            ['english-gte', false],
            ['multilingual', false],
            ['multilingual-base', false],
            ['multilingual-large', false],
        ]);
        expect(s.models.find(m => m.key === 'multilingual').approxDownloadMB).toBeGreaterThan(0);
    });

    it('downloads with progress, then switches, rebuilds the store and saves the choice', async () => {
        let finish;
        state.download = vi.fn((_key, onProgress) => {
            onProgress({ status: 'progress', file: 'onnx/model_quantized.onnx', loaded: 50, total: 100 });
            onProgress({ status: 'progress', file: 'tokenizer.json', loaded: 10, total: 20 });
            return new Promise(r => { finish = r; });
        });

        expect(svc.selectEmbeddingModel('multilingual')).toEqual({ status: 'downloading' });
        const mid = svc.getEmbeddingModelStatus();
        expect(mid.download).toMatchObject({ key: 'multilingual', state: 'downloading', loaded: 60, total: 120 });
        expect(mid.active).toBe('english');
        expect(savedChoice()).toBeUndefined();

        const pipeline = { fake: true };
        finish(pipeline);
        await settle();

        expect(embedder.setActiveModel).toHaveBeenCalledWith('multilingual', pipeline);
        expect(vectorStore.initDb).toHaveBeenCalledTimes(1);
        expect(savedChoice()).toBe('multilingual');
        expect(svc.getEmbeddingModelStatus().download.state).toBe('done');
    });

    it('keeps the current model when the download fails (offline)', async () => {
        state.download = vi.fn(async () => { throw new Error('fetch failed'); });
        svc.selectEmbeddingModel('multilingual');
        await settle();

        const s = svc.getEmbeddingModelStatus();
        expect(s.download).toMatchObject({ state: 'failed', error: 'fetch failed' });
        expect(s.active).toBe('english');
        expect(savedChoice()).toBeUndefined();
        expect(embedder.setActiveModel).not.toHaveBeenCalled();
        expect(vectorStore.initDb).not.toHaveBeenCalled();
    });

    it('switches at once to a model already on disk', () => {
        state.downloaded.multilingual = true;
        expect(svc.selectEmbeddingModel('multilingual')).toEqual({ status: 'switched' });
        expect(embedder.setActiveModel).toHaveBeenCalledWith('multilingual', null);
        expect(vectorStore.initDb).toHaveBeenCalledTimes(1);
        expect(savedChoice()).toBe('multilingual');
    });

    it('does nothing for the model already running', () => {
        expect(svc.selectEmbeddingModel('english')).toEqual({ status: 'unchanged' });
        expect(vectorStore.initDb).not.toHaveBeenCalled();
    });

    it('refuses an unknown model and a switch while indexing runs', () => {
        expect(() => svc.selectEmbeddingModel('klingon')).toThrow(/Unknown/);
        state.jobs = [{ campaignId: 'c', kind: 'archive' }];
        expect(() => svc.selectEmbeddingModel('multilingual')).toThrow(svc.EmbeddingModelError);
    });
});

describe('custom Hugging Face models', () => {
    const found = {
        requestedId: 'google/embeddinggemma-300m', id: 'onnx-community/embeddinggemma-300m-ONNX',
        dtype: 'q8', weightsFile: 'onnx/model_quantized.onnx', dataFiles: ['onnx/model_quantized.onnx_data'],
        approxDownloadMB: 330, pooling: null, queryPrefix: 'q: ', passagePrefix: 'p: ',
    };
    const key = 'custom:onnx-community/embeddinggemma-300m-ONNX';
    const pipeline = { fake: true };
    const specOf = (f) => ({ ...f, key, provider: 'local-custom', dims: 768, pooling: 'sentence_embedding' });
    const savedModels = () => JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf-8')).settings.embeddingCustomModels ?? [];

    beforeEach(() => {
        for (const m of embedder.listModels()) if (m.key.startsWith('custom:')) embedder.deleteCustomModel(m.key);
        state.inspect = vi.fn(async () => ({ ...found }));
        state.loadCustom = vi.fn(async (f) => ({ model: pipeline, spec: specOf(f) }));
    });

    it('downloads, lists and switches to it, with the edited prefix', async () => {
        await svc.addCustomModel({ url: found.id, queryPrefix: 'mine: ' });
        expect(svc.getEmbeddingModelStatus().download).toMatchObject({ key, estimateMB: 330 });
        await settle();
        expect(embedder.setActiveModel).toHaveBeenCalledWith(key, pipeline);
        expect(savedChoice()).toBe(key);
        expect(savedModels()).toEqual([expect.objectContaining({ key, dims: 768, queryPrefix: 'mine: ', passagePrefix: 'p: ' })]);
        expect(svc.getEmbeddingModelStatus().models.at(-1)).toMatchObject({ key, custom: true });
        expect(embedder.formatQuery('x', key)).toBe('mine: x');
    });

    it('leaves nothing behind when the model does not work', async () => {
        state.loadCustom = vi.fn(async () => { throw new Error('bad model'); });
        await svc.addCustomModel({ url: found.id });
        await settle();
        expect(svc.getEmbeddingModelStatus().download).toMatchObject({ state: 'failed', error: 'bad model' });
        expect(savedModels()).toEqual([]);
        expect(state.active).toBe('english');
    });

    it('is ready for another try after a failed lookup, and refuses a second add meanwhile', async () => {
        let fail;
        state.inspect = vi.fn(() => new Promise((_, rej) => { fail = rej; }));
        const first = svc.addCustomModel({ url: 'a/b' });
        await expect(svc.addCustomModel({ url: 'a/b' })).rejects.toMatchObject({ status: 409 });
        fail(new Error('nope'));
        await expect(first).rejects.toThrow('nope');
        expect(svc.getEmbeddingModelStatus().download.state).toBe('idle');
    });

    it('refuses a model the registry already has', async () => {
        state.inspect = vi.fn(async () => ({ ...found, id: 'Xenova/multilingual-e5-small' }));
        await expect(svc.previewCustomModel('x/y')).rejects.toMatchObject({ status: 409 });
    });

    it('removes only an added model that is not running, with its files', async () => {
        await svc.addCustomModel({ url: found.id });
        await settle();
        expect(() => svc.removeCustomModel(key)).toThrow(/Switch to another/);
        expect(() => svc.removeCustomModel('multilingual')).toThrow(/not a model you added/);

        const dir = path.join(tmpDir, '.embeddings_cache', ...found.id.split('/'));
        fs.mkdirSync(dir, { recursive: true });
        state.active = 'english';
        svc.removeCustomModel(key);
        expect(fs.existsSync(dir)).toBe(false);
        expect(savedModels()).toEqual([]);
        expect(savedChoice()).toBe('english');
    });
});
