import type { RelationshipMemoryFault, RelationshipStance } from '../../types';

/**
 * Why an on-stage NPC's stance entry has no model-written stance, worked out from the
 * entry and its siblings alone (the panel has nothing else). `null` when the NPC got one.
 *
 * Mirrors `selectTiers`: deep slots go to NPCs with a "carried" memory first, then to the
 * highest clash/pin score, up to the tier budget (Lite 0, Pro 2, Max 3). Every on-stage NPC
 * fills a free slot whatever its score, so a turn with no deep entry at all means the budget
 * was 0. NPCs the GM's 👥 line did not name have no entry and so never reach this.
 */
export function stanceNoCallReason(
    entry: RelationshipStance,
    all: readonly RelationshipStance[],
    faults: readonly RelationshipMemoryFault[] = [],
): string | null {
    if (entry.stance) return null;

    if (entry.tier === 'deep') {
        const dropped = faults.some(fault => fault.message.startsWith('stance dropped'));
        return dropped
            ? 'Ranked deep, but the stance call failed or returned bad JSON (see the faults above).'
            : 'Ranked deep, but no stance came back: no utility model is set, or the call was dropped.';
    }

    const cheapNote = 'The writer still gets its status, limits and top memories.';
    const deepCount = all.filter(other => other.tier === 'deep').length;
    if (deepCount === 0) {
        return `No stance call: this AI tier gives no deep slots (Lite). ${cheapNote}`;
    }
    const score = Number.isFinite(entry.tierScore) ? entry.tierScore.toFixed(2) : '∞';
    const why = entry.clashCount === 0 && entry.pinCount === 0
        ? `it has no clashing or pinned memories with ${entry.targetName}`
        : `its score (${score}) was lower than theirs`;
    const slots = deepCount === 1 ? 'The 1 deep slot went' : `The ${deepCount} deep slots went`;
    return `No stance call: ranked cheap. ${slots} to other NPCs; ${why}. ${cheapNote}`;
}
