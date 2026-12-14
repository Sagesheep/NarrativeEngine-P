import type { InjectionTrigger } from '../../types';
import type { OpenAIMessage } from '../llm/llmService';
import { countTokens } from '../infrastructure/tokenizer';

/**
 * Tokens charged per message for role/formatting overhead. History fitting and the
 * pre-send budget check must share this, or a full history is built and then rejected.
 */
export const MESSAGE_OVERHEAD_TOKENS = 8;

export function messageTokens(message: Pick<OpenAIMessage, 'content'>): number {
    return countTokens(message.content ?? '') + MESSAGE_OVERHEAD_TOKENS;
}

export function requestTokens(messages: readonly OpenAIMessage[]): number {
    return messages.reduce((sum, message) => sum + messageTokens(message), 0);
}

/**
 * Drop the oldest chat messages until at least `excess` tokens are freed, or nothing
 * droppable is left. System context and the current turn are always kept, and a tool
 * result goes with the call it answers. Never mutates `messages`.
 */
export function trimOldestHistory(
    messages: OpenAIMessage[],
    excess: number,
    trigger: InjectionTrigger,
): OpenAIMessage[] {
    if (excess <= 0) return messages;
    const userIndexes = messages.flatMap((message, index) => message.role === 'user' ? [index] : []);
    // The last user message opens the current turn. A Continue request ends with a user-role
    // directive, so there the turn (prompt + reply being continued) opens one message earlier.
    const turnStart = trigger === 'continue'
        ? userIndexes[userIndexes.length - 2] ?? userIndexes[0] ?? 0
        : userIndexes[userIndexes.length - 1] ?? 0;

    const kept: OpenAIMessage[] = [];
    let freed = 0;
    let droppedPrevious = false;
    messages.forEach((message, index) => {
        const droppable = index < turnStart && message.role !== 'system';
        const orphaned = message.role === 'tool' && droppedPrevious;
        if (droppable && (freed < excess || orphaned)) {
            freed += messageTokens(message);
            droppedPrevious = true;
            return;
        }
        if (message.role !== 'system') droppedPrevious = false;
        kept.push(message);
    });
    return freed > 0 ? kept : messages;
}
