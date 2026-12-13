import type {
    AiTier,
    EndpointConfig,
    NPCEntry,
    PlayerCharacter,
    ProviderConfig,
    RelationshipMemoryFault,
    RelationshipMemoryMood,
    RelationshipMemoryRecord,
    RelationshipStance,
    RelationshipStanceRecord,
    RelationshipStanceSlots,
} from '../../types';
import { extractJsonRobust } from '../infrastructure/jsonExtract';
import { countTokens } from '../infrastructure/tokenizer';
import { llmCall } from '../../utils/llmCall';
import { AI_CALL_TIMEOUT_MS } from '../llm/timeouts';
import {
    clashTheme,
    injectionScore,
    selectTiers,
    strongestClashes,
    type RelationshipMemoryReadingContext,
} from './relationshipMemoryReading';
import { compactRelationshipMemoryEdge, mergeRepeatedMemories } from './relationshipMemoryCompaction';
import type { ModelRequest, ModelResponse } from '../turn/hostFacade';
import { renderPrompt } from '../prompts/promptRegistry';
import { defaultPromptText } from '../prompts/promptCatalog';

/** The exact WO-3.5 prompt. Only the named input substitutions are made.
 *  WO-3.5: de-gendered (every NPC is no longer assumed "she" and every target "him"),
 *  and the verbatim rule moved — the model now returns scene ids and the engine
 *  renders the canonical line, so exactness is guaranteed by construction. */
export const RELATIONSHIP_STANCE_PROMPT = defaultPromptText('npc.relationship-stance');

export const CHEAP_TIER_RECORD_LIMIT = 5;

/** WO-2's tier budget, kept here because WO-3 owns the scene-stable read. */
export const RELATIONSHIP_STANCE_DEEP_BUDGET: Record<AiTier, number> = {
    lite: 0,
    pro: 2,
    max: 3,
};

export const RELATIONSHIP_STANCE_TOKEN_BUDGET: Record<RelationshipStance['tier'], number> = {
    /** WO-7 measured allowance with room for a long boundary list. */
    cheap: 320,
    /** WO-7 measured allowance with room for a wordy event field. */
    deep: 600,
};

export type RelationshipStanceModelCall = (request: ModelRequest) => Promise<ModelResponse>;

export type RelationshipStanceInput = {
    campaignId?: string | null;
    enabled?: boolean;
    aiTier?: AiTier;
    npcs: readonly NPCEntry[];
    onStageNpcIds: readonly string[];
    relationshipMemoriesNpcToMc: readonly RelationshipMemoryRecord[];
    playerCharacter?: PlayerCharacter | null;
    sceneId: string;
    sceneKey: string;
    sceneMood: RelationshipMemoryMood;
    sceneContext: string;
    /** Chat history as the turn reads it, before this turn's own messages. Lets a saved
     *  stance expire: on a re-run of the same turn (regenerate), after a rewind past the turn
     *  it was made on, and after STANCE_REFRESH_TURNS turns. Without it a saved stance lasts
     *  for as long as the scene key holds. */
    messages?: readonly { id: string; role: string }[];
    /** User-selected output-token cap for the owned npc-stance call. */
    maxTokens?: number;
    modelCall?: RelationshipStanceModelCall;
    provider?: EndpointConfig | ProviderConfig;
    signal?: AbortSignal;
    /** WO-3.5 Fix D: invoked for every silent stance failure so it can be surfaced in the
     *  tuning panel instead of vanishing into console.warn. Non-blocking; never retried. */
    onFault?: (fault: RelationshipMemoryFault) => void;
};

type RawStance = {
    wants_now?: unknown;
    hiding?: unknown;
    wont?: unknown;
    in_tension?: unknown;
    believes?: unknown;
    manner?: unknown;
    strain?: unknown;
    considered?: unknown;
    read_room_as?: unknown;
};

type StanceCacheEntry = {
    promise: Promise<RelationshipStance[]>;
    /** Id of the newest history message when the stance was made; `null` for an empty history. */
    anchorId: string | null;
    settled: boolean;
};

const stanceCache = new Map<string, StanceCacheEntry>();
/** Each entry is one cast-and-place combination; old ones are never read again. */
const STANCE_CACHE_LIMIT = 32;
/** A saved stance is re-read for this many player turns at most, then made again: its
 *  wants/manner/strain were written from the turn it was made on and go stale. */
export const STANCE_REFRESH_TURNS = 5;

export function clearRelationshipStanceCache(): void {
    stanceCache.clear();
}

function sceneNumber(sceneId: string): number {
    const parsed = Number.parseInt(sceneId, 10);
    return Number.isFinite(parsed) ? parsed : 0;
}

function formatScore(score: number): string {
    return Number.isFinite(score) ? score.toFixed(2) : '∞';
}

/** The line is shared by prompt assembly and panel rendering so clash records remain verbatim.
 *  When `event` is present (new records), render `#NNN event — outcome [mood, impact; weight]`.
 *  When `event` is absent (legacy records), render outcome-only — no dangling separator. */
export function formatRelationshipStanceRecord(
    record: RelationshipMemoryRecord,
    score: number,
): string {
    const citation = record.source === 'era' ? (record.eraId ?? record.sceneId) : record.sceneId;
    const core = record.event
        ? `${record.event} — ${record.outcome}`
        : record.outcome;
    return `#${citation} ${core} [${record.mood}, ${record.impact}; weight ${formatScore(score)}]`;
}

function formatWeightedRecord(
    record: RelationshipMemoryRecord,
    score: number,
): RelationshipStanceRecord {
    return {
        ...record,
        injectionScore: score,
        line: formatRelationshipStanceRecord(record, score),
    };
}

function statusText(npc: NPCEntry): string {
    return [
        npc.status,
        npc.condition ? `condition: ${npc.condition}` : '',
        npc.shiftNote ? `shift: ${npc.shiftNote}` : '',
    ].filter(Boolean).join('; ') || 'no status recorded';
}

function nonNegotiablesText(npc: NPCEntry): string {
    return npc.hardBoundaries?.filter(Boolean).join('; ') || 'none recorded';
}

function recordsForNpc(
    input: RelationshipStanceInput,
    npcId: string,
): RelationshipMemoryRecord[] {
    const edge = input.relationshipMemoriesNpcToMc.filter(record =>
        record.subject === npcId && record.target === 'MC'
    );
    return compactRelationshipMemoryEdge(mergeRepeatedMemories(edge)).records;
}

function readingContext(input: RelationshipStanceInput): RelationshipMemoryReadingContext {
    return {
        currentScene: input.sceneId,
        sceneMood: input.sceneMood,
        presentParticipants: [
            ...input.onStageNpcIds,
            input.playerCharacter?.name ?? 'MC',
        ],
    };
}

function weightedRecords(
    records: readonly RelationshipMemoryRecord[],
    context: RelationshipMemoryReadingContext,
): RelationshipStanceRecord[] {
    return records.map(record => formatWeightedRecord(record, injectionScore(record, context)));
}

/** One entry per contradiction: its theme, then the two memory lines. */
function clashEntries(
    records: readonly RelationshipMemoryRecord[],
    context: RelationshipMemoryReadingContext,
): { theme: string; lines: [string, string] }[] {
    const scoreByRecord = new Map(
        records.map(record => [record, injectionScore(record, context)] as const)
    );
    return strongestClashes(records, context).map(pair => ({
        theme: clashTheme(pair) ?? 'unsorted',
        lines: [
            formatRelationshipStanceRecord(pair[0], scoreByRecord.get(pair[0]) ?? 0),
            formatRelationshipStanceRecord(pair[1], scoreByRecord.get(pair[1]) ?? 0),
        ],
    }));
}

export function buildRelationshipStancePrompt(
    npc: NPCEntry,
    target: string,
    records: readonly RelationshipMemoryRecord[],
    context: RelationshipMemoryReadingContext,
    sceneContext: string,
): {
    prompt: string;
    fullHistory: RelationshipStanceRecord[];
    topRecords: RelationshipStanceRecord[];
    clashLines: string[];
} {
    const all = weightedRecords(records, context);
    const topRecords = all
        .map((record, index) => ({ record, index }))
        .sort((a, b) => b.record.injectionScore - a.record.injectionScore || a.index - b.index)
        .slice(0, CHEAP_TIER_RECORD_LIMIT)
        .map(item => item.record);
    const history = all.map(record => record.line).join('\n');
    const contradictions = clashEntries(records, context);
    const clashesText = contradictions
        .map(({ theme, lines }) => [`Theme: ${theme}`, ...lines].join('\n'))
        .join('\n\n');
    const outcomes = records.map(record => `- ${record.outcome}`).join('\n') || '- no recorded outcomes';
    // renderPrompt fills every occurrence (the de-gendered WO-3.5 prompt names {{name}} 7 times
    // and {{target}} 8; a first-only `replace` once shipped a header reading literally
    // "{name} — imprisoned") in one pass with literal values, so `$&`/`$1` or a placeholder
    // inside scene text or a character name is never re-interpreted. The residue assertion in
    // the tests guards both.
    const prompt = renderPrompt('npc.relationship-stance', {
        name: npc.name,
        statuses: statusText(npc),
        nonNegotiables: nonNegotiablesText(npc),
        target,
        history: history || '- no recorded memories',
        clashes: clashesText || 'none found',
        outcomes,
        sceneContext,
    });
    return {
        prompt,
        fullHistory: all,
        topRecords,
        clashLines: contradictions.flatMap(({ lines }) => lines),
    };
}

function asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null;
}

/** Normalise a model-returned citation. Accept numeric scene ids and synthetic era ids. */
function normaliseCitationId(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim().replace(/^#/, '').trim();
    if (/^era:/i.test(trimmed)) return trimmed;
    if (!/^\d+$/.test(trimmed)) return null;
    const numeric = Number.parseInt(trimmed, 10);
    return Number.isFinite(numeric) && numeric > 0 ? String(numeric) : null;
}

type StanceResolution = {
    stance: RelationshipStanceSlots | null;
    faults: RelationshipMemoryFault[];
};

function parseStance(
    raw: string,
    edgeRecords: readonly RelationshipMemoryRecord[],
    context: RelationshipMemoryReadingContext,
    sceneId: string,
): StanceResolution {
    const faults: RelationshipMemoryFault[] = [];
    const parsed = extractJsonRobust<RawStance>(raw, {});
    if (!parsed.parseOk) {
        return { stance: null, faults: [{ sceneId, message: 'stance dropped — malformed response' }] };
    }
    const value = asRecord(parsed.value);
    if (!value) {
        return { stance: null, faults: [{ sceneId, message: 'stance dropped — malformed response' }] };
    }

    const requiredStrings = [
        'wants_now', 'hiding', 'wont', 'believes', 'manner', 'strain', 'read_room_as',
    ];
    if (requiredStrings.some(key => typeof value[key] !== 'string')) {
        return { stance: null, faults: [{ sceneId, message: 'stance dropped — malformed response' }] };
    }
    // `in_tension` may be absent or empty — a quiet scene is valid. If present and not an
    // array of strings, that is malformed. `considered` is diagnostic, free text.
    if (value.in_tension !== undefined && (!Array.isArray(value.in_tension) || !value.in_tension.every(item => typeof item === 'string'))) {
        return { stance: null, faults: [{ sceneId, message: 'stance dropped — malformed response' }] };
    }
    if (!Array.isArray(value.considered) || !value.considered.every(item => typeof item === 'string')) {
        return { stance: null, faults: [{ sceneId, message: 'stance dropped — malformed response' }] };
    }

    // Resolve citations: the model returns scene ids; the engine renders the canonical line.
    const requested = Array.isArray(value.in_tension) ? (value.in_tension as string[]) : [];
    const recordByScene = new Map(edgeRecords.map(record => [
        record.source === 'era'
            ? (record.eraId ?? record.sceneId)
            : String(Number.parseInt(record.sceneId, 10)),
        record,
    ] as const));
    const resolvedLines: string[] = [];
    for (const citation of requested.slice(0, 2)) {
        const id = normaliseCitationId(citation);
        if (!id) {
            faults.push({ sceneId, message: `tension citation ${citation} not found on this edge` });
            continue;
        }
        const record = recordByScene.get(id);
        if (!record) {
            faults.push({ sceneId, message: `tension citation #${id} not found on this edge` });
            continue;
        }
        resolvedLines.push(formatRelationshipStanceRecord(record, injectionScore(record, context)));
    }

    return {
        stance: {
            wantsNow: value.wants_now as string,
            hiding: value.hiding as string,
            wont: value.wont as string,
            inTension: resolvedLines,
            believes: value.believes as string,
            manner: value.manner as string,
            strain: value.strain as string,
            considered: (value.considered as string[]).slice(0, 8),
            readRoomAs: value.read_room_as as string,
        },
        faults,
    };
}

/** What the on-stage NPCs remember of the player, in brief: a new memory for any of them
 *  makes a new key, so the stance is made again from it. */
function memoryFingerprint(input: RelationshipStanceInput): string {
    return [...new Set(input.onStageNpcIds)].sort().map(npcId => {
        const records = input.relationshipMemoriesNpcToMc.filter(record =>
            record.subject === npcId && record.target === 'MC');
        const latest = records.reduce((best, record) => Math.max(best, sceneNumber(record.sceneId)), 0);
        return `${npcId}:${records.length}:${latest}`;
    }).join(',');
}

function cacheKey(input: RelationshipStanceInput): string {
    return `${input.campaignId ?? 'no-campaign'}|${input.sceneKey}|${memoryFingerprint(input)}`;
}

function newestMessageId(messages: readonly { id: string }[]): string | null {
    return messages.length > 0 ? messages[messages.length - 1].id : null;
}

/** A saved stance is reused only on a later turn, within STANCE_REFRESH_TURNS, of the history
 *  it was made from. Same newest message = the same turn run again (regenerate or a resend
 *  after a delete); anchor gone = history rewound past it. Both make it again. */
function isReusable(entry: StanceCacheEntry, messages: RelationshipStanceInput['messages']): boolean {
    if (!messages) return true;
    let start = 0;
    if (entry.anchorId !== null) {
        const index = messages.findIndex(message => message.id === entry.anchorId);
        if (index === -1) return false;
        start = index + 1;
    }
    const turnsSince = messages.slice(start).filter(message => message.role === 'user').length;
    return turnsSince >= 1 && turnsSince < STANCE_REFRESH_TURNS;
}

function buildSceneStances(input: RelationshipStanceInput): Promise<RelationshipStance[]> {
    const activeIds = Array.from(new Set(input.onStageNpcIds));
    const activeNpcs = activeIds
        .map(id => input.npcs.find(npc => npc.id === id))
        .filter((npc): npc is NPCEntry => Boolean(npc && !npc.archived && !npc.isPC));
    const edges = activeNpcs.map(npc => recordsForNpc(input, npc.id));
    const tier = input.aiTier ?? 'pro';
    const deepBudget = RELATIONSHIP_STANCE_DEEP_BUDGET[tier];
    const selections = selectTiers(edges, deepBudget);
    const context = readingContext(input);
    const target = input.playerCharacter?.name || 'the player character';

    return Promise.all(activeNpcs.map(async (npc, index) => {
        const records = edges[index] ?? [];
        const selection = selections[index];
        const built = buildRelationshipStancePrompt(npc, target, records, context, input.sceneContext);
        const base: RelationshipStance = {
            npcId: npc.id,
            npcName: npc.name,
            targetName: target,
            sceneId: input.sceneId,
            sceneKey: input.sceneKey,
            statuses: statusText(npc),
            nonNegotiables: nonNegotiablesText(npc),
            tier: selection?.tier ?? 'cheap',
            tierScore: selection?.score ?? 0,
            clashCount: selection?.clashCount ?? 0,
            pinCount: selection?.pinCount ?? 0,
            forcedDeep: selection?.forcedDeep ?? false,
            topRecords: built.topRecords,
        };

        if (base.tier !== 'deep' || (!input.modelCall && !input.provider)) return base;

        const emitFault = (fault: RelationshipMemoryFault) => {
            console.warn(`[RelationshipStance] ${fault.message} for ${npc.name}`);
            input.onFault?.(fault);
        };

        try {
            const content = input.modelCall
                ? (await input.modelCall({
                    prompt: built.prompt,
                    signal: input.signal,
                    maxTokens: input.maxTokens ?? 1200,
                    temperature: 0.1,
                    priority: 'low',
                    trackingLabel: 'npc-stance',
                    timeoutMs: AI_CALL_TIMEOUT_MS,
                })).content
                : await llmCall(input.provider!, built.prompt, {
                    signal: input.signal,
                    maxTokens: input.maxTokens ?? 1200,
                    temperature: 0.1,
                    priority: 'low',
                    trackingLabel: 'npc-stance',
                    timeoutMs: AI_CALL_TIMEOUT_MS,
                });
            const { stance, faults } = parseStance(content, records, context, input.sceneId);
            for (const fault of faults) emitFault(fault);
            if (!stance) return base;
            return { ...base, stance };
        } catch (error) {
            console.warn(`[RelationshipStance] Stance failed for ${npc.name}:`, error);
            input.onFault?.({ sceneId: input.sceneId, message: 'stance dropped — call failed' });
            return base;
        }
    }));
}

/**
 * Computes all present NPC readings concurrently and caches the whole scene. A cached promise
 * prevents a second call while the first set is still in flight; failed NPCs remain absent from
 * the cached result until it expires, so failure isolation never becomes a retry loop. A saved
 * set expires when the cast, place, scene note or on-stage memories change, and (given
 * `messages`) on a re-run of its own turn, a rewind past it, or after STANCE_REFRESH_TURNS turns.
 */
export function computeRelationshipStances(input: RelationshipStanceInput): Promise<RelationshipStance[]> {
    if (input.enabled === false || input.npcs.length === 0 || input.onStageNpcIds.length === 0) {
        return Promise.resolve([]);
    }
    const key = cacheKey(input);
    const existing = stanceCache.get(key);
    // Still in flight: share it, whatever the history says, so one turn never calls twice.
    if (existing && (!existing.settled || isReusable(existing, input.messages))) return existing.promise;
    stanceCache.delete(key); // re-inserted below, so it counts as the newest entry
    const entry: StanceCacheEntry = {
        promise: Promise.resolve([]),
        anchorId: input.messages ? newestMessageId(input.messages) : null,
        settled: false,
    };
    entry.promise = buildSceneStances(input).catch(error => {
        console.warn('[RelationshipStance] Scene stance pass failed:', error);
        return [] as RelationshipStance[];
    }).finally(() => { entry.settled = true; });
    stanceCache.set(key, entry);
    while (stanceCache.size > STANCE_CACHE_LIMIT) {
        const oldest = stanceCache.keys().next().value;
        if (oldest === undefined) break;
        stanceCache.delete(oldest);
    }
    return entry.promise;
}

/**
 * Render the scene-stable stance below the prompt cache boundary. Cheap tiers deliberately carry
 * only the compact status/boundary/memory view; deep tiers add the model's actionable slots.
 * Memory lines are already canonicalised by `formatRelationshipStanceRecord` and must pass through
 * unchanged so the writer and the tuning panel cite the same text.
 */
function compareStancePriority(
    left: RelationshipStance,
    right: RelationshipStance,
): number {
    if (left.tier !== right.tier) return left.tier === 'deep' ? -1 : 1;

    const leftScore = Number.isNaN(left.tierScore) ? Number.NEGATIVE_INFINITY : left.tierScore;
    const rightScore = Number.isNaN(right.tierScore) ? Number.NEGATIVE_INFINITY : right.tierScore;
    if (rightScore !== leftScore) return rightScore > leftScore ? 1 : -1;
    return 0;
}

function buildRelationshipStanceBlock(rendered: readonly string[]): string {
    return rendered.length > 0
        ? `[NPC STANCES]\n${rendered.join('\n\n')}\n[END NPC STANCES]`
        : '';
}

export function renderRelationshipStanceBlock(
    stances: readonly RelationshipStance[],
    budget?: number,
): string {
    if (stances.length === 0 || (budget !== undefined && (Number.isNaN(budget) || budget <= 0))) return '';

    const ordered = budget === undefined
        ? [...stances]
        : stances
            .map((stance, index) => ({ stance, index }))
            .sort((left, right) => compareStancePriority(left.stance, right.stance) || left.index - right.index)
            .map(entry => entry.stance);
    const rendered = ordered.map((stance) => {
        const lines = [
            `STANCE — ${stance.npcName} · scene ${stance.sceneId} · ${stance.tier}`,
            `status: ${stance.statuses}`,
            `won't: ${stance.nonNegotiables}`,
            stance.topRecords.length > 0
                ? `memories:\n  ${stance.topRecords.map(record => record.line).join('\n  ')}`
                : 'memories: none recorded',
        ];
        if (stance.stance) {
            lines.push(
                `wants now: ${stance.stance.wantsNow}`,
                `hiding: ${stance.stance.hiding}`,
                `won't: ${stance.stance.wont}`,
                `in tension:\n  ${stance.stance.inTension.join('\n  ') || 'none'}`,
                `believes (may be wrong): ${stance.stance.believes}`,
                `manner: ${stance.stance.manner}`,
                `strain: ${stance.stance.strain}`,
                `read room as: ${stance.stance.readRoomAs}`,
            );
        }
        return lines.join('\n');
    });

    if (budget === undefined) return buildRelationshipStanceBlock(rendered);

    const selected: string[] = [];
    for (const stanceText of rendered) {
        const candidate = buildRelationshipStanceBlock([...selected, stanceText]);
        if (countTokens(candidate) <= budget) selected.push(stanceText);
    }
    return buildRelationshipStanceBlock(selected);
}

/** Convenience adapter used by the turn gather stage. */
export function buildRelationshipStanceSceneContext(args: {
    finalInput: string;
    sceneNote?: string;
    currentPlace?: string;
    currentFeature?: string | null;
    recentMessages?: readonly { role: string; content: string }[];
}): string {
    const recent = (args.recentMessages ?? []).slice(-6)
        .map(message => `[${message.role.toUpperCase()}] ${message.content}`)
        .join('\n');
    return [
        `CURRENT CHOICE:\n${args.finalInput}`,
        args.currentPlace ? `CURRENT PLACE: ${args.currentPlace}${args.currentFeature ? ` (${args.currentFeature})` : ''}` : '',
        args.sceneNote ? `SCENE NOTE:\n${args.sceneNote}` : '',
        recent ? `RECENT EXCHANGE:\n${recent}` : '',
    ].filter(Boolean).join('\n\n');
}

export function sceneKeyForRelationshipStance(args: {
    onStageNpcIds: readonly string[];
    sceneNote?: string;
    currentPlaceId?: string | null;
    currentFeature?: string | null;
}): string {
    return JSON.stringify({
        onStageNpcIds: [...new Set(args.onStageNpcIds)].sort(),
        sceneNote: args.sceneNote ?? '',
        currentPlaceId: args.currentPlaceId ?? null,
        currentFeature: args.currentFeature ?? null,
    });
}

/** The scene number used for panel labels when no server-assigned scene exists yet. */
export function currentRelationshipSceneId(archiveSceneIds: readonly string[]): string {
    const latest = archiveSceneIds.reduce(
        (best, id) => sceneNumber(id) > sceneNumber(best) ? id : best,
        '000',
    );
    return String(sceneNumber(latest) + 1).padStart(3, '0');
}
