import { RELATIONSHIP_MEMORY_KINDS } from '../../types';
import type { RelationshipMemoryKind, RelationshipMemoryRecord } from '../../types';
import { memorySide, type RelationshipMemorySide } from '../npc/relationshipMemoryReading';

export const isMemoryKind = (value: unknown): value is RelationshipMemoryKind =>
    (RELATIONSHIP_MEMORY_KINDS as readonly unknown[]).includes(value);

/** A label off the list (free text, before the list existed) counts as none. */
export function isLabelled(record: RelationshipMemoryRecord): boolean {
    return record.kind === '' || isMemoryKind(record.kind);
}

/**
 * A kind as a model wrote it. Anything off the list stands on its own (`''`): it is never
 * merged, so a wrong guess loses nothing. `undefined` means the model gave no answer.
 */
export function parseMemoryKind(value: unknown): RelationshipMemoryKind | '' | undefined {
    if (typeof value !== 'string') return undefined;
    const kind = value.trim().toLowerCase().replace(/[\s_]+/g, ' ');
    return isMemoryKind(kind) ? kind : '';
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
    const kinds = new Map<RelationshipMemoryKind, Map<RelationshipMemorySide, number>>();
    for (const record of records) {
        if (!isMemoryKind(record.kind)) continue;
        const sides = kinds.get(record.kind) ?? new Map<RelationshipMemorySide, number>();
        kinds.set(record.kind, sides);
        const side = memorySide(record);
        sides.set(side, (sides.get(side) ?? 0) + 1);
    }
    const total = (sides: Map<RelationshipMemorySide, number>) => [...sides.values()].reduce((sum, count) => sum + count, 0);
    return [...kinds]
        .sort((a, b) => total(b[1]) - total(a[1]))
        .map(([kind, sides]) => `${kind} (${[...sides].map(([side, count]) => `${count} ${side}`).join(', ')})`)
        .join(', ');
}
