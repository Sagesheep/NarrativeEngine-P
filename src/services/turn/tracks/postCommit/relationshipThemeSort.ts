import { readRelationshipMemoryState } from '../../../../store/relationshipMemoryState';
import { updateRelationshipMemories } from '../../../../store/relationshipMemoryStore';
import { nextMemoriesToSort, sortMemories } from '../../../archive-memory/relationshipMemoryThemes';
import { backgroundQueue } from '../../../infrastructure/backgroundQueue';
import type { ModelRequest, ModelResponse } from '../../hostFacade';
import { assertStillActive } from '../guarded';

let running = false;
/** Campaigns whose last attempt sorted nothing. Not retried until the app restarts, so a
 *  model that cannot answer is never paid for turn after turn. */
const stalled = new Set<string>();

/**
 * Give memories recorded before themes and kinds existed theirs, one batch per turn, in the
 * background. Contradictions work before it finishes: an unsorted memory may pair with any
 * opposing one, ranked behind the pairs whose themes match.
 */
export function queueThemeSort(
    campaignId: string,
    subjects: readonly string[],
    modelCall: (request: ModelRequest) => Promise<ModelResponse>,
): Promise<void> {
    if (running || stalled.has(campaignId)) return Promise.resolve();
    const memories = () => readRelationshipMemoryState().relationshipMemoriesNpcToMc ?? [];
    const pending = () => nextMemoriesToSort(memories(), subjects);
    if (pending().length === 0) return Promise.resolve();

    running = true;
    return backgroundQueue.push('Relationship-Themes', async () => {
        if (!assertStillActive(campaignId, 'Relationship-Themes')) return;
        const batch = pending();
        if (batch.length === 0) return;
        try {
            const earlier = memories().filter(record => subjects.includes(record.subject));
            const sorted = await sortMemories(batch, earlier, modelCall);
            if (!assertStillActive(campaignId, 'Relationship-Themes')) return;
            if (sorted.size === 0) throw new Error('the model sorted no memories');
            // Matched by identity: a memory edited or rolled back while the call ran is a
            // different object (or gone), and is left for a later batch.
            await updateRelationshipMemories(campaignId, current => ({
                npcToMc: current.npcToMc.map(record => {
                    const found = sorted.get(record);
                    return found ? { ...record, ...found } : record;
                }),
                npcToNpc: current.npcToNpc,
            }));
        } catch (error) {
            stalled.add(campaignId);
            console.warn('[RelationshipMemory] Sorting older memories failed:', error);
        }
    }).catch(error => {
        // The queue drops its waiting jobs on a campaign switch; the next turn queues again.
        console.warn('[RelationshipMemory] Theme sort did not run:', error);
    }).finally(() => { running = false; });
}

/** Test seam. */
export function resetThemeSortForTests(): void {
    running = false;
    stalled.clear();
}
