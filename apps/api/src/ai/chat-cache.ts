import { AiError } from './ai.errors';
import type { MessageParam, TextBlockParam, Tool } from '@anthropic-ai/sdk/resources/messages';

/** Cache capabilities in a deterministic order; never mutate shared registry definitions. */
export function sortedChatTools(tools: readonly Tool[]): Tool[] {
  return [...tools].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

/** Only the explicitly frozen system prefix is cached. Volatile design context follows its breakpoint. */
export function cachedChatSystem(system: readonly TextBlockParam[], stableBlocks = system.length): TextBlockParam[] {
  return system.map(({ cache_control: _cache, ...block }, index) => ({
    ...block, ...(index === stableBlocks - 1 ? { cache_control: { type: 'ephemeral' as const } } : {}),
  }));
}

/** Image bytes must never enter a marked message prefix, including when the final block is text. */
export function cachedChatMessages(messages: readonly MessageParam[]): MessageParam[] {
  const hasImage = messages.some((message) => Array.isArray(message.content) && message.content.some((block) => block.type === 'image'));
  return messages.map((message, index) => {
    if (message.role === 'system') throw new AiError('AI_REQUEST_INVALID');
    const content = typeof message.content === 'string' ? [{ type: 'text' as const, text: message.content }] : message.content;
    return { ...message, content: content.map((block, blockIndex) => {
      const { cache_control: _cache, ...rest } = block as typeof block & { cache_control?: unknown };
      return { ...rest, ...(!hasImage && index === messages.length - 1 && blockIndex === content.length - 1
        ? { cache_control: { type: 'ephemeral' as const } } : {}) };
    }) };
  });
}
