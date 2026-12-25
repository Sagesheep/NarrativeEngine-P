import { useState } from 'react';
import { Download, Loader2, Search } from 'lucide-react';
import { useTranslation } from '../../i18n/useTranslation';

/** Mirrors `previewCustomModel` in server/services/embeddingModelService.js. */
type Preview = {
    requestedId: string;
    id: string;
    dtype: string;
    approxDownloadMB: number;
    pooling: string | null;
    queryPrefix: string;
    passagePrefix: string;
};

type Props = {
    busy: boolean;
    /** POST to an /embedding path; toasts and resolves null on failure. */
    post: (path: string, body: unknown) => Promise<unknown>;
};

const FIELD = 'w-full bg-surface border border-border rounded px-2 py-1.5 text-[11px] text-text-primary focus:border-terminal/50 outline-none';

/**
 * Add an embedding model from a Hugging Face URL. Checking the URL downloads
 * nothing: it shows which repo will really be used (often an ONNX conversion of the
 * pasted one), its size, and the prefixes found for it, which the player can correct.
 */
export function CustomEmbeddingModelForm({ busy, post }: Props) {
    const { t } = useTranslation();
    const [url, setUrl] = useState('');
    const [checking, setChecking] = useState(false);
    const [preview, setPreview] = useState<Preview | null>(null);
    const [pooling, setPooling] = useState('auto');

    const check = async () => {
        setChecking(true);
        const found = (await post('custom/preview', { url })) as Preview | null;
        setPreview(found);
        setPooling('auto');
        setChecking(false);
    };

    const add = async () => {
        if (!preview) return;
        const started = await post('custom', {
            url: preview.id,
            pooling,
            queryPrefix: preview.queryPrefix,
            passagePrefix: preview.passagePrefix,
        });
        if (started) {
            setPreview(null);
            setUrl('');
        }
    };

    return (
        <div className="border border-border border-dashed rounded p-2.5 space-y-2">
            <label htmlFor="custom-embedder-url" className="block text-[11px] font-bold text-text-primary">
                {t('settings.embeddingModel.custom.title')}
            </label>
            <p className="text-[10px] text-text-dim leading-tight">{t('settings.embeddingModel.custom.help')}</p>
            <form
                className="flex gap-2"
                onSubmit={e => { e.preventDefault(); if (url.trim() && !busy && !checking) void check(); }}
            >
                <input
                    id="custom-embedder-url"
                    type="text"
                    value={url}
                    disabled={busy || checking}
                    onChange={e => { setUrl(e.target.value); setPreview(null); }}
                    placeholder="https://huggingface.co/google/embeddinggemma-300m"
                    className={FIELD}
                />
                <button
                    type="submit"
                    disabled={busy || checking || !url.trim()}
                    className="shrink-0 text-[10px] uppercase tracking-widest border border-border text-text-primary px-3 py-1.5 rounded hover:border-terminal/50 disabled:opacity-50 flex items-center gap-1.5"
                >
                    {checking ? <Loader2 size={10} className="animate-spin" /> : <Search size={10} />}
                    {t('settings.embeddingModel.custom.check')}
                </button>
            </form>

            {preview && (
                <div className="space-y-2">
                    <div className="text-[11px] text-text-primary break-all">
                        {preview.id} · {preview.dtype} · ~{preview.approxDownloadMB} MB
                    </div>
                    {preview.id !== preview.requestedId && (
                        <p className="text-[10px] text-amber-400">
                            {t('settings.embeddingModel.custom.converted', { requested: preview.requestedId, id: preview.id })}
                        </p>
                    )}
                    <details>
                        <summary className="text-[10px] text-text-dim cursor-pointer">{t('settings.embeddingModel.custom.advanced')}</summary>
                        <div className="space-y-2 pt-2">
                            <p className="text-[10px] text-text-dim leading-tight">{t('settings.embeddingModel.custom.advancedHelp')}</p>
                            {/* Textareas: some models' prefixes contain a line break. */}
                            <label className="block text-[10px] text-text-dim">
                                {t('settings.embeddingModel.custom.queryPrefix')}
                                <textarea rows={2} maxLength={500} className={FIELD} value={preview.queryPrefix} disabled={busy}
                                    onChange={e => setPreview({ ...preview, queryPrefix: e.target.value })} />
                            </label>
                            <label className="block text-[10px] text-text-dim">
                                {t('settings.embeddingModel.custom.passagePrefix')}
                                <textarea rows={2} maxLength={500} className={FIELD} value={preview.passagePrefix} disabled={busy}
                                    onChange={e => setPreview({ ...preview, passagePrefix: e.target.value })} />
                            </label>
                            <label className="block text-[10px] text-text-dim">
                                {t('settings.embeddingModel.custom.pooling')}
                                <select className={FIELD} value={pooling} disabled={busy} onChange={e => setPooling(e.target.value)}>
                                    <option value="auto">{t('settings.embeddingModel.custom.poolingAuto')}</option>
                                    <option value="mean">Mean</option>
                                    <option value="cls">CLS</option>
                                    <option value="last_token">Last token</option>
                                </select>
                            </label>
                        </div>
                    </details>
                    <button
                        type="button"
                        disabled={busy}
                        onClick={() => void add()}
                        className="text-[10px] uppercase tracking-widest bg-terminal/10 border border-terminal/30 text-terminal px-3 py-1.5 rounded hover:bg-terminal/20 disabled:opacity-50 flex items-center gap-1.5"
                    >
                        <Download size={10} />
                        {t('settings.embeddingModel.download')}
                    </button>
                </div>
            )}
        </div>
    );
}
