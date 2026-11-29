import { API_BASE } from '../../lib/apiBase';
import type { UtilityCallHandle } from './utilityCallTracker';

/**
 * Drop-in fetch() replacement that relays an AI-provider request through the local
 * server instead of calling the provider directly from the browser. Avoids CORS
 * failures for providers (e.g. NVIDIA) that don't allow browser origins.
 *
 * Call sites already pass a stringified JSON body and a plain headers object,
 * which is exactly what the proxy forwards.
 */
export async function llmFetch(target: string, init?: RequestInit, call?: UtilityCallHandle): Promise<Response> {
    const body = typeof init?.body === 'string' ? init.body : undefined;
    let requestIndex = -1;
    if (call && body !== undefined) {
        const { useAppStore } = await import('../../store/useAppStore');
        if (useAppStore.getState().settings?.debugMode && !init?.signal?.aborted) {
            requestIndex = call.recordRequestBody(body);
        }
    }
    const res = await fetch(`${API_BASE}/llm/proxy`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            target,
            method: init?.method ?? 'GET',
            headers: init?.headers ?? {},
            body,
        }),
        signal: init?.signal ?? undefined,
    });
    if (call && requestIndex >= 0) {
        // Debug mode: read a copy so the caller's own read of `res` is untouched.
        // Kept in the in-memory call tracker only, never saved.
        res.clone().text()
            .then(text => call.recordResponseBody(requestIndex, prettyJson(text)))
            .catch(() => { /* aborted mid-body: nothing to show */ });
    }
    return res;
}

function prettyJson(text: string): string {
    try {
        return JSON.stringify(JSON.parse(text), null, 2);
    } catch {
        return text;
    }
}
