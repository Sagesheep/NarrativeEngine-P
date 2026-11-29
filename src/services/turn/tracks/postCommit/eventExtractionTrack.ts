import { api } from '../../../llm/apiClient';
import { analyzeScene } from '../../../archive-memory/sceneEventExtractor';
import { closeHookPatches, hooksNamedInText, openHooks } from '../../../archive-memory/sceneTags';
import { backgroundQueue } from '../../../infrastructure/backgroundQueue';
import type { PostTurnTrack, PostCommitTrackContext } from '../types';
import { assertStillActive, makeGuarded } from '../guarded';

export const eventExtractionTrack: PostTurnTrack<PostCommitTrackContext> = {
    id: 'track.event-extraction',
    name: 'Event Extraction',
    description: 'Writes a scene definition and extracts durable events, tags and story hooks after an archive commit.',
    toggleable: true,
    defaultEnabled: true,
    trigger: 'automatic',
    callsModel: true,
    shouldRun: (ctx) => Boolean(ctx.entry && !ctx.entry.events && (ctx.eventExtractionProvider || ctx.extractionModelCall)),
    async run(ctx) {
        const entry = ctx.entry;
        const provider = ctx.eventExtractionProvider;
        const modelCall = ctx.extractionModelCall;
        if (!entry || (!provider && !modelCall)) return;

        const sceneText = `${ctx.displayInput}\n\n${ctx.lastAssistantContent}`;
        const index = ctx.freshIndex ?? [];
        const hooksToCheck = hooksNamedInText(openHooks(index), sceneText);
        const guardedSetArchiveIndex = makeGuarded(ctx.callbacks.setArchiveIndex, ctx.activeCampaignId, 'setArchiveIndex (Event-Extraction)');
        backgroundQueue.push(`Event-Extraction:${ctx.sceneId}`, async () => {
            if (!assertStillActive(ctx.activeCampaignId, 'Event-Extraction')) return;
            const analysis = await analyzeScene(provider, sceneText, entry.sceneId, { modelCall, openHooks: hooksToCheck });
            if (!analysis) return;
            await api.archive.patchEvents(ctx.activeCampaignId, [
                {
                    sceneId: entry.sceneId,
                    ...(analysis.events.length > 0 ? { events: analysis.events } : {}),
                    tags: analysis.tags,
                    hooks: analysis.hooks,
                    ...(analysis.definition ? { definition: analysis.definition } : {}),
                },
                ...closeHookPatches(index, analysis.resolvedHookIds, entry.sceneId),
            ]);
            const updatedIndex = await api.archive.getIndex(ctx.activeCampaignId);
            guardedSetArchiveIndex(updatedIndex);
            console.log(`[Archive] Post-turn analysis saved for scene #${entry.sceneId}`);
        }).catch(err => console.warn('[PostTurn] Background event extraction failed:', err));
    },
};
