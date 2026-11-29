import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { BackgroundModelPrompt } from '../BackgroundModelPrompt';
import { useAppStore } from '../../../store/useAppStore';
import type { AppSettings } from '../../../types';

const initial = useAppStore.getState().settings;
const story = { id: 'p-story', label: 'Story', endpoint: 'http://story', apiKey: '', modelName: 'big-model' };
const cheap = { id: 'p-cheap', label: 'Cheap', endpoint: 'http://cheap', apiKey: '', modelName: 'small-model' };

function seed(patch: Partial<AppSettings>, utilityId: string | null = cheap.id) {
    const preset = { ...initial.presets[0], id: 'pr1', storyAIProviderId: story.id, utilityAIProviderId: utilityId ?? undefined, summarizerAIProviderId: undefined };
    useAppStore.setState({
        settings: { ...initial, providers: [story, cheap] as AppSettings['providers'], presets: [preset], activePresetId: 'pr1', ...patch },
    });
}

describe('BackgroundModelPrompt', () => {
    beforeEach(() => seed({ backgroundModel: undefined }));
    afterEach(() => useAppStore.setState({ settings: initial }));

    it('asks when a cheaper model is set and the player has not chosen', () => {
        render(<BackgroundModelPrompt />);
        expect(screen.getByRole('region', { name: 'Background model choice' })).toBeTruthy();
        expect(screen.getByText('small-model')).toBeTruthy();
    });

    it.each([
        ['Use cheaper', 'cheaper'],
        ['Keep Story', 'story'],
    ] as const)('"%s" saves the choice and hides the prompt', (button, value) => {
        render(<BackgroundModelPrompt />);
        fireEvent.click(screen.getByRole('button', { name: button }));
        expect(useAppStore.getState().settings.backgroundModel).toBe(value);
        expect(screen.queryByRole('region', { name: 'Background model choice' })).toBeNull();
    });

    it('"Not now" hides it without saving a choice', () => {
        render(<BackgroundModelPrompt />);
        fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
        expect(screen.queryByRole('region', { name: 'Background model choice' })).toBeNull();
        expect(useAppStore.getState().settings.backgroundModel).toBeUndefined();
    });

    it('stays hidden once chosen', () => {
        seed({ backgroundModel: 'story' });
        render(<BackgroundModelPrompt />);
        expect(screen.queryByRole('region', { name: 'Background model choice' })).toBeNull();
    });

    it('stays hidden with no cheaper model, or when it is the Story model', () => {
        seed({ backgroundModel: undefined }, null);
        const { unmount } = render(<BackgroundModelPrompt />);
        expect(screen.queryByRole('region', { name: 'Background model choice' })).toBeNull();
        unmount();
        seed({ backgroundModel: undefined }, story.id);
        render(<BackgroundModelPrompt />);
        expect(screen.queryByRole('region', { name: 'Background model choice' })).toBeNull();
    });
});
