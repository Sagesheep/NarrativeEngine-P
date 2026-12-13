/**
 * Guard for the background updaters' "appearance" change.
 *
 * The updaters are told to send the whole appearance paragraph back with only the
 * changed detail edited. Models often send just the change instead ("now wears a navy
 * shirt"), and storing that as the appearance wipes age, hair, build and marks. When the
 * new text keeps too little of the old one, it is treated as a change and added to the
 * old paragraph instead of replacing it.
 */

/** Share of the old paragraph's words a real rewrite keeps. */
const MIN_KEPT_SHARE = 0.5;

function words(text: string): string[] {
    return (text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []);
}

export function mergeAppearance(previous: string | undefined, incoming: unknown): string | undefined {
    const next = typeof incoming === 'string' ? incoming.replace(/\s+/g, ' ').trim() : '';
    const old = (previous ?? '').trim();
    if (!next) return old || undefined;
    if (!old || /^unknown\.?$/i.test(old)) return next;
    if (next.toLowerCase().includes(old.toLowerCase())) return next;

    const oldWords = [...new Set(words(old))];
    if (oldWords.length === 0) return next;
    const nextWords = new Set(words(next));
    const kept = oldWords.filter(w => nextWords.has(w)).length / oldWords.length;
    if (kept >= MIN_KEPT_SHARE) return next;

    if (old.toLowerCase().includes(next.toLowerCase())) return old;
    const sep = /[.!?]$/.test(old) ? ' ' : '. ';
    return `${old}${sep}${next}`;
}
