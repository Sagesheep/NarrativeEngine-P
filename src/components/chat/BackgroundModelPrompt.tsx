import { useState } from 'react';
import { Cpu, X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import type { LLMProvider } from '../../types';

const sameModel = (a: LLMProvider | undefined, b: LLMProvider | undefined) =>
    !!a && !!b && a.endpoint === b.endpoint && a.modelName === b.modelName;

/**
 * The cheaper model the after-turn jobs would use, or undefined when there is
 * nothing to choose: no Utility or Summarizer model, or it is the Story model.
 */
function useCheaperBackgroundModel(): LLMProvider | undefined {
    // Read the endpoints through settings so the prompt re-renders when a preset changes.
    useAppStore(s => s.settings);
    const state = useAppStore.getState();
    const story = state.getActiveStoryEndpoint();
    const cheaper = [state.getActiveUtilityEndpoint(), state.getActiveSummarizerEndpoint()]
        .find(endpoint => endpoint?.modelName);
    return cheaper && !sameModel(cheaper, story) ? cheaper : undefined;
}

/**
 * Asks once, above the chat box, which model the after-turn background jobs use.
 * Until the player answers they keep using the Story model, as they always did.
 * The answer is saved in settings (`backgroundModel`) and can be changed in
 * Settings later. "Not now" hides it until the app is reopened.
 */
export function BackgroundModelPrompt() {
    const chosen = useAppStore(s => s.settings.backgroundModel);
    const updateSettings = useAppStore(s => s.updateSettings);
    const cheaper = useCheaperBackgroundModel();
    const [hidden, setHidden] = useState(false);

    if (chosen || hidden || !cheaper) return null;

    return (
        <div
            data-ui="background-model-prompt"
            role="region"
            aria-label="Background model choice"
            className="mx-2 sm:mx-4 mb-1 flex flex-wrap items-center gap-x-3 gap-y-1 px-2 py-1.5 text-[11px] bg-void-lighter border border-ice/30 rounded text-text-dim"
        >
            <Cpu size={12} className="text-ice shrink-0" />
            <span className="flex-1 min-w-[12rem]">
                After each turn the app rates the scene, notes events and writes chapter summaries.
                Run these on your cheaper model <span className="text-text-primary">{cheaper.modelName}</span> instead of the Story model?
                Cheaper and faster, but a weak model can write worse summaries.
            </span>
            <span className="flex items-center gap-2 shrink-0">
                <button
                    type="button"
                    onClick={() => updateSettings({ backgroundModel: 'cheaper' })}
                    className="px-2 py-0.5 border border-terminal/50 text-terminal hover:bg-terminal/10 rounded uppercase tracking-wider text-[10px]"
                >
                    Use cheaper
                </button>
                <button
                    type="button"
                    onClick={() => updateSettings({ backgroundModel: 'story' })}
                    className="px-2 py-0.5 border border-border text-text-dim hover:text-text-primary rounded uppercase tracking-wider text-[10px]"
                >
                    Keep Story
                </button>
                <button
                    type="button"
                    onClick={() => setHidden(true)}
                    title="Not now (asks again next time you open the app)"
                    aria-label="Not now"
                    className="hover:text-text-primary transition-colors"
                >
                    <X size={12} />
                </button>
            </span>
        </div>
    );
}
