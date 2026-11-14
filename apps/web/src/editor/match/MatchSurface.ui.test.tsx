// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { i18n as I18n } from 'i18next';
import { DEFAULT_SPOT_PRODUCT_ID } from '@keyif/scene-engine';
import { emptyScene, type PlacedItem } from '@keyif/scene-schema';
import { testI18n } from '../../test-i18n';
import { useEditorStore } from '../editor.store';
import { getCarrierLookup } from './carrierPlacement';
import { MatchSheet } from '../sheets/MatchSheet';
import { PENDING_TRAY_MAX, resetPendingStorageForTests } from '../pendingPlacements';
import { MatchBanner } from './MatchBanner';
import { resetMatchQueueForTests, useMatchStore } from './match.store';
import { entry, obj, product, proposalOf, scanRoom, surfaceCand, surfaceId, surfaceItem } from './matchTestKit';
import { useMatchProposal } from './useMatchProposal';

const mocks = vi.hoisted(() => ({ patch: vi.fn(), fetchProducts: vi.fn(), fetchMatch: vi.fn() }));
vi.mock('./match.api', async (orig) => ({ ...(await orig<Record<string, unknown>>()), patchMatchDecisions: mocks.patch, fetchMatch: mocks.fetchMatch, matchWebEnabled: () => true }));
vi.mock('../editor.api', async (orig) => ({ ...(await orig<Record<string, unknown>>()), fetchProductsBatch: mocks.fetchProducts }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const A = 'a0000000-0000-4000-8000-000000000001';
const B = 'a0000000-0000-4000-8000-000000000002';
const cushion = (id: string, name: string, w = 0.4) => product(id, { name, anchorType: 'SURFACE', allowedAnchors: ['SURFACE'], width: w, depth: 0.4, height: 0.15 });
const spotObj = (id: string) => obj(id, 'lighting.spotlight', 1, 1, { anchor: 'CEILING', position: { x: 1, y: 2.5, z: 1 } });
const room = scanRoom([obj('sofa-1', 'seating.sofa', 2, 2, { rawCategory: 'sofa' }), spotObj('sp1'), spotObj('sp2'), obj('sc1', 'lighting.wall_sconce', 4, 1, { anchor: 'WALL' })]);
const surface = [
  surfaceItem(1, { candidates: [surfaceCand(A, 3), surfaceCand(B, -4)] }),
  surfaceItem(2, { candidates: [surfaceCand(A, 3), surfaceCand(B, -4)], carrier: null }),
  surfaceItem(3, { cls: 'table_lamp', captureKey: 'lighting.table_lamp', slug: 'masa-lambasi', carrier: { carrierId: 'sofa-1', carrierCategory: 'table', local: [0, 0] }, candidates: [], reasonCode: 'NO_PRODUCT', sizeCm: [20, 20] }),
];

let root: Root;
let host: HTMLDivElement;
let i18n: I18n;
const q = (sel: string) => host.querySelector<HTMLElement>(sel);
const qa = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)];
const state = () => useEditorStore.getState();
const click = (el: HTMLElement | null) => act(() => el!.click());
const row = (cls: string) => qa('[data-testid="match-surface-row"]').find((r) => r.getAttribute('data-surface-cls') === cls) ?? null;
const byText = (scope: ParentNode, text: string) => [...scope.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === text) ?? null;
const set = (patch: Partial<ReturnType<typeof useEditorStore.getState>>) => act(() => { useEditorStore.setState(patch); });
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });

function Harness() {
  const sheet = useEditorStore((s) => s.sheet);
  return (
    <>
      <MatchBanner />
      {sheet === 'match' && <MatchSheet onClose={() => useEditorStore.getState().openSheet(null)} />}
    </>
  );
}

const defaultSpot = (id: string): PlacedItem => ({ id, productId: DEFAULT_SPOT_PRODUCT_ID, variantId: null, assetVersion: 1, anchor: 'CEILING', position: { x: 1, y: 2.5, z: 1 }, rotationY: 0, origin: 'MANUAL' });
const matchSpot = (id: string): PlacedItem => ({ id, productId: 'spot-p', variantId: null, assetVersion: 1, anchor: 'CEILING', position: { x: 1, y: 2.5, z: 1 }, rotationY: 0, origin: 'MATCH' });

async function mount(opts: { surfaceItems?: typeof surface; entries?: ReturnType<typeof entry>[]; scene?: ReturnType<typeof emptyScene>; sheet?: 'match' | null } = {}) {
  resetPendingStorageForTests();
  window.localStorage.clear();
  state().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room, scene: opts.scene ?? emptyScene('room'), products: [cushion(A, 'Kırlent Alfa'), cushion(B, 'Kırlent Beta', 0.36)] });
  useEditorStore.setState({ placementLimit: null, sheet: opts.sheet === undefined ? 'match' : opts.sheet, cameraMode: 'ORBIT', pendingPlacements: [] });
  useMatchStore.getState().reset('room', 'd');
  useMatchStore.setState({ proposal: proposalOf(opts.entries ?? [], [], opts.surfaceItems ?? surface), runId: 'r1', status: 'READY', stale: false, disabled: false });
  await act(async () => { root.render(<QueryClientProvider client={new QueryClient()}><I18nextProvider i18n={i18n}><Harness /></I18nextProvider></QueryClientProvider>); });
}

beforeEach(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  i18n = await testI18n('tr');
  resetMatchQueueForTests();
  mocks.patch.mockReset().mockResolvedValue({ entries: {} });
  mocks.fetchProducts.mockReset().mockResolvedValue([]);
  mocks.fetchMatch.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('M9-4 P3 surface section', () => {
  it('lists one row per class: its name with the count, a line per item from the carrier category, candidates with size, delta and "Yaklaşık"', async () => {
    await mount();
    expect(q('[data-testid="match-surface"] h2')!.textContent).toBe('Masa ve raf üstü');
    expect(q('[data-testid="match-surface-summary"]')!.textContent).toBe('1 eşya grubu için öneri'); // the lamp row has no product: information, not work
    const cushions = row('cushion')!;
    expect(cushions.querySelector('h3')!.textContent).toBe('Kırlent × 2');
    expect([...cushions.querySelectorAll('[data-testid="match-surface-item"]')].map((l) => l.textContent)).toEqual(['kanepenin üstünde · 40 × 40 cm', 'yeri belirsiz · 40 × 40 cm']);
    const cands = [...cushions.querySelectorAll('[data-testid="match-surface-candidate"]')];
    expect(cands).toHaveLength(2);
    expect(cands[0]!.textContent).toContain('Kırlent Alfa');
    expect(cands[0]!.textContent).toContain('40 × 40 cm');
    expect(cands[0]!.textContent).toContain('3 cm büyük');
    expect(cands[1]!.textContent).toContain('4 cm küçük');
    expect(cands.every((c) => c.textContent!.includes('Yaklaşık'))).toBe(true);
    expect(cushions.textContent).toContain('Yalnızca ölçü karşılaştırıldı');
    const lamp = row('table_lamp')!;
    expect(lamp.querySelector('h3')!.textContent).toBe('Masa lambası × 1');
    expect(lamp.textContent).toContain('masanın üstünde');
    expect(lamp.textContent).toContain('Katalogda bu ölçüye uyan ürün yok');
    expect(lamp.querySelector('[data-testid="match-surface-add"]')).toBeNull();
  });

  it('a room with no scanned object rows but a surface[] still shows the sheet, and the banner counts it with its own text', async () => {
    await mount({ sheet: null });
    expect(q('[data-testid="match-banner"]')!.textContent).toBe('Tarama için öneriler hazır (1)');
    set({ sheet: 'match' });
    expect(q('[data-testid="match-panel"]')!.textContent).not.toContain('Şu an incelenecek öneri yok');
    expect(q('[data-testid="match-surface"]')).not.toBeNull();
  });

  it('"Yerleştirilecekler\'e ekle" adds keyed chips for the open items with the chosen candidate, says so in the live status and never touches the scene', async () => {
    await mount();
    const scene = state().scene;
    click(byText(row('cushion')!.querySelectorAll('[data-testid="match-surface-candidate"]')[1] as HTMLElement, 'Bunu seç'));
    expect(row('cushion')!.querySelectorAll('[data-selected="true"]')).toHaveLength(1);
    click(q('[data-testid="match-surface-add"]'));
    await flush();
    expect(state().pendingPlacements).toEqual([1, 2].map((n) => ({ id: `pend-${surfaceId(n)}`, productId: B, source: 'b1', key: surfaceId(n) })));
    expect(q('[data-testid="match-result"]')!.textContent).toBe("2 eşya Yerleştirilecekler'e eklendi");
    expect(state().scene).toBe(scene);
    expect(row('cushion')!.getAttribute('data-row-state')).toBe('added');
    expect([...row('cushion')!.querySelectorAll('[data-testid="match-surface-item"]')].every((l) => l.textContent!.includes("Yerleştirilecekler'de"))).toBe(true);
    expect(q('[data-testid="match-surface-add"]')).toBeNull();
    expect(q('[data-testid="match-surface-summary"]')!.textContent).toBe('0 eşya grubu için öneri');
  });

  it('a nearly full tray: the free slots are filled and "N eklenemedi" is said', async () => {
    await mount();
    set({ pendingPlacements: Array.from({ length: PENDING_TRAY_MAX - 1 }, (_, i) => ({ id: `f${i}`, productId: 'x', source: 'capture' as const })) });
    click(q('[data-testid="match-surface-add"]'));
    await flush();
    expect(state().pendingPlacements).toHaveLength(PENDING_TRAY_MAX);
    expect(q('[data-testid="match-result"]')!.textContent).toBe("1 eşya Yerleştirilecekler'e eklendi. 1 eşya eklenemedi: liste dolu ya da ürün yerleştirilemiyor");
  });

  it('"Gerek yok" records kept without a scene change and collapses the row; "Yeniden göster" reopens it', async () => {
    await mount();
    const scene = state().scene;
    const past = state().past.length;
    click(q('[data-testid="match-surface-keep"]'));
    expect(state().scene).toBe(scene);
    expect(state().past.length).toBe(past);
    expect(Object.values(useMatchStore.getState().design!.entries).map((e) => e.state)).toEqual(['kept', 'kept']);
    const kept = row('cushion')!;
    expect(kept.getAttribute('data-row-state')).toBe('kept');
    expect(kept.textContent).toContain('Gerek yok');
    expect(kept.querySelector('[data-testid="match-surface-candidate"]')).toBeNull();
    expect(kept.querySelector('[data-testid="match-surface-add"]')).toBeNull();
    click(byText(kept, 'Yeniden göster'));
    expect(row('cushion')!.getAttribute('data-row-state')).toBe('open');
    expect(Object.values(useMatchStore.getState().design!.entries).map((e) => e.state)).toEqual(['reverted', 'reverted']);
  });

  it('while the proposal is stale every surface button is disabled', async () => {
    await mount();
    act(() => useMatchStore.setState({ stale: true }));
    expect(qa('[data-testid="match-surface"] button').length).toBeGreaterThan(0);
    expect(qa('[data-testid="match-surface"] button').every((b) => b.hasAttribute('disabled'))).toBe(true);
  });

  it('a11y: the heading takes the focus after an action; every button is named with its row and is a 44 px target', async () => {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { cb(0); return 0; });
    try {
      await mount();
      const buttons = qa('[data-testid="match-surface"] button');
      expect(buttons.every((b) => b.className.includes('min-h-11'))).toBe(true);
      const add = q('[data-testid="match-surface-add"]')!;
      expect(add.getAttribute('aria-label')).toBe("Yerleştirilecekler'e ekle: Kırlent × 2");
      expect(q('[data-testid="match-surface-keep"]')!.getAttribute('aria-label')).toBe('Gerek yok: Kırlent × 2');
      expect(row('cushion')!.querySelector('[data-testid="match-surface-candidate"] button')!.getAttribute('aria-label')).toBe('Bunu seç: Kırlent Alfa (Kırlent × 2)');
      expect(row('cushion')!.querySelector('[aria-pressed="true"]')).not.toBeNull();
      click(q('[data-testid="match-surface-keep"]'));
      expect(document.activeElement).toBe(row('cushion')!.querySelector('h3'));
      expect(q('[data-testid="match-result"]')!.textContent).toBe('Gerek yok olarak işaretlendi');
      expect(q('[data-testid="match-live"]')!.getAttribute('role')).toBe('status');
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe('M9-4 P3 lights section', () => {
  const entries = ['sp1', 'sp2', 'sc1'].map((id) => entry(id));
  const withSpots = (placedSpot: boolean, defaults = 1) => {
    const base = emptyScene('room');
    const items = [...Array.from({ length: defaults }, (_, i) => defaultSpot(`dspot${i}`)), ...(placedSpot ? [matchSpot('m1')] : [])];
    return { ...base, items, lighting: { ...base.lighting, defaultSpotIds: items.filter((i) => i.productId === DEFAULT_SPOT_PRODUCT_ID).map((i) => i.id) }, ...(placedSpot ? { capturedEdits: [{ capturedId: 'sp1', replacedByItemId: 'm1' }] } : {}) };
  };

  it('counts scanned lights per class with the fixed note, and offers no default-spot removal while nothing is placed', async () => {
    await mount({ surfaceItems: [], entries, scene: withSpots(false) });
    expect(qa('[data-testid="match-light-row"]').map((r) => r.textContent)).toEqual(['Spot: taramada 2 · tavana yerleştirilen 0', 'Aplik: taramada 1 · duvara yerleştirilen 0']);
    expect(q('[data-testid="match-lights-note"]')!.textContent).toBe('Algılama gerçek sayıdan az bulabilir; eksik ışıkları Işık aracından ekleyebilirsin');
    expect(q('[data-testid="match-lights-remove-defaults"]')).toBeNull();
  });

  it('the removal is offered only with a placed scanned light and default spots; rendering never calls it, a tap removes them in one undo step', async () => {
    await mount({ surfaceItems: [], entries, scene: withSpots(true, 2) });
    expect(q('[data-testid="match-light-row"]')!.textContent).toBe('Spot: taramada 2 · tavana yerleştirilen 1');
    expect(state().scene!.items.filter((i) => i.productId === DEFAULT_SPOT_PRODUCT_ID)).toHaveLength(2);
    expect(state().past.length).toBe(0);
    const button = q('[data-testid="match-lights-remove-defaults"]')!;
    expect(button.textContent).toBe('Varsayılan spotları kaldır');
    expect(button.className).toContain('min-h-11');
    click(button);
    expect(state().scene!.items.map((i) => i.id)).toEqual(['m1']);
    expect(state().past.length).toBe(1);
    expect(q('[data-testid="match-result"]')!.textContent).toBe('2 varsayılan spot kaldırıldı');
    expect(q('[data-testid="match-lights-remove-defaults"]')).toBeNull();
    state().undo();
    expect(state().scene!.items).toHaveLength(3);
  });

  it('no default spots (or none placed) means no button, and the section is read-only while stale', async () => {
    await mount({ surfaceItems: [], entries, scene: withSpots(true, 0) });
    expect(q('[data-testid="match-lights-remove-defaults"]')).toBeNull();
    await mount({ surfaceItems: [], entries, scene: withSpots(true, 1) });
    act(() => useMatchStore.setState({ stale: true }));
    expect(q('[data-testid="match-lights-remove-defaults"]')!.hasAttribute('disabled')).toBe(true);
  });
});

describe('M9-4 P3 hook lifecycle', () => {
  function HookHost({ active }: { active: boolean }) {
    useMatchProposal({ roomId: 'room', designId: 'd', editable: true, hasScan: active, save: async () => null });
    return null;
  }

  it('wires the carrier lookup and the placed-key decision while a proposal can be shown, and resets both on unmount', async () => {
    mocks.fetchMatch.mockResolvedValue({ stale: false, status: 'READY', runId: 'r1', proposal: proposalOf([], [], [surfaceItem(1)]), designs: {} });
    state().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room, scene: emptyScene('room'), products: [] });
    expect(getCarrierLookup()(surfaceId(1))).toBeUndefined();
    await act(async () => { root.render(<HookHost active />); });
    await flush();
    expect(getCarrierLookup()(surfaceId(1))).toEqual({ carrierId: 'sofa-1', carrierCategory: 'sofa', local: [0.3, 0] });
    act(() => root.render(<HookHost active={false} />));
    expect(getCarrierLookup()(surfaceId(1))).toBeUndefined();
  });
});
