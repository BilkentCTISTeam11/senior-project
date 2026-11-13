import { beforeEach, expect, it } from 'vitest';
import { replaceKey, useAiPanelStore, type ChatPlacementIntent } from './ai-panel.store';

const base = { userId: 'u', designId: 'd' };
const intents: [string, ChatPlacementIntent, 'proposal' | 'chat'][] = [
  ['place', { ...base, kind: 'place', productIds: ['p'] }, 'proposal'],
  ['rearrange', { ...base, kind: 'rearrange' }, 'proposal'],
  ['replace', { ...base, kind: 'replace', itemId: 'i', productId: 'p' }, 'chat'],
  ['wall_finish', { ...base, kind: 'wall_finish', walls: [1], allWalls: false, paint: { source: 'library', key: 'k' } }, 'chat'],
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
