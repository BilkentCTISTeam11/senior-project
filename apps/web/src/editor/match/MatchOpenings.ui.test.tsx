// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { i18n as I18n } from 'i18next';
import { emptyScene, type RoomOpening } from '@keyif/scene-schema';
import { ApiError } from '../../api/client';
import { testI18n } from '../../test-i18n';
import type { EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { MatchSheet } from '../sheets/MatchSheet';
import { MatchBanner } from './MatchBanner';
import { resetMatchQueueForTests, useMatchStore } from './match.store';
import { entry, opening, product, proposalOf, scanRoom } from './matchTestKit';
import type { MatchOpening, MatchOpeningCandidate } from './matchTypes';

const mocks = vi.hoisted(() => ({ patch: vi.fn(), fetchProducts: vi.fn(), apply: vi.fn() }));
vi.mock('./match.api', async (orig) => ({ ...(await orig<Record<string, unknown>>()), patchMatchDecisions: mocks.patch }));
vi.mock('../editor.api', async (orig) => ({ ...(await orig<Record<string, unknown>>()), fetchProductsBatch: mocks.fetchProducts }));
vi.mock('../useOpeningsPersist', async (orig) => ({ ...(await orig<Record<string, unknown>>()), useApplyOpeningProduct: () => mocks.apply }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const door: RoomOpening = { id: 'd1', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'INWARD_LEFT' };
const win: RoomOpening = { id: 'w1', wallIndex: 1, type: 'WINDOW', width: 1, height: 1.2, sillHeight: 0.9, offset: 1, swing: 'NONE' };
const win2: RoomOpening = { id: 'w2', wallIndex: 1, type: 'WINDOW', width: 0.8, height: 1.2, sillHeight: 0.9, offset: 2.5, swing: 'NONE' };
const room = scanRoom([], { openings: [door, win, win2] });
const doorProduct = (id: string, name: string, w = 0.9, h = 2.1): EditorProduct => product(id, { name, width: w, height: h, anchorType: 'WALL', allowedAnchors: ['WALL'], opening: { productId: id, openingType: 'DOOR', operation: 'SINGLE_LEAF' } } as never);
const fitCand = (productId: string, over: Partial<MatchOpeningCandidate> = {}): MatchOpeningCandidate => ({ productId, fit: 'EXACT', dWidthCm: 0, dHeightCm: 0, operation: 'SINGLE_LEAF', edits: [], ...over });
const style = (s: 'SINGLE' | 'DOUBLE' | 'GLAZED'): MatchOpening['finish'] => ({ style: s, reasonCode: 'WINDOW_NARROW', reasonTr: 'Dar pencere: tek kanatlı' });
const openings = [
  opening('d1', { candidates: [fitCand('pd1'), fitCand('pd2', { fit: 'FIT', dWidthCm: 3, edits: ['SIZE', 'OFFSET'] })], reasonTr: 'Ölçüsü birebir uyan 1 ürün var' }),
  opening('w1', { type: 'WINDOW', kind: 'WINDOW', widthCm: 100, heightCm: 120, sillCm: 90, finish: style('SINGLE') }),
  opening('w2', { type: 'WINDOW', kind: 'WINDOW', widthCm: 80, heightCm: 120, sillCm: 90, finish: style('SINGLE') }),
];

let root: Root;
let host: HTMLDivElement;
let i18n: I18n;
const q = (sel: string) => host.querySelector<HTMLElement>(sel);
const qa = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)];
const state = () => useEditorStore.getState();
const click = (el: HTMLElement | null) => act(() => el!.click());
const rowOf = (id: string) => qa('[data-testid="match-opening-row"]').find((r) => r.getAttribute('data-opening-key') === `o-${id}`) ?? null;
const byText = (scope: ParentNode, text: string) => [...scope.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === text) ?? null;
const set = (patch: Partial<ReturnType<typeof useEditorStore.getState>>) => act(() => { useEditorStore.setState(patch); });
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

function Harness() {
  const sheet = useEditorStore((s) => s.sheet);
  return (
    <>
      <MatchBanner />
      {sheet === 'match' && <MatchSheet onClose={() => useEditorStore.getState().openSheet(null)} />}
    </>
  );
}

beforeEach(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  i18n = await testI18n('tr');
  resetMatchQueueForTests();
  mocks.patch.mockReset().mockResolvedValue({ entries: {} });
  mocks.fetchProducts.mockReset().mockResolvedValue([]);
  mocks.apply.mockReset().mockResolvedValue(undefined);
  state().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room, scene: emptyScene('room'), products: [doorProduct('pd1', 'Kapı 90'), doorProduct('pd2', 'Kapı 93', 0.93)] });
  useEditorStore.setState({ placementLimit: null, sheet: 'match', cameraMode: 'ORBIT' });
  useMatchStore.getState().reset('room', 'd');
  useMatchStore.setState({ proposal: proposalOf([], openings), runId: 'r1', status: 'READY', stale: false, disabled: false });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const qc = new QueryClient();
  act(() => root.render(<QueryClientProvider client={qc}><I18nextProvider i18n={i18n}><Harness /></I18nextProvider></QueryClientProvider>));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('M9-4 P2 doors and windows in the review sheet', () => {
  it('lists the section with one row per opening, its size, the current look, products with exact/fit and what a pick changes', () => {
    expect(q('[data-testid="match-openings"] h2')!.textContent).toBe('Kapı ve pencereler');
    expect(q('[data-testid="match-openings-summary"]')!.textContent).toBe('3 kapı/pencere önerisi');
    const d = rowOf('d1')!;
    expect(d.querySelector('h3')!.textContent).toBe('Kapı 90 × 210 cm');
    expect(d.textContent).toContain('Şu an: Panelli');
    const cands = [...d.querySelectorAll('[data-testid="match-opening-candidate"]')];
    expect(cands.map((c) => c.textContent)).toEqual([expect.stringContaining('Ölçü birebir'), expect.stringContaining('Ölçü 3 cm farklı')]);
    expect(cands[1]!.textContent).toContain('Açıklığın ölçüsü ürüne göre değişir');
    expect(cands[1]!.textContent).toContain('Açıklık yerinde yeniden ortalanır');
    expect(cands[0]!.textContent).not.toContain('değişir');
    expect(rowOf('w1')!.textContent).toContain('Yerden 90 cm yukarıda');
    expect(byText(rowOf('w1')!, 'Uygula: Tek kanat')).not.toBeNull();
  });

  it('the banner counts openings as open work', () => {
    set({ sheet: null });
    expect(q('[data-testid="match-banner"]')!.textContent).toContain('(3)');
  });

  it('"Uygula" sets the style in one commit (keeps colour), records "accepted", and the row stays as "Uygulandı"', () => {
    set({ scene: { ...state().scene!, openings: [{ openingId: 'w1', color: 'oak' }] } });
    const past = state().past.length;
    click(byText(rowOf('w1')!, 'Uygula: Tek kanat'));
    expect(state().scene!.openings).toEqual([{ openingId: 'w1', color: 'oak', style: 'SINGLE' }]);
    expect(state().past.length).toBe(past + 1);
    expect(useMatchStore.getState().design?.entries['o-w1']?.state).toBe('accepted');
    expect(rowOf('w1')!.getAttribute('data-row-state')).toBe('applied');
    expect(rowOf('w1')!.textContent).toContain('Uygulandı');
    expect(state().room!.openings).toEqual(room.openings);
  });

  it('the bulk button applies only openings with no stored finish, in one commit; an opening with an entry is left alone', () => {
    set({ scene: { ...state().scene!, openings: [{ openingId: 'w2', color: 'navy' }] } });
    const past = state().past.length;
    click(q('[data-testid="match-openings-apply-all"]'));
    expect(state().scene!.openings).toEqual([{ openingId: 'w2', color: 'navy' }, { openingId: 'w1', style: 'SINGLE' }]);
    expect(state().past.length).toBe(past + 1);
    expect(useMatchStore.getState().design?.entries['o-w2']).toBeUndefined();
    expect(q('[data-testid="match-openings-apply-all"]')!.hasAttribute('disabled')).toBe(true);
  });

  it('a style the user set is never suggested over', () => {
    set({ scene: { ...state().scene!, openings: [{ openingId: 'w1', style: 'GRID' }] } });
    expect(rowOf('w1')).toBeNull();
  });

  it('"Yerleştir" recomputes the fit, passes the live patch to the existing pick, then records "swapped" with the product (decision after the apply)', async () => {
    const order: string[] = [];
    mocks.apply.mockImplementation(async () => { order.push('apply'); });
    mocks.patch.mockImplementation(async () => { order.push('patch'); return { entries: {} }; });
    click(byText(rowOf('d1')!.querySelectorAll('[data-testid="match-opening-candidate"]')[0] as HTMLElement, 'Yerleştir'));
    await flush();
    expect(mocks.apply).toHaveBeenCalledTimes(1);
    const input = mocks.apply.mock.calls[0]![0];
    expect(input).toMatchObject({ openingId: 'd1', product: { id: 'pd1' }, patch: null });
    expect(useMatchStore.getState().design?.entries['o-d1']).toMatchObject({ state: 'swapped', productId: 'pd1' });
    await act(async () => { await new Promise((r) => setTimeout(r, 450)); });
    expect(order).toEqual(['apply', 'patch']);
    expect(mocks.patch).toHaveBeenCalledWith('room', { designId: 'd', runId: 'r1', entries: [{ capturedId: 'o-d1', state: 'swapped', productId: 'pd1' }] });
  });

  it('a FIT product passes the resize patch the engine builds, not numbers from the proposal', async () => {
    click(byText(rowOf('d1')!.querySelectorAll('[data-testid="match-opening-candidate"]')[1] as HTMLElement, 'Yerleştir'));
    await flush();
    expect(mocks.apply.mock.calls[0]![0].patch).toMatchObject({ width: 0.93, height: 2.1 });
  });

  it('a product that no longer fits (the room changed) is refused with a note and nothing is applied or recorded', async () => {
    set({ room: { ...room, openings: [{ ...door, width: 1.2 }, win, win2] } });
    click(byText(rowOf('d1')!.querySelectorAll('[data-testid="match-opening-candidate"]')[0] as HTMLElement, 'Yerleştir'));
    await flush();
    expect(mocks.apply).not.toHaveBeenCalled();
    expect(q('[data-testid="match-opening-note"]')!.textContent).toBe('Bu ürün artık bu açıklığa uymuyor');
    expect(useMatchStore.getState().design).toBeUndefined();
  });

  it('an API failure shows the pick error, records no decision and re-enables the buttons', async () => {
    mocks.apply.mockRejectedValue(new ApiError({ statusCode: 409, code: 'VERSION_CONFLICT', message: 'conflict' } as never));
    click(byText(rowOf('d1')!.querySelectorAll('[data-testid="match-opening-candidate"]')[0] as HTMLElement, 'Yerleştir'));
    await flush();
    expect(q('[data-testid="match-opening-note"]')).not.toBeNull();
    expect(useMatchStore.getState().design).toBeUndefined();
    expect(qa('[data-testid="match-opening-candidate"] button').every((b) => b.getAttribute('aria-disabled') !== 'true')).toBe(true);
    expect(useMatchStore.getState().pickBusy).toBe(false);
  });

  it('one product tap at a time: the buttons are disabled while a pick is running', async () => {
    let finish: () => void = () => undefined;
    mocks.apply.mockImplementation(() => new Promise<void>((r) => { finish = r; }));
    click(byText(rowOf('d1')!.querySelectorAll('[data-testid="match-opening-candidate"]')[0] as HTMLElement, 'Yerleştir'));
    await flush();
    expect(qa('[data-testid="match-opening-candidate"] button').every((b) => b.getAttribute('aria-disabled') === 'true')).toBe(true);
    // Every other opening action is off too, and a second pick is refused while the first runs.
    expect(byText(rowOf('d1')!, 'Olduğu gibi kalsın')!.hasAttribute('disabled')).toBe(true);
    expect(byText(rowOf('w1')!, 'Uygula: Tek kanat')!.hasAttribute('disabled')).toBe(true);
    expect(rowOf('d1')!.getAttribute('aria-busy')).toBe('true');
    click(byText(rowOf('d1')!.querySelectorAll('[data-testid="match-opening-candidate"]')[1] as HTMLElement, 'Yerleştir'));
    await flush();
    expect(mocks.apply).toHaveBeenCalledTimes(1);
    await act(async () => { finish(); await Promise.resolve(); });
    await flush();
    expect(qa('[data-testid="match-opening-candidate"] button').some((b) => b.getAttribute('aria-disabled') === 'true')).toBe(false);
    expect(useMatchStore.getState().pickBusy).toBe(false);
  });

  it('"Olduğu gibi kalsın" records kept and the row offers "Yeniden öner", which reopens it', () => {
    click(byText(rowOf('d1')!, 'Olduğu gibi kalsın'));
    expect(rowOf('d1')!.getAttribute('data-row-state')).toBe('kept');
    expect(rowOf('d1')!.querySelector('[data-testid="match-opening-candidate"]')).toBeNull();
    click(byText(rowOf('d1')!, 'Yeniden öner'));
    expect(rowOf('d1')!.getAttribute('data-row-state')).toBe('open');
    expect(rowOf('d1')!.querySelector('[data-testid="match-opening-candidate"]')).not.toBeNull();
  });

  it('is read-only while the proposal is stale; buttons carry the opening name; an opening gone from the room has no row', () => {
    act(() => useMatchStore.setState({ stale: true }));
    expect(qa('[data-testid="match-opening-row"] button').filter((b) => b.textContent !== 'Göster').every((b) => b.hasAttribute('disabled') || b.getAttribute('aria-disabled') === 'true')).toBe(true);
    expect(byText(rowOf('d1')!, 'Olduğu gibi kalsın')!.getAttribute('aria-label')).toContain('Kapı 90 × 210 cm');
    set({ room: { ...room, openings: [door] } });
    expect(rowOf('w1')).toBeNull();
  });

  it('a proposal with only openings (no object rows) is reviewable and does not show the empty text', () => {
    expect(q('[data-testid="match-panel"]')!.textContent).not.toContain('Şu an incelenecek öneri yok');
    expect(qa('[data-testid="match-row"]')).toHaveLength(0);
    expect(entry).toBeDefined();
  });

  it('the decision of a pick goes to the run the sheet showed, even when the pick started a new run before the batch was sent', async () => {
    mocks.apply.mockImplementation(async () => { useMatchStore.getState().setSnapshot({ stale: false, status: 'QUEUED', runId: 'r2', proposal: null, designs: {} }); });
    click(byText(rowOf('d1')!.querySelectorAll('[data-testid="match-opening-candidate"]')[0] as HTMLElement, 'Yerleştir'));
    await flush();
    await act(async () => { await new Promise((r) => setTimeout(r, 450)); });
    expect(mocks.patch).toHaveBeenCalledWith('room', { designId: 'd', runId: 'r1', entries: [{ capturedId: 'o-d1', state: 'swapped', productId: 'pd1' }] });
  });

  it('"Uygulandı" is read from the scene: once the user resets the style or removes the product, the row is open again', () => {
    click(byText(rowOf('w1')!, 'Uygula: Tek kanat'));
    expect(rowOf('w1')!.getAttribute('data-row-state')).toBe('applied');
    set({ scene: { ...state().scene!, openings: [] } });
    expect(rowOf('w1')!.getAttribute('data-row-state')).toBe('open');
  });

  it('an openings-only proposal says so: neutral banner, no object summary or object bulk buttons', () => {
    expect(q('[data-testid="match-summary"]')!.textContent).toBe('3 öneri sizi bekliyor'); // the banner's own count
    expect(q('[data-testid="match-place-all"]')).toBeNull();
    set({ sheet: null });
    expect(q('[data-testid="match-banner"]')!.textContent).toContain('Kapı ve pencereler için öneriler hazır (3)');
  });

  it('a pick that changes the room says so in the live status and keeps the title the live opening size', async () => {
    set({ room: { ...room, openings: [{ ...door, width: 0.93 }, win, win2] } });
    expect(rowOf('d1')!.querySelector('h3')!.textContent).toBe('Kapı 93 × 210 cm');
    click(byText(rowOf('d1')!.querySelectorAll('[data-testid="match-opening-candidate"]')[1] as HTMLElement, 'Yerleştir'));
    await flush();
    expect(q('[data-testid="match-result"]')!.textContent).toBe('Ürün yerleştirildi, öneriler yeniden hesaplanıyor');
  });
});
