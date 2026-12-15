import { getRelationshipMemoryParticipants } from '../../../archive-memory/relationshipMemory';
import { hasHostModelRole } from '../../hostFacade';
import type { PostTurnTrack, PostCommitTrackContext } from '../types';
import { queueRelationshipMemoryRating } from './relationshipMemoryRating';
import { queueThemeSort } from './relationshipThemeSort';

export const relationshipMemoryTrack: PostTurnTrack<PostCommitTrackContext> = {
    id: 'track.relationship-memory',
    name: 'Relationship Memory',
    description: 'Records sparse directed memories from committed scenes.',
    toggleable: false,
    defaultEnabled: true,
    trigger: 'automatic',
    callsModel: true,
    shouldRun: (ctx) => Boolean(
        ctx.freshContext.relationshipMemory === true &&
        ctx.facade &&
        hasHostModelRole(ctx.facade, 'utility') &&
        ctx.activeCampaignId &&
        ctx.lastAssistantContent,
    ),
    async run(ctx) {
        if (!ctx.facade || !ctx.activeCampaignId) return;
        const participants = getRelationshipMemoryParticipants(
            ctx.lastAssistantContent,
            ctx.state.npcLedger,
            ctx.freshContext.playerCharacter,
        );
        if (participants.onStageNpcs.length === 0) return;

        const sceneText = ctx.displayInput + '\n\n' + ctx.lastAssistantContent;
        const archivedAt = ctx.entry?.timestamp;
        void queueRelationshipMemoryRating({
            campaignId: ctx.activeCampaignId,
            sceneId: ctx.sceneId,
            sceneText,
            archivedAt,
            participants,
            modelCall: request => ctx.facade!.model.call('utility', request),
        });

        const { facade } = ctx;
        void queueThemeSort(
            ctx.activeCampaignId,
            participants.onStageNpcs.map(npc => npc.id),
            request => facade.model.call('utility', request),
        );
    },
};
