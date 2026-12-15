import { readRelationshipMemoryState, writeRelationshipMemoryState } from '../../../../store/relationshipMemoryState';
import { updateRelationshipMemories } from '../../../../store/relationshipMemoryStore';
import { useAppStore } from '../../../../store/useAppStore';
import type { RelationshipMemoryFault } from '../../../../types';
import { mergeRelationshipMemoryCollections, rateRelationshipMemory, type RelationshipMemoryParticipants } from '../../../archive-memory/relationshipMemory';
import { backgroundQueue } from '../../../infrastructure/backgroundQueue';
import type { ModelRequest, ModelResponse } from '../../hostFacade';
import { assertStillActive } from '../guarded';

/** Nothing waits on a rating, so it gets time for a slow start or a rate limit. */
export const RELATIONSHIP_MEMORY_TIMEOUT_MS = 60_000;

export type RelationshipMemoryRatingJob = {
    campaignId: string;
    sceneId: string;
    sceneText: string;
    archivedAt: number | undefined;
    participants: RelationshipMemoryParticipants;
    modelCall: (request: ModelRequest) => Promise<ModelResponse>;
};

/**
 * Ratings that failed whole, kept so the player can run them again from the fault.
 * In memory only, like the faults themselves: both are gone after a reload.
 */
const failedJobs = new Map<string, RelationshipMemoryRatingJob>();
const retrying = new Map<string, Promise<void>>();
const jobKey = (campaignId: string, sceneId: string) => campaignId + '|' + sceneId;

/**
 * Is the scene this rating describes still the one in the archive? The number alone is
 * not enough: after a rollback the next scene reuses it, and a rating of the removed
 * scene that finishes late would be filed under the new one. The archive timestamp
 * tells the two apart (edit-sync keeps it, a new append gets a new one).
 */
export function sceneStillArchived(sceneId: string, archivedAt: number | undefined): boolean {
    const index = (useAppStore.getState() as { archiveIndex?: Array<{ sceneId: string; timestamp?: number }> }).archiveIndex;
    // No index in the store (tests, host facade without one): nothing to check against.
    if (!Array.isArray(index) || index.length === 0) return true;
    const wanted = Number.parseInt(sceneId, 10);
    const entry = index.find(e => Number.parseInt(e.sceneId, 10) === wanted);
    if (!entry) return false;
    if (archivedAt === undefined || entry.timestamp === undefined) return true;
    return entry.timestamp === archivedAt;
}

/** Swap the scene's whole-rating faults for what the latest run reported. */
function reportFaults(sceneId: string, faults: RelationshipMemoryFault[]): void {
    const current = readRelationshipMemoryState().relationshipMemoryFaults ?? [];
    const kept = current.filter(fault => !(fault.ratingFailed && fault.sceneId === sceneId));
    if (faults.length === 0 && kept.length === current.length) return;
    writeRelationshipMemoryState({ relationshipMemoryFaults: [...kept, ...faults] });
}

async function runRating(job: RelationshipMemoryRatingJob): Promise<void> {
    const { campaignId, sceneId, archivedAt } = job;
    if (!assertStillActive(campaignId, 'Relationship-Memory')) return;
    const known = readRelationshipMemoryState();
    const result = await rateRelationshipMemory(
        sceneId,
        job.sceneText,
        job.participants,
        request => job.modelCall({ ...request, timeoutMs: RELATIONSHIP_MEMORY_TIMEOUT_MS, timeoutRetries: 1 }),
        [...(known.relationshipMemoriesNpcToMc ?? []), ...(known.relationshipMemoriesNpcToNpc ?? [])],
    );
    if (!assertStillActive(campaignId, 'Relationship-Memory')) return;

    // The rating is queued work. If the player rolled this scene back while it ran,
    // its records describe a scene that no longer exists — and its number may
    // already belong to a new scene — so neither they nor a retry may be kept.
    const archived = sceneStillArchived(sceneId, archivedAt);
    const key = jobKey(campaignId, sceneId);
    if (archived && result.faults.some(fault => fault.ratingFailed)) {
        for (const [otherKey, other] of failedJobs) {
            if (other.campaignId !== campaignId) failedJobs.delete(otherKey);
        }
        failedJobs.set(key, job);
    } else if (failedJobs.get(key) === job) {
        failedJobs.delete(key);
    }
    if (!archived) return;
    reportFaults(sceneId, result.faults);
    if (result.npcToMc.length === 0 && result.npcToNpc.length === 0) return;

    // Merge into the store as it is NOW, with no await before the write. Two ratings
    // run at once; merging into a copy read before an await let the later save drop
    // the other scene's records.
    await updateRelationshipMemories(campaignId, current =>
        mergeRelationshipMemoryCollections(current.npcToMc, current.npcToNpc, result),
    );
}

/** Rate a scene in the background. Never rejects: problems become faults on the scene. */
export function queueRelationshipMemoryRating(job: RelationshipMemoryRatingJob): Promise<void> {
    return backgroundQueue.push('Relationship-Memory:' + job.sceneId, () => runRating(job)).catch(error => {
        console.warn('[PostTurn] Background relationship memory failed:', error);
        if (assertStillActive(job.campaignId, 'Relationship-Memory')) {
            const current = readRelationshipMemoryState();
            writeRelationshipMemoryState({
                relationshipMemoryFaults: [
                    ...current.relationshipMemoryFaults,
                    { sceneId: job.sceneId, message: 'Relationship memory storage failed.' },
                ],
            });
        }
    });
}

/**
 * Run a scene's failed rating again, with the model the utility slot has now.
 * Returns false when there is nothing to retry (the scene was rolled back or replaced).
 */
export async function retryRelationshipMemoryRating(sceneId: string): Promise<boolean> {
    const campaignId = useAppStore.getState().activeCampaignId;
    if (!campaignId) return false;
    const key = jobKey(campaignId, sceneId);
    const job = failedJobs.get(key);
    if (!job || !sceneStillArchived(sceneId, job.archivedAt)) {
        failedJobs.delete(key);
        reportFaults(sceneId, []);
        return false;
    }
    let run = retrying.get(key);
    if (!run) {
        run = queueRelationshipMemoryRating(job).finally(() => retrying.delete(key));
        retrying.set(key, run);
    }
    await run;
    return true;
}
