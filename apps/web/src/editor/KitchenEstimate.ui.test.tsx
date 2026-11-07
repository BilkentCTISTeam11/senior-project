// @vitest-environment jsdom
/** CV3-05a5d: the running-total chip and the CostSheet "Mutfak (tahmini)" group; frozen during a run drag. */
import { Profiler, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CostSummary, ReferencePrice } from '@keyif/scene-engine';
import { RENODA_REFERENCE_CARD_V1, emptyScene } from '@keyif/scene-schema';
import i18n from '../i18n';
import { costOf, costStats } from './costOf';
import { useEditorStore } from './editor.store';
import { KitchenEstimateChip } from './KitchenEstimateChip';
import {
  CostSheet,
  CostSummaryProvider,
  KitchenEstimateGroup,
  useShellCost,
} from './sheets/CostSheet';
import { lineCatalog, lineProducts, PERF_RUNS_ROOM, perfRunsScene } from './three/cabinetTestKit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;
const load = (customFurnitureEnabled: boolean, publicCost?: CostSummary) =>
  useEditorStore.getState().load({
    designId: 'd',
    roomId: 'perf-room',
    name: 'D',
    version: 1,
    room: PERF_RUNS_ROOM,
    scene: perfRunsScene(),
    products: lineProducts(),
    templates: lineCatalog(),
    customFurnitureEnabled,
    ...(publicCost ? { readOnly: true, publicCost } : {}),
  });
const mount = (node: React.ReactNode) =>
  act(() => root.render(<MemoryRouter>{node}</MemoryRouter>));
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
    mount(<KitchenEstimateChip />);
    expect(chip()!.textContent).toMatch(/^\+ Mutfak ~₺[\d.]+–[\d.]+ tahminiKDV dahil$/);
    const name = chip()!.getAttribute('aria-label')!;
    expect(name).toMatch(/^Mutfak tahmini, KDV dahil, yaklaşık [\d.]+ ile [\d.]+ lira arası\./);
    // WCAG 2.5.3: the visible words are in the name.
    for (const word of ['Mutfak', 'tahmini', 'KDV dahil']) expect(name).toContain(word);
    expect(name).not.toMatch(/[–−-]/);
  });

  it('is absent without kitchen modules, with the flag off, and on a shared (public) cost', () => {
    useEditorStore
      .getState()
      .load({
        designId: 'd',
        roomId: 'r',
        name: 'D',
        version: 1,
        room: PERF_RUNS_ROOM,
        scene: emptyScene('r'),
        products: [],
        customFurnitureEnabled: true,
      });
    mount(<KitchenEstimateChip />);
    expect(chip()).toBeNull();
    load(false);
    mount(<KitchenEstimateChip />);
    expect(chip()).toBeNull();
    load(true, {
      currency: 'TRY',
      surfaceLines: [],
      lines: [],
      configuredLines: [],
      vendors: [],
      total: 0,
      itemCount: 0,
      unpriced: [],
    } as CostSummary);
    mount(<KitchenEstimateChip />);
    expect(chip()).toBeNull();
  });

  it('render count: a run drag evaluates no estimate and renders the chip no more; the drop releases once', () => {
    load(true);
    let renders = 0;
    mount(
      <Profiler id="chip" onRender={() => void renders++}>
        <KitchenEstimateChip />
      </Profiler>,
    );
    const settledEvals = costStats.estimates;
    const settledRenders = renders;
    const shown = chip()!.textContent;
    act(() => useEditorStore.setState({ runDrag: {} as never }));
    for (let k = 1; k <= 5; k++) {
      act(() =>
        useEditorStore.setState({
          scene: {
            ...useEditorStore.getState().scene!,
            items: useEditorStore
              .getState()
              .scene!.items.map((i) => ({ ...i, runOffset: (i.runOffset ?? 0) + 0.01 * k })),
          },
        }),
      );
    }
    expect(costStats.estimates).toBe(settledEvals);
    expect(renders).toBe(settledRenders);
    expect(chip()!.textContent).toBe(shown);
    act(() => useEditorStore.setState({ runDrag: null }));
    expect(costStats.estimates).toBeGreaterThan(settledEvals);
  });
});

describe('one cost summary per commit (web review m1)', () => {
  it('the shell computes it once and the chip and the sheet share it', () => {
    function Shell() {
      const cost = useShellCost();
      return (
        <CostSummaryProvider value={cost}>
          <KitchenEstimateChip />
          <CostSheet onClose={() => {}} />
        </CostSummaryProvider>
      );
    }
    load(true);
    const before = costStats.estimates;
    mount(<Shell />);
    expect(costStats.estimates - before).toBe(1);
    expect(chip()).not.toBeNull();
    expect(container.querySelector('[data-testid="cost-estimate"]')).not.toBeNull();
    act(() =>
      useEditorStore.setState({
        scene: {
          ...useEditorStore.getState().scene!,
          items: [...useEditorStore.getState().scene!.items],
        },
      }),
    );
    expect(costStats.estimates - before).toBe(2);
  });
});

describe('read-only views never compute the estimate (web review M1)', () => {
  it('readOnly without a publicCost (a share whose cost is missing) shows no chip, no group and no excluded note', () => {
    useEditorStore.getState().load({
      designId: 'd',
      roomId: 'perf-room',
      name: 'D',
      version: 1,
      room: PERF_RUNS_ROOM,
      scene: perfRunsScene(),
      products: lineProducts(),
      templates: lineCatalog(),
      customFurnitureEnabled: true,
      readOnly: true,
    });
    mount(
      <>
        <KitchenEstimateChip />
        <CostSheet onClose={() => {}} />
      </>,
    );
    expect(chip()).toBeNull();
    expect(container.querySelector('[data-testid="cost-estimate"]')).toBeNull();
    expect(container.querySelector('[data-testid="cost-estimate-excluded"]')).toBeNull();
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
    const lines = [...g.querySelectorAll('[data-testid="cost-estimate-line"]')].map(
      (li) => li.firstElementChild!.textContent!,
    );
    expect(lines.some((l) => /cm$/.test(l))).toBe(true);
    expect(lines.some((l) => /^Tezgâh .*· Dizi \d+, Alt$/.test(l))).toBe(true);
    expect(lines.some((l) => /^Baza .*· Dizi \d+/.test(l))).toBe(true);
    expect(lines.some((l) => /^Korniş .*· Dizi \d+/.test(l))).toBe(true);
    expect(g.querySelector('[data-testid="cost-estimate-range"]')!.textContent).toMatch(
      /yaklaşık ₺[\d.]+ ile ₺[\d.]+ arası/,
    );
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
    expect(
      spoken.filter((x) => /^yaklaşık [\d.]+ lira, KDV dahil, tahmini$/.test(x)).length,
    ).toBeGreaterThan(2);
    expect(
      spoken.some((x) =>
        /^Mutfak toplamı yaklaşık [\d.]+ ile [\d.]+ lira arası, KDV dahil, tahmini$/.test(x),
      ),
    ).toBe(true);
    // The visible twins are hidden from assistive tech, so nothing is read twice.
    for (const node of group()!.querySelectorAll(
      '[data-testid="cost-estimate-line"] > span:last-child > span:first-child',
    ))
      expect(node.getAttribute('aria-hidden')).toBe('true');
  });

  it('English reads "X to Y" and keeps the same structure', async () => {
    await i18n.changeLanguage('en');
    load(true);
    render();
    const spoken = [...group()!.querySelectorAll('.sr-only')].map((n) => n.textContent!);
    expect(
      spoken.some((x) =>
        /^Kitchen total about [\d,]+ to [\d,]+ lira, VAT included, estimate$/.test(x),
      ),
    ).toBe(true);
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
    load(true, {
      currency: 'TRY',
      surfaceLines: [],
      lines: [],
      configuredLines: [],
      vendors: [],
      total: 0,
      itemCount: 0,
      unpriced: [],
    } as CostSummary);
    render();
    expect(group()).toBeNull();
  });

  it('review: the group replaces the quote-only rows, says the grand total excludes it, and has a clean accessible name', () => {
    load(true);
    render();
    expect(container.querySelector('[data-testid="cost-run-lines"]')).toBeNull();
    expect(container.querySelector('[data-testid="cost-estimate-excluded"]')!.textContent).toBe(
      'Genel toplam mutfak tahminini içermez.',
    );
    const g = group()!;
    expect(container.querySelector(`#${g.getAttribute('aria-labelledby')}`)!.textContent).toBe(
      'Mutfak (tahmini)',
    );
    // The measures (length, joints) moved into the priced rows.
    expect(
      [...g.querySelectorAll('[data-testid="cost-estimate-line"]')].some((li) =>
        /\d,\d\d m/.test(li.textContent!),
      ),
    ).toBe(true);
  });

  it('review: a line that rounds to ₺0 reads "Dahil" (spoken "included"), and a module without an item gets a generic name and no width', () => {
    load(true);
    const estimate: ReferencePrice = {
      cardVersion: 'x',
      low: 1000,
      mid: 1000,
      high: 1000,
      lines: [
        { kind: 'cornice', runId: 'nope', kurus: 100 },
        { kind: 'module', itemId: 'ghost', moduleType: 'BASE', kurus: 900 },
      ],
    };
    mount(<KitchenEstimateGroup estimate={estimate} runLines={[]} />);
    const lines = [...container.querySelectorAll('[data-testid="cost-estimate-line"]')];
    expect(lines[0]!.textContent).toContain('Dahil');
    expect(lines[0]!.textContent).not.toContain('₺0');
    expect(lines[0]!.querySelector('.sr-only')!.textContent).toBe('diğer kalemlere dahil, tahmini');
    expect(lines[1]!.firstElementChild!.textContent).toBe('Modül');
    expect(lines[1]!.textContent).not.toMatch(/BASE|0 cm/);
  });
});
