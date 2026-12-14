/**
 * Builds the plain-text bug report the Debug tab copies to the clipboard.
 * Pure: every input is passed in, so it can be tested without the store.
 *
 * Secrets never go in: settings fields that look like keys, tokens or
 * passwords become "[set]" / "[empty]", URLs lose credentials and query
 * strings, and key-shaped strings in log and error text are masked.
 */

import type { CapturedLog } from './consoleCapture';
import type { UtilityCallRecord } from '../llm/utilityCallTracker';

export type BugReportMessage = { role: string; content: string };

export type BugReportInput = {
    note: string;
    hideStory: boolean;
    now: number;
    appVersion: string;
    userAgent: string;
    pipelinePhase?: string;
    settings: unknown;
    campaign: {
        id: string | null;
        counts: Record<string, number>;
        recentMessages: BugReportMessage[];
    };
    calls: UtilityCallRecord[];
    logs: CapturedLog[];
};

const SECRET_KEY = /(api[-_]?key|token|secret|password|passwd|authorization|bearer|credential|cookie)/i;
const MAX_SETTING_STRING = 300;
const MAX_CALLS = 30;
const MAX_LOGS = 50;
const MAX_STORY_SNIPPET = 300;

/** Masks key-shaped strings inside free text (errors, console lines). */
export function maskSecrets(text: string): string {
    return text
        .replace(/\b(sk|pk|rk|gsk|xai|key)-[A-Za-z0-9_-]{8,}/g, '$1-[redacted]')
        .replace(/\bAIza[0-9A-Za-z_-]{20,}/g, '[redacted]')
        .replace(/(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [redacted]')
        .replace(/([?&](?:key|api_key|apikey|token|access_token)=)[^&\s"']+/gi, '$1[redacted]');
}

function cleanUrl(value: string): string {
    try {
        const url = new URL(value);
        url.username = '';
        url.password = '';
        const hadQuery = url.search.length > 0;
        url.search = '';
        url.hash = '';
        return hadQuery ? `${url.toString()}?[query removed]` : url.toString();
    } catch {
        return value;
    }
}

/** Deep copy of settings with secrets blanked and long text shortened. */
export function redactSettings(node: unknown, key = ''): unknown {
    if (Array.isArray(node)) return node.map(item => redactSettings(item));
    if (node && typeof node === 'object') {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(node as Record<string, unknown>)) out[k] = redactSettings(v, k);
        return out;
    }
    if (typeof node === 'string') {
        if (SECRET_KEY.test(key)) return node.length > 0 ? '[set]' : '[empty]';
        if (/^https?:\/\//i.test(node)) return cleanUrl(node);
        const masked = maskSecrets(node);
        if (masked.length > MAX_SETTING_STRING) return `[text, ${masked.length} chars]`;
        return masked;
    }
    return node;
}

function time(ms: number): string {
    return new Date(ms).toISOString().slice(11, 19);
}

function seconds(ms: number | undefined): string {
    return ms == null ? '—' : `${(ms / 1000).toFixed(1)}s`;
}

function storySnippet(text: string, hide: boolean): string {
    const flat = text.replace(/\s+/g, ' ').trim();
    if (hide) return `[hidden, ${flat.length} chars]`;
    const limit = MAX_STORY_SNIPPET;
    return flat.length > limit ? `${flat.slice(0, limit)}… [${flat.length} chars]` : flat;
}

function callLine(call: UtilityCallRecord): string {
    const duration = call.durationMs ?? (call.settledAt ? call.settledAt - call.startedAt : undefined);
    const parts = [
        time(call.startedAt),
        call.label,
        `@${call.endpointName || '?'}`,
        call.status,
        seconds(duration),
        `timeout ${seconds(call.initialTimeoutMs)}`,
    ];
    if (call.extensions > 0) parts.push(`extended x${call.extensions}`);
    if (call.cost) parts.push(`cost ${call.cost.amount} ${call.cost.currency}`);
    let line = `- ${parts.join(' | ')}`;
    if (call.errorMessage) line += `\n  error: ${maskSecrets(call.errorMessage).slice(0, 500)}`;
    for (const warning of call.warnings ?? []) line += `\n  warning: ${maskSecrets(warning).slice(0, 300)}`;
    return line;
}

export function buildBugReport(input: BugReportInput): string {
    const lines: string[] = [];
    const push = (...more: string[]) => lines.push(...more);

    push('## Narrative Engine bug report', '');
    push('### What happened', input.note.trim() || '(no description given)', '');

    push('### Environment');
    push(`- App version: ${input.appVersion}`);
    push(`- Report time: ${new Date(input.now).toISOString()}`);
    push(`- Browser: ${input.userAgent}`);
    if (input.pipelinePhase) push(`- Pipeline phase now: ${input.pipelinePhase}`);
    push('');

    push('### Campaign');
    push(`- Id: ${input.campaign.id ?? '(none open)'}`);
    for (const [name, count] of Object.entries(input.campaign.counts)) push(`- ${name}: ${count}`);
    if (input.campaign.recentMessages.length > 0) {
        push('', `Last ${input.campaign.recentMessages.length} messages${input.hideStory ? ' (story text hidden)' : ''}:`);
        for (const msg of input.campaign.recentMessages) push(`- ${msg.role}: ${storySnippet(msg.content, input.hideStory)}`);
    }
    push('');

    const calls = [...input.calls].sort((a, b) => a.startedAt - b.startedAt).slice(-MAX_CALLS);
    const failed = calls.filter(call => call.status !== 'success' && call.status !== 'running').length;
    push(`### AI calls (last ${calls.length}, ${failed} not successful)`);
    push(calls.length ? calls.map(callLine).join('\n') : '(none recorded since the app started)');
    push('');

    const logs = input.logs.slice(-MAX_LOGS);
    push(`### Console warnings and errors (last ${logs.length})`);
    if (logs.length === 0) push('(none)');
    for (const log of logs) {
        const text = maskSecrets(log.message);
        push(`- ${time(log.at)} ${log.level.toUpperCase()}: ${input.hideStory && text.length > 300 ? `${text.slice(0, 300)}… [${text.length} chars]` : text}`);
    }
    push('');

    push('### Settings (keys removed)');
    push('```json', JSON.stringify(redactSettings(input.settings), null, 2), '```');

    return lines.join('\n');
}

