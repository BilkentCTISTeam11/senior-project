// @vitest-environment jsdom
/** S5: a cost line whose product is a display product (from the editor batch) shows the display-only badge. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CostSummary } from '@keyif/scene-engine';
import i18n from '../../i18n';
import { useEditorStore } from '../editor.store';
import { lineCatalog, lineProducts, PERF_RUNS_ROOM, perfRunsScene } from '../three/cabinetTestKit';
import { CostSheet } from './CostSheet';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('CostSheet display-only lines (S5)', () => {
  let root: Root;
  let container: HTMLDivElement;
  const load = (display: boolean, indicative: boolean) => {
    const products = lineProducts();
    const [first, second] = [products[0]!, products[1]!];
    first.displayOnly = display;
    first.priceIndicative = indicative;
    second.priceIndicative = indicative;
    const stored: CostSummary = {
      currency: 'TRY',
      surfaceLines: [],
      configuredLines: [],
      lines: [
        { itemId: 'a', productId: first.id, name: 'ABO', variantName: null, unitPrice: 100, vendorId: 'v' },
        { itemId: 'b', productId: second.id, name: 'Other', variantName: null, unitPrice: 200, vendorId: 'v' },
      ],
      vendors: [{ vendorId: 'v', vendorSlug: 'v', companyName: 'V', itemCount: 2, subtotal: 300 }],
      total: 300,
      itemCount: 2,
      unpriced: [],
    } as CostSummary;
    useEditorStore.getState().load({
      designId: 'd', roomId: 'perf-room', name: 'D', version: 1, room: PERF_RUNS_ROOM, scene: perfRunsScene(),
      products, templates: lineCatalog(), customFurnitureEnabled: false, readOnly: true, publicCost: stored,
    });
  };
  const lines = () => [...container.querySelectorAll('[data-testid="cost-line"]')];
  const render = () => act(() => root.render(<MemoryRouter><CostSheet onClose={() => {}} /></MemoryRouter>));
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

  it('shows the badge (not "Tahmini") on the display product line only', () => {
    load(true, true);
    render();
    const [abo, other] = lines();
    expect(abo!.querySelector('[data-testid="display-only"]')?.textContent).toContain('Gösterim ürünü');
    expect(abo!.querySelector('[data-testid="price-indicative"]')).toBeNull();
    expect(other!.querySelector('[data-testid="display-only"]')).toBeNull();
    expect(other!.querySelector('[data-testid="price-indicative"]')).not.toBeNull();
  });

  it('shows no badge on ordinary lines', () => {
    load(false, false);
    render();
    expect(container.querySelector('[data-testid="display-only"]')).toBeNull();
  });
});
