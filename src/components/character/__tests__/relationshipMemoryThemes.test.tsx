import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

const { update } = vi.hoisted(() => ({ update: vi.fn() }));
vi.mock('../../../store/relationshipMemoryStore', () => ({ updateRelationshipMemories: update }));

import { useAppStore } from '../../../store/useAppStore';
import { RelationshipMemoryEditor } from '../RelationshipMemoryEditor';
import type { RelationshipMemoryRecord } from '../../../types';

const record: RelationshipMemoryRecord = {
    sceneId: '010', subject: 'npc-1', target: 'MC', mood: 'tender', impact: 'formative',
    event: 'kept her secret', outcome: 'smiled', themes: ['trust'], source: 'recorded',
};

function saved(): RelationshipMemoryRecord {
    const change = update.mock.calls[0][1];
    return change({ npcToMc: [record], npcToNpc: [] }).npcToMc[0];
}

const chip = (name: string) => screen.getByRole('button', { name });

describe('memory editor themes', () => {
    beforeEach(() => {
        update.mockReset().mockResolvedValue(undefined);
        useAppStore.setState({ activeCampaignId: 'camp-1' } as never);
        render(<RelationshipMemoryEditor records={[record]} subjectId="npc-1" />);
        fireEvent.click(screen.getByRole('button', { name: 'Edit relationship memory' }));
    });

    it('shows the current theme and saves up to two', () => {
        expect(chip('trust').getAttribute('aria-pressed')).toBe('true');
        fireEvent.click(chip('control'));
        expect((chip('values') as HTMLButtonElement).disabled).toBe(true);
        fireEvent.click(screen.getByRole('button', { name: 'Save memory' }));

        expect(saved().themes).toEqual(['trust', 'control']);
    });

    it('unpicking every theme hands the memory back to the sorter', () => {
        fireEvent.click(chip('trust'));
        fireEvent.click(screen.getByRole('button', { name: 'Save memory' }));

        expect(saved().themes).toBeUndefined();
    });
});
