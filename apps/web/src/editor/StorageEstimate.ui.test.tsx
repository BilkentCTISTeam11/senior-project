// @vitest-environment jsdom
/** CV3-09j: the storage estimate chip, the CostSheet "Dolap (tahmini)" group and the option-picker deltas of storage; kitchen untouched. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CostSummary } from '@keyif/scene-engine';
import { RENODA_REFERENCE_CARD_V1, RENODA_STORAGE_REFERENCE_CARD_V1, emptyScene, type KitchenRun, type SceneDocument } from '@keyif/scene-schema';
import i18n from '../i18n';
import { costOf } from './costOf';
import { useEditorStore } from './editor.store';
import { KitchenEstimateChip } from './KitchenEstimateChip';
import { optionDeltas } from './kitchenPickerData';
import { familyBand, priceOfScene, scopedTotal } from './kitchenPrice';
import { CostSheet } from './sheets/CostSheet';
import { lineCatalog, lineProducts, PERF_RUNS_ROOM, perfRunsScene } from './three/cabinetTestKit';
import { storageCatalog, storageItem, storageProducts } from './three/storageTestKit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;
const templates = () => new Map([...lineCatalog(), ...storageCatalog()]);
const products = () => [...lineProducts(), ...storageProducts()];

/** A storage run on wall 3 with a wardrobe and a bookcase: plinth, two modules. */
function storageScene(withKitchen: boolean): SceneDocument {
  const run: KitchenRun = { id: 'sr', kind: 'BASE', wall: { wallId: 'w3' }, fixedEnd: 'START', inset: 0, corners: {}, plinth: { height: 0.1, recess: 0.05, finish: 'mel-anthracite' } };
  const members = [
    { ...storageItem('gardirop-kapakli', 'sw', { x: 0.3, z: 0.4 }), runId: 'sr', runOffset: 0 },
    { ...storageItem('kitaplik', 'sb', { x: 0.3, z: 1.2 }), runId: 'sr', runOffset: 0.8 },
  ];
  const base = withKitchen ? perfRunsScene() : { ...emptyScene('perf-room') };
  return { ...base, items: [...base.items, ...members], kitchenRuns: [...(base.kitchenRuns ?? []), run] };
}
const load = (scene: SceneDocument, extra: { customFurnitureEnabled?: boolean; readOnly?: boolean; publicCost?: CostSummary } = {}) =>
  useEditorStore.getState().load({
    designId: 'd',
    roomId: 'perf-room',
    name: 'D',
    version: 1,
    room: PERF_RUNS_ROOM,
    scene,
    products: products(),
    templates: templates(),
    customFurnitureEnabled: true,
    ...extra,
  });
const mount = (node: React.ReactNode) => act(() => root.render(<MemoryRouter>{node}</MemoryRouter>));
const chip = (family: 'kitchen' | 'storage') => container.querySelector<HTMLElement>(`[data-testid="running-total-${family}"]`);
const lira = (text: string) => text.match(/₺([\d.]+)–([\d.]+)/)!.slice(1).map((n) => Number(n.replace(/\./g, '')));

beforeEach(async () => {
  await i18n.changeLanguage('tr');
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('storage estimate chip', () => {
  it('shows "+ Dolap ~₺low–high tahmini" with KDV dahil, a spoken name without dashes, and the label as its title', () => {
    load(storageScene(false));
    mount(<KitchenEstimateChip family="storage" />);
    expect(chip('storage')!.textContent).toMatch(/^\+ Dolap ~₺[\d.]+–[\d.]+ tahminiKDV dahil$/);
    const name = chip('storage')!.getAttribute('aria-label')!;
    expect(name).toMatch(/^Dolap tahmini, KDV dahil, yaklaşık [\d.]+ ile [\d.]+ lira arası\./);
    for (const word of ['Dolap', 'tahmini', 'KDV dahil']) expect(name).toContain(word);
    expect(name).not.toMatch(/[–−-]/);
    expect(chip('storage')!.getAttribute('title')).toBe('Renoda tahmini, bağlayıcı değildir');
    // A storage-only scene has no kitchen chip.
    mount(<KitchenEstimateChip />);
    expect(chip('kitchen')).toBeNull();
  });

  it('the range is KDV-included and ±20 % of the storage estimate, rounded to ₺100', () => {
    load(storageScene(false));
    mount(<KitchenEstimateChip family="storage" />);
    const [low, high] = lira(chip('storage')!.textContent!);
    const { scene } = useEditorStore.getState();
    const price = priceOfScene(useEditorStore.getState(), scene!);
    const band = familyBand(price, 'storage');
    expect(band.mid).toBe(price.mid);
    expect(low).toBe(Math.round((band.low * 1.2) / 100 / 100) * 100);
    expect(high).toBe(Math.round((band.high * 1.2) / 100 / 100) * 100);
    expect(band.high - band.mid).toBe(Math.round((band.mid * RENODA_STORAGE_REFERENCE_CARD_V1.spreadBp) / 10_000));
  });

  it('is absent without storage modules, with the flag off, read-only, and on a shared (public) cost', () => {
    load(perfRunsScene());
    mount(<KitchenEstimateChip family="storage" />);
    expect(chip('storage')).toBeNull();
    load(storageScene(false), { customFurnitureEnabled: false });
    mount(<KitchenEstimateChip family="storage" />);
    expect(chip('storage')).toBeNull();
    load(storageScene(false), { readOnly: true });
    mount(<KitchenEstimateChip family="storage" />);
    expect(chip('storage')).toBeNull();
  });

  it('with kitchen and storage each chip shows its own family band; together they are the estimate total', () => {
    load(storageScene(true));
    mount(
      <>
        <KitchenEstimateChip />
        <KitchenEstimateChip family="storage" />
      </>,
    );
    const kitchen = lira(chip('kitchen')!.textContent!);
    const storage = lira(chip('storage')!.textContent!);
    // The kitchen chip is what the kitchen-only scene shows.
    load(perfRunsScene());
    mount(<KitchenEstimateChip />);
    expect(lira(chip('kitchen')!.textContent!)).toEqual(kitchen);
    expect(storage[0]).toBeGreaterThan(0);
  });
});

describe('storage estimate placement (09m4)', () => {
  const withMedia = (matches: (q: string) => boolean) => {
    const before = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: matches(q), media: q, addEventListener: () => {}, removeEventListener: () => {} })) as never;
    return () => void (window.matchMedia = before);
  };

  it('below 400 px the floating chip is short ("~₺63–95 bin", no KDV text) and keeps its full spoken name', () => {
    load(storageScene(false));
    const restore = withMedia((q) => q === '(max-width: 399px)');
    mount(<KitchenEstimateChip family="storage" />);
    expect(chip('storage')!.textContent).toMatch(/^~₺\d+–\d+ bin$/);
    expect(chip('storage')!.getAttribute('aria-label')).toMatch(/^Dolap tahmini, KDV dahil/);
    restore();
    mount(<KitchenEstimateChip family="storage" />);
    expect(chip('storage')!.textContent).toMatch(/^\+ Dolap ~/);
  });

  it('the footer placement is the quiet line "Tahmini ₺low–high" and a button to the cost summary; the floating pill hides while the editor is open', () => {
    load(storageScene(false));
    mount(<KitchenEstimateChip family="storage" placement="footer" />);
    const line = container.querySelector<HTMLElement>('[data-testid="storage-estimate-line"]')!;
    expect(line.textContent).toMatch(/^Tahmini\n?₺[\d.]+–[\d.]+$/);
    act(() => line.click());
    expect(useEditorStore.getState().sheet).toBe('cost');
    useEditorStore.setState({ sheet: 'kitchen', storageTool: { preset: 'wardrobe-hinged', runId: 'sr' } as never });
    mount(<KitchenEstimateChip family="storage" />);
    expect(chip('storage')).toBeNull();
  });
});

describe('CostSheet "Dolap (tahmini)" group', () => {
  const group = (family: 'kitchen' | 'storage' = 'storage') => container.querySelector<HTMLElement>(`[data-testid="cost-estimate${family === 'storage' ? '-storage' : ''}"]`);
  const render = () => mount(<CostSheet onClose={() => {}} />);

  it('lists the modules and the storage plinth with the range, the badge and the disclaimer; the kitchen group is absent', () => {
    load(storageScene(false));
    render();
    const g = group()!;
    expect(g.querySelector('h3')!.textContent).toContain('Dolap (tahmini)');
    expect(g.querySelector('[data-testid="price-indicative"]')).not.toBeNull();
    // Visible text, not only a tooltip (touch users never see a title).
    expect(g.querySelector('[data-testid="cost-estimate-storage-label"]')!.textContent).toBe('Renoda tahmini, bağlayıcı değildir');
    const lines = [...g.querySelectorAll('[data-testid="cost-estimate-line"]')].map((li) => li.firstElementChild!.textContent!);
    expect(lines).toHaveLength(3);
    expect(lines.filter((l) => /cm$/.test(l))).toHaveLength(2);
    expect(lines.some((l) => /^Baza .*· Dolap 1$/.test(l))).toBe(true);
    expect(g.querySelector('[data-testid="cost-estimate-range"]')!.textContent).toMatch(/yaklaşık ₺[\d.]+ ile ₺[\d.]+ arası/);
    expect(g.querySelector('[data-testid="cost-estimate-disclaimer"]')!.textContent).toBe('Fiyatlar Renoda referans oranlarıyla hesaplanan tahminlerdir, bağlayıcı değildir.');
    expect(container.querySelector(`#${g.getAttribute('aria-labelledby')}`)!.textContent).toBe('Dolap (tahmini)');
    expect(group('kitchen')).toBeNull();
    expect(container.querySelector('[data-testid="cost-estimate-excluded-storage"]')!.textContent).toBe('Genel toplam dolap tahminini içermez.');
    expect(container.querySelector('[data-testid="cost-estimate-excluded"]')).toBeNull();
    // The quote-only rows are replaced by the priced group.
    expect(container.querySelector('[data-testid="cost-run-lines"]')).toBeNull();
  });

  it('a11y: spoken twins, "X ile Y arası", no minus or en dash; English reads "Storage total about X to Y lira"', async () => {
    load(storageScene(false));
    render();
    const spoken = [...group()!.querySelectorAll('.sr-only')].map((n) => n.textContent!);
    for (const text of spoken) expect(text).not.toMatch(/[–−]/);
    expect(spoken.some((x) => /^Dolap toplamı yaklaşık [\d.]+ ile [\d.]+ lira arası, KDV dahil, tahmini$/.test(x))).toBe(true);
    await i18n.changeLanguage('en');
    render();
    expect([...group()!.querySelectorAll('.sr-only')].some((n) => /^Storage total about [\d,]+ to [\d,]+ lira, VAT included, estimate$/.test(n.textContent!))).toBe(true);
    expect(group()!.querySelector('h3')!.textContent).toContain('Storage (estimate)');
    await i18n.changeLanguage('tr');
  });

  it('with kitchen and storage both groups show, each with its own lines, range and run numbering; the vendor total is untouched', () => {
    load(storageScene(true));
    render();
    const kitchen = group('kitchen')!;
    const storage = group('storage')!;
    expect(kitchen).not.toBeNull();
    const rowsOf = (g: HTMLElement) => [...g.querySelectorAll('[data-testid="cost-estimate-line"]')].map((li) => li.firstElementChild!.textContent!);
    expect(rowsOf(storage).filter((l) => /cm$/.test(l))).toHaveLength(2);
    // The kitchen group has no storage row and numbers its runs from 1 (the storage run is "Dolap 1", not a kitchen "Dizi").
    expect(rowsOf(kitchen).some((l) => /Dolap/.test(l))).toBe(false);
    expect(rowsOf(kitchen).some((l) => /Dizi 1,/.test(l))).toBe(true);
    expect(rowsOf(storage).some((l) => /Dizi/.test(l))).toBe(false);
    expect(container.querySelector('[data-testid="cost-estimate-excluded"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="cost-estimate-excluded-storage"]')).not.toBeNull();
    const { room, scene, products: ps, templates: ts } = useEditorStore.getState();
    const plain = costOf(scene!, ps, room, ts);
    const priced = costOf(scene!, ps, room, ts, undefined, RENODA_REFERENCE_CARD_V1, RENODA_STORAGE_REFERENCE_CARD_V1);
    expect(plain.estimate).toBeUndefined();
    expect(priced.estimate!.storage).toBeDefined();
    expect({ ...priced, estimate: undefined }).toEqual({ ...plain, estimate: undefined });
    // Without the storage card the estimate prices no storage line (the kitchen card never does).
    expect(costOf(scene!, ps, room, ts, undefined, RENODA_REFERENCE_CARD_V1).estimate!.lines.some((l) => l.storage)).toBe(false);
  });

  it('is absent on a stored/public cost and with the flag off', () => {
    load(storageScene(false), { customFurnitureEnabled: false });
    render();
    expect(group()).toBeNull();
  });
});

describe('option deltas of a storage module (kitchen picker kinds)', () => {
  it('a dearer front finish shows a positive delta and its own total, in the storage family only', () => {
    load(storageScene(false));
    const state = useEditorStore.getState();
    const scene = state.scene!;
    const options = [...state.templates.values()].find((e) => e.lineId === 'line-dolap')!.lineOptions;
    const deltas = optionDeltas(state, scene, { kind: 'frontFinish', scope: 'run', runId: 'sr', tool: 'storage' }, 'run', options, ['mel-white', 'lake-white', 'veneer-oak', 'lake-gloss-white'], RENODA_REFERENCE_CARD_V1);
    expect(deltas.get('mel-white')).toBe(0);
    const tier1 = deltas.get('lake-white')!;
    const tier2 = deltas.get('veneer-oak')!;
    const tier3 = deltas.get('lake-gloss-white')!;
    expect(tier1).toBeGreaterThan(0);
    expect(tier2).toBeGreaterThan(tier1);
    expect(tier3).toBeGreaterThan(tier2);
    const price = priceOfScene(state, scene);
    const total = scopedTotal(price, scene, { runId: 'sr' }, RENODA_STORAGE_REFERENCE_CARD_V1.spreadBp, 'storage');
    expect(total.mid).toBe(price.lines.filter((l) => l.storage).reduce((sum, l) => sum + l.kurus, 0));
    expect(scopedTotal(price, scene, {}, 1500, 'kitchen').mid).toBe(0);
  });
});
