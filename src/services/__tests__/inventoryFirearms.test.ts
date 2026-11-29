import { describe, it, expect } from 'vitest';
import type { InventoryItem } from '../../types';
import { ammoFits, formatRounds, normalizeInventoryItem, toInventoryCategory } from '../../types';
import { applyOps } from '../inventoryParser';
import { minifySelectedInventory } from '../turn/contextMinifier';
import { handleProposeInventoryTool, getToolDefinitions } from '../turn/toolHandlers';
import { carriedItemsFor, equippedWeapon } from '../combat/combatController';

function item(over: Partial<InventoryItem>): InventoryItem {
    return {
        id: over.name ?? 'x', name: 'x', qty: 1, category: 'misc', keywords: [], equipped: false,
        lastUsedScene: '000', importance: 5, notes: '', locationTag: 'inventory', ...over,
    };
}

const pistol = item({ id: 'g1', name: 'Pistol', category: 'firearm', ammoType: '9mm', loaded: 12, capacity: 15, equipped: true });
const rounds = item({ id: 'a1', name: '9mm rounds', category: 'ammo', ammoType: '9MM Rounds', qty: 40 });
const shells = item({ id: 'a2', name: 'Shells', category: 'ammo', ammoType: '12 gauge', qty: 8 });

describe('inventory categories', () => {
    it('coerces unknown categories to misc and keeps the new ones', () => {
        expect(toInventoryCategory('Firearm')).toBe('firearm');
        expect(toInventoryCategory('vehicle')).toBe('vehicle');
        expect(toInventoryCategory('spaceship')).toBe('misc');
        expect(toInventoryCategory(undefined)).toBe('misc');
    });
});

describe('firearm rounds', () => {
    it('clamps loaded to capacity and drops a blank ammo type', () => {
        const n = normalizeInventoryItem(item({ category: 'firearm', loaded: 40, capacity: 15, ammoType: '  ' }));
        expect(n.loaded).toBe(15);
        expect(n.ammoType).toBeUndefined();
    });

    it('formats rounds for firearms only', () => {
        expect(formatRounds(pistol)).toBe('9mm 12/15');
        expect(formatRounds(rounds)).toBe('');
    });

    it('matches ammo to a gun loosely by type', () => {
        expect(ammoFits(pistol, rounds)).toBe(true);
        expect(ammoFits(pistol, shells)).toBe(false);
    });

    it('fire and reload ops move the loaded count', () => {
        let items = applyOps([pistol], [{ action: 'fire', id: 'g1', rounds: 5 }]);
        expect(items[0].loaded).toBe(7);
        items = applyOps(items, [{ action: 'fire', id: 'g1', rounds: 50 }]);
        expect(items[0].loaded).toBe(0);
        items = applyOps(items, [{ action: 'reload', id: 'g1' }]);
        expect(items[0].loaded).toBe(15);
    });

    it('a scanned firearm add starts loaded to capacity', () => {
        const items = applyOps([], [{ action: 'add', name: 'Shotgun', qty: 1, category: 'firearm', ammoType: '12 gauge', capacity: 6 }]);
        expect(items[0]).toMatchObject({ category: 'firearm', ammoType: '12 gauge', capacity: 6, loaded: 6 });
    });
});

describe('AI context', () => {
    it('shows rounds and brings matching ammo along with a visible gun', () => {
        const text = minifySelectedInventory([pistol, rounds, shells], ['equipped']);
        expect(text).toContain('Pistol[9mm 12/15]');
        expect(text).toContain('9mm rounds(x40)');
        expect(text).not.toContain('Shells');
    });

    it('does not repeat ammo already shown', () => {
        const text = minifySelectedInventory([pistol, rounds], ['equipped', 'ammo']);
        expect(text.match(/9mm rounds/g)).toHaveLength(1);
    });
});

describe('propose_inventory_change with the new kinds', () => {
    it('offers every item category as a kind', () => {
        type ToolDef = { function: { name: string; parameters: { properties: Record<string, { enum?: readonly string[] }> } } };
        const defs = getToolDefinitions({ allowDiceTool: false }) as ToolDef[];
        const kinds = defs.find(d => d.function.name === 'propose_inventory_change')?.function.parameters.properties.kind.enum;
        expect(kinds).toEqual(expect.arrayContaining(['firearm', 'ammo', 'medical', 'vehicle', 'parts', 'tool']));
    });

    it('defaults a firearm to DEX and Ranged, and keeps ammo type and capacity', () => {
        const { proposal } = handleProposeInventoryTool(JSON.stringify({ name: 'Glock', kind: 'firearm', ammoType: '9mm', capacity: 17 }));
        expect(proposal).toMatchObject({ kind: 'firearm', scalingStat: 'DEX', range: 'Ranged', ammoType: '9mm', capacity: 17 });
    });

    it('keeps qty for ammo and ignores capacity on it', () => {
        const { proposal } = handleProposeInventoryTool(JSON.stringify({ name: '9mm rounds', kind: 'ammo', qty: 30, ammoType: '9mm', capacity: 5 }));
        expect(proposal.qty).toBe(30);
        expect(proposal.capacity).toBeUndefined();
    });
});

describe('combat sees firearms', () => {
    it('an equipped firearm is the combat weapon and is carried', () => {
        expect(equippedWeapon([pistol])?.id).toBe('g1');
        expect(carriedItemsFor([pistol, rounds]).map(c => c.id)).toEqual(['g1']);
    });
});
