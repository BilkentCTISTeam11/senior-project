// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { rectangularRoomPolygon, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { useEditorStore } from '../editor/editor.store';
import { removeKey, useAiPanelStore } from '../editor/ai-panel/ai-panel.store';
import { RemoveCard } from './RemoveCard';
import { parsePlacement } from './DesignCards';
import type { Placement } from './chat.api';

vi.mock('react-i18next', async (original) => ({ ...(await original<typeof ReactI18next>()), useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const designId = '019a1122-1234-7123-8123-123456789abc';
const room: RoomDocument = { schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(4, 3), ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [] };
const item = (id: string, x: number, extra: Partial<PlacedItem> = {}): PlacedItem => ({ id, productId: 'p', variantId: null, assetVersion: 1, position: { x, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL', ...extra }) as PlacedItem;
const scene = (items: PlacedItem[]): SceneDocument => ({ schemaVersion: 1, roomId: 'room', items, floor: { key: 'floor/oak-light' }, defaultWall: { key: 'wall/paint-white' }, walls: [], openings: [], lighting: { preset: 'DAYLIGHT', fixtureItemId: null } });
const card = (extra: Record<string, unknown> = {}): Extract<Placement, { kind: 'remove' }> => ({ kind: 'remove', designId,
  items: [{ itemId: 'tvu', name: 'TV unit', image: 'https://img/tvu.jpg', price: 3000 }], alsoRemoved: [{ itemId: 'tv', name: 'Smart TV', image: null, price: 12000 }], saving: 15000, currency: 'TRY', ...extra }) as Extract<Placement, { kind: 'remove' }>;
let root: Root; let host: HTMLDivElement; const confirm = vi.fn<() => boolean>();
beforeEach(() => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  useEditorStore.setState({ designId, readOnly: false, room, scene: scene([item('tvu', 1), item('tv', 1, { anchor: 'SURFACE', parentItemId: 'tvu' }), item('chair', 3)]), products: {}, validation: null, validationBaseline: new Map(), past: [], future: [], dragging: false });
  useAiPanelStore.setState({ view: 'chat', intent: null, replaceOutcomes: {} });
  confirm.mockReset().mockReturnValue(true);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });
const render = (placement = card()) => act(async () => root.render(<RemoveCard placement={placement} label="Remove" confirm={confirm} />));
const text = (id: string) => host.querySelector(`[data-testid="${id}"]`)?.textContent;
const key = removeKey(designId, ['tvu']);
/** What `useChatPlacement` does on success: the real removal (one history step) and the scenes either side of it. */
const applyForReal = () => {
  const before = useEditorStore.getState().scene;
  expect(useEditorStore.getState().removeItems(['tvu'])).toEqual({ ok: true, removed: 2 });
  useAiPanelStore.getState().setReplaceOutcome(key, { status: 'applied', itemId: 'tvu', before, after: useEditorStore.getState().scene });
  return before;
};

it('shows the item with its price, what goes with it and the saving as a minus amount, and edits nothing', async () => {
  const before = useEditorStore.getState().scene;
  await render();
  expect(text('remove-items')).toContain('TV unit'); expect(text('remove-items')).toContain('3,000 TL');
  expect(host.querySelector('[data-testid="remove-items"] img')?.getAttribute('src')).toBe('https://img/tvu.jpg');
  expect(text('remove-also')).toContain('assistant.design.removeAlso'); expect(text('remove-also')).toContain('Smart TV');
  expect(text('remove-saving')).toContain('−15,000 TL');
  expect(host.querySelector('button')!.textContent).toBe('assistant.design.removeCta');
  expect(useEditorStore.getState().scene).toBe(before); expect(confirm).not.toHaveBeenCalled();
});
it('omits the also-removed block and the saving row when there are none', async () => {
  await render(card({ alsoRemoved: undefined, saving: undefined }));
  expect(text('remove-also')).toBeUndefined(); expect(text('remove-saving')).toBeUndefined();
});
it('click asks the editor to apply, disables the button while applying, and never switches the panel view', async () => {
  await render();
  await act(async () => host.querySelector('button')!.click());
  expect(confirm).toHaveBeenCalledOnce();
  expect(useAiPanelStore.getState().replaceOutcomes[key]).toEqual({ status: 'applying' });
  expect(host.querySelector('button')!.disabled).toBe(true);
  await act(async () => host.querySelector('button')!.click()); expect(confirm).toHaveBeenCalledOnce();
  expect(useAiPanelStore.getState().view).toBe('chat');
});
it('outside the editor (confirm hands off by navigation) the card stays pending', async () => {
  confirm.mockReturnValue(false);
  await render(); await act(async () => host.querySelector('button')!.click());
  expect(useAiPanelStore.getState().replaceOutcomes[key]).toBeUndefined(); expect(host.querySelector('button')!.disabled).toBe(false);
});
it('shows the result with an enabled Undo that restores the item and its guest in one step, then the card is pending again', async () => {
  await render();
  const before = applyForReal(); await act(async () => {});
  expect(useEditorStore.getState().scene!.items.map((i) => i.id)).toEqual(['chair']);
  expect(text('remove-result')).toContain('assistant.design.removeDone');
  const undo = host.querySelector<HTMLButtonElement>('[data-testid="remove-result"] button')!;
  expect(undo.disabled).toBe(false);
  expect(undo.className).toContain('text-emerald-700'); expect(undo.className).not.toContain('border');
  act(() => useEditorStore.getState().markSaved(2)); // an autosave keeps the same scene
  expect(host.querySelector<HTMLButtonElement>('[data-testid="remove-result"] button')!.disabled).toBe(false);
  await act(async () => undo.click());
  expect(useEditorStore.getState().scene).toBe(before); expect(useAiPanelStore.getState().replaceOutcomes[key]).toBeUndefined();
  expect(host.querySelector('[data-testid="remove-result"]')).toBeNull();
});
it('disables Undo with a reason once another edit followed, and does not undo it', async () => {
  await render(); applyForReal();
  act(() => useEditorStore.getState().commit((s) => ({ ...s, items: s.items.map((i) => (i.id === 'chair' ? { ...i, position: { ...i.position, z: 2 } } : i)) })));
  await act(async () => {});
  const undo = host.querySelector<HTMLButtonElement>('[data-testid="remove-result"] button')!;
  expect(undo.disabled).toBe(true); expect(text('remove-undo-reason')).toBe('assistant.design.undoStale');
  const current = useEditorStore.getState().scene;
  await act(async () => undo.click()); expect(useEditorStore.getState().scene).toBe(current);
});
it('says to open the editor when the design is not the one open, and returns to pending when undone in the editor itself', async () => {
  await render(); applyForReal(); await act(async () => {});
  await act(async () => useEditorStore.getState().undo());
  expect(host.querySelector('[data-testid="remove-result"]')).toBeNull();
  applyForReal(); useEditorStore.setState({ designId: 'other' }); await act(async () => {});
  expect(text('remove-undo-reason')).toBe('assistant.design.undoInEditor');
});
it('shows why the apply failed on the card and keeps the button', async () => {
  await render();
  act(() => useAiPanelStore.getState().setReplaceOutcome(key, { status: 'failed', reason: 'assistant.design.removeModular' }));
  expect(text('remove-failed')).toBe('assistant.design.removeModular');
  const button = host.querySelector('button')!; expect(button.disabled).toBe(false);
  await act(async () => button.click()); expect(confirm).toHaveBeenCalledOnce();
});
it('parses a remove placement from history and rejects malformed ones', () => {
  expect(parsePlacement(card())).toEqual(card());
  expect(parsePlacement(card({ items: [] }))).toBeUndefined();
  expect(parsePlacement(card({ saving: -5 }))).toBeUndefined();
  const { alsoRemoved: _a, saving: _s, currency: _c, ...minimal } = card();
  expect(parsePlacement(minimal)).toEqual(minimal);
});
