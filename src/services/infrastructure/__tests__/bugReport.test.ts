import { describe, expect, it, beforeEach } from 'vitest';
import { buildBugReport, maskSecrets, redactSettings, type BugReportInput } from '../bugReport';
import { clearCapturedLogs, getCapturedLogs, recordLog } from '../consoleCapture';
import type { UtilityCallRecord } from '../../llm/utilityCallTracker';

const SECRET = 'sk-abcdef1234567890SECRET';

function call(overrides: Partial<UtilityCallRecord> = {}): UtilityCallRecord {
    return {
        id: 'c1', label: 'npcDetect', endpointName: 'utility', startedAt: 1_000, deadline: 61_000,
        initialTimeoutMs: 60_000, extensions: 0, status: 'success', durationMs: 2_500,
        sentRequests: ['PROMPT BODY THAT MUST NOT LEAK'], receivedResponses: ['RESPONSE BODY'],
        ...overrides,
    };
}

function input(overrides: Partial<BugReportInput> = {}): BugReportInput {
    return {
        note: 'Turn froze after combat',
        hideStory: true,
        now: Date.UTC(2026, 11, 14, 12),
        appVersion: '2.2.0',
        userAgent: 'test-agent',
        pipelinePhase: 'idle',
        settings: {
            providers: [{ name: 'main', apiKey: SECRET, endpoint: `https://user:pw@api.example.com/v1?key=${SECRET}`, model: 'm1' }],
            tts: { accessToken: '', voice: 'alto' },
            customPrompt: 'x'.repeat(500),
            debugMode: false,
        },
        campaign: {
            id: 'camp1',
            counts: { messages: 2, npcs: 1 },
            recentMessages: [{ role: 'user', content: 'The dragon whispers my secret name' }],
        },
        calls: [call(), call({ id: 'c2', label: 'summarize', status: 'error', startedAt: 2_000, errorMessage: `401 for Bearer ${SECRET}` })],
        logs: [{ at: 3_000, level: 'error', message: `fetch failed with key ${SECRET}` }],
        ...overrides,
    };
}

describe('bug report', () => {
    it('never contains api keys, tokens or URL credentials', () => {
        const report = buildBugReport(input());
        expect(report).not.toContain('abcdef1234567890');
        expect(report).not.toContain('user:pw');
        expect(report).toContain('"apiKey": "[set]"');
        expect(report).toContain('"accessToken": "[empty]"');
        expect(report).toContain('https://api.example.com/v1?[query removed]');
    });

    it('leaves out request and response bodies and shortens long settings text', () => {
        const report = buildBugReport(input());
        expect(report).not.toContain('PROMPT BODY');
        expect(report).not.toContain('RESPONSE BODY');
        expect(report).toContain('"customPrompt": "[text, 500 chars]"');
    });

    it('hides story text unless asked to show it', () => {
        expect(buildBugReport(input())).not.toContain('dragon');
        expect(buildBugReport(input())).toContain('user: [hidden, 34 chars]');
        expect(buildBugReport(input({ hideStory: false }))).toContain('The dragon whispers my secret name');
    });

    it('lists calls with failures and the user note', () => {
        const report = buildBugReport(input());
        expect(report).toContain('Turn froze after combat');
        expect(report).toContain('AI calls (last 2, 1 not successful)');
        expect(report).toMatch(/summarize \| @utility \| error/);
        expect(report).toContain('error: 401 for Bearer [redacted]');
    });

    it('masks common key shapes in free text', () => {
        expect(maskSecrets('AIzaSyA1234567890abcdefghijkl')).toBe('[redacted]');
        expect(maskSecrets('GET /x?api_key=abc123&y=1')).toBe('GET /x?api_key=[redacted]&y=1');
        expect(redactSettings({ nested: { password: 'hunter2' } })).toEqual({ nested: { password: '[set]' } });
    });
});

describe('console capture', () => {
    beforeEach(() => clearCapturedLogs());

    it('keeps only the newest 200 entries and caps long messages', () => {
        for (let i = 0; i < 250; i++) recordLog('warn', [`warning ${i}`], i);
        const logs = getCapturedLogs();
        expect(logs).toHaveLength(200);
        expect(logs[0].message).toBe('warning 50');
        recordLog('error', ['y'.repeat(5000)]);
        expect(getCapturedLogs().at(-1)!.message.length).toBeLessThan(1100);
    });

    it('turns errors into their stack text', () => {
        recordLog('error', [new Error('boom')]);
        expect(getCapturedLogs()[0].message).toContain('boom');
    });
});
