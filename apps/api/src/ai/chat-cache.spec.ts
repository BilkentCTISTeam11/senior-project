import { describe, expect, it } from 'vitest';
import type { MessageParam, TextBlockParam, Tool } from '@anthropic-ai/sdk/resources/messages';
import { cachedChatMessages, cachedChatSystem, sortedChatTools } from './chat-cache';
import { CHAT_SYSTEM } from './chat/chat.prompt';

const tool = (name: string): Tool => ({ name, input_schema: { type: 'object', properties: {} }, strict: true });
describe('chat cache stability', () => {
  it('keeps the frozen prompt and sorted tool prefix byte-identical across design contexts and registry order', () => {
    const prefix = (designId: string, tools: Tool[]) => ({
      tools: sortedChatTools(tools),
      system: cachedChatSystem([...CHAT_SYSTEM, { type: 'text', text: `Open design ${designId}` }], CHAT_SYSTEM.length).slice(0, CHAT_SYSTEM.length),
    });
    expect(JSON.stringify(prefix('design-a', [tool('z'), tool('a')]))).toBe(JSON.stringify(prefix('design-b', [tool('a'), tool('z')])));
    expect(JSON.stringify(CHAT_SYSTEM)).not.toContain('cache_control');
  });
  it('strips stale markers and caches only the specified frozen system block', () => {
    const blocks: TextBlockParam[] = [{ type: 'text', text: 'Frozen' }, { type: 'text', text: 'Volatile', cache_control: { type: 'ephemeral' } }];
    expect(cachedChatSystem(blocks, 1)).toEqual([{ type: 'text', text: 'Frozen', cache_control: { type: 'ephemeral' } }, { type: 'text', text: 'Volatile' }]);
    expect(blocks[1]?.cache_control).toBeDefined();
  });
  it('never caches a photo prefix even with text after the image, and does not mutate inputs', () => {
    const messages: MessageParam[] = [{ role: 'user', content: [
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'PRIVATE_BYTES' } },
      { type: 'text', text: 'Extract style', cache_control: { type: 'ephemeral' } },
    ] }];
    const before = JSON.stringify(messages);
    expect(JSON.stringify(cachedChatMessages(messages))).not.toContain('cache_control');
    expect(JSON.stringify(messages)).toBe(before);
  });
  it('removes old history markers and marks only the newest text-only user message', () => {
    const messages: MessageParam[] = [{ role: 'user', content: [{ type: 'text', text: 'old', cache_control: { type: 'ephemeral' } }] }, { role: 'assistant', content: 'answer' }, { role: 'user', content: 'new' }];
    const result = cachedChatMessages(messages);
    expect(JSON.stringify(result[0])).not.toContain('cache_control');
    expect(result[2]).toEqual({ role: 'user', content: [{ type: 'text', text: 'new', cache_control: { type: 'ephemeral' } }] });
  });
});
