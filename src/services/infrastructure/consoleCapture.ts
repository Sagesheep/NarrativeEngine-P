/**
 * Keeps the last console warnings and errors in memory so the bug report can
 * include them. Nothing is written to disk.
 */

export type CapturedLog = {
    at: number;
    level: 'warn' | 'error';
    message: string;
};

const MAX_LOGS = 200;
const MAX_MESSAGE_CHARS = 1000;

let logs: CapturedLog[] = [];
let installed = false;

function stringify(value: unknown): string {
    if (value instanceof Error) return value.stack ?? `${value.name}: ${value.message}`;
    if (typeof value === 'string') return value;
    try {
        return JSON.stringify(value);
    } catch {
        return String(value);
    }
}

export function recordLog(level: CapturedLog['level'], args: unknown[], at = Date.now()) {
    let message = args.map(stringify).join(' ');
    if (message.length > MAX_MESSAGE_CHARS) message = `${message.slice(0, MAX_MESSAGE_CHARS)}… [+${message.length - MAX_MESSAGE_CHARS} chars]`;
    logs.push({ at, level, message });
    if (logs.length > MAX_LOGS) logs = logs.slice(-MAX_LOGS);
}

export function getCapturedLogs(): CapturedLog[] {
    return [...logs];
}

export function clearCapturedLogs() {
    logs = [];
}

/** Wraps console.warn/error and listens for uncaught errors. Safe to call twice. */
export function installConsoleCapture() {
    if (installed || typeof window === 'undefined') return;
    installed = true;
    for (const level of ['warn', 'error'] as const) {
        const original = console[level].bind(console);
        console[level] = (...args: unknown[]) => {
            try { recordLog(level, args); } catch { /* never break logging */ }
            original(...args);
        };
    }
    window.addEventListener('error', event => {
        recordLog('error', ['Uncaught:', event.error ?? event.message]);
    });
    window.addEventListener('unhandledrejection', event => {
        recordLog('error', ['Unhandled rejection:', event.reason]);
    });
}
