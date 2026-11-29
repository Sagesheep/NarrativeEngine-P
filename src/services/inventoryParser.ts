/**
 * inventoryParser.ts
 * ------------------
 * Delta-patch parser for structured inventory.
 * Sends recent history + current inventory JSON to the LLM.
 * Expects back a JSON array of operations which are applied locally.
 */

import type { ChatMessage, ProviderConfig, EndpointConfig, InventoryItem } from '../types';
import { normalizeLocationTag, normalizeInventoryItem, toInventoryCategory } from '../types';

type RoundFields = Partial<Pick<InventoryItem, 'ammoType' | 'loaded' | 'capacity'>>;
import { llmCall } from '../utils/llmCall';
import { AI_CALL_TIMEOUT_MS } from './llm/timeouts';
import type { ModelRequest, ModelResponse } from './turn/hostFacade';
import { renderPrompt } from './prompts/promptRegistry';

export type InventoryOp =
    | ({ action: 'add'; name: string; qty: number; category?: string; keywords?: string[]; notes?: string; locationTag?: string } & RoundFields)
    | { action: 'remove'; id: string; locationTag?: string }
    | { action: 'update'; id: string; changes: Partial<Pick<InventoryItem, 'name' | 'qty' | 'category' | 'keywords' | 'notes' | 'locationTag' | 'equipped' | 'ammoType' | 'loaded' | 'capacity'>> }
    | { action: 'fire'; id: string; rounds?: number }   // firearm: loaded -= rounds (default 1)
    | { action: 'reload'; id: string; rounds?: number }  // firearm: loaded = capacity, or += rounds
    | { action: 'relocate'; id: string; locationTag: string }
    | { action: 'consume'; id: string; qty: number; locationTag?: string } // decrement qty, remove if hits 0
    | { action: 'equip'; id: string }
    | { action: 'unequip'; id: string };

function buildInventoryJson(items: InventoryItem[]): string {
    if (items.length === 0) return '(empty)';
    return items.map(i => {
        const rounds = [
            i.ammoType ? `,"ammoType":${JSON.stringify(i.ammoType)}` : '',
            typeof i.loaded === 'number' ? `,"loaded":${i.loaded}` : '',
            typeof i.capacity === 'number' ? `,"capacity":${i.capacity}` : '',
        ].join('');
        return `{"id":"${i.id}","name":"${i.name}","qty":${i.qty},"cat":"${i.category}","eq":${i.equipped},"loc":"${normalizeLocationTag(i.locationTag)}"${rounds}}`;
    }).join('\n');
}

export async function scanInventory(
    provider: ProviderConfig | EndpointConfig | undefined,
    messages: ChatMessage[],
    currentItems: InventoryItem[],
    modelCall?: (request: ModelRequest) => Promise<ModelResponse>
): Promise<InventoryItem[]> {
    const recentMessages = messages.slice(-15);
    if (recentMessages.length === 0) return currentItems;

    const turns = recentMessages
        .map((m) => `[${m.role.toUpperCase()}]: ${m.content}`)
        .join('\n\n');

    const prompt = renderPrompt('character.inventory-scan', { inventory: buildInventoryJson(currentItems), chat: turns });

    try {
        const result = modelCall
            ? (await modelCall({ prompt, priority: 'low', trackingLabel: 'inventory-scan', timeoutMs: AI_CALL_TIMEOUT_MS })).content
            : provider
                ? await llmCall(provider, prompt, { priority: 'low', trackingLabel: 'inventory-scan', timeoutMs: AI_CALL_TIMEOUT_MS })
                : '';
        let text = result;
        const md = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
        if (md) text = md[1];
        const arrMatch = text.match(/\[[\s\S]*\]/);
        const arr = arrMatch ? JSON.parse(arrMatch[0]) : [];
        if (!Array.isArray(arr)) return currentItems;
        return applyOps(currentItems, arr);
    } catch (e) {
        console.error('[InventoryParser]', e);
        return currentItems;
    }
}

export function applyOps(items: InventoryItem[], ops: InventoryOp[]): InventoryItem[] {
    const next = items.map(it => normalizeInventoryItem(it));
    const sceneId = String(Date.now());

    function findById(id: string) {
        const idx = next.findIndex(it => it.id === id);
        return idx !== -1 ? { idx, item: next[idx] } : undefined;
    }

    for (const op of ops) {
        if (op.action === 'add') {
            const targetLoc = normalizeLocationTag(op.locationTag);
            // Check if item with same name AND same locationTag already exists — merge instead of duplicate
            const existing = next.find(
                it => it.name.toLowerCase() === op.name.toLowerCase() && normalizeLocationTag(it.locationTag) === targetLoc
            );
            if (existing) {
                existing.qty += op.qty || 1;
            } else {
                next.push(normalizeInventoryItem({
                    id: `inv_${sceneId}_${Math.random().toString(36).slice(2, 7)}`,
                    name: op.name,
                    qty: op.qty || 1,
                    category: toInventoryCategory(op.category),
                    keywords: op.keywords || op.name.toLowerCase().split(/\s+/).filter(w => w.length > 2),
                    equipped: false,
                    lastUsedScene: sceneId,
                    importance: 5,
                    notes: op.notes || '',
                    locationTag: targetLoc,
                    ...(typeof op.ammoType === 'string' ? { ammoType: op.ammoType } : {}),
                    ...(typeof op.capacity === 'number' ? { capacity: op.capacity } : {}),
                    ...(typeof op.loaded === 'number' ? { loaded: op.loaded }
                        : typeof op.capacity === 'number' ? { loaded: op.capacity } : {}),
                }));
            }
        } else if (op.action === 'relocate') {
            const f = findById(op.id);
            if (f) {
                f.item.locationTag = normalizeLocationTag(op.locationTag);
                f.item.lastUsedScene = sceneId;
            }
        } else if (op.action === 'remove') {
            const idx = next.findIndex(it => it.id === op.id);
            if (idx !== -1) next.splice(idx, 1);
        } else if (op.action === 'update') {
            const f = findById(op.id);
            if (!f) continue;
            if (op.changes.name !== undefined) f.item.name = op.changes.name;
            if (op.changes.qty !== undefined) f.item.qty = Math.max(0, op.changes.qty);
            if (op.changes.category !== undefined) f.item.category = toInventoryCategory(op.changes.category);
            if (op.changes.keywords !== undefined) f.item.keywords = op.changes.keywords;
            if (op.changes.notes !== undefined) f.item.notes = op.changes.notes;
            if (op.changes.locationTag !== undefined) f.item.locationTag = normalizeLocationTag(op.changes.locationTag);
            if (op.changes.equipped !== undefined) f.item.equipped = Boolean(op.changes.equipped);
            if (typeof op.changes.ammoType === 'string') f.item.ammoType = op.changes.ammoType;
            if (typeof op.changes.capacity === 'number') f.item.capacity = op.changes.capacity;
            if (typeof op.changes.loaded === 'number') f.item.loaded = op.changes.loaded;
        } else if (op.action === 'fire') {
            const f = findById(op.id);
            if (!f || f.item.category !== 'firearm' || typeof f.item.loaded !== 'number') continue;
            const rounds = typeof op.rounds === 'number' && op.rounds > 0 ? op.rounds : 1;
            f.item.loaded = Math.max(0, f.item.loaded - rounds);
            f.item.lastUsedScene = sceneId;
        } else if (op.action === 'reload') {
            const f = findById(op.id);
            if (!f || f.item.category !== 'firearm') continue;
            const rounds = typeof op.rounds === 'number' && op.rounds > 0 ? op.rounds : undefined;
            if (rounds !== undefined) f.item.loaded = (f.item.loaded ?? 0) + rounds;
            else if (typeof f.item.capacity === 'number') f.item.loaded = f.item.capacity;
            f.item.lastUsedScene = sceneId;
        } else if (op.action === 'consume') {
            const f = findById(op.id);
            if (!f) continue;
            f.item.qty -= op.qty;
            f.item.lastUsedScene = sceneId;
            if (f.item.qty <= 0) {
                next.splice(f.idx, 1);
            }
        } else if (op.action === 'equip') {
            const f = findById(op.id);
            if (f) {
                f.item.equipped = true;
                f.item.locationTag = 'inventory';
                f.item.lastUsedScene = sceneId;
            }
        } else if (op.action === 'unequip') {
            const f = findById(op.id);
            if (f) f.item.equipped = false;
        }
    }

    return next.map(normalizeInventoryItem);
}
