// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { rectangularRoomPolygon, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import type * as EditorApi from '../editor/editor.api';
import { fetchProductsBatch, type EditorProduct } from '../editor/editor.api';
import { useEditorStore } from '../editor/editor.store';
import { replaceKey, useAiPanelStore } from '../editor/ai-panel/ai-panel.store';
import { ReplaceCard } from './ReplaceCard';
import type { Placement } from './chat.api';

vi.mock('../editor/editor.api', async (original) => ({ ...(await original<typeof EditorApi>()), fetchProductsBatch: vi.fn() }));
vi.mock('react-i18next', async (original) => ({ ...(await original<typeof ReactI18next>()), useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const designId = '019a1122-1234-7123-8123-123456789abc';
const room: RoomDocument = { schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(4, 3), ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [] };
const product = (overrides: Partial<EditorProduct>): EditorProduct => ({
  id: 'chair', slug: 'chair', name: 'Chair', price: 100, currency: 'TRY', width: 0.6, depth: 0.6, height: 0.9, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'],
  categorySlug: 'sandalye', fixtureType: 'NONE', thumbnailUrl: null, available: true, vendor: { id: 'v', slug: 'v', companyName: 'V' }, variants: [],
  asset: { id: 'a', version: 1, tier: 'TIER_1', glbUrl: 'https://example.test/c.glb' }, assetVersions: [], kind: 'OBJECT', isBundle: false, currentValidatedAsset: { glbUrl: 'https://example.test/c.glb' },
  ...overrides,
} as EditorProduct);
const item = (id: string, productId: string, x: number, z: number): PlacedItem => ({ id, productId, variantId: null, assetVersion: 1, position: { x, y: 0, z }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' });
const scene = (items: PlacedItem[]): SceneDocument => ({ schemaVersion: 1, roomId: 'room', items, floor: { key: 'floor/oak-light' }, defaultWall: { key: 'wall/paint-white' }, walls: [], openings: [], lighting: { preset: 'DAYLIGHT', fixtureItemId: null } });
const chair = product({});
const wider = product({ id: 'wider', name: 'Wider chair', width: 0.8 });
const card = (extra: Record<string, unknown> = {}, price = 1450): Extract<Placement, { kind: 'replace' }> => ({ kind: 'replace', designId, itemId: 'a', itemName: 'Chair',
  product: { id: 'wider', slug: 'w', name: 'Wider chair', price, currency: 'TRY', vendor: 'V', category: 'c', dimsCm: { width: 80, depth: 60, height: 90 }, colours: [], styleTags: [], image: null },
  current: { price: 200, currency: 'TRY', dimsCm: { width: 60, depth: 60, height: 90 } }, ...extra }) as Extract<Placement, { kind: 'replace' }>;
let root: Root; let host: HTMLDivElement; const confirm = vi.fn<() => boolean>();
beforeEach(() => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  useEditorStore.setState({ designId, readOnly: false, room, scene: scene([item('a', 'chair', 1, 1.5), item('b', 'chair', 2.2, 1.5)]), products: { chair }, validation: null, validationBaseline: new Map(), past: [], future: [], dragging: false });
  useAiPanelStore.setState({ view: 'chat', intent: null, replaceOutcomes: {} });
  vi.mocked(fetchProductsBatch).mockReset().mockResolvedValue([wider]);
  confirm.mockReset().mockReturnValue(true);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });
const render = (placement = card()) => act(async () => root.render(<ReplaceCard placement={placement} label="Replace" confirm={confirm} />));
const text = (id: string) => host.querySelector(`[data-testid="${id}"]`)?.textContent;
const outcomeKey = replaceKey(designId, 'a', 'wider');
/** What `useChatPlacement` does on success: the real replace, one history step, and the scenes either side of it. */
const applyForReal = () => {
  const before = useEditorStore.getState().scene;
  expect(useEditorStore.getState().replaceItem('a', wider).ok).toBe(true);
  useAiPanelStore.getState().setReplaceOutcome(outcomeKey, { status: 'applied', itemId: 'a', before, after: useEditorStore.getState().scene });
  return before;
};

it('shows the price increase, the size change and a fit verdict before any click, and edits nothing', async () => {
  const before = useEditorStore.getState().scene;
  await render();
  expect(text('replace-price')).toContain('+1,250 TL'); expect(text('replace-size')).toContain('60×60×90 → 80×60×90 cm');
  expect(text('replace-fit')).toContain('assistant.design.fitOk'); expect(text('replace-fit')).toContain('assistant.design.fitWider');
  expect(fetchProductsBatch).toHaveBeenCalledWith(['wider'], { signal: expect.any(AbortSignal) });
  expect(useEditorStore.getState().scene).toBe(before); expect(useEditorStore.getState().past).toHaveLength(0); expect(confirm).not.toHaveBeenCalled();
});
it('formats a cheaper product with a real minus sign, an equal price as the same price, and omits the row when the current price is unknown', async () => {
  await render(card({}, 0)); // 0 TL: 200 TL cheaper
  expect(text('replace-price')).toContain('−200 TL');
  await render(card({}, 200)); expect(text('replace-price')).toContain('assistant.design.priceSame');
  await render(card({ current: { dimsCm: { width: 60, depth: 60, height: 90 } } })); expect(text('replace-price')).toBeUndefined(); expect(text('replace-size')).toBeDefined();
  await render(card({ current: undefined })); expect(text('replace-price')).toBeUndefined();
  expect(text('replace-size')).toContain('→'); // the live item still gives the current size
});
it('says the size is unchanged, and omits the fit row when the editor is not showing this design', async () => {
  await render(card({ current: { price: 200, currency: 'TRY', dimsCm: { width: 80, depth: 60, height: 90 } } }));
  expect(text('replace-size')).toBe('assistant.design.replaceSizeassistant.design.sameSize');
  useEditorStore.setState({ designId: 'other' });
  await render(); expect(text('replace-fit')).toBeUndefined(); expect(text('replace-price')).toBeDefined();
});
it('warns that the new product collides with a neighbour at the current position', async () => {
  useEditorStore.setState({ scene: scene([item('a', 'chair', 1.2, 1.5), item('b', 'chair', 2.0, 1.5)]) });
  vi.mocked(fetchProductsBatch).mockResolvedValue([product({ id: 'wider', width: 1.8 })]);
  await render();
  expect(text('replace-fit')).toContain('assistant.design.fit_collides');
});
it('click asks the editor to apply, disables the button while applying, and never switches the panel view', async () => {
  await render();
  const button = host.querySelector('button')!;
  await act(async () => button.click());
  expect(confirm).toHaveBeenCalledOnce();
  expect(useAiPanelStore.getState().replaceOutcomes[outcomeKey]).toEqual({ status: 'applying' });
  expect(host.querySelector('button')!.disabled).toBe(true);
  await act(async () => host.querySelector('button')!.click()); expect(confirm).toHaveBeenCalledOnce();
  expect(useAiPanelStore.getState().view).toBe('chat');
});
it('shows the result with an enabled Undo that undoes exactly that edit, then the card is pending again', async () => {
  await render();
  const before = applyForReal();
  await act(async () => {});
  expect(host.querySelector('[data-testid="replace-result"]')!.textContent).toContain('assistant.design.replaceDone');
  expect(text('replace-price')).toBeUndefined(); // diff rows are for the pending card
  const undo = host.querySelector<HTMLButtonElement>('[data-testid="replace-result"] button')!;
  expect(undo.disabled).toBe(false);
  expect(undo.className).toContain('text-emerald-700'); expect(undo.className).not.toContain('border'); expect(text('replace-undo-reason')).toBeUndefined();
  // an autosave keeps the same scene, so it must not take Undo away
  act(() => useEditorStore.getState().markSaved(2));
  expect(host.querySelector<HTMLButtonElement>('[data-testid="replace-result"] button')!.disabled).toBe(false);
  await act(async () => undo.click());
  expect(useEditorStore.getState().scene).toBe(before);
  expect(useAiPanelStore.getState().replaceOutcomes[outcomeKey]).toBeUndefined();
  expect(host.querySelector('[data-testid="replace-result"]')).toBeNull(); expect(host.querySelector('button')!.disabled).toBe(false);
});
it('disables Undo with a reason once another edit followed the replace, and does not undo it', async () => {
  await render();
  applyForReal();
  act(() => useEditorStore.getState().commit((s) => ({ ...s, items: s.items.map((i) => (i.id === 'b' ? { ...i, position: { ...i.position, z: 2.4 } } : i)) })));
  await act(async () => {});
  const undo = host.querySelector<HTMLButtonElement>('[data-testid="replace-result"] button')!;
  expect(undo.disabled).toBe(true); expect(text('replace-undo-reason')).toBe('assistant.design.undoStale');
  const scene = useEditorStore.getState().scene;
  await act(async () => undo.click()); expect(useEditorStore.getState().scene).toBe(scene);
});
it('returns to the pending card when the replace is undone from the editor itself', async () => {
  await render();
  applyForReal(); await act(async () => {});
  expect(host.querySelector('[data-testid="replace-result"]')).not.toBeNull();
  await act(async () => useEditorStore.getState().undo());
  expect(host.querySelector('[data-testid="replace-result"]')).toBeNull(); expect(useAiPanelStore.getState().replaceOutcomes[outcomeKey]).toBeUndefined();
});
it('shows why the apply failed on the card and keeps the button', async () => {
  await render();
  act(() => useAiPanelStore.getState().setReplaceOutcome(outcomeKey, { status: 'failed', reason: 'assistant.design.itemMissing' }));
  expect(text('replace-failed')).toBe('assistant.design.itemMissing');
  const button = host.querySelector('button')!; expect(button.disabled).toBe(false);
  await act(async () => button.click()); expect(confirm).toHaveBeenCalledOnce();
});
