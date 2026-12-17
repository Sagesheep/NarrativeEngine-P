// What the Director knows about the flow of the story: how the last scenes felt,
// which threads are still open, and what it already asked for. Pure, no model calls:
// everything here was recorded by the post-turn pipeline (scene tags, one-line
// definitions, hooks) or stamped on past GM messages (`directorBrief`).

import type { ArchiveChapter, ArchiveIndexEntry, ChatMessage, NPCEntry, SceneHook } from '../../types';
import { mentionsAny, namePatterns } from './directorWatchdog';

const SCENE_COUNT = 6;
const THREAD_COUNT = 8;
/** Of those, slots kept for threads that do not involve anyone present. */
const ELSEWHERE_SLOTS = 3;
/** Of those, slots kept for old, important threads: what PAY OFF is made of. */
const OLD_SLOTS = 2;
const OLD_THREAD_SCENES = 20;
const MOVE_COUNT = 5;
const LINE_MAX_CHARS = 280;

const clip = (text: string, max = LINE_MAX_CHARS): string => {
    const flat = text.replace(/\s+/g, ' ').trim();
    return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
};

const sceneNumber = (sceneId: string): number => {
    const n = parseInt(sceneId, 10);
    return Number.isNaN(n) ? 0 : n;
};

function sceneText(entry: ArchiveIndexEntry): string {
    if (entry.definition?.trim()) return entry.definition;
    const events = [...(entry.events ?? [])].sort((a, b) => b.importance - a.importance).slice(0, 2);
    return events.map(event => event.text).join(' ');
}

/** The last scenes, oldest first, each with its tags (the rhythm) and what happened. */
export function buildStorySoFar(
    index: readonly ArchiveIndexEntry[] | undefined,
    stakes?: string,
    undercurrent?: string,
): string {
    const lines = (index ?? []).slice(-SCENE_COUNT).map(entry => {
        const feel = Object.entries(entry.tags ?? {})
            .sort((a, b) => b[1] - a[1])
            .map(([tag, level]) => `${tag.replace(/_/g, ' ')} ${level}`);
        if (entry.importance) feel.push(`importance ${entry.importance}/10`);
        const text = sceneText(entry);
        if (!text && feel.length === 0) return '';
        return `- Scene ${entry.sceneId}${feel.length ? ` [${feel.join(', ')}]` : ''}: ${text ? clip(text) : '(no summary)'}`;
    }).filter(Boolean);
    if (stakes) lines.push(`Stakes right now: ${stakes}`);
    if (undercurrent?.trim()) lines.push(`Already reaching the GM this turn from a running arc: ${clip(undercurrent)}`);
    return lines.length ? lines.join('\n') : '(nothing recorded yet)';
}

/**
 * Unfinished business the Director can press or pay off. Threads about someone in
 * the scene (or named by the player) come first, with room kept for the most
 * important old ones, then the newest elsewhere. Campaigns without scene hooks
 * fall back to the latest sealed chapter's unresolved threads.
 */
export function buildOpenThreads(
    index: readonly ArchiveIndexEntry[] | undefined,
    chapters: readonly ArchiveChapter[] | undefined,
    presentNames: readonly string[],
    playerInput: string,
): string {
    const entries = index ?? [];
    const now = entries.length ? sceneNumber(entries[entries.length - 1].sceneId) : 0;
    type Thread = { hook: SceneHook; scene: number; importance: number };
    const threads: Thread[] = entries.flatMap(entry => (entry.hooks ?? [])
        .filter(hook => hook.status === 'open')
        .map(hook => ({ hook, scene: sceneNumber(entry.sceneId), importance: entry.importance ?? 0 })))
        .reverse();

    const scope = `${presentNames.join('\n')}\n${playerInput}`;
    const here = threads.filter(thread => mentionsAny(scope, thread.hook.with.flatMap(name => namePatterns({ name }))));
    const elsewhere = threads.filter(thread => !here.includes(thread));
    const old = here
        .filter(thread => now - thread.scene >= OLD_THREAD_SCENES)
        .sort((a, b) => b.importance - a.importance || b.scene - a.scene)
        .slice(0, OLD_SLOTS);
    const recentHere = here.filter(thread => !old.includes(thread));
    const elsewhereShown = elsewhere.slice(0, Math.max(ELSEWHERE_SLOTS, THREAD_COUNT - here.length));
    const picked = [
        ...recentHere.slice(0, THREAD_COUNT - old.length - elsewhereShown.length),
        ...old,
        ...elsewhereShown,
    ].slice(0, THREAD_COUNT);

    const lines = picked.map(({ hook, scene }) => {
        const age = now - scene;
        const when = age <= 0 ? 'latest scene' : `${age} scene${age === 1 ? '' : 's'} ago`;
        const who = hook.with.length ? ` with ${hook.with.join(', ')}` : '';
        return `- ${hook.type}${who} (${when}): ${clip(hook.what)}`;
    });
    const lastThreads = [...(chapters ?? [])].reverse().find(chapter => chapter.unresolvedThreads?.length)?.unresolvedThreads ?? [];
    for (const thread of lastThreads) {
        if (lines.length >= THREAD_COUNT) break;
        lines.push(`- from the last chapter: ${clip(thread)}`);
    }
    return lines.length ? lines.join('\n') : '(none recorded)';
}

/** The Director's own last briefs, oldest first, so it can vary its moves. */
export function buildPastMoves(messages: readonly ChatMessage[]): string {
    const moves = messages
        .filter(message => message.role === 'assistant' && message.directorBrief)
        .slice(-MOVE_COUNT)
        .map(message => `- ${clip(message.directorBrief!.replace(/^\s*WRITER BRIEF\s*/i, '').replace(/^\s*-\s*/gm, ''))}`);
    return moves.length ? moves.join('\n') : '(none yet)';
}

/** Ledger NPCs the player's message names who are not already on stage. */
export function npcIdsNamedIn(text: string, ledger: readonly NPCEntry[], onStageIds: readonly string[]): string[] {
    return ledger
        .filter(npc => !npc.archived && !onStageIds.includes(npc.id) && mentionsAny(text, namePatterns(npc, ledger)))
        .map(npc => npc.id);
}

/** A brief that asks for nothing. It is dropped, so the watchdog note can speak instead. */
export function isQuietBrief(brief: string): boolean {
    const directives = brief.replace(/^\s*WRITER BRIEF:?\s*/i, '').split('\n').map(line => line.trim()).filter(Boolean);
    return directives.every(line => /^-?\s*\[[^\]]*\]\s*proceed naturally\.?$/i.test(line));
}
