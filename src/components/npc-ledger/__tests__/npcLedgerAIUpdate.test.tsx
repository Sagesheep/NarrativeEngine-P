import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { NPCLedgerModal } from '../../NPCLedgerModal';
import { useAppStore } from '../../../store/useAppStore';
import { sendMessageAndParseJson } from '../../../services/npc-generation/shared';
import type { NPCEntry } from '../../../types';

vi.mock('../../../services/npc-generation/shared', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../../services/npc-generation/shared')>()),
    sendMessageAndParseJson: vi.fn(),
}));

const npc: NPCEntry = {
    id: 'mira', name: 'Mira', aliases: '', appearance: 'Ink-stained cuffs',
    faction: 'Archive', storyRelevance: '', status: 'Alive', condition: 'wounded',
    voice: 'Soft', personality: 'Curious', exampleOutput: '',
};
const provider = (modelName: string) => ({
    id: modelName, label: modelName, endpoint: 'http://model.test', apiKey: '', modelName,
});
const summariser = provider('summary');
const utility = provider('utility');
const story = provider('story');
const call = vi.mocked(sendMessageAndParseJson);

function openUpdate() {
    render(<NPCLedgerModal />);
    fireEvent.click(screen.getByTitle('Mira — Archive'));
    fireEvent.click(screen.getByRole('button', { name: 'AI Update' }));
    return within(screen.getByRole('dialog', { name: 'NPC AI Update' }));
}

describe('NPC Ledger AI Update', () => {
    let previous: ReturnType<typeof useAppStore.getState>;

    beforeEach(() => {
        previous = useAppStore.getState();
        call.mockReset();
        useAppStore.setState({
            npcLedgerOpen: true,
            npcLedger: [npc],
            activeCampaignId: null,
            loreChunks: [],
            getActiveSummarizerEndpoint: () => summariser,
            getActiveUtilityEndpoint: () => utility,
            getActiveStoryEndpoint: () => story,
        });
    });

    afterEach(() => useAppStore.setState(previous, true));

    it.each([
        { summary: summariser, utilityModel: utility, expected: summariser },
        { summary: undefined, utilityModel: utility, expected: utility },
        { summary: undefined, utilityModel: undefined, expected: story },
    ])('uses $expected.modelName for Standard and saves only selected fields', async ({ summary, utilityModel, expected }) => {
        useAppStore.setState({ getActiveSummarizerEndpoint: () => summary, getActiveUtilityEndpoint: () => utilityModel });
        call.mockResolvedValueOnce({
            rawStr: '',
            parsed: { changes: [
                { field: 'voice', value: 'Clipped', source: 'recent' },
                { field: 'appearance', value: 'Black coat', source: 'recent' },
            ] },
        });
        const dialog = openUpdate();
        fireEvent.click(dialog.getByRole('button', { name: 'Check recent chat' }));
        await dialog.findByText('Clipped');

        expect(call).toHaveBeenCalledExactlyOnceWith(expected, expect.any(Array), 'NPC Requested Update', 'npc-requested-update');
        expect(useAppStore.getState().npcLedger[0]).toEqual(npc);
        fireEvent.click(dialog.getByRole('checkbox', { name: /Appearance/ }));
        fireEvent.click(dialog.getByRole('button', { name: 'Apply 1' }));
        expect(useAppStore.getState().npcLedger[0]).toMatchObject({ voice: 'Clipped', appearance: npc.appearance });
    });

    it('uses Story for Strong canon completion and filters protected play state', async () => {
        const register = useAppStore.getState().divergenceRegister;
        useAppStore.setState({ divergenceRegister: { ...register, entries: [{
            id: 'fact-1', chapterId: 'CH01', category: 'npc_events', text: 'Mira survived the fire.',
            sceneRef: '001', npcIds: [npc.id], pinned: false, source: 'manual',
        }] } });
        call.mockResolvedValueOnce({
            rawStr: '',
            parsed: { changes: [
                { field: 'voice', value: 'Measured', source: 'canon' },
                { field: 'status', value: 'Deceased', source: 'canon' },
                { field: 'condition', value: 'healthy', source: 'canon' },
            ] },
        });
        const dialog = openUpdate();
        fireEvent.click(dialog.getByRole('button', { name: 'Complete from canon' }));
        expect(dialog.getByRole('button', { name: 'Standard' })).toHaveAttribute('aria-pressed', 'true');
        fireEvent.click(dialog.getByRole('button', { name: 'Strong' }));
        fireEvent.click(dialog.getByRole('button', { name: 'Complete' }));
        await dialog.findByText('Measured');

        expect(call).toHaveBeenCalledExactlyOnceWith(story, [
            { role: 'user', content: expect.stringContaining('Mira survived the fire.') },
        ], 'NPC Canon Update', 'npc-canon-update');
        expect(dialog.getAllByRole('checkbox')).toHaveLength(1);
        fireEvent.click(dialog.getByRole('button', { name: 'Apply 1' }));
        expect(useAppStore.getState().npcLedger[0]).toMatchObject({ voice: 'Measured', status: 'Alive', condition: 'wounded' });
    });
});
