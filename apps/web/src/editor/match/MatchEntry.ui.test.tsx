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
import { MatchEntryChip } from './MatchEntryChip';
import { resetMatchQueueForTests, useMatchStore, type MatchUiState } from './match.store';
import { cand, entry, obj, product, proposalOf, scanRoom } from './matchTestKit';
import { reasonText } from './matchCopy';
import { parseProposal } from './matchTypes';

const mocks = vi.hoisted(() => ({ patch: vi.fn(), fetchProducts: vi.fn() }));
vi.mock('./match.api', async (orig) => ({ ...(await orig<Record<string, unknown>>()), patchMatchDecisions: mocks.patch }));
vi.mock('../editor.api', async (orig) => ({ ...(await orig<Record<string, unknown>>()), fetchProductsBatch: mocks.fetchProducts }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HOOD = ['appliances.range_hood', 'climate.air_conditioner', 'none'];
const room = scanRoom([
  obj('sofa', 'seating.sofa', 1, 1), obj('c1', 'seating.chair', 2, 1), obj('hood', 'appliances.range_hood', 5, 1),
  obj('k1', 'kitchen.cabinet', 5, 3), obj('sp1', 'lighting.spotlight', 1, 3, { anchor: 'CEILING', position: { x: 1, y: 2.5, z: 3 } }),
]);
const proposal = proposalOf([
  entry('sofa', { tier: 'AUTO', reasonCode: 'AUTO', reasonTr: 'Otomatik: puan onayladığınız eşiğin üstünde', autoBasis: 'size' }),
  entry('c1'),
  entry('hood', { kind: 'question', tier: 'KEEP', candidates: [], reasonCode: 'R1', reasonTr: 'Hangisi? Kanıt yetersiz: davlumbaz mı klima mı?', conflict: { rule: 'R1', decision: 'question', chosen: null, default: null, alternatives: HOOD, members: ['hood'] }, question: { key: 'which-one', options: HOOD } }),
  entry('k1', { kind: 'kitchen-config', tier: 'KEEP', candidates: [], reasonCode: 'KITCHEN_RUN', reasonTr: 'Mutfak modülü: mutfağı modüllerle kurmak ister misiniz?', question: { key: 'kitchen-modules', options: ['yes', 'no'] } }),
  entry('sp1', { tier: 'KEEP', candidates: [], reasonCode: 'NO_PRODUCT' }),
]);

let root: Root;
let host: HTMLDivElement;
let i18n: I18n;
const q = (sel: string) => host.querySelector<HTMLElement>(sel);
const qa = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)];
const state = () => useEditorStore.getState();
const click = (el: HTMLElement | null) => act(() => el!.click());
const rowOf = (id: string) => qa('[data-testid="match-row"]').find((r) => r.getAttribute('data-captured-id') === id) ?? null;

function Harness() {
  const sheet = useEditorStore((s) => s.sheet);
  return (
    <>
      <MatchBanner />
      <MatchEntryChip />
      {sheet === 'match' && <MatchSheet onClose={() => useEditorStore.getState().openSheet(null)} />}
    </>
  );
}

const mount = (patch: Partial<MatchUiState> = {}) => {
  state().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room, scene: emptyScene('room'), products: [product('p1'), product('p2')] });
  useEditorStore.setState({ placementLimit: null, sheet: null, cameraMode: 'ORBIT' });
  useMatchStore.getState().reset('room', 'd');
  useMatchStore.setState({ proposal, runId: 'r1', status: 'READY', stale: false, disabled: false, ...patch });
  act(() => root.render(<QueryClientProvider client={new QueryClient()}><I18nextProvider i18n={i18n}><Harness /></I18nextProvider></QueryClientProvider>));
};

/** The stored claim of an automatic apply (`design.applied`): what tells a later session that an AUTO row was placed by itself. */
const CLAIMED = { applied: { runId: 'r1', applyId: 'a1', at: '2026-11-15T10:00:00.000Z', designVersion: 1 }, entries: {} };
const open = () => act(() => { useEditorStore.setState({ sheet: 'match' }); });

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

describe('M9-5 W1: a permanent entry to the sheet', () => {
  it('the chip yields to the banner, takes over when the banner is dismissed or has nothing to say, and says the banner\'s number', () => {
    mount();
    expect(q('[data-testid="match-banner"]')!.textContent).toBe('Taranan eşyalar için öneriler hazır (3)'); // the AUTO sofa is not applied here: it is open work
    expect(q('[data-testid="match-entry"]')).toBeNull();
    click(q('[data-testid="match-banner-dismiss"]'));
    expect(q('[data-testid="match-banner-box"]')).toBeNull();
    expect(q('[data-testid="match-entry-count"]')!.textContent).toBe('3');
    expect(q('[data-testid="match-entry"]')!.getAttribute('aria-label')).toBe('Taranan eşyalar, 3 öneri sizi bekliyor');
    click(q('[data-testid="match-entry"]'));
    expect(state().sheet).toBe('match');
    expect(q('[data-testid="match-entry"]')).toBeNull();
    // The sheet's summary is the same number.
    expect(q('[data-testid="match-summary"]')!.textContent).toBe('3 öneri sizi bekliyor');
  });

  it('with nothing open (everything decided) the banner is gone and the chip stays', () => {
    mount();
    act(() => useMatchStore.setState({ design: { entries: { sofa: { state: 'kept', at: 't' }, c1: { state: 'kept', at: 't' }, hood: { state: 'answered', answer: 'none', at: 't' } } } }));
    expect(q('[data-testid="match-banner-box"]')).toBeNull();
    expect(q('[data-testid="match-entry"]')).not.toBeNull();
    expect(q('[data-testid="match-entry-count"]')).toBeNull();
  });

  it('no proposal, no chip; a read-only design or the walk-through has none either', () => {
    mount({ proposal: null });
    expect(q('[data-testid="match-entry"]')).toBeNull();
    mount();
    act(() => useMatchStore.setState({ design: { entries: {} } }));
    useEditorStore.setState({ readOnly: true });
    expect(q('[data-testid="match-entry"]')).toBeNull();
  });
});

describe('M9-5 banner states', () => {
  it('a failed run is told, a stale run that was given up on offers "Tekrar dene", a queued run that never started says so', () => {
    mount({ status: 'FAILED', proposal: null });
    expect(q('[data-testid="match-banner"]')!.textContent).toBe('Taranan eşyalar eşleştirilemedi. Kutular olduğu gibi duruyor.');
    act(() => useMatchStore.setState({ errorCode: 'DEADLINE' }));
    expect(q('[data-testid="match-banner"]')!.textContent).toBe('Öneriler hazırlanamadı');
    expect(q('[data-testid="match-refresh"]')!.textContent).toBe('Tekrar dene');
    act(() => useMatchStore.setState({ errorCode: null, status: 'READY', proposal, stale: true, gaveUp: true }));
    expect(q('[data-testid="match-banner"]')!.textContent).toBe('Öneriler güncellenemedi');
    expect(q('[data-testid="match-refresh"]')!.textContent).toBe('Tekrar dene');
    act(() => useMatchStore.setState({ stale: false, proposal: null, status: 'QUEUED', gaveUp: true }));
    expect(q('[data-testid="match-banner"]')!.textContent).toContain('Eşleştirme henüz başlamadı');
    act(() => useMatchStore.setState({ status: 'RUNNING' }));
    expect(q('[data-testid="match-banner"]')!.textContent).toContain('beklenenden uzun sürüyor');
    expect(q('[data-testid="match-banner"]')!.textContent).not.toContain('hâlâ sürüyor');
  });

  it('undelivered decisions show the quiet line with "Tekrar dene"', () => {
    mount();
    act(() => useMatchStore.setState({ decisionsUnsaved: true }));
    expect(q('[data-testid="match-unsaved"]')!.textContent).toBe('Seçimler kaydedilemedi ·Tekrar dene');
  });

  it('the automatic apply says "N eşya taramanıza göre yerleştirildi", with ONE "Geri al" first and "İncele" after it, on a phone-size column', () => {
    mount({ auto: { itemIds: ['a', 'b'], appliedScene: null } });
    expect(q('[data-testid="match-banner"]')!.textContent).toBe('2 eşya taramanıza göre yerleştirildi · 3 öneri sizi bekliyor');
    const buttons = qa('[data-testid="match-banner-box"] button').map((b) => b.textContent);
    expect(buttons).toEqual(['Geri al', 'İncele']);
    expect(q('[data-testid="match-banner-dismiss"]')).toBeNull(); // never hides the undo
    expect(q('[data-testid="match-entry"]')).toBeNull(); // the chip adds no second entry
  });
});

describe('M9-5 one count', () => {
  it('the automatic banner, the entry chip and the sheet header say the same number of suggestions that wait for the user, before and after "Tümünü yerleştir"', () => {
    mount({ auto: { itemIds: ['a', 'b'], appliedScene: null } });
    expect(q('[data-testid="match-banner"]')!.textContent).toBe('2 eşya taramanıza göre yerleştirildi · 3 öneri sizi bekliyor');
    open();
    expect(q('[data-testid="match-summary"]')!.textContent).toBe('3 öneri sizi bekliyor');
    act(() => useEditorStore.setState({ sheet: null }));
    act(() => useMatchStore.setState({ auto: null }));
    act(() => useMatchStore.getState().dismissBanner());
    expect(q('[data-testid="match-entry-count"]')!.textContent).toBe('3');
    open();
    click(qa('button').find((b) => b.textContent === 'Tümünü yerleştir')!);
    // The question stays open; the two choices are placed and wait for an OK: one number on every surface.
    const sheetSays = q('[data-testid="match-summary"]')!.textContent!;
    expect(sheetSays).toMatch(/^1 öneri sizi bekliyor/);
    act(() => useEditorStore.setState({ sheet: null }));
    expect(q('[data-testid="match-banner"]')!.textContent).toBe('Taranan eşyalar için öneriler hazır (1)');
  });
});

describe('M9-5 sheet copy', () => {
  it('the question row is not titled with the detector\'s guess and the reason is plain language', () => {
    mount();
    open();
    const hood = rowOf('hood')!;
    expect(hood.querySelector('h3')!.textContent).toBe('Bu hangisi: davlumbaz veya klima?');
    expect(hood.textContent).toContain('Hangisi olduğunu siz söyleyin');
    expect(hood.textContent).not.toMatch(/Kanıt|puan/);
  });

  it('a size AUTO row placed although other products of the same size exist says so, and keeps the normal Kutuya dön action', () => {
    const ambiguous = proposalOf([
      entry('sofa', { tier: 'AUTO', reasonCode: 'AUTO_SIZE', reasonTr: 'Ölçüye göre yerleştirildi · aynı ölçüde başka ürünler de var', autoBasis: 'size', autoAmbiguous: true }),
      entry('c1'), proposal.entries[2]!, proposal.entries[3]!, proposal.entries[4]!,
    ]);
    mount({ proposal: ambiguous, design: CLAIMED });
    open();
    click(qa('button').find((b) => b.textContent === 'Tümünü yerleştir')!);
    const sofa = rowOf('sofa')!;
    expect(sofa.textContent).toContain('Ölçüye göre yerleştirildi · aynı ölçüde başka ürünler de var');
    expect(sofa.querySelector('[data-testid="match-chips"]')!.textContent).toContain('Ölçüye göre yerleştirildi');
    click([...sofa.querySelectorAll('button')].find((b) => b.textContent === 'Kutuya dön') as HTMLElement);
    expect(sofa.getAttribute('data-row-state')).toBe('open');
  });

  it('a loose size AUTO row says the product is close in size with the difference, and keeps Kutuya dön', () => {
    const base = entry('sofa', { tier: 'AUTO', reasonCode: 'AUTO_SIZE', reasonTr: 'x', autoBasis: 'size', autoLoose: true });
    const loose = proposalOf([{ ...base, candidates: base.candidates.map((c, i) => (i === 0 ? { ...c, sizeDeltaCm: { w: 7.6, d: 0, h: -2 } } : c)) }, entry('c1'), proposal.entries[2]!, proposal.entries[3]!, proposal.entries[4]!]);
    mount({ proposal: loose, design: CLAIMED });
    open();
    click(qa('button').find((b) => b.textContent === 'Tümünü yerleştir')!);
    const sofa = rowOf('sofa')!;
    expect(sofa.textContent).toContain('Ölçüsü yakın bir ürün yerleştirildi (fark: 8 cm)');
    click([...sofa.querySelectorAll('button')].find((b) => b.textContent === 'Kutuya dön') as HTMLElement);
    expect(sofa.getAttribute('data-row-state')).toBe('open');
  });

  it('an AUTO row says how it was placed and can be swapped or returned to its box like any other', () => {
    mount({ design: CLAIMED });
    open();
    click(qa('button').find((b) => b.textContent === 'Tümünü yerleştir')!);
    const sofa = rowOf('sofa')!;
    expect(sofa.querySelector('[data-testid="match-chips"]')!.textContent).toContain('Ölçüye göre yerleştirildi');
    expect(sofa.textContent).toContain('Ölçüsü uyduğu için kendiliğinden yerleştirildi');
    expect(sofa.textContent).not.toMatch(/puan|eşik/);
    click([...sofa.querySelectorAll('button')].find((b) => b.textContent === 'Kutuya dön') as HTMLElement);
    expect(sofa.getAttribute('data-row-state')).toBe('open');
  });

  it('an AUTO entry that was not placed does not claim it was placed by itself', () => {
    mount();
    open();
    expect(rowOf('sofa')!.getAttribute('data-row-state')).toBe('open');
    expect(rowOf('sofa')!.textContent).not.toContain('kendiliğinden');
  });

  it('a scanned kitchen run is not dropped silently: one plain line, never open work', () => {
    mount();
    open();
    expect(q('[data-testid="match-kitchen"]')!.textContent).toContain('Mutfak (1 kutu)');
    expect(rowOf('k1')).toBeNull();
  });

  it('lights: a class the catalogue has a product for is placed in one tap (and can be undone); a class with none says why', () => {
    mount();
    open();
    const line = q('[data-testid="match-light-row"]')!;
    expect(line.querySelector('[data-testid="match-light-place"]')).toBeNull();
    expect(line.querySelector('[data-testid="match-light-why"]')!.textContent).toBe('Katalogda bu ışık için uygun ürün yok');
  });

  it('lights with a product: one tap places the suggested count', async () => {
    const spotProduct = product('p3', { anchorType: 'CEILING', allowedAnchors: ['CEILING'], height: 0.1, width: 0.1, depth: 0.1 });
    mocks.fetchProducts.mockResolvedValue([spotProduct]);
    mount({ proposal: proposalOf([entry('sp1', { candidates: [cand('p3')] })]) });
    state().addProducts([spotProduct]);
    open();
    const button = q('[data-testid="match-light-place"]')!;
    expect(button.textContent).toBe('Öneriyi yerleştir (1)');
    const past = state().past.length;
    click(button);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(state().scene!.items.map((i) => [i.productId, i.origin])).toEqual([['p3', 'MATCH']]);
    expect(state().past.length).toBe(past + 1);
    expect(q('[data-testid="match-result"]')!.textContent).toContain('1 ışık yerleştirildi');
    click(q('[data-testid="match-result-undo"]'));
    expect(state().scene!.items).toEqual([]);
  });
});

describe('M9-5 copy helpers', () => {
  const t = (key: string, options?: Record<string, unknown>) => i18n.t(key, options);
  it('worded codes ignore the worker\'s technical text (old runs too); every other code keeps the worker\'s sentence', () => {
    expect(reasonText(t, { reasonCode: 'R1', reasonTr: 'Hangisi? Kanıt yetersiz: davlumbaz mı klima mı?' })).not.toMatch(/Kanıt/);
    expect(reasonText(t, { reasonCode: 'AUTO', reasonTr: 'Otomatik: puan onayladığınız eşiğin üstünde', autoBasis: 'photo' })).toBe('Fotoğrafı ve ölçüsü uyduğu için kendiliğinden yerleştirildi');
    expect(reasonText(t, { reasonCode: 'AUTO_SIZE', reasonTr: 'x', autoBasis: 'size' })).toBe('Ölçüye göre yerleştirildi');
    expect(reasonText(t, { reasonCode: 'AUTO_SIZE', reasonTr: 'x', autoBasis: 'size', autoAmbiguous: true })).toBe('Ölçüye göre yerleştirildi · aynı ölçüde başka ürünler de var');
    const cand = (w: number, d: number, h: number) => ({ sizeDeltaCm: { w, d, h } });
    expect(reasonText(t, { reasonCode: 'AUTO_SIZE', reasonTr: 'x', autoBasis: 'size', autoLoose: true, candidates: [cand(-1.2, 8.4, 0)] })).toBe('Ölçüsü yakın bir ürün yerleştirildi (fark: 8 cm)');
    expect(reasonText(t, { reasonCode: 'AUTO_SIZE', reasonTr: 'x', autoBasis: 'size', autoLoose: true, autoAmbiguous: true, candidates: [cand(0, 0, -12)] })).toBe('Ölçüsü yakın bir ürün yerleştirildi (fark: 12 cm)');
    expect(reasonText(t, { reasonCode: 'MATCH', reasonTr: 'Fotoğraf yok: sadece ölçü ve renk' })).toBe('Fotoğraf yok: sadece ölçü ve renk');
  });

  it('autoBasis is read tolerantly: an unknown value is dropped, never a failed entry', () => {
    const make = (autoBasis: unknown) => parseProposal({ ...proposal, entries: [{ ...proposal.entries[0], autoBasis }] });
    expect(make('size')!.entries[0]!.autoBasis).toBe('size');
    expect(make('photo')!.entries[0]!.autoBasis).toBe('photo');
    expect(make('guess')!.entries[0]!.autoBasis).toBeUndefined();
    expect(make(7)).not.toBeNull();
  });

  it('autoLoose is read tolerantly: only true on a size AUTO entry counts', () => {
    const make = (autoLoose: unknown, autoBasis: unknown = 'size') => parseProposal({ ...proposal, entries: [{ ...proposal.entries[0], autoBasis, autoLoose }] });
    expect(make(true)!.entries[0]!.autoLoose).toBe(true);
    expect(make('true')!.entries[0]!.autoLoose).toBeUndefined();
    expect(make(true, 'photo')!.entries[0]!.autoLoose).toBeUndefined();
    expect(make(undefined)!.entries[0]!.autoLoose).toBeUndefined();
  });

  it('autoAmbiguous is read tolerantly: only true on a size AUTO entry counts, anything else is dropped, never a failed entry', () => {
    const make = (autoAmbiguous: unknown, autoBasis: unknown = 'size') => parseProposal({ ...proposal, entries: [{ ...proposal.entries[0], autoBasis, autoAmbiguous }] });
    expect(make(true)!.entries[0]!.autoAmbiguous).toBe(true);
    expect(make('true')!.entries[0]!.autoAmbiguous).toBeUndefined();
    expect(make(1)!.entries[0]!.autoAmbiguous).toBeUndefined();
    expect(make(true, 'photo')!.entries[0]!.autoAmbiguous).toBeUndefined();
    expect(make(undefined)!.entries[0]!.autoAmbiguous).toBeUndefined();
  });
});
