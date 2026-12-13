import type { NPCSignatureKit } from '../../types';

// Pure, dependency-light home for the signature-kit bounds + sanitizer. Kept out of
// npc-generation/shared.ts (which value-imports the LLM service) so zero-LLM consumers
// — notably the deterministic lore parser (services/lore/loreNPCParser.ts) — can reuse
// the exact same bounds without pulling the llm module graph into their import chain.
// shared.ts re-exports sanitizeSignatureKit for backward compatibility.

export const KIT_MAX_ENTRIES = 8;
/** Cap for a NEW entry. Room for a short note on where it came from ("… (gift from Wilk)"). */
export const KIT_ENTRY_MAXLEN = 80;
export const KIT_ELEMENT_MAXLEN = 20;

/** Shortest text that may stand for a longer stored entry it starts. */
const MIN_PREFIX_MATCH = 12;

const squash = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();
const norm = (s: string) => s.toLowerCase();
const capEntry = (s: string) => (s.length > KIT_ENTRY_MAXLEN ? s.slice(0, KIT_ENTRY_MAXLEN).trim() : s);

/**
 * The stored entry `text` stands for, if any: the same text, or (for a long enough
 * text) the start of a stored entry. A model that copies a list back tends to shorten
 * long entries; this keeps the stored wording.
 */
function findStored(text: string, stored: string[]): string | undefined {
    const t = norm(text);
    const exact = stored.find(s => norm(s) === t);
    if (exact) return exact;
    if (t.length < MIN_PREFIX_MATCH) return undefined;
    const t2 = t.replace(/[\s.…,;:)-]+$/, '');
    const prefixed = stored.filter(s => norm(s).startsWith(t2));
    return prefixed.length === 1 ? prefixed[0] : undefined;
}

/** Stored entries `text` names for removal: exact, then start-of-entry, then a single contained match. */
function findForRemoval(text: string, stored: string[]): string | undefined {
    const hit = findStored(text, stored);
    if (hit) return hit;
    const t = norm(text);
    if (t.length < 4) return undefined;
    const starts = stored.filter(s => norm(s).startsWith(t));
    if (starts.length === 1) return starts[0];
    const contains = stored.filter(s => norm(s).includes(t));
    return contains.length === 1 ? contains[0] : undefined;
}

/**
 * A full list from the model. Entries that match a stored one keep its exact text (no
 * re-cutting of long imported entries); new entries are capped at KIT_ENTRY_MAXLEN.
 */
function cleanList(raw: unknown[], stored: string[]): string[] {
    const out: string[] = [];
    for (const item of raw) {
        const text = squash(item);
        if (!text) continue;
        const entry = findStored(text, stored) ?? capEntry(text);
        if (!out.some(e => norm(e) === norm(entry))) out.push(entry);
    }
    return out.slice(0, KIT_MAX_ENTRIES);
}

/**
 * `{add, remove}` change to one channel. Stored entries are kept word for word; a full
 * list keeps its stored entries and drops new ones past KIT_MAX_ENTRIES.
 */
function applyDelta(delta: Record<string, unknown>, stored: string[]): string[] {
    let out = [...stored];
    const removals = Array.isArray(delta.remove) ? delta.remove.map(squash).filter(Boolean) : [];
    for (const r of removals) {
        const hit = findForRemoval(r, out);
        if (hit) out = out.filter(e => e !== hit);
    }
    const adds = Array.isArray(delta.add) ? delta.add.map(squash).filter(Boolean) : [];
    for (const a of adds) {
        if (findStored(a, out)) continue;
        if (out.length >= KIT_MAX_ENTRIES) {
            console.warn(`[SignatureKit] Kit full (${KIT_MAX_ENTRIES}); not added: ${a}`);
            continue;
        }
        out.push(capEntry(a));
    }
    return out;
}

function channel(raw: unknown, stored: string[]): string[] {
    if (Array.isArray(raw)) return cleanList(raw, stored);
    if (raw && typeof raw === 'object') return applyDelta(raw as Record<string, unknown>, stored);
    return [];
}

/**
 * Sanitize a raw signatureKit into a bounded, safe kit.
 * - `mergeInto` (optional): merge onto an existing kit so a partial update ("gained a
 *   new sword") does not wipe the other channel. Absent channels keep the existing value.
 * - A channel may be a full list (replaces the channel; stored entries keep their text)
 *   or `{"add": [...], "remove": [...]}` (edits the stored list in place).
 * Returns undefined if the result is empty (nothing to store).
 */
export function sanitizeSignatureKit(
    raw: unknown,
    mergeInto?: NPCSignatureKit,
): NPCSignatureKit | undefined {
    if (!raw || typeof raw !== 'object') return mergeInto;
    const r = raw as Record<string, unknown>;
    const base: NPCSignatureKit = mergeInto
        ? { equipment: [...mergeInto.equipment], abilities: [...mergeInto.abilities], element: mergeInto.element }
        : { equipment: [], abilities: [] };

    if ('equipment' in r) base.equipment = channel(r.equipment, base.equipment);
    if ('abilities' in r) base.abilities = channel(r.abilities, base.abilities);
    if ('element' in r) {
        const el = squash(r.element);
        base.element = el ? el.slice(0, KIT_ELEMENT_MAXLEN) : undefined;
    }

    if (base.equipment.length === 0 && base.abilities.length === 0 && !base.element) return undefined;
    return base;
}
