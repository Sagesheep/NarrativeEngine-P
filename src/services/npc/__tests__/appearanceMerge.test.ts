import { describe, it, expect } from 'vitest';
import { mergeAppearance } from '../appearanceMerge';

const OLD = 'Man in his early thirties, lean build, short dark hair going grey at the temples, grey eyes, a name scarred across his shoulders.';

describe('mergeAppearance', () => {
    it('takes a full rewrite that keeps most of the old paragraph', () => {
        const next = OLD.replace('grey eyes', 'grey eyes, a fresh tattoo reading NIE UFAJ on the left forearm');
        expect(mergeAppearance(OLD, next)).toBe(next);
    });

    it('adds a bare change to the old paragraph instead of replacing it', () => {
        const merged = mergeAppearance(OLD, 'No longer shirtless; wears a navy work shirt.');
        expect(merged).toBe(`${OLD} No longer shirtless; wears a navy work shirt.`);
    });

    it('uses the new text when there was no appearance', () => {
        expect(mergeAppearance('', 'Tall, red hair.')).toBe('Tall, red hair.');
        expect(mergeAppearance('Unknown', 'Tall, red hair.')).toBe('Tall, red hair.');
    });

    it('keeps the old paragraph when the new text is empty or already in it', () => {
        expect(mergeAppearance(OLD, '')).toBe(OLD);
        expect(mergeAppearance(OLD, 'grey eyes')).toBe(OLD);
    });
});
