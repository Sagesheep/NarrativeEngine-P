import type { RelationshipMemoryRecord } from '../../types';
import { memorySide, type RelationshipMemorySide } from '../npc/relationshipMemoryReading';

/** A label longer than this is a description of one moment, not a kind that can come up again. */
const KIND_WORDS = 4;
const KIND_CHARS = 32;
/** Most labels shown to a model at once. */
const KIND_LIST_LIMIT = 25;
const NO_KIND = new Set(['none', 'null', 'n/a', 'na', 'other', 'misc', 'unique']);

/**
 * A kind as a model wrote it. `''` means "read, and it is one of a kind"; `undefined` means the
 * answer was missing or unusable, so the memory still has to be labelled.
 */
export function parseMemoryKind(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    const kind = value.toLowerCase().replace(/["'`.]/g, '').replace(/[\s_]+/g, ' ').trim();
    if (!kind || NO_KIND.has(kind)) return '';
    return kind.length <= KIND_CHARS && kind.split(' ').length <= KIND_WORDS ? kind : undefined;
}

/** How often this person already remembers this kind of moment with that person, on the same side. */
export function countOccurrences(
    record: RelationshipMemoryRecord,
    earlier: readonly RelationshipMemoryRecord[],
): number {
    if (!record.kind) return 0;
    const side = memorySide(record);
    return earlier.filter(other =>
        other.kind === record.kind
        && other.subject === record.subject
        && other.target === record.target
        && memorySide(other) === side,
    ).length;
}

/** The labels in use, commonest first: `kiss (34 warm, 2 hostile), lie (3 hostile)`. */
export function describeKinds(records: readonly RelationshipMemoryRecord[]): string {
    const kinds = new Map<string, Map<RelationshipMemorySide, number>>();
    for (const record of records) {
        if (!record.kind) continue;
        const sides = kinds.get(record.kind) ?? new Map<RelationshipMemorySide, number>();
        kinds.set(record.kind, sides);
        const side = memorySide(record);
        sides.set(side, (sides.get(side) ?? 0) + 1);
    }
    const total = (sides: Map<RelationshipMemorySide, number>) => [...sides.values()].reduce((sum, count) => sum + count, 0);
    return [...kinds]
        .sort((a, b) => total(b[1]) - total(a[1]))
        .slice(0, KIND_LIST_LIMIT)
        .map(([kind, sides]) => `${kind} (${[...sides].map(([side, count]) => `${count} ${side}`).join(', ')})`)
        .join(', ');
}
