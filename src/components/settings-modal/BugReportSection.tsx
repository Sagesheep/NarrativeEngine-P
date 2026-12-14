import { useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { APP_VERSION } from '../../version';
import { getActiveCalls, getCallHistory } from '../../services/llm/utilityCallTracker';
import { getCapturedLogs } from '../../services/infrastructure/consoleCapture';
import { buildBugReport } from '../../services/infrastructure/bugReport';

const RECENT_MESSAGES = 4;

function count(value: unknown): number {
    return Array.isArray(value) ? value.length : 0;
}

function collectBugReport(note: string, hideStory: boolean): string {
    const state = useAppStore.getState() as unknown as Record<string, unknown> & {
        settings: unknown;
        activeCampaignId: string | null;
        pipelinePhase?: string;
        messages: { role: string; content: string }[];
    };
    return buildBugReport({
        note,
        hideStory,
        now: Date.now(),
        appVersion: APP_VERSION,
        userAgent: navigator.userAgent,
        pipelinePhase: state.pipelinePhase,
        settings: state.settings,
        campaign: {
            id: state.activeCampaignId,
            counts: {
                messages: count(state.messages),
                npcs: count(state.npcLedger),
                locations: count(state.locationLedger),
                entities: count(state.entities),
                'archive entries': count(state.archiveIndex),
                chapters: count(state.chapters),
                'lore chunks': count(state.loreChunks),
            },
            recentMessages: (state.messages ?? []).slice(-RECENT_MESSAGES).map(m => ({ role: m.role, content: m.content ?? '' })),
        },
        calls: [...getCallHistory(), ...getActiveCalls()],
        logs: getCapturedLogs(),
    });
}

export function BugReportSection() {
    const [note, setNote] = useState('');
    const [hideStory, setHideStory] = useState(true);
    const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
    const [fallback, setFallback] = useState('');

    const copy = async () => {
        const report = collectBugReport(note, hideStory);
        try {
            await navigator.clipboard.writeText(report);
            setStatus('copied');
            setFallback('');
        } catch {
            // Clipboard can be blocked (no focus, insecure origin): show the text to copy by hand.
            setStatus('failed');
            setFallback(report);
        }
    };

    return (
        <div className="bg-void p-4 border border-border rounded space-y-3">
            <div>
                <label className="text-[11px] text-text-primary uppercase tracking-wider font-bold">Bug report</label>
                <p className="text-[9px] text-text-dim mt-1">
                    Copies your version, settings, recent AI calls and console errors. API keys are never included.
                </p>
            </div>
            <textarea
                value={note}
                onChange={e => { setNote(e.target.value); setStatus('idle'); }}
                placeholder="What did you do, what did you expect, what happened?"
                rows={3}
                className="w-full bg-surface border border-border rounded px-3 py-2 text-xs text-text-primary"
            />
            <label className="flex items-center gap-2 text-[10px] text-text-dim">
                <input type="checkbox" checked={hideStory} onChange={e => { setHideStory(e.target.checked); setStatus('idle'); }} />
                Hide story text (only message lengths are copied)
            </label>
            <div className="flex items-center gap-3">
                <button
                    onClick={copy}
                    className="px-3 py-1.5 text-[10px] uppercase tracking-wider font-bold border border-terminal text-terminal rounded hover:bg-terminal/10"
                >
                    Copy bug report
                </button>
                {status === 'copied' && <span className="text-[10px] text-terminal">Copied. Paste it with your bug post.</span>}
                {status === 'failed' && <span className="text-[10px] text-amber-400">Couldn't reach the clipboard. Copy the text below.</span>}
            </div>
            {fallback && (
                <textarea readOnly value={fallback} rows={8} onFocus={e => e.target.select()}
                    className="w-full bg-surface border border-border rounded px-3 py-2 text-[10px] font-mono text-text-dim" />
            )}
        </div>
    );
}
