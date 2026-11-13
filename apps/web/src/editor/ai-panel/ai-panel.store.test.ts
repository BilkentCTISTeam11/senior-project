import { beforeEach, expect, it } from 'vitest';
import { cardKey, intentKey, rearrangeKey, removeKey, replaceKey, useAiPanelStore, type ChatPlacementIntent } from './ai-panel.store';

const base = { userId: 'u', designId: 'd' };
const intents: [string, ChatPlacementIntent, 'proposal' | 'chat'][] = [
  ['place', { ...base, kind: 'place', productIds: ['p'] }, 'proposal'],
  ['rearrange', { ...base, kind: 'rearrange' }, 'proposal'],
  ['replace', { ...base, kind: 'replace', itemId: 'i', productId: 'p' }, 'chat'],
  ['wall_finish', { ...base, kind: 'wall_finish', walls: [1], allWalls: false, paint: { source: 'library', key: 'k' } }, 'chat'],
  ['remove', { ...base, kind: 'remove', itemIds: ['i'] }, 'chat'],
  ['opening_product', { ...base, kind: 'opening_product', openingId: 'o', productId: 'p' }, 'chat'],
];
beforeEach(() => useAiPanelStore.setState({ view: 'chat', intent: null, replaceOutcomes: {} }));
it.each(intents)('requestPlacement(%s) queues the intent and only the proposal-form intents change the view', (_kind, intent, view) => {
  useAiPanelStore.getState().requestPlacement(intent);
  expect(useAiPanelStore.getState().intent?.value).toEqual(intent);
  expect(useAiPanelStore.getState().view).toBe(view);
});
it('keeps replace results per card, clears one, and drops only unfinished ones on clearApplying', () => {
  const { setReplaceOutcome, clearApplying } = useAiPanelStore.getState();
  setReplaceOutcome(replaceKey('d', 'a', 'p'), { status: 'applying' });
  setReplaceOutcome(replaceKey('d', 'b', 'p'), { status: 'failed', reason: 'x' });
  clearApplying();
  expect(Object.keys(useAiPanelStore.getState().replaceOutcomes)).toEqual([replaceKey('d', 'b', 'p')]);
  setReplaceOutcome(replaceKey('d', 'b', 'p'), null);
  expect(useAiPanelStore.getState().replaceOutcomes).toEqual({});
});
it('keys a remove result by design and the sorted ids, apart from replace results', () => {
  expect(removeKey('d', ['b', 'a'])).toBe(removeKey('d', ['a', 'b']));
  expect(removeKey('d', ['a'])).not.toBe(removeKey('e', ['a']));
  expect(removeKey('d', ['a'])).not.toBe(replaceKey('d', 'a', 'p'));
});
it('keys wall, opening, place and rearrange results by card id; replace and remove keep their content keys', () => {
  const base = { designId: 'd', userId: 'u' } as const;
  const rearrange = (cardId?: string): ChatPlacementIntent => ({ ...base, kind: 'rearrange', ...(cardId ? { cardId } : {}) });
  expect(intentKey(rearrange('m1'))).not.toBe(intentKey(rearrange('m2')));
  expect(intentKey(rearrange('m1'))).toBe(cardKey('m1'));
  expect(intentKey(rearrange())).toBe(rearrangeKey('d'));
  expect(intentKey({ ...base, cardId: 'm1', kind: 'remove', itemIds: ['a'] })).toBe(removeKey('d', ['a']));
  expect(intentKey({ ...base, cardId: 'm1', kind: 'replace', itemId: 'a', productId: 'p' })).toBe(replaceKey('d', 'a', 'p'));
});
