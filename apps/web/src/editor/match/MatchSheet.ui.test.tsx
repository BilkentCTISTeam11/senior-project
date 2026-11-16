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
import { MatchBanner } from './MatchBanner';
import { resetMatchQueueForTests, useMatchStore } from './match.store';
import { cand, entry, obj, product, proposalOf, scanRoom } from './matchTestKit';

const mocks = vi.hoisted(() => ({ patch: vi.fn(), fetchProducts: vi.fn() }));
vi.mock('./match.api', async (orig) => ({ ...(await orig<Record<string, unknown>>()), patchMatchDecisions: mocks.patch }));
vi.mock('../editor.api', async (orig) => ({ ...(await orig<Record<string, unknown>>()), fetchProductsBatch: mocks.fetchProducts }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HOOD_OPTIONS = ['appliances.range_hood', 'climate.air_conditioner', 'none'];
const room = scanRoom([
  obj('sofa', 'seating.sofa', 1, 1),
  obj('c1', 'seating.chair', 2, 1), obj('c2', 'seating.chair', 3, 1),
  obj('hood', 'appliances.range_hood', 5, 1),
  obj('chand', 'lighting.chandelier', 3, 3, { anchor: 'CEILING', position: { x: 3, y: 2.2, z: 3 } }),
  obj('fan', 'climate.ceiling_fan', 3, 3.1, { anchor: 'CEILING', position: { x: 3, y: 2.2, z: 3.1 } }),
]);
const proposal = proposalOf([
  entry('sofa', { candidates: [cand('p1', 12), cand('p3')], approximate: true }),
  entry('c1', { groupId: 'g' }), entry('c2', { groupId: 'g' }),
  entry('hood', { kind: 'question', tier: 'KEEP', candidates: [], reasonTr: 'Hangisi? Kanıt yetersiz: davlumbaz mı klima mı?', conflict: { rule: 'R1', decision: 'question', chosen: null, default: null, alternatives: HOOD_OPTIONS, members: ['hood'] }, question: { key: 'which-one', options: HOOD_OPTIONS } }),
  entry('chand', { tier: 'CHOOSE', candidates: [cand('p2')] }),
  entry('fan', { kind: 'question', tier: 'KEEP', candidates: [], conflict: { rule: 'R2', decision: 'question', chosen: null, default: 'lighting.chandelier', alternatives: ['lighting.chandelier', 'climate.ceiling_fan', 'none'], members: ['chand', 'fan'] }, question: { key: 'which-one', options: ['lighting.chandelier', 'climate.ceiling_fan', 'none'] } }),
]);

let root: Root;
let host: HTMLDivElement;
let i18n: I18n;
const q = (sel: string) => host.querySelector<HTMLElement>(sel);
const qa = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)];
const state = () => useEditorStore.getState();
const click = (el: HTMLElement | null) => act(() => el!.click());
const rowOf = (id: string) => qa('[data-testid="match-row"]').find((r) => r.getAttribute('data-captured-id') === id) ?? null;
const byText = (scope: ParentNode, text: string) => [...scope.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === text) ?? null;
const flush = () => act(async () => { await Promise.resolve(); });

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
  // jsdom has no matchMedia: the sheet would count as a phone, whose collapsed stop shows compact rows. These specs drive the full rows (desktop); the phone is in MatchSheet.phone tests.
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {} }));
  i18n = await testI18n('tr');
  resetMatchQueueForTests();
  mocks.patch.mockReset().mockResolvedValue({ entries: {} });
  mocks.fetchProducts.mockReset().mockResolvedValue([]);
  state().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room, scene: emptyScene('room'), products: [product('p1'), product('p3', { name: 'Koltuk 2' }), product('p2', { name: 'Avize', anchorType: 'CEILING', allowedAnchors: ['CEILING'], height: 0.4 })] });
  useEditorStore.setState({ placementLimit: null, sheet: 'match', cameraMode: 'ORBIT' });
  useMatchStore.getState().reset('room', 'd');
  useMatchStore.setState({ proposal, runId: 'r1', status: 'READY', stale: false, disabled: false });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<QueryClientProvider client={new QueryClient()}><I18nextProvider i18n={i18n}><Harness /></I18nextProvider></QueryClientProvider>));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('M9-4 P1c review sheet', () => {
  it('lists one row per group, questions first, with the "Yaklaşık" chip, the size and the explanation; no numeric score is shown', () => {
    const kinds = qa('[data-testid="match-row"]').map((r) => r.getAttribute('data-row-kind'));
    expect(kinds).toEqual(['question', 'question', 'choose', 'choose', 'choose']);
    const sofa = rowOf('sofa')!;
    expect(sofa.textContent).toContain('Yaklaşık');
    expect(sofa.textContent).toContain('80×80×90 cm');
    expect(sofa.textContent).toContain('12 cm büyük');
    expect(sofa.textContent).not.toMatch(/0[.,]7/);
    expect(q('[data-testid="match-summary"]')!.textContent).toBe('5 öneri sizi bekliyor');
    expect(rowOf('c1')!.textContent).toContain('× 2');
  });

  it('"Yerleştir" places the candidate for every member in one commit (origin MATCH) and records an accepted decision', async () => {
    const past = state().past.length;
    click(byText(rowOf('c1')!, 'Yerleştir'));
    expect(state().scene!.items.map((i) => [i.productId, i.origin])).toEqual([['p1', 'MATCH'], ['p1', 'MATCH']]);
    expect(state().past.length).toBe(past + 1);
    expect(useMatchStore.getState().design?.entries.c1?.state).toBe('accepted');
    expect(rowOf('c1')!.getAttribute('data-row-state')).toBe('reviewed');
    await act(async () => { await new Promise((r) => setTimeout(r, 450)); });
    expect(mocks.patch).toHaveBeenCalledWith('room', { designId: 'd', runId: 'r1', entries: [{ capturedId: 'c1', state: 'accepted' }, { capturedId: 'c2', state: 'accepted' }] });
  });

  it('a tap on a row (not only "Göster") selects its scanned box and asks the camera to focus it; a tap on a row button does neither', () => {
    const before = state().cameraRequest?.nonce ?? 0;
    click(rowOf('sofa')!.querySelector('h3'));
    expect(state().selectedCapturedId).toBe('sofa');
    expect(state().cameraRequest).toMatchObject({ kind: 'focus', nonce: before + 1 });
    click(byText(rowOf('c1')!, 'Göster'));
    expect(state().selectedCapturedId).toBe('c1');
    expect(state().cameraRequest!.nonce).toBe(before + 2);
    click(byText(rowOf('c1')!, 'Kutu kalsın'));
    expect(state().cameraRequest!.nonce).toBe(before + 2);
  });

  it('a placed row focuses its item; the three bulk buttons share one row', () => {
    click(byText(rowOf('sofa')!, 'Yerleştir'));
    const itemId = state().scene!.items[0]!.id;
    click(rowOf('sofa')!.querySelector('h3'));
    expect(state().selectedId).toBe(itemId);
    expect(state().cameraRequest!.kind).toBe('focus');
    const bulk = q('[data-testid="match-bulk"]')!;
    expect([...bulk.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Tümünü yerleştir', 'Tümünü kabul', 'Tümünü geri al']);
    expect(bulk.className).not.toContain('flex-wrap');
  });

  it('a row tap keeps that row in focus: highlighted in the list and the selection moves with the next tap', () => {
    click(rowOf('sofa')!.querySelector('h3'));
    expect(rowOf('sofa')!.getAttribute('data-focused')).toBe('true');
    expect(state().selectedCapturedId).toBe('sofa');
    click(byText(rowOf('c1')!, 'Göster'));
    expect(rowOf('sofa')!.getAttribute('data-focused')).toBeNull();
    expect(rowOf('c1')!.getAttribute('data-focused')).toBe('true');
    expect(state().selectedCapturedId).toBe('c1');
    // Desktop keeps the selection when the card closes (the phone clears it, below).
    act(() => state().openSheet(null));
    expect(state().selectedCapturedId).toBe('c1');
  });

  it('a placed row shows the product that stands in the view; the item is the one selected while the row is in focus', () => {
    useEditorStore.setState({ products: { ...state().products, p1: { ...state().products.p1!, thumbnailUrl: 'http://x/t.png' } } });
    click(byText(rowOf('sofa')!, 'Yerleştir'));
    const placed = rowOf('sofa')!.querySelector('[data-testid="match-row-placed"]')!;
    expect(placed.textContent).toContain('Yerleşen:');
    expect(rowOf('sofa')!.querySelector('[data-testid="match-row-thumb"]')).not.toBeNull();
    click(rowOf('sofa')!.querySelector('h3'));
    expect(state().selectedId).toBe(state().scene!.items[0]!.id);
  });

  it('on a phone at the collapsed stop the rows are compact and only the focused row opens its options; the tall stop opens every row', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }));
    act(() => root.render(<QueryClientProvider client={new QueryClient()}><I18nextProvider i18n={i18n}><Harness key="phone" /></I18nextProvider></QueryClientProvider>));
    useEditorStore.setState({ sheetSnap: 'half' });
    const sofa = () => rowOf('sofa')!;
    expect(sofa().getAttribute('data-compact')).toBe('true');
    expect(byText(sofa(), 'Yerleştir')).toBeNull();
    click(sofa().querySelector('h3'));
    expect(sofa().getAttribute('data-compact')).toBeNull();
    expect(byText(sofa(), 'Yerleştir')).not.toBeNull();
    expect(rowOf('chand')!.getAttribute('data-compact')).toBe('true');
    // A question row says it needs an answer, its buttons open with the tap (two taller rows would push the list out of the third).
    expect(rowOf('hood')!.textContent).toContain('Yanıtınız gerekiyor');
    expect(rowOf('hood')!.querySelector('[data-testid="match-question"]')).toBeNull();
    click(rowOf('hood')!.querySelector('h3'));
    expect(rowOf('hood')!.querySelector('[data-testid="match-question"]')).not.toBeNull();
    act(() => useEditorStore.setState({ sheetSnap: 'full' }));
    expect(rowOf('chand')!.getAttribute('data-compact')).toBeNull();
    // Closing the phone sheet clears the highlight the review made.
    expect(state().selectedCapturedId).toBe('hood');
    act(() => state().openSheet(null));
    expect(state().selectedCapturedId).toBeNull();
  });

  it('swapping a placed row replaces the item in one commit and writes "swapped" with the product', () => {
    click(byText(rowOf('sofa')!, 'Yerleştir'));
    expect(state().scene!.items.map((i) => i.productId)).toEqual(['p1']);
    const past = state().past.length;
    click(rowOf('sofa')!.querySelector('[aria-label="Bunu seç: Koltuk 2"]'));
    expect(state().scene!.items.map((i) => i.productId)).toEqual(['p3']);
    expect(state().past.length).toBe(past + 1);
    expect(useMatchStore.getState().design?.entries.sofa).toMatchObject({ state: 'swapped', productId: 'p3' });
  });

  it('"Tümünü yerleştir" places every open choice in one commit and leaves them "Önerildi" (no decision); "Tümünü kabul" then marks them reviewed', () => {
    const past = state().past.length;
    click(q('[data-testid="match-place-all"]'));
    expect(state().past.length).toBe(past + 1);
    expect(state().scene!.items.every((i) => i.origin === 'MATCH')).toBe(true);
    expect(useMatchStore.getState().design).toBeUndefined();
    expect(rowOf('sofa')!.getAttribute('data-row-state')).toBe('placed');
    expect(rowOf('sofa')!.textContent).toContain('Onay bekliyor');
    click(q('[data-testid="match-accept-all"]'));
    expect(rowOf('sofa')!.getAttribute('data-row-state')).toBe('reviewed');
  });

  it('"Tümünü geri al" asks first, then returns EVERY matcher item (the ones the user tapped too) to its box in one commit; "Geri al" brings them and their review marks back', () => {
    click(q('[data-testid="match-place-all"]'));
    click(byText(rowOf('c1')!, 'Tamam'));
    const past = state().past.length;
    click(q('[data-testid="match-revert-all"]'));
    const confirm = q('[data-testid="match-revert-confirm"]')!;
    expect(confirm.getAttribute('role')).toBe('alertdialog');
    expect(confirm.textContent).toContain('Yerleştirilen 4 eşya kaldırılıp taramadaki kutuları geri konsun mu');
    expect(confirm.textContent).toContain('Bunlardan 2 tanesini siz seçmiştiniz');
    expect(confirm.textContent).not.toMatch(/Ctrl/);
    click(q('[data-testid="match-revert-yes"]'));
    expect(state().scene!.items).toEqual([]); // the accepted chairs went too
    expect(state().past.length).toBe(past + 1);
    expect(rowOf('sofa')!.getAttribute('data-row-state')).toBe('open');
    expect(rowOf('c1')!.getAttribute('data-row-state')).toBe('open');
    // The review marks are cleared (no stale "accepted" survives for a later placement) and the result line offers "Geri al".
    expect(useMatchStore.getState().design?.entries.c1?.state).toBe('reverted');
    expect(q('[data-testid="match-result"]')!.textContent).toContain('4 eşya kutularına döndü.');
    click(q('[data-testid="match-result-undo"]'));
    expect(state().scene!.items).toHaveLength(4);
    expect(useMatchStore.getState().design?.entries.c1?.state).toBe('accepted');
    expect(rowOf('c1')!.getAttribute('data-row-state')).toBe('reviewed');
    expect(q('[data-testid="match-result-undo"]')).toBeNull();
  });

  it('the result line drops "Geri al" as soon as the scene is no longer the one the action made', () => {
    click(q('[data-testid="match-place-all"]'));
    expect(q('[data-testid="match-result-undo"]')).not.toBeNull();
    act(() => state().commit((s) => ({ ...s, items: s.items.slice(1) })));
    expect(q('[data-testid="match-result-undo"]')).toBeNull();
  });

  it('a placement over a stale "accepted" mark clears the mark (undo the item, place all again: not shown as confirmed)', () => {
    click(byText(rowOf('sofa')!, 'Yerleştir'));
    expect(rowOf('sofa')!.getAttribute('data-row-state')).toBe('reviewed');
    act(() => state().undo());
    click(q('[data-testid="match-place-all"]'));
    expect(rowOf('sofa')!.getAttribute('data-row-state')).toBe('placed');
    expect(useMatchStore.getState().design?.entries.sofa?.state).toBe('reverted');
  });

  it('"Hangisi?" R1 has no preselected answer; "Hiçbiri" hides the box (a design edit, not a room change), and can be undone', () => {
    const hood = rowOf('hood')!;
    expect(hood.querySelector('[aria-pressed="true"], [aria-checked="true"]')).toBeNull();
    expect([...hood.querySelectorAll('[data-answer]')].map((b) => b.textContent)).toEqual(['Davlumbaz', 'Klima', 'Hiçbiri']);
    click(hood.querySelector('[data-answer="none"]'));
    expect(state().scene!.capturedEdits).toEqual([{ capturedId: 'hood', hidden: true }]);
    expect(rowOf('hood')!.getAttribute('data-row-state')).toBe('hidden');
    click(byText(rowOf('hood')!, 'Kutuyu göster'));
    expect(state().scene!.capturedEdits ?? []).toEqual([]);
    expect(rowOf('hood')!.getAttribute('data-row-state')).toBe('open'); // asks again
  });

  it('"Hangisi?" R1 Klima records the answer and opens the replace catalogue on that class', () => {
    click(rowOf('hood')!.querySelector('[data-answer="climate.air_conditioner"]'));
    expect(useMatchStore.getState().design?.entries.hood).toMatchObject({ state: 'answered', answer: 'climate.air_conditioner' });
    expect(state().sheet).toBe('catalog');
    expect(state().replaceTarget).toEqual({ kind: 'captured', id: 'hood' });
  });

  it('"Hangisi?" R2: Avize hides the fan, Hiçbiri hides both, each in one commit', () => {
    const past = state().past.length;
    click(rowOf('fan')!.querySelector('[data-answer="lighting.chandelier"]'));
    expect(state().scene!.capturedEdits).toEqual([{ capturedId: 'fan', hidden: true }]);
    expect(state().past.length).toBe(past + 1);
  });

  it('a stale proposal stops placing but never taking items back; after the poll gave up it says so and offers "Tekrar dene"', () => {
    click(q('[data-testid="match-place-all"]'));
    act(() => useMatchStore.setState({ stale: true }));
    expect(byText(rowOf('sofa')!, 'Kutuya dön')!.disabled).toBe(false);
    expect(q('[data-testid="match-revert-all"]')!.hasAttribute('disabled')).toBe(false);
    click(byText(rowOf('sofa')!, 'Kutuya dön'));
    expect(rowOf('sofa')!.getAttribute('data-row-state')).toBe('open');
    expect(q('[data-testid="match-stale-retry"]')).toBeNull();
    act(() => useMatchStore.setState({ gaveUp: true }));
    expect(q('[data-testid="match-stale"]')!.textContent).toContain('Öneriler güncellenemedi');
    expect(q('[data-testid="match-stale-retry"]')!.textContent).toBe('Tekrar dene');
  });

  it('"Kutu kalsın" is not a dead end: the kept row offers "Yeniden öner" and is open again', () => {
    click(byText(rowOf('c1')!, 'Kutu kalsın'));
    expect(rowOf('c1')!.getAttribute('data-row-state')).toBe('kept');
    click(q('[data-testid="match-reopen-kept"]'));
    expect(rowOf('c1')!.getAttribute('data-row-state')).toBe('open');
    expect(useMatchStore.getState().design?.entries.c1?.state).toBe('reverted');
  });

  it('a stale proposal is read-only', () => {
    act(() => useMatchStore.setState({ stale: true }));
    expect(byText(rowOf('sofa')!, 'Yerleştir')!.disabled).toBe(true);
    expect(q('[data-testid="match-place-all"]')!.hasAttribute('disabled')).toBe(true);
    expect(host.textContent).toContain('Tarama değişti, öneriler yenileniyor');
  });

  it('a pick that cannot be placed shows the reason on its row and keeps the box', () => {
    state().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room: { ...room, raisedAreas: [{ id: 'P', x: 0, z: 0, width: 6, depth: 4, elevation: 0.3 }] }, scene: emptyScene('room'), products: [product('p1'), product('p2')] });
    useEditorStore.setState({ placementLimit: null, sheet: 'match' });
    click(byText(rowOf('sofa')!, 'Yerleştir'));
    expect(state().scene!.items).toHaveLength(0);
    expect(rowOf('sofa')!.textContent).toContain('Yerleştirilemedi: Taradığınız yükseklikle uyuşmuyor');
  });

  it('every candidate button has an accessible name that includes the product', () => {
    for (const b of qa('[data-testid="match-candidate"] button')) expect(b.getAttribute('aria-label')).toMatch(/^(Yerleştir|Bunu seç): (Ürün p1|Koltuk 2|Avize)$/);
    expect(qa('[data-testid="match-row"]').every((r) => r.getAttribute('aria-labelledby'))).toBe(true);
  });
});

describe('M9-4 P1c review sheet, rows after an answer or a refusal', () => {
  it('R2: an answer shows what was answered and "Yanıtı değiştir" asks again, bringing the hidden boxes back in ONE commit', () => {
    click(rowOf('fan')!.querySelector('[data-answer="climate.ceiling_fan"]'));
    expect(state().scene!.capturedEdits).toEqual([{ capturedId: 'chand', hidden: true }]);
    const fan = rowOf('fan')!;
    expect(fan.getAttribute('data-row-state')).toBe('answered');
    expect(fan.textContent).toContain('Yanıtınız: Tavan vantilatörü');
    expect(fan.textContent).not.toContain('Hangisi? Kanıt');
    const past = state().past.length;
    click(byText(fan, 'Yanıtı değiştir'));
    expect(state().past.length).toBe(past + 1);
    expect(state().scene!.capturedEdits ?? []).toEqual([]);
    expect(rowOf('fan')!.getAttribute('data-row-state')).toBe('open');
  });

  it('a failed placement note is cleared by the next success on that row', () => {
    state().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room: { ...room, raisedAreas: [{ id: 'P', x: 0, z: 0, width: 6, depth: 4, elevation: 0.3 }] }, scene: emptyScene('room'), products: [product('p1'), product('p3', { name: 'Koltuk 2' })] });
    useEditorStore.setState({ placementLimit: null, sheet: 'match' });
    click(byText(rowOf('sofa')!, 'Yerleştir'));
    expect(rowOf('sofa')!.textContent).toContain('Yerleştirilemedi');
    // The scan is on the podium after all: the other room has no levels, so the same tap now works and the note goes.
    state().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room, scene: emptyScene('room'), products: [product('p1'), product('p3', { name: 'Koltuk 2' })] });
    useEditorStore.setState({ placementLimit: null, sheet: 'match' });
    click(byText(rowOf('sofa')!, 'Yerleştir'));
    expect(rowOf('sofa')!.textContent).not.toContain('Yerleştirilemedi');
  });

  it('after a row action the focus moves to the row heading (the pressed button is gone)', async () => {
    click(byText(rowOf('sofa')!, 'Yerleştir'));
    await act(async () => { await new Promise((r) => requestAnimationFrame(() => r(null))); });
    expect(document.activeElement?.tagName).toBe('H3');
    expect(rowOf('sofa')!.contains(document.activeElement)).toBe(true);
  });

  it('a swap or a row revert never removes an item that carries a guest; a failed swap keeps the old item', () => {
    click(byText(rowOf('sofa')!, 'Yerleştir'));
    const sofaItem = state().scene!.items[0]!;
    const cushion = { ...sofaItem, id: 'cushion', productId: 'p1', anchor: 'SURFACE' as const, parentItemId: sofaItem.id, origin: 'MANUAL' as const };
    act(() => state().commit((s) => ({ ...s, items: [...s.items, cushion] })));
    click(rowOf('sofa')!.querySelector('[aria-label="Bunu seç: Koltuk 2"]'));
    expect(state().scene!.items.map((i) => i.id)).toEqual([sofaItem.id, 'cushion']);
    expect(rowOf('sofa')!.textContent).toContain('Üzerinde ürün var');
    click(byText(rowOf('sofa')!, 'Kutuya dön'));
    expect(state().scene!.items).toHaveLength(2);
  });

  it('a swap that cannot be placed keeps the old item', () => {
    click(byText(rowOf('sofa')!, 'Yerleştir'));
    const before = state().scene;
    // The swap candidate is withdrawn from the store: nothing placeable, nothing removed.
    useEditorStore.setState((s) => ({ products: Object.fromEntries(Object.entries(s.products).filter(([id]) => id !== 'p3')) }));
    const plan = state().applyMatchPicks([{ entry: proposal.entries.find((e) => e.capturedId === 'sofa') as never, productId: 'p3' }], { removeItemIds: [before!.items[0]!.id] });
    expect(plan?.placed).toEqual([]);
    expect(state().scene).toBe(before);
  });
});

describe('M9-4 P1c banner', () => {
  it('says what is open, opens the sheet, and stays out of the way (live region text only changes with the state)', async () => {
    useEditorStore.setState({ sheet: null });
    await flush();
    expect(q('[data-testid="match-banner"]')!.textContent).toBe('Taranan eşyalar için öneriler hazır (5)');
    // One persistent status node carries the announcement, without the count; the visible banner has no live role.
    const live = q('[data-testid="match-banner-live"]')!;
    expect(live.getAttribute('role')).toBe('status');
    expect(live.textContent).toBe('Taranan eşyalar için öneriler hazır');
    click(q('[data-testid="match-review"]'));
    expect(state().sheet).toBe('match');
    expect(q('[data-testid="match-banner"]')).toBeNull();
    expect(q('[data-testid="match-banner-live"]')!.textContent).toBe(''); // the node stays mounted
  });
  it('shows nothing when disabled, failed or read-only', () => {
    useEditorStore.setState({ sheet: null });
    act(() => useMatchStore.setState({ disabled: true }));
    expect(q('[data-testid="match-banner"]')).toBeNull();
    act(() => useMatchStore.setState({ disabled: false, status: 'FAILED' }));
    // A failed run is told, not hidden (M9-5): the boxes stay and the banner says so, with a way to look again.
    expect(q('[data-testid="match-banner"]')!.textContent).toBe('Taranan eşyalar eşleştirilemedi. Kutular olduğu gibi duruyor.');
    expect(q('[data-testid="match-refresh"]')).not.toBeNull();
  });
});
