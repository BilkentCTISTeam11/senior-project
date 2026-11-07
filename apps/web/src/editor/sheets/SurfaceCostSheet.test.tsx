// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import { formatPrice } from '../../catalog/catalog.api';
import { useEditorStore } from '../editor.store';
import { oak, paint, surfaceRoom, surfaceScene } from '../surfaceProducts.fixtures';
import { CostSheet } from './CostSheet';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let container: HTMLDivElement;
beforeEach(async () => {
  await i18n.changeLanguage('tr');
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  useEditorStore
    .getState()
    .load({
      designId: 'd',
      roomId: 'room',
      name: 'd',
      version: 1,
      room: surfaceRoom,
      scene: surfaceScene(),
      products: [oak, paint],
    });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
const render = () =>
  act(() =>
    root.render(
      <MemoryRouter>
        <CostSheet onClose={() => {}} />
      </MemoryRouter>,
    ),
  );

describe('CostSheet surface lines', () => {
  it('renders a floor line, variant, real area, unit price and vendor/grand totals', () => {
    useEditorStore
      .getState()
      .setFloor({ key: 'floor/oak-light', productId: oak.id, variantId: oak.variants[0]!.id });
    render();
    const group = container.querySelector('[aria-label="Zemin, duvar ve tavan"]');
    expect(group?.textContent).toContain('Zemin');
    expect(group?.textContent).toContain('Meşe parke · Koyu');
    expect(group?.textContent).toContain('11,52 m²');
    expect(group?.textContent).toContain(`${formatPrice(200)}/m²`);
    expect(group?.textContent).toContain(formatPrice(2304));
    expect(container.textContent?.split(formatPrice(2304)).length).toBe(4); // line, vendor subtotal, total
  });
  it('renders wall numbers and litre quantity without changing item counts', () => {
    const s = useEditorStore.getState();
    s.setWall({ key: 'wall/paint-white', productId: paint.id }, 0);
    s.setWall({ key: 'wall/paint-white', productId: paint.id }, 2);
    render();
    const group = container.querySelector('[aria-label="Zemin, duvar ve tavan"]');
    expect(group?.textContent).toContain('Duvar 1, 3');
    expect(group?.textContent).toContain('3,2 L');
    expect(group?.textContent).toContain(`${formatPrice(330)}/L`);
    expect(group?.textContent).toContain(formatPrice(1056));
    expect(useEditorStore.getState().scene!.items).toEqual([]);
  });
  it('marks an importer-bound vendor\'s lines "Tahmini" (CV2-16b1a)', () => {
    const s = useEditorStore.getState();
    s.setWall({ key: 'wall/paint-white', productId: paint.id }, 0);
    render();
    expect(container.querySelector('[data-testid="surface-cost-line"] [data-testid="price-indicative"]')).toBeNull();
    act(() => useEditorStore.getState().addProducts([{ ...paint, priceIndicative: true }]));
    const badge = container.querySelector('[data-testid="surface-cost-line"] [data-testid="price-indicative"]');
    expect(badge?.textContent).toContain('Tahmini');
  });
  it('leaves legacy costs unchanged and reports an unavailable surface as unpriced', () => {
    render();
    expect(container.querySelector('[aria-label="Zemin, duvar ve tavan"]')).toBeNull();
    expect(container.textContent).toContain(formatPrice(0));
    act(() => {
      useEditorStore.getState().addProducts([{ ...oak, available: false }]);
      useEditorStore.getState().setFloor({ key: 'floor/oak-light', productId: oak.id });
    });
    expect(container.querySelector('[aria-label="Zemin, duvar ve tavan"]')).toBeNull();
    expect(container.textContent).toContain(i18n.t('editor.unpriced', { count: 1 }));
    expect(container.textContent).toContain(formatPrice(0));
  });
  describe('waste allowance (CV2-18)', () => {
    const floorOnly = (over: Record<string, unknown>) => {
      act(() =>
        useEditorStore.getState().addProducts([
          { ...oak, categorySlug: 'fayans', surface: { ...oak.surface!, ...over } },
        ]),
      );
      useEditorStore.getState().setFloor({ key: 'floor/oak-light', productId: oak.id });
      render();
      return container.querySelector('[aria-label="Zemin, duvar ve tavan"]');
    };
    it('shows net, percent and billed m² and bills the gross quantity', () => {
      const group = floorOnly({});
      expect(group?.textContent).toContain('Net 11,52 m² + %10 fire payı = 12,68 m²');
      expect(group?.textContent).toContain(formatPrice(2282));
      expect(group?.textContent).toContain('Fire payı; kesim ve kırılma');
    });
    it('shows boxes when the product has a pack size', () => {
      const group = floorOnly({ packM2: 1.2 });
      expect(group?.textContent).toContain('Net 11,52 m² + %10 fire payı → 11 kutu (13,20 m²)');
    });
    it('tooltip names the source: category default, then vendor override', () => {
      let group = floorOnly({});
      expect(group?.querySelector('[data-testid="surface-cost-waste"]')?.getAttribute('title')).toBe('Kategori varsayılanı');
      expect(group?.querySelector('[data-testid="surface-cost-waste"] .sr-only')?.textContent).toBe(' (Kategori varsayılanı)');
      act(() => root.unmount());
      root = createRoot(container);
      group = floorOnly({ wastePct: 5 });
      expect(group?.querySelector('[data-testid="surface-cost-waste"]')?.getAttribute('title')).toBe(
        'Satıcının belirlediği fire payı',
      );
    });
    it('a legacy payload without a category slug is priced without waste (explicit, typed fallback)', () => {
      act(() =>
        useEditorStore.getState().addProducts([{ ...oak, categorySlug: undefined, surface: { ...oak.surface!, wastePct: null } }]),
      );
      useEditorStore.getState().setFloor({ key: 'floor/oak-light', productId: oak.id });
      render();
      const group = container.querySelector('[aria-label="Zemin, duvar ve tavan"]');
      expect(group?.textContent).not.toContain('fire payı');
      expect(group?.textContent).toContain('11,52 m²');
    });
    it('a legacy stored publicCost line without wastePct renders as before', () => {
      useEditorStore.setState({
        publicCost: {
          currency: 'TRY',
          surfaceLines: [
            {
              target: 'FLOOR', wallIndexes: [], productId: oak.id, name: 'Meşe parke', variantName: null, area: 8,
              quantity: 8, unit: 'M2', unitPrice: 100, total: 800, vendorId: oak.vendor.id,
            },
          ],
          lines: [], configuredLines: [], runLines: [], unpriced: [], itemCount: 0, total: 800,
          vendors: [{ vendorId: oak.vendor.id, vendorSlug: oak.vendor.slug, companyName: oak.vendor.companyName, itemCount: 0, subtotal: 800 }],
        },
      } as never);
      render();
      const group = container.querySelector('[aria-label="Zemin, duvar ve tavan"]');
      expect(group?.textContent).toContain('8,00 m²');
      expect(group?.textContent).not.toContain('fire payı');
      expect(container.querySelector('[data-testid="surface-cost-waste"]')).toBeNull();
    });
    it('renders a zero-waste line and paint exactly as before', () => {
      const group = floorOnly({ wastePct: 0 });
      expect(group?.textContent).not.toContain('fire payı');
      expect(group?.textContent).toContain('11,52 m²');
    });
  });
});
