import { RELATIONSHIP_MEMORY_THEMES } from '../../types';
import type { RelationshipMemoryRecord, RelationshipMemoryTheme } from '../../types';
import { extractJsonRobust } from '../infrastructure/jsonExtract';
import { isPinned } from '../npc/relationshipMemoryReading';
import { renderPrompt } from '../prompts/promptRegistry';
import type { ModelRequest, ModelResponse } from '../turn/hostFacade';
import { describeKinds, parseMemoryKind } from './relationshipMemoryKinds';

/** A memory is about one thing, sometimes two. More would let anything pair with anything. */
export const MEMORY_THEME_LIMIT = 2;
/** Memories sorted by one background call. */
export const THEME_SORT_BATCH = 40;

const isTheme = (value: string): value is RelationshipMemoryTheme =>
    (RELATIONSHIP_MEMORY_THEMES as readonly string[]).includes(value);

/**
 * Themes as a model wrote them. `[]` means "read, and none fit"; `undefined` means the answer
 * was missing or unusable, so the memory still has to be sorted.
 */
export function parseMemoryThemes(value: unknown): RelationshipMemoryTheme[] | undefined {
    const items = typeof value === 'string' ? value.split(/[,/]/) : value;
    if (!Array.isArray(items)) return undefined;
    if (items.length === 0) return [];
    const themes = items
        .map(item => typeof item === 'string' ? item.trim().toLowerCase() : '')
        .filter(isTheme);
    return themes.length > 0 ? [...new Set(themes)].slice(0, MEMORY_THEME_LIMIT) : undefined;
}

/**
 * Memories recorded before themes and kinds existed, for the people given. Only pinned ones: the
 * rest cannot be one side of a contradiction and are folded away by age.
 */
export function nextMemoriesToSort(
    records: readonly RelationshipMemoryRecord[],
    subjects: readonly string[],
): RelationshipMemoryRecord[] {
    return records
        .filter(record => (!record.themes || record.kind === undefined) && isPinned(record) && subjects.includes(record.subject))
        .slice(0, THEME_SORT_BATCH);
}

export type SortedMemory = { themes: RelationshipMemoryTheme[]; kind: string };

/**
 * Ask the model what each memory of `batch` is about and what sort of moment it was. `earlier`
 * supplies the labels already in use. Memories it skipped or answered badly are left out.
 */
export async function sortMemories(
    batch: readonly RelationshipMemoryRecord[],
    earlier: readonly RelationshipMemoryRecord[],
    modelCall: (request: ModelRequest) => Promise<ModelResponse>,
): Promise<Map<RelationshipMemoryRecord, SortedMemory>> {
    const memories = batch.map((record, index) =>
        `${index + 1}. ${record.event ? `${record.event} — ` : ''}${record.outcome} [${record.mood}]`
    ).join('\n');
    const response = await modelCall({
        prompt: renderPrompt('memory.relationship-themes', { memories, kinds: describeKinds(earlier) || 'none yet' }),
        maxTokens: 3000,
        thinkingEffort: 'off',
        temperature: 0.1,
        priority: 'low',
        trackingLabel: 'relationship-themes',
        timeoutMs: 60_000,
    });
    const parsed = extractJsonRobust<Record<string, unknown>>(response.content, {});
    const sorted = new Map<RelationshipMemoryRecord, SortedMemory>();
    if (!parsed.parseOk || !parsed.value || typeof parsed.value !== 'object') return sorted;
    batch.forEach((record, index) => {
        const answer = parsed.value[String(index + 1)];
        // A bare list is the reply format before kinds existed, which a campaign's own copy
        // of the prompt may still ask for.
        const { themes: rawThemes, kind } = answer && typeof answer === 'object' && !Array.isArray(answer)
            ? answer as { themes?: unknown; kind?: unknown }
            : { themes: answer, kind: undefined };
        const themes = record.themes ?? parseMemoryThemes(rawThemes);
        // No usable kind counts as "one of a kind", or the memory would be sent again every turn.
        if (themes) sorted.set(record, { themes, kind: record.kind ?? parseMemoryKind(kind) ?? '' });
    });
    return sorted;
}
