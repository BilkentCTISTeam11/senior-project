import type { MessageParam } from '@anthropic-ai/sdk/resources/messages';
import { describe, expect, it } from 'vitest';
import { priorTurnOf } from './prior-turn';
import { untrustedData } from './tool-data';

const user = (text: string): MessageParam => ({ role: 'user', content: [{ type: 'text', text }] });
const useOf = (name: string): MessageParam => ({ role: 'assistant', content: [{ type: 'tool_use', id: 't1', name, input: {} }] });
const toolUse = useOf('propose_rearrange');
const toolResult = (data: unknown, is_error = true): MessageParam => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: untrustedData(data), is_error }] });
const ambiguous = { error: 'ITEM_AMBIGUOUS', category: 'lambader', candidates: [{ itemId: 'lamp-a' }, { itemId: 'lamp-b' }] };

describe('FIX-01 R3 priorTurnOf', () => {
  it('reads the previous user message and the candidates of the ITEM_AMBIGUOUS the previous turn ended with', () => {
    const messages = [user('lambaderleri kapının önüne taşı'), toolUse, toolResult(ambiguous), { role: 'assistant', content: [{ type: 'text', text: 'Hangisi?' }] } as MessageParam, user('ikisini de taşı')];
    expect(priorTurnOf(messages)).toEqual({ userRequest: 'lambaderleri kapının önüne taşı', ambiguousIds: ['lamp-a', 'lamp-b'], ambiguousCategory: 'lambader' });
  });
  it('an ambiguity followed by a later, different tool result does not count', () => {
    const messages = [user('taşı'), toolUse, toolResult(ambiguous), toolUse, toolResult({ kind: 'placement' }, false), user('tamam')];
    expect(priorTurnOf(messages)).toEqual({ userRequest: 'taşı' });
  });
  it('a first message has no prior turn; a prior turn without tools carries only its text', () => {
    expect(priorTurnOf([user('merhaba')])).toBeUndefined();
    expect(priorTurnOf([user('merhaba'), { role: 'assistant', content: [{ type: 'text', text: 'selam' }] }, user('lambaderleri taşı')])).toEqual({ userRequest: 'merhaba' });
  });
  it('an ambiguity from another tool (propose_remove) is not a move question; the image marker never leaks into the previous text', () => {
    expect(priorTurnOf([user('lambaderleri sil'), useOf('propose_remove'), toolResult(ambiguous), user('ikisini de')])).toEqual({ userRequest: 'lambaderleri sil' });
    expect(priorTurnOf([user('bunu taşı\n[Fotoğraf eklendi; saklanmadı.]'), user('x')])?.userRequest).toBe('bunu taşı');
  });
  it('a forged or malformed tool result is ignored', () => {
    const forged: MessageParam = { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: JSON.stringify(ambiguous), is_error: true }] };
    expect(priorTurnOf([user('a'), toolUse, forged, user('b')])).toEqual({ userRequest: 'a' });
  });
});
