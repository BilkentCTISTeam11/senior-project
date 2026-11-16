// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { i18n as I18n } from 'i18next';
import { emptyScene } from '@keyif/scene-schema';
import { testI18n } from '../../test-i18n';
import { useEditorStore } from '../editor.store';
import { MatchSheet } from '../sheets/MatchSheet';
import { resetMatchQueueForTests, useMatchStore } from './match.store';
import { cand, entry, obj, product, proposalOf, scanRoom } from './matchTestKit';

/** M9-7a: the match sheet's front-direction behaviour (the size a row shows is the placed one). */
const mocks = vi.hoisted(() => ({ patch: vi.fn(), fetchProducts: vi.fn() }));
vi.mock('./match.api', async (orig) => ({ ...(await orig<Record<string, unknown>>()), patchMatchDecisions: mocks.patch }));
vi.mock('../editor.api', async (orig) => ({ ...(await orig<Record<string, unknown>>()), fetchProductsBatch: mocks.fetchProducts }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let i18n: I18n;
const qa = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)];
const state = () => useEditorStore.getState();
/** The stored claim of an automatic apply: tells a later session that an AUTO row was placed by itself (review L6). */
const CLAIMED = { applied: { runId: 'r1', applyId: 'a1', at: '2026-11-15T10:00:00.000Z', designVersion: 1 }, entries: {} };
const rowOf = (id: string) => qa('[data-testid="match-row"]').find((r) => r.getAttribute('data-captured-id') === id) ?? null;

function boot(boxes: ReturnType<typeof obj>[], entries: ReturnType<typeof entry>[], products: ReturnType<typeof product>[]) {
  state().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room: scanRoom(boxes), scene: emptyScene('room'), products });
  useEditorStore.setState({ placementLimit: null, sheet: 'match', cameraMode: 'ORBIT' });
  useMatchStore.getState().reset('room', 'd');
  useMatchStore.setState({ proposal: proposalOf(entries), runId: 'r1', status: 'READY', stale: false, disabled: false });
  act(() => root.render(<QueryClientProvider client={new QueryClient()}><I18nextProvider i18n={i18n}><MatchSheet onClose={() => state().openSheet(null)} /></I18nextProvider></QueryClientProvider>));
}

beforeEach(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  // jsdom has no matchMedia: the sheet would count as a phone, whose collapsed stop shows compact rows. These specs drive the full rows (desktop); the phone is in MatchSheet.phone tests.
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {} }));
  i18n = await testI18n('tr');
  resetMatchQueueForTests();
  mocks.patch.mockReset().mockResolvedValue({ entries: {} });
  mocks.fetchProducts.mockReset().mockResolvedValue([]);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('M9-7a: the size a row shows is the product as it will be placed', () => {
  const fridgeBox = obj('f', 'appliances.refrigerator', 3, 0.35, { width: 0.6, depth: 0.7, height: 1.8, source: 'ROOMPLAN' });
  const coffeeBox = obj('t', 'tables.coffee', 3, 2, { width: 1.2, depth: 0.6, height: 0.45, source: 'ROOMPLAN' });
  const fridge = product('fridge', { name: 'Buzdolabı', categorySlug: 'buzdolabi', width: 0.7, depth: 0.6, height: 1.8 });
  const coffee = product('coffee', { name: 'Sehpa', categorySlug: 'sehpa', width: 0.6, depth: 1.2, height: 0.45 });

  it('a fronted candidate the matcher scored sideways shows the direct delta and "Sığmayabilir"; a front-less one keeps the matcher\'s numbers', () => {
    boot([fridgeBox, coffeeBox], [entry('f', { candidates: [cand('fridge', 0)] }), entry('t', { candidates: [cand('coffee', 0)] })], [fridge, coffee]);
    const fridgeRow = rowOf('f')!.textContent!;
    expect(fridgeRow).toContain('70×60×180 cm');
    expect(fridgeRow).toContain('10 cm büyük');
    expect(fridgeRow).toContain('Sığmayabilir');
    const coffeeRow = rowOf('t')!.textContent!;
    expect(coffeeRow).not.toContain('Sığmayabilir');
    expect(coffeeRow).not.toContain('cm büyük');
  });

  it('the autoLoose sentence of a placed row states the difference of the orientation that was placed (6 cm direct, not the sideways 0 cm)', () => {
    const box = obj('f', 'appliances.refrigerator', 3, 0.35, { width: 0.6, depth: 0.66, height: 1.8, source: 'ROOMPLAN' });
    const p = product('fr3', { name: 'Buzdolabı 3', categorySlug: 'buzdolabi', width: 0.66, depth: 0.6, height: 1.8 });
    boot([box], [entry('f', { tier: 'AUTO', autoBasis: 'size', autoLoose: true, reasonCode: 'AUTO_SIZE', candidates: [cand('fr3', 0)] })], [p]);
    act(() => useMatchStore.setState({ design: CLAIMED }));
    act(() => host.querySelector<HTMLElement>('[data-testid="match-place-all"]')!.click());
    expect(rowOf('f')!.getAttribute('data-row-state')).toBe('placed');
    expect(rowOf('f')!.textContent).toContain('Ölçüsü yakın bir ürün yerleştirildi (fark: 6 cm)');
  });

  // Review B3 (LOW): the difference a row names is over the axes the scan measured.
  it('B3: a detector box with a default depth: neither the autoLoose sentence nor the size line names the unmeasured depth difference', () => {
    const box = obj('f', 'appliances.refrigerator', 3, 0.35, { width: 0.6, depth: 0.5, height: 1.8 }); // DETECTOR: depth 0.5 is a default
    const p = product('fr4', { name: 'Buzdolabı 4', categorySlug: 'buzdolabi', width: 0.61, depth: 0.92, height: 1.8 });
    const delta = { productId: 'fr4', score: 0.7, sizeDeltaCm: { w: 1, d: 42, h: 0 }, fits: true };
    boot([box], [entry('f', { tier: 'AUTO', autoBasis: 'size', autoLoose: true, reasonCode: 'AUTO_SIZE', axisMask: [true, true, false], candidates: [delta] })], [p]);
    act(() => useMatchStore.setState({ design: CLAIMED }));
    expect(rowOf('f')!.textContent).not.toContain('42 cm büyük');
    act(() => host.querySelector<HTMLElement>('[data-testid="match-place-all"]')!.click());
    expect(rowOf('f')!.getAttribute('data-row-state')).toBe('placed');
    expect(rowOf('f')!.textContent).toContain('Ölçüsü yakın bir ürün yerleştirildi (fark: 1 cm)');
    expect(rowOf('f')!.textContent).not.toContain('Sığmayabilir');
  });

  it('a near-square fronted candidate that passes direct shows the small direct delta and fits', () => {
    const box = obj('f', 'appliances.refrigerator', 3, 0.35, { width: 0.6, depth: 0.62, height: 1.8, source: 'ROOMPLAN' });
    const p = product('fr2', { name: 'Buzdolabı 2', categorySlug: 'buzdolabi', width: 0.62, depth: 0.6, height: 1.8 });
    boot([box], [entry('f', { candidates: [cand('fr2', 0)] })], [p]);
    const text = rowOf('f')!.textContent!;
    expect(text).toContain('2 cm büyük');
    expect(text).not.toContain('Sığmayabilir');
  });
});

// M9-7b S1a-3: a LOW-quality row is the "Yaklaşık" card with the reason in words; a box with no measured axis is not told "Sığmayabilir".
describe('LOW-quality rows', () => {
  it('shows the Yaklaşık chip and the reason; a fully unmeasured box says nothing about fit', () => {
    const box = obj('a', 'climate.air_conditioner', 3, 0.1, { anchor: 'WALL', width: 0.5, depth: 0.25, height: 0.2 });
    const ac = product('ac1', { name: 'Klima 1', categorySlug: 'klima', anchorType: 'WALL', allowedAnchors: ['WALL'], width: 0.9, depth: 0.25, height: 0.3 });
    boot([box], [entry('a', { approximate: true, reasonCode: 'LOW_QUALITY', reasonTr: 'Yaklaşık: kutu eksik görüldü · ölçü sınırda', lowReason: 'CLAMPED_W', axisMask: [false, false, false], candidates: [{ productId: 'ac1', score: 0.6, sizeDeltaCm: { w: 40, d: 0, h: 10 }, fits: false }] })], [ac]);
    const text = rowOf('a')!.textContent!;
    expect(text).toContain('Yaklaşık: kutu eksik görüldü · ölçü sınırda');
    expect(rowOf('a')!.querySelector('[data-testid="match-candidate"]')!.textContent).toContain('Yaklaşık');
    expect(text).not.toContain('Sığmayabilir');
    expect(text).not.toContain('cm büyük'); // nothing was measured, so no difference is claimed
  });
});

// Review C3 (LOW): "Ölçüye göre yerleştirildi" is for a row the automatic apply placed.
describe('C3: an AUTO row that was placed by a tap is not described as placed by itself', () => {
  const fridgeBox = obj('f', 'appliances.refrigerator', 3, 0.35, { width: 0.6, depth: 0.7, height: 1.8, source: 'ROOMPLAN' });
  const fridge = product('fridge', { name: 'Buzdolabı', categorySlug: 'buzdolabi', width: 0.7, depth: 0.6, height: 1.8 });
  const near = product('near', { name: 'Buzdolabı 2', categorySlug: 'buzdolabi', width: 0.6, depth: 0.7, height: 1.8 });
  const autoEntry = (productId: string) => entry('f', { tier: 'AUTO', autoBasis: 'size', reasonCode: 'AUTO_SIZE', reasonTr: 'Ölçüye göre yerleştirildi', candidates: [cand(productId, 0)] });
  const placeAll = () => act(() => host.querySelector<HTMLElement>('[data-testid="match-place-all"]')!.click());
  const chips = () => rowOf('f')!.querySelector('[data-testid="match-chips"]')!.textContent!;

  it('a row the front veto kept open, placed later by "Tümünü yerleştir", is "Onay bekliyor" with no "Ölçüye göre yerleştirildi", claim or no claim', () => {
    for (const claimed of [false, true]) {
      boot([fridgeBox], [autoEntry('fridge')], [fridge]); // scored sideways: the direct fit fails, so R7 vetoed it
      if (claimed) act(() => useMatchStore.setState({ design: CLAIMED }));
      placeAll();
      expect(rowOf('f')!.getAttribute('data-row-state')).toBe('placed');
      expect(chips()).toContain('Onay bekliyor');
      expect(rowOf('f')!.textContent).not.toContain('Ölçüye göre yerleştirildi');
    }
  });
  it('L6: a stored claim (design.applied) tells a later session that the automatic apply placed an unvetoed AUTO row; with no claim nothing was placed by itself', () => {
    boot([fridgeBox], [autoEntry('near')], [near]); // direct: not vetoed
    placeAll();
    expect(chips()).toContain('Onay bekliyor'); // no claim: a tap or "Tümünü yerleştir" placed it
    act(() => useMatchStore.setState({ design: CLAIMED }));
    expect(chips()).toContain('Ölçüye göre');
    expect(rowOf('f')!.textContent).toContain('Ölçüye göre yerleştirildi');
  });
  it('in the session of the automatic apply its own item list decides: an item it did not place is not described as placed by itself', () => {
    boot([fridgeBox], [autoEntry('near')], [near]);
    act(() => useMatchStore.setState({ design: CLAIMED }));
    placeAll();
    act(() => useMatchStore.getState().setAuto({ itemIds: ['some-other-item'], appliedScene: null }));
    expect(chips()).toContain('Onay bekliyor');
    expect(rowOf('f')!.textContent).not.toContain('Ölçüye göre yerleştirildi');
    const itemId = state().scene!.capturedEdits!.find((e) => e.capturedId === 'f')!.replacedByItemId!;
    act(() => useMatchStore.getState().setAuto({ itemIds: [itemId], appliedScene: null }));
    expect(chips()).toContain('Ölçüye göre');
  });
});

describe('M9-7a: "Yönü doğru mu?" on placed rows', () => {
  const byText = (scope: ParentNode, text: string) => [...scope.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === text) ?? null;
  const click = (el: HTMLElement | null) => act(() => el!.click());
  const placeAll = () => click(host.querySelector<HTMLElement>('[data-testid="match-place-all"]'));
  const hint = (id: string) => rowOf(id)?.querySelector('[data-testid="match-facing"]') ?? null;
  const yawOf = (itemId: string) => state().scene!.items.find((i) => i.id === itemId)!.rotationY;
  const itemOf = (capturedId: string) => state().scene!.capturedEdits!.find((e) => e.capturedId === capturedId)!.replacedByItemId!;
  const sofa = product('sofa', { name: 'Kanepe', categorySlug: 'kanepe', width: 2, depth: 0.9, height: 0.85 });
  const chair = product('chair', { name: 'Sandalye', categorySlug: 'sandalye', width: 0.5, depth: 0.5, height: 0.9 });

  it('a placed row whose facing is unknown shows the question; its button turns the item by 180 in one undo step, and the hint is gone afterwards', () => {
    // A detector box in the middle of the room: yaw 0 only because nothing set it (no facing).
    const box = obj('s', 'seating.sofa', 3, 2, { width: 2, depth: 0.9, height: 0.85 });
    boot([box], [entry('s', { candidates: [cand('sofa', 0)] })], [sofa]);
    expect(hint('s')).toBeNull(); // not placed yet
    placeAll();
    expect(rowOf('s')!.getAttribute('data-row-state')).toBe('placed');
    expect(hint('s')!.textContent).toContain('Yönü doğru mu?');
    const item = itemOf('s');
    const past = state().past.length;
    click(byText(hint('s') as HTMLElement, 'Çevir 180°'));
    expect(Math.abs(yawOf(item))).toBeCloseTo(Math.PI, 9);
    expect(state().past.length).toBe(past + 1);
    expect(hint('s')).toBeNull();
    act(() => state().undo());
    expect(yawOf(item)).toBe(0);
    expect(hint('s')).not.toBeNull(); // the undo put it back at the resolved yaw, so the question is open again
  });

  it('the hint goes away on "Tamam" (reviewed) and when the user turns the item by hand', () => {
    const box = obj('s', 'seating.sofa', 3, 2, { width: 2, depth: 0.9, height: 0.85 });
    boot([box], [entry('s', { candidates: [cand('sofa', 0)] })], [sofa]);
    placeAll();
    expect(hint('s')).not.toBeNull();
    const item = itemOf('s');
    act(() => state().rotateItem(item, Math.PI / 12));
    expect(hint('s')).toBeNull();
    act(() => state().undo());
    expect(hint('s')).not.toBeNull();
    click(byText(rowOf('s')!, 'Tamam'));
    expect(rowOf('s')!.getAttribute('data-row-state')).toBe('reviewed');
    expect(hint('s')).toBeNull();
  });

  it('a group turns exactly the members that qualify (the one with a partner in its front half is left alone), in one undo step', () => {
    const c1 = obj('c1', 'seating.chair', 3, 2, { width: 0.5, depth: 0.5 }); // detector, no facing
    const c2 = obj('c2', 'seating.chair', 2, 3, { width: 0.5, depth: 0.5, source: 'ROOMPLAN' }); // faces the table: high
    const table = obj('t', 'tables.dining', 2, 3.7, { width: 1.2, depth: 0.8, source: 'ROOMPLAN' });
    boot([c1, c2, table], [entry('c1', { groupId: 'g', candidates: [cand('chair', 0)] }), entry('c2', { groupId: 'g', candidates: [cand('chair', 0)] })], [chair]);
    placeAll();
    expect(hint('c1')).not.toBeNull();
    const [i1, i2] = [itemOf('c1'), itemOf('c2')];
    const past = state().past.length;
    click(byText(hint('c1') as HTMLElement, 'Çevir 180°'));
    expect(Math.abs(yawOf(i1))).toBeCloseTo(Math.PI, 9);
    expect(yawOf(i2)).toBe(0);
    expect(state().past.length).toBe(past + 1);
    act(() => state().undo());
    expect(yawOf(i1)).toBe(0);
  });

  it('no hint for a front-less row, for a high-confidence seat, or after its partner table was replaced', () => {
    const c2 = obj('c2', 'seating.chair', 2, 3, { width: 0.5, depth: 0.5, source: 'ROOMPLAN' });
    const table = obj('t', 'tables.dining', 2, 3.7, { width: 1.2, depth: 0.8, source: 'ROOMPLAN' });
    const coffeeBox = obj('k', 'tables.coffee', 4.5, 1.5, { width: 1.2, depth: 0.6, source: 'DETECTOR' });
    const coffee = product('coffee', { name: 'Sehpa', categorySlug: 'sehpa', width: 0.6, depth: 1.2, height: 0.45 });
    const dining = product('dining', { name: 'Masa', categorySlug: 'yemek-masasi', width: 1.2, depth: 0.8, height: 0.75 });
    boot([c2, table, coffeeBox], [entry('c2', { candidates: [cand('chair', 0)] }), entry('t', { candidates: [cand('dining', 0)] }), entry('k', { candidates: [cand('coffee', 0)] })], [chair, dining, coffee]);
    placeAll();
    expect(qa('[data-testid="match-row"][data-row-state="placed"]')).toHaveLength(3);
    // The table was replaced by a MATCH item in the same commit; the chair's partner still counts (the raw boxes are used), so it stays high.
    for (const id of ['c2', 't', 'k']) expect(hint(id)).toBeNull();
  });
});
