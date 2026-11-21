// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { i18n as I18n } from 'i18next';
import { BUILTIN_FLOOR_KEY, DEFAULT_FLOOR_SURFACE_PRODUCT_ID, floorAnswerMember } from '@keyif/scene-engine';
import { emptyScene, type MaterialRef } from '@keyif/scene-schema';
import { ApiError } from '../../api/client';
import { toErrorText } from '../../lib/errorText';
import { testI18n } from '../../test-i18n';
import { useEditorStore } from '../editor.store';
import { MatchBanner } from '../match/MatchBanner';
import { MatchEntryChip } from '../match/MatchEntryChip';
import { resetMatchQueueForTests, useMatchStore } from '../match/match.store';
import { entry, obj, product, proposalOf, scanRoom } from '../match/matchTestKit';
import { MatchSheet } from '../sheets/MatchSheet';
import { useFloorMemory } from './floorMemory';
import { FloorQuestionRow } from './FloorQuestionRow';

const mocks = vi.hoisted(() => ({ patch: vi.fn(), fetchProducts: vi.fn(), fetchMatch: vi.fn() }));
vi.mock('../match/match.api', async (orig) => ({ ...(await orig<Record<string, unknown>>()), patchMatchDecisions: mocks.patch, fetchMatch: mocks.fetchMatch, matchWebEnabled: () => true }));
vi.mock('../editor.api', async (orig) => ({ ...(await orig<Record<string, unknown>>()), fetchProductsBatch: mocks.fetchProducts }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CERAMIC = floorAnswerMember('CERAMIC');
const surfaceProduct = (id: string, name: string) => product(id, { name, anchorType: 'SURFACE', kind: 'SURFACE', surface: { targets: ['FLOOR'], priceUnit: 'M2' } as never });
const ceramic = surfaceProduct(CERAMIC.productId, 'Porselen Karo 60×60 – Bej');
const laminate = surfaceProduct(DEFAULT_FLOOR_SURFACE_PRODUCT_ID, 'Lamine Görünüm Parke – Açık Meşe Tonu');
const DEFAULT: MaterialRef = { key: BUILTIN_FLOOR_KEY, productId: DEFAULT_FLOOR_SURFACE_PRODUCT_ID };

let root: Root;
let host: HTMLDivElement;
let i18n: I18n;
const q = (sel: string) => host.querySelector<HTMLElement>(sel);
const state = () => useEditorStore.getState();
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
const click = async (el: HTMLElement | null) => { await act(async () => { el!.click(); }); await flush(); };

function Harness({ tab }: { tab: boolean }) {
  const sheet = useEditorStore((s) => s.sheet);
  return (
    <>
      <MatchBanner />
      <MatchEntryChip />
      {sheet === 'match' && <MatchSheet onClose={() => useEditorStore.getState().openSheet(null)} />}
      {tab && <FloorQuestionRow host="tab" onOther={() => {}} />}
    </>
  );
}

async function mount(opts: { floor?: MaterialRef; status?: 'READY' | 'RUNNING'; entries?: ReturnType<typeof entry>[]; sheet?: 'match' | null; tab?: boolean; readOnly?: boolean } = {}) {
  state().load({ designId: 'd', roomId: 'room', name: 't', version: 2, room: scanRoom(opts.entries?.length ? [obj('k1', 'seating.sofa', 2, 2)] : []), scene: { ...emptyScene('room'), floor: opts.floor ?? DEFAULT }, products: [laminate] });
  useEditorStore.setState({ placementLimit: null, sheet: opts.sheet === undefined ? 'match' : opts.sheet, cameraMode: 'ORBIT', readOnly: opts.readOnly ?? false });
  useMatchStore.getState().reset('room', 'd');
  useMatchStore.setState({ proposal: proposalOf(opts.entries ?? []), runId: 'r1', status: opts.status ?? 'READY', stale: false, disabled: false });
  await act(async () => { root.render(<QueryClientProvider client={new QueryClient()}><I18nextProvider i18n={i18n}><Harness tab={opts.tab ?? false} /></I18nextProvider></QueryClientProvider>); });
}

beforeEach(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubEnv('VITE_FLOOR_QUESTION', '1');
  i18n = await testI18n('tr');
  resetMatchQueueForTests();
  window.localStorage.clear();
  useFloorMemory.getState().reset();
  mocks.patch.mockReset().mockResolvedValue({ entries: {} });
  mocks.fetchProducts.mockReset().mockImplementation(async (ids: string[]) => [ceramic, laminate].filter((p) => ids.includes(p.id)));
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('M9-9 "Zemin ne?" (whole floor)', () => {
  it('shows in the review sheet of a run with no rows; four chips in a group of aria-pressed buttons', async () => {
    await mount();
    const row = q('[data-testid="floor-question-sheet"]');
    expect(row).not.toBeNull();
    expect(row!.getAttribute('data-state')).toBe('open');
    const group = row!.querySelector('[role="group"]')!;
    const chips = [...group.querySelectorAll('button')];
    expect(chips.map((c) => c.textContent)).toEqual(['Parke', 'Seramik', 'Halıfleks', 'Diğer']);
    expect(chips.every((c) => c.getAttribute('aria-pressed') === 'false')).toBe(true);
    expect(host.textContent).not.toContain('Şu an incelenecek öneri yok.');
  });

  it('one number: the floor counts in the banner, the chip and the sheet; only-floor has its own banner text', async () => {
    await mount({ sheet: null });
    expect(q('[data-testid="match-entry"]')).toBeNull(); // the banner shows, so the chip yields
    expect(host.textContent).toContain('Zemin türünü seçebilirsiniz');
    // With the banner dismissed the entry chip carries the same number.
    act(() => useMatchStore.setState({ bannerDismissed: true }));
    expect(q('[data-testid="match-entry-count"]')!.textContent).toBe('1');
    // A row of the proposal adds to the same count; the banner then says the general text.
    await mount({ sheet: null, entries: [entry('k1')] });
    expect(host.textContent).not.toContain('Zemin türünü seçebilirsiniz');
  });

  it('Seramik: one commit writes the member; the status says so; "Geri al" restores the default', async () => {
    await mount();
    const steps = state().past.length;
    await click(q('[data-testid="floor-answer-CERAMIC"]'));
    expect(state().scene!.floor).toEqual({ key: 'floor/white-tile', productId: CERAMIC.productId });
    expect(state().past.length).toBe(steps + 1);
    expect(q('[data-testid="floor-question-sheet"]')!.getAttribute('data-state')).toBe('answered');
    expect(q('[data-testid="floor-answer-CERAMIC"]')!.getAttribute('aria-pressed')).toBe('true');
    expect(document.activeElement).toBe(q('[data-testid="floor-answer-CERAMIC"]'));
    expect(q('[data-testid="floor-question-status"]')!.textContent).toContain('Zemin değişti: Porselen Karo 60×60 – Bej');
    await click(q('[data-testid="floor-question-undo"]'));
    expect(state().scene!.floor).toEqual(DEFAULT);
    expect(q('[data-testid="floor-question-sheet"]')!.getAttribute('data-state')).toBe('open');
  });

  it('Parke on the default writes nothing and is remembered (reload keeps it)', async () => {
    await mount();
    const steps = state().past.length;
    await click(q('[data-testid="floor-answer-PARQUET"]'));
    expect(state().past.length).toBe(steps);
    expect(state().scene!.floor).toEqual(DEFAULT);
    expect(q('[data-testid="floor-answer-PARQUET"]')!.getAttribute('aria-pressed')).toBe('true');
    expect(q('[data-testid="floor-question-status"]')!.textContent).toContain('Zemin zaten parke');
    expect(window.localStorage.getItem('m9.floorq.d.floor')).toBe('answered:PARQUET');
    useFloorMemory.getState().reset();
    await mount();
    expect(q('[data-testid="floor-question-sheet"]')!.getAttribute('data-state')).toBe('answered');
  });

  it('the review sheet and the floor tab show the same state', async () => {
    await mount({ tab: true });
    await click(q('[data-testid="floor-question-tab"] [data-testid="floor-answer-CERAMIC"]'));
    expect(q('[data-testid="floor-question-sheet"]')!.getAttribute('data-state')).toBe('answered');
    expect(q('[data-testid="floor-question-sheet"] [data-testid="floor-answer-CERAMIC"]')!.getAttribute('aria-pressed')).toBe('true');
  });

  it('a floor of the user’s own needs "Yine de değiştir" first', async () => {
    await mount({ floor: { key: 'floor/walnut' } });
    const row = q('[data-testid="floor-question-sheet"]')!;
    expect(row.getAttribute('data-state')).toBe('own');
    expect(row.querySelector('[role="group"]')).toBeNull();
    expect(q('[data-testid="floor-question-line"]')!.textContent).toMatch(/^Kendi seçiminiz: /);
    await click(q('[data-testid="floor-change"]'));
    expect(document.activeElement).toBe(q('[data-testid="floor-answer-PARQUET"]'));
    await click(q('[data-testid="floor-answer-CERAMIC"]'));
    expect(state().scene!.floor.productId).toBe(CERAMIC.productId);
  });

  it('shows while the matcher is still queued or running', async () => {
    await mount({ status: 'RUNNING' });
    expect(q('[data-testid="floor-question-sheet"]')).not.toBeNull();
    await mount({ status: 'QUEUED' as never });
    expect(q('[data-testid="floor-question-sheet"]')).not.toBeNull();
  });

  it('one number with rows and the floor: banner, chip and sheet summary say 2, and the banner uses the general text (M3)', async () => {
    await mount({ sheet: null, entries: [entry('k1')] });
    expect(host.textContent).toContain('Taranan eşyalar için öneriler hazır (2)');
    act(() => useMatchStore.setState({ bannerDismissed: true }));
    expect(q('[data-testid="match-entry-count"]')!.textContent).toBe('2');
    await act(async () => { useEditorStore.getState().openSheet('match'); });
    expect(q('[data-testid="match-summary"]')!.textContent).toContain('2 öneri sizi bekliyor');
  });

  it('H1: after a fallback-key answer another type still applies (no silent no-op)', async () => {
    mocks.fetchProducts.mockRejectedValue(new Error('offline'));
    await mount();
    await click(q('[data-testid="floor-answer-CERAMIC"]'));
    expect(state().scene!.floor).toEqual({ key: 'floor/white-tile' });
    await click(q('[data-testid="floor-answer-CARPET"]'));
    expect(state().scene!.floor).toEqual({ key: 'floor/carpet-beige' });
    expect(q('[data-testid="floor-answer-CARPET"]')!.getAttribute('aria-pressed')).toBe('true');
  });

  it('M1: re-tapping the pressed Seramik says the answer stands, not "parke"', async () => {
    await mount();
    await click(q('[data-testid="floor-answer-CERAMIC"]'));
    await click(q('[data-testid="floor-answer-CERAMIC"]'));
    expect(q('[data-testid="floor-question-status"]')!.textContent).toContain('Yanıtınız zaten Seramik.');
    expect(q('[data-testid="floor-question-status"]')!.textContent).not.toContain('parke');
  });

  it('H2 A: answer, "Geri al", then the user picks a floor of their own: no chips until a fresh "Yine de değiştir"', async () => {
    await mount();
    await click(q('[data-testid="floor-answer-CERAMIC"]'));
    await click(q('[data-testid="floor-question-undo"]'));
    await act(async () => { state().setFloor({ key: 'floor/walnut' }); });
    expect(q('[data-testid="floor-question-sheet"]')!.getAttribute('data-state')).toBe('own');
    expect(q('[data-testid="floor-question-sheet"] [role="group"]')).toBeNull();
    expect(q('[data-testid="floor-question-status"]')!.textContent).toBe('');
  });

  it('H2 B: own → "Yine de değiştir" → "Diğer" → the user picks in the catalogue: the grant is gone', async () => {
    // The floor tab host ("Diğer" there brings the picker of the same tab; the sheet host closes for the floor tab).
    await mount({ floor: { key: 'floor/walnut' }, sheet: null, tab: true });
    const tab = '[data-testid="floor-question-tab"]';
    await click(q(`${tab} [data-testid="floor-change"]`));
    await click(q(`${tab} [data-testid="floor-answer-OTHER"]`));
    await act(async () => { state().setFloor({ key: 'floor/oak-dark' }); });
    expect(q(`${tab} [role="group"]`)).toBeNull();
    expect(q(`${tab} [data-testid="floor-change"]`)!.textContent).toBe('Yine de değiştir');
    expect(state().scene!.floor).toEqual({ key: 'floor/oak-dark' });
  });

  it('undo and redo: the row follows the scene', async () => {
    await mount();
    await click(q('[data-testid="floor-answer-CERAMIC"]'));
    await act(async () => { state().undo(); });
    expect(q('[data-testid="floor-question-sheet"]')!.getAttribute('data-state')).toBe('open');
    await act(async () => { state().redo(); });
    expect(q('[data-testid="floor-question-sheet"]')!.getAttribute('data-state')).toBe('answered');
    expect(state().scene!.floor.productId).toBe(CERAMIC.productId);
  });

  it('L2: a free-colour floor is named as a colour', async () => {
    await mount({ floor: { key: BUILTIN_FLOOR_KEY, colorHex: '#aa8844' } });
    expect(q('[data-testid="floor-question-line"]')!.textContent).toBe('Kendi seçiminiz: Serbest renk #aa8844');
  });

  it('"Diğer" opens the floor tab; "Böyle kalsın" stops asking', async () => {
    await mount();
    await click(q('[data-testid="floor-keep"]'));
    expect(q('[data-testid="floor-question-sheet"]')!.getAttribute('data-state')).toBe('kept');
    await click(q('[data-testid="floor-change"]'));
    await click(q('[data-testid="floor-answer-OTHER"]'));
    expect(state().sheet).toBe('floor');
  });

  it('a member that cannot be fetched writes its built-in key and says so', async () => {
    mocks.fetchProducts.mockRejectedValue(new Error('offline'));
    await mount();
    await click(q('[data-testid="floor-answer-CERAMIC"]'));
    expect(state().scene!.floor).toEqual({ key: 'floor/white-tile' });
    expect(q('[data-testid="floor-question-status"]')!.textContent).toContain('Ürün şu an yok');
    expect(q('[data-testid="floor-question-sheet"]')!.getAttribute('data-state')).toBe('answered');
  });

  it('is off without the flag, for a non-scanned room and read-only', async () => {
    vi.stubEnv('VITE_FLOOR_QUESTION', '');
    await mount();
    expect(q('[data-testid="floor-question-sheet"]')).toBeNull();
    vi.stubEnv('VITE_FLOOR_QUESTION', '1');
    await mount({ readOnly: true });
    expect(q('[data-testid="floor-question-sheet"]')).toBeNull();
    await mount();
    act(() => useEditorStore.setState({ room: { ...state().room!, source: 'TEMPLATE' } }));
    expect(q('[data-testid="floor-question-sheet"]')).toBeNull();
  });
});

describe('ROOM_HAS_DESIGN_ZONES message (M9-9 §3.5)', () => {
  it('is worded through the shared apiErrors text', () => {
    const text = toErrorText(i18n.t.bind(i18n), new ApiError({ statusCode: 409, code: 'ROOM_HAS_DESIGN_ZONES', message: 'English' }));
    expect(text).toContain('oda şekli bu yüzden değiştirilemiyor');
  });
});
