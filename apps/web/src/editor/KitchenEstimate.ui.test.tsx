// @vitest-environment jsdom
/** CV3-05a5d: the running-total chip and the CostSheet "Mutfak (tahmini)" group; frozen during a run drag. */
import { Profiler, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CostSummary } from '@keyif/scene-engine';
import { RENODA_REFERENCE_CARD_V1, emptyScene } from '@keyif/scene-schema';
import i18n from '../i18n';
import { costOf, costStats } from './costOf';
import { useEditorStore } from './editor.store';
import { KitchenEstimateChip } from './KitchenEstimateChip';
import { CostSheet } from './sheets/CostSheet';
import { lineCatalog, lineProducts, PERF_RUNS_ROOM, perfRunsScene } from './three/cabinetTestKit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;
const load = (customFurnitureEnabled: boolean, publicCost?: CostSummary) =>
  useEditorStore.getState().load({
    designId: 'd', roomId: 'perf-room', name: 'D', version: 1, room: PERF_RUNS_ROOM, scene: perfRunsScene(),
    products: lineProducts(), templates: lineCatalog(), customFurnitureEnabled, ...(publicCost ? { readOnly: true, publicCost } : {}),
  });
const mount = (node: React.ReactNode) => act(() => root.render(<MemoryRouter>{node}</MemoryRouter>));
const chip = () => container.querySelector<HTMLElement>('[data-testid="running-total-kitchen"]');

beforeEach(async () => {
  await i18n.changeLanguage('tr');
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useEditorStore.setState({ runDrag: null });
});

describe('running-total chip', () => {
  it('shows "+ Mutfak ~₺low–high tahmini" with KDV dahil, and a spoken name without dashes or minus', () => {
    load(true);
    mount(<KitchenEstimateChip readOnly={false} />);
    expect(chip()!.textContent).toMatch(/^\+ Mutfak ~₺[\d.]+–[\d.]+ tahminiKDV dahil$/);
    const name = chip()!.getAttribute('aria-label')!;
    expect(name).toMatch(/^Mutfak tahmini: yaklaşık [\d.]+ ile [\d.]+ lira arası, KDV dahil\./);
    expect(name).not.toMatch(/[–−-]/);
  });

  it('is absent without kitchen modules, with the flag off, and on a shared (public) cost', () => {
    useEditorStore.getState().load({ designId: 'd', roomId: 'r', name: 'D', version: 1, room: PERF_RUNS_ROOM, scene: emptyScene('r'), products: [], customFurnitureEnabled: true });
    mount(<KitchenEstimateChip readOnly={false} />);
    expect(chip()).toBeNull();
    load(false);
    mount(<KitchenEstimateChip readOnly={false} />);
    expect(chip()).toBeNull();
    load(true, { currency: 'TRY', surfaceLines: [], lines: [], configuredLines: [], vendors: [], total: 0, itemCount: 0, unpriced: [] } as CostSummary);
    mount(<KitchenEstimateChip readOnly />);
    expect(chip()).toBeNull();
  });

  it('render count: a run drag evaluates no estimate and renders the chip no more; the drop releases once', () => {
    load(true);
    let renders = 0;
    mount(<Profiler id="chip" onRender={() => void renders++}><KitchenEstimateChip readOnly={false} /></Profiler>);
    const settledEvals = costStats.estimates;
    const settledRenders = renders;
    const shown = chip()!.textContent;
    act(() => useEditorStore.setState({ runDrag: {} as never }));
    for (let k = 1; k <= 5; k++) {
      act(() => useEditorStore.setState({ scene: { ...useEditorStore.getState().scene!, items: useEditorStore.getState().scene!.items.map((i) => ({ ...i, runOffset: (i.runOffset ?? 0) + 0.01 * k })) } }));
    }
    expect(costStats.estimates).toBe(settledEvals);
    expect(renders).toBe(settledRenders);
    expect(chip()!.textContent).toBe(shown);
    act(() => useEditorStore.setState({ runDrag: null }));
    expect(costStats.estimates).toBeGreaterThan(settledEvals);
  });
});

describe('CostSheet "Mutfak (tahmini)" group', () => {
  const group = () => container.querySelector<HTMLElement>('[data-testid="cost-estimate"]');
  const render = () => mount(<CostSheet onClose={() => {}} />);

  it('lists module, worktop, plinth and cornice lines, the range, the badge and the disclaimer verbatim', () => {
    load(true);
    render();
    const g = group()!;
    expect(g.querySelector('h3')!.textContent).toContain('Mutfak (tahmini)');
    expect(g.querySelector('[data-testid="price-indicative"]')).not.toBeNull();
    const lines = [...g.querySelectorAll('[data-testid="cost-estimate-line"]')].map((li) => li.firstElementChild!.textContent!);
    expect(lines.some((l) => /cm$/.test(l))).toBe(true);
    expect(lines.some((l) => l.startsWith('Tezgâh · Dizi'))).toBe(true);
    expect(lines.some((l) => l.startsWith('Baza · Dizi'))).toBe(true);
    expect(lines.some((l) => l.startsWith('Korniş · Dizi'))).toBe(true);
    expect(g.querySelector('[data-testid="cost-estimate-range"]')!.textContent).toMatch(/yaklaşık ₺[\d.]+ ile ₺[\d.]+ arası/);
    expect(g.querySelector('[data-testid="cost-estimate-disclaimer"]')!.textContent).toBe(
      'Fiyatlar Renoda referans oranlarıyla hesaplanan tahminlerdir, bağlayıcı değildir.',
    );
  });

  it('a11y: every amount has a spoken twin ("yaklaşık N lira, KDV dahil, tahmini"), the range reads "X ile Y arası", no minus or en dash is spoken', () => {
    load(true);
    render();
    const spoken = [...group()!.querySelectorAll('.sr-only')].map((n) => n.textContent!);
    expect(spoken.length).toBeGreaterThan(3);
    for (const text of spoken) expect(text).not.toMatch(/[–−]/);
    expect(spoken.filter((x) => /^yaklaşık [\d.]+ lira, KDV dahil, tahmini$/.test(x)).length).toBeGreaterThan(2);
    expect(spoken.some((x) => /^Mutfak toplamı yaklaşık [\d.]+ ile [\d.]+ lira arası, KDV dahil, tahmini$/.test(x))).toBe(true);
    // The visible twins are hidden from assistive tech, so nothing is read twice.
    for (const node of group()!.querySelectorAll('[data-testid="cost-estimate-line"] > span:last-child > span:first-child')) expect(node.getAttribute('aria-hidden')).toBe('true');
  });

  it('English reads "X to Y" and keeps the same structure', async () => {
    await i18n.changeLanguage('en');
    load(true);
    render();
    const spoken = [...group()!.querySelectorAll('.sr-only')].map((n) => n.textContent!);
    expect(spoken.some((x) => /^Kitchen total about [\d,]+ to [\d,]+ lira, VAT included, estimate$/.test(x))).toBe(true);
    await i18n.changeLanguage('tr');
  });

  it('is absent with the flag off and on a stored/public cost; the vendor total is untouched by the estimate', () => {
    load(false);
    render();
    expect(group()).toBeNull();
    act(() => root.unmount());
    root = createRoot(container);
    const { room, scene, products, templates } = (load(true), useEditorStore.getState());
    const plain = costOf(scene!, products, room, templates);
    const priced = costOf(scene!, products, room, templates, undefined, RENODA_REFERENCE_CARD_V1);
    expect(plain.estimate).toBeUndefined();
    expect(priced.estimate!.lines.length).toBeGreaterThan(0);
    expect({ ...priced, estimate: undefined }).toEqual({ ...plain, estimate: undefined });
    load(true, { currency: 'TRY', surfaceLines: [], lines: [], configuredLines: [], vendors: [], total: 0, itemCount: 0, unpriced: [] } as CostSummary);
    render();
    expect(group()).toBeNull();
  });
});
