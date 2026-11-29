import type { ChatMessage, NotebookNote } from '../../types';

/**
 * Scene-notebook rollback.
 *
 * The GM edits the notebook mid-turn through `update_scene_notebook`, and the
 * edit lands in `context.notebook` at once. Deleting, rewinding or regenerating
 * turns removes their chat messages, so without this the notes those turns wrote
 * outlive them, and the model keeps treating events that were deleted as having
 * happened.
 *
 * A turn that changes the notebook stamps its GM message with `notebookBefore`,
 * a copy of the notebook as it was before the turn. When messages are removed:
 *  - If no stamped turn survives after the earliest removed one, the notebook is
 *    put back to that turn's `notebookBefore`. This is exact: it also restores
 *    notes the removed turns deleted.
 *  - Otherwise (a turn deleted from the middle, with later turns that also edited
 *    the notebook), only the notes the removed turns added are taken out, from the
 *    notebook and from the later turns' stamps, so a later rewind cannot bring
 *    them back. Notes the removed turns deleted stay deleted, because later turns
 *    were played without them.
 *
 * Returns null when nothing about the notebook changes.
 */
export function rollbackNotebook(
    messages: ChatMessage[],
    removedIds: ReadonlySet<string>,
    currentNotebook: NotebookNote[],
): { notebook: NotebookNote[]; survivors: ChatMessage[] } | null {
    const stamped = messages
        .map((m, index) => ({ m, index }))
        .filter(({ m }) => Array.isArray(m.notebookBefore));
    const removedStamped = stamped.filter(({ m }) => removedIds.has(m.id));
    if (removedStamped.length === 0) return null;

    const survivors = messages.filter(m => !removedIds.has(m.id));
    const first = removedStamped[0];
    const laterSurvivor = stamped.some(({ m, index }) => index > first.index && !removedIds.has(m.id));
    if (!laterSurvivor) {
        return { notebook: first.m.notebookBefore!.map(n => ({ ...n })), survivors };
    }

    const added = new Set<string>();
    for (const { m, index } of removedStamped) {
        const next = stamped.find(s => s.index > index);
        const after = next ? next.m.notebookBefore! : currentNotebook;
        const before = new Set(m.notebookBefore!.map(n => n.id));
        for (const n of after) if (!before.has(n.id)) added.add(n.id);
    }
    if (added.size === 0) return null;

    return {
        notebook: currentNotebook.filter(n => !added.has(n.id)),
        survivors: survivors.map(m => m.notebookBefore
            ? { ...m, notebookBefore: m.notebookBefore.filter(n => !added.has(n.id)) }
            : m),
    };
}
