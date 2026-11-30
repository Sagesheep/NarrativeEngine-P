/**
 * Per-step model routing.
 *
 * Each AI step is known by its tracking label ("chapter-seal",
 * "story-generation", "npc-validate", ...). A preset can send any step to a
 * slot of its own choosing (`AIPreset.stepRoutes`), so for example Chapter seal
 * can run on Custom slot 1 while every other summary job stays on Summarizer.
 *
 * The swap happens in `llmCall` and `sendMessage`, the two functions every
 * tracked call goes through, so no call site needs to know about routing. A
 * step with no route keeps the model its code picked, and a route to a slot
 * with no model set also falls back to that model.
 */

export type RouteSlot = 'story' | 'summarizer' | 'utility' | 'auxiliary' | 'custom1' | 'custom2';

export const ROUTE_SLOTS: readonly RouteSlot[] = ['story', 'summarizer', 'utility', 'auxiliary', 'custom1', 'custom2'];

export type StepRoutes = Partial<Record<string, RouteSlot>>;

export type RoutableStep = {
    label: string;
    name: string;
    group: string;
};

/** The steps the code is known to make, with the story reply first. Image
 *  calls are left out: they need a multimodal model, so they stay on Vision AI. */
export const ROUTABLE_STEPS: readonly RoutableStep[] = [
    { label: 'story-generation', name: 'Story reply', group: 'Story' },
    { label: 'context-recommender', name: 'Context recommender', group: 'Turn context' },
    { label: 'query-expansion', name: 'Query expansion', group: 'Turn context' },
    { label: 'semantic-rerank', name: 'Semantic rerank', group: 'Turn context' },
    { label: 'recall-picker', name: 'Recall picker', group: 'Turn context' },
    { label: 'archive-funnel', name: 'Archive funnel', group: 'Turn context' },
    { label: 'lore-ai-index', name: 'Lore AI index', group: 'Turn context' },
    { label: 'director-brief', name: 'Director brief', group: 'Turn & director' },
    { label: 'scene-stakes-classify', name: 'Scene stakes', group: 'Turn & director' },
    { label: 'timeskip-narration', name: 'Timeskip narration', group: 'Turn & director' },
    { label: 'inventory-scan', name: 'Inventory scan', group: 'Scene & character scans' },
    { label: 'location-scan', name: 'Location scan', group: 'Scene & character scans' },
    { label: 'location-enrich', name: 'Location enrich', group: 'Scene & character scans' },
    { label: 'profile-scan', name: 'Character profile scan', group: 'Scene & character scans' },
    { label: 'trait-scan', name: 'Trait scan', group: 'Scene & character scans' },
    { label: 'scene-event-extract', name: 'Scene events', group: 'Scene & character scans' },
    { label: 'importance-rating', name: 'Importance rating', group: 'Scene & character scans' },
    { label: 'npc-validate', name: 'NPC check', group: 'NPCs' },
    { label: 'npc-stance', name: 'NPC stance', group: 'NPCs' },
    { label: 'witness-capture', name: 'Witness capture', group: 'NPCs' },
    { label: 'relationship-memory', name: 'Relationship memory', group: 'NPCs' },
    { label: 'npc-review', name: 'NPC review', group: 'NPCs' },
    { label: 'chapter-seal', name: 'Chapter seal', group: 'Archive & chapters' },
    { label: 'chapter-seal-merge', name: 'Chapter seal merge', group: 'Archive & chapters' },
    { label: 'synopsis-backfill', name: 'Synopsis backfill', group: 'Archive & chapters' },
    { label: 'book-breaks', name: 'Book breaks', group: 'Archive & chapters' },
    { label: 'book-summary', name: 'Book summary', group: 'Archive & chapters' },
    { label: 'deep-search-chapters', name: 'Deep search: chapters', group: 'Archive & chapters' },
    { label: 'deep-search-scenes', name: 'Deep search: scenes', group: 'Archive & chapters' },
    { label: 'deep-search-summarize', name: 'Deep search: summary', group: 'Archive & chapters' },
    { label: 'deep-search-merge', name: 'Deep search: merge', group: 'Archive & chapters' },
    { label: 'fact-dedup', name: 'Fact dedupe', group: 'Archive & chapters' },
    { label: 'fact-clusterer', name: 'Fact clusters', group: 'Archive & chapters' },
    { label: 'combat-director', name: 'Combat director', group: 'Combat' },
    { label: 'combat-manual-start', name: 'Manual combat start', group: 'Combat' },
    { label: 'combat-parley-rate-json', name: 'Parley rating', group: 'Combat' },
];

export function isRoutableLabel(label: string): boolean {
    return !label.startsWith('vision-');
}

/** Keep only known slots keyed by a non-empty label. */
export function normalizeStepRoutes(value: unknown): StepRoutes {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const out: StepRoutes = {};
    for (const [label, slot] of Object.entries(value as Record<string, unknown>)) {
        if (!label || !isRoutableLabel(label)) continue;
        if (typeof slot === 'string' && (ROUTE_SLOTS as readonly string[]).includes(slot)) out[label] = slot as RouteSlot;
    }
    return out;
}

type RoutedEndpoint = object & { endpoint: string; thinkingEffort?: unknown };
type RouteSource = (label: string) => RoutedEndpoint | undefined;
let routeSource: RouteSource = () => undefined;

/** Wired once by the store, the same way timeout overrides are. */
export function setStepRouteSource(source: RouteSource): void {
    routeSource = source;
}

/**
 * The provider a call should use: the routed slot's model when the active
 * preset sends this step somewhere else, otherwise `provider` unchanged.
 */
export function routeProvider<T extends object>(label: string | undefined, provider: T): T {
    if (!label) return provider;
    let routed: RoutedEndpoint | undefined;
    try {
        routed = routeSource(label);
    } catch {
        return provider;
    }
    return (routed ?? provider) as T;
}
