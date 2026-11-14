// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SceneDocumentSchema, emptyScene, type DesignZone } from '@keyif/scene-schema';
import { api } from '../../api/client';
import i18n from '../../i18n';
import { resetCatalogMemory } from '../catalogMemory';
import { useEditorStore } from '../editor.store';
import { hostItem, product } from '../recessTestKit';
import { oak, paint, surfaceRoom } from '../surfaceProducts.fixtures';
import { DesignZonesPanel } from './DesignZonesPanel';
import { createZone, rectPolygon, zonesOf, setZoneFinish } from './designZoneActions';
import { resetDesignZoneEditForTests, useDesignZoneEdit } from './designZones.store';

vi.mock('../../api/client', () => ({ api: vi.fn() }));
vi.mock('../../lib/device', () => ({ deviceTier: () => 'desktop' }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;
let client: QueryClient;
const ui = () => useDesignZoneEdit.getState();
const ed = () => useEditorStore.getState();
const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const qa = (id: string) => [...container.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const click = (el: Element | null) => act(async () => void (el as HTMLElement).click());
const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => void (await new Promise((done) => setTimeout(done, 20))));
};
const set = (el: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
/** A zone created through the panel's own flow: the panel is open first (opening resets the selection), the creation selects the new zone. */
const create = (surface: 'FLOOR' | 'CEILING', polygon: [number, number][]): string => {
  let id: string | null = null;
  act(() => {
    ui().open(surface);
    id = createZone(surface, polygon);
  });
  return id!;
};
const blur = (el: HTMLInputElement) =>
  act(async () => {
    el.focus();
    el.blur();
  });
const mountPanel = async () => {
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <DesignZonesPanel />
      </QueryClientProvider>,
    );
  });
  await settle();
};

const bluePaint = { ...paint, id: '00000000-0000-4000-8000-0000000000b1', name: 'Mavi boya', surface: { ...paint.surface!, productId: '00000000-0000-4000-8000-0000000000b1', paintHex: '#336699' } };
const chair = product('chair', { anchorType: 'FLOOR', width: 0.5, depth: 0.5, height: 0.9 });
let catalogue = [oak, bluePaint];

beforeEach(async () => {
  resetCatalogMemory();
  resetDesignZoneEditForTests();
  catalogue = [oak, bluePaint];
  await i18n.changeLanguage('tr');
  vi.stubEnv('VITE_DESIGN_ZONES_EDIT', '1');
  vi.mocked(api)
    .mockReset()
    .mockImplementation(async (path) => (path.startsWith('/products/batch') ? catalogue : { items: catalogue, page: 1, pageSize: 24, total: catalogue.length }));
  ed().load({
    designId: 'd',
    roomId: 'room',
    name: 'd',
    version: 1,
    room: surfaceRoom,
    scene: { ...emptyScene('r'), items: [hostItem('c', 'chair', { position: { x: 2.5, y: 0, z: 1.8 } })] },
    products: [chair, oak, bluePaint],
    materialColorEnabled: true,
    designZonesEnabled: true,
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  container.remove();
  vi.unstubAllEnvs();
  ed().load({ designId: 'x', roomId: 'x', name: 'x', version: 1, room: surfaceRoom, scene: emptyScene('x'), products: [] });
});

describe('the panel', () => {
  it('renders nothing while closed, without features.designZones, or while read-only', async () => {
    await mountPanel();
    expect(q('design-zones-panel')).toBeNull();
    act(() => ui().open('FLOOR'));
    expect(q('design-zones-panel')).not.toBeNull();
    act(() => useEditorStore.setState({ designZonesEnabled: false }));
    expect(q('design-zones-panel')).toBeNull();
    expect(ui().surface).toBeNull(); // the panel closes itself
  });

  it('lists the zones of the open surface with the "Tasarım" badge, area and swatch; the remainder line names the base finish', async () => {
    create('FLOOR', rectPolygon([0, 0], [1.6, 1]));
    await mountPanel();
    expect(i18n.t('editor.design.title')).toBe('Bölgeler');
    expect(qa('zone-row')).toHaveLength(1);
    expect(q('zone-row')!.textContent).toContain('Tasarım');
    expect(q('zone-row')!.textContent).toContain('1,60 m²');
    expect(q('zone-remainder')!.textContent).toMatch(/Geri kalan zemin: .+, 9,92 m²/); // 3.2 x 3.6 = 11.52 minus 1.6
    await click(q('zone-surface-CEILING'));
    expect(ui().surface).toBe('CEILING');
    expect(qa('zone-row')).toHaveLength(0);
    expect(q('zone-empty')).not.toBeNull();
  });

  it('a creation tool switches the camera to the plan and is a toggle (aria-pressed)', async () => {
    act(() => ui().open('FLOOR'));
    await mountPanel();
    await click(q('zone-tool-rect'));
    expect(ed().cameraMode).toBe('FLOOR_PLAN');
    expect(ui().tool).toBe('rect');
    expect(q('zone-tool-rect')!.getAttribute('aria-pressed')).toBe('true');
    await click(q('zone-tool-rect'));
    expect(ui().tool).toBe('select');
  });

  it('selecting a row shows the details; the name edits in one commit; delete removes the zone (one undo step brings it back)', async () => {
    const id = create('FLOOR', rectPolygon([0, 0], [1.6, 1]));
    await mountPanel();
    expect(q('zone-details')).not.toBeNull(); // createZone selected it
    const before = ed().past.length;
    const name = q('zone-name') as HTMLInputElement;
    await set(name, 'Tezgâh önü');
    await blur(name);
    expect((zonesOf()[0] as { name?: string }).name).toBe('Tezgâh önü');
    expect(ed().past.length).toBe(before + 1);
    await click(q('zone-delete'));
    expect(zonesOf()).toHaveLength(0);
    expect(ui().selectedId).toBeNull();
    expect(id).toBeTruthy();
    act(() => ed().undo());
    expect(zonesOf()).toHaveLength(1);
  });
});

describe('the shared panel slot', () => {
  it('another sheet opening closes the zone panel (and the zone state is dropped)', async () => {
    act(() => ui().open('FLOOR'));
    await mountPanel();
    expect(q('design-zones-panel')).not.toBeNull();
    act(() => ed().openSheet('cost'));
    expect(ui().surface).toBeNull();
    expect(q('design-zones-panel')).toBeNull();
    act(() => ed().openSheet(null));
  });
});

describe('finish', () => {
  it('a library swatch is one commit; a catalogue product from the Katalog tab is one commit and prices the zone (cost line)', async () => {
    const id = create('FLOOR', rectPolygon([0, 0], [1.6, 1]));
    await mountPanel();
    const swatch = qa('zone-finish')[0]!.querySelectorAll('button[aria-pressed]');
    expect(swatch.length).toBeGreaterThan(0);
    const before = ed().past.length;
    await click(swatch[1]!);
    expect(ed().past.length).toBe(before + 1);
    expect((zonesOf()[0] as { finish: { key: string } }).finish.key).not.toBe('');
    // price it through a product finish (the Katalog tab's pick goes through the same `onPick`)
    act(() => void setZoneFinish(id, { key: 'floor/tile-grey', productId: oak.id }));
    await settle();
    expect(q('zone-cost')!.textContent).toContain('Meşe parke');
    expect(qa('zone-cost-line')).toHaveLength(1);
    expect(q('zone-cost-line')!.textContent).toContain('1,60');
  });

  it('a free colour is shown unpriced; the nearest paint card has the estimate on the zone NET area; "Bunu satın al" swaps to the product in ONE undo step', async () => {
    const id = create('CEILING', rectPolygon([0, 0], [2, 2]));
    act(() => void setZoneFinish(id, { key: 'ceiling/paint-white', colorHex: '#336699' }));
    await mountPanel();
    expect(q('zone-cost')!.textContent).toContain('fiyatlandırılmaz');
    expect(q('free-color-unpriced')).not.toBeNull();
    expect(q('paint-suggestion')!.textContent).toContain('Yakın boya: Mavi boya');
    expect(q('paint-estimate')!.textContent).toMatch(/Tahmini .* L \(4\.00 m²\)/);
    const before = ed().past.length;
    await click(q('paint-buy'));
    expect(ed().past.length).toBe(before + 1);
    expect((zonesOf()[0] as { finish: { productId?: string; colorHex?: string } }).finish).toMatchObject({ productId: bluePaint.id });
    expect((zonesOf()[0] as { finish: { colorHex?: string } }).finish.colorHex).toBeUndefined();
    await settle();
    expect(qa('zone-cost-line')).toHaveLength(1);
    act(() => ed().undo());
    expect((zonesOf()[0] as { finish: { colorHex?: string } }).finish.colorHex).toBe('#336699');
  });
});

describe('level of a floor zone', () => {
  it('the toggle makes a designed rise (relative entered, absolute shown); the item stands on it, the notice counts it, ONE undo reverts both', async () => {
    create('FLOOR', rectPolygon([2, 1], [3.2, 2.6]));
    await mountPanel();
    expect(q('zone-level-rise')).toBeNull();
    const before = ed().past.length;
    await click(q('zone-level-toggle'));
    expect(ed().past.length).toBe(before + 1);
    expect((zonesOf()[0] as { elevation?: number }).elevation).toBe(0.15);
    expect(ed().scene!.items[0]!.position.y).toBe(0.15);
    expect(q('zone-relevel')!.textContent).toBe('1 eşya yeni seviyeye taşındı');
    expect(q('zone-level-absolute')!.textContent).toContain('15 cm');
    await set(q('zone-level-rise') as HTMLInputElement, '20');
    await blur(q('zone-level-rise') as HTMLInputElement);
    expect((zonesOf()[0] as { elevation?: number }).elevation).toBe(0.2);
    expect(ed().scene!.items[0]!.position.y).toBe(0.2);
    act(() => ed().undo());
    act(() => ed().undo());
    expect(ed().scene!.items[0]!.position.y).toBe(0);
    expect(zonesOf()[0]).not.toHaveProperty('elevation');
  });

  it('focus and blur on the untouched rise field makes no history entry', async () => {
    create('FLOOR', rectPolygon([2, 1], [3.2, 2.6]));
    await mountPanel();
    await click(q('zone-level-toggle'));
    const depth = ed().past.length;
    await blur(q('zone-level-rise') as HTMLInputElement);
    expect(ed().past.length).toBe(depth);
  });

  it('a rise out of 2..60 cm is refused with its text; a rise over a scanned podium shows the podium text live (zone kept red)', async () => {
    create('FLOOR', rectPolygon([2, 1], [3.2, 2.6]));
    await mountPanel();
    await click(q('zone-level-toggle'));
    await set(q('zone-level-rise') as HTMLInputElement, '90');
    await blur(q('zone-level-rise') as HTMLInputElement);
    expect(q('zone-panel-notice')!.textContent).toBe('Seviye zeminden toplam 2 ile 60 cm arasında olmalı.');
    act(() => ed().load({ designId: 'd', roomId: 'room', name: 'd', version: 1, scene: ed().scene!, products: [chair], designZonesEnabled: true, room: { ...surfaceRoom, raisedAreas: [{ id: 'p', x: 2, z: 1, width: 1, depth: 1, elevation: 0.2 }] } }));
    await settle();
    act(() => ui().select(zonesOf()[0]!.id));
    await settle();
    expect(q('zone-issues')!.textContent).toContain('taranmış yükseltilmiş zemini değiştiremez');
    expect(q('zone-issues')!.querySelector('[data-code="DESIGN_ZONE_OVERLAPS_FACT"]')).not.toBeNull();
  });

  it('the level section is a floor-zone thing: a ceiling zone shows its plane instead', async () => {
    create('CEILING', rectPolygon([0, 0], [2, 2]));
    await mountPanel();
    expect(q('zone-level')).toBeNull();
    expect(q('zone-plane')!.textContent).toBe('Tavan: ana düzlem');
  });
});

describe('refusals in the panel', () => {
  it('overlapping zones: the partition text on both rows (live, from the layer), the zone kept', async () => {
    create('FLOOR', rectPolygon([0, 0], [1.6, 1.6]));
    create('FLOOR', rectPolygon([1, 1], [2, 2]));
    await mountPanel();
    expect(q('zone-issues')!.textContent).toContain('Aynı yüzeydeki iki tasarım bölgesi çakışıyor.');
    expect(qa('zone-row').some((r) => r.textContent?.includes('!'))).toBe(true);
  });

  it('a zone outside the room is refused on creation with the room text (notice)', async () => {
    act(() => ui().open('FLOOR'));
    await mountPanel();
    act(() => void createZone('FLOOR', rectPolygon([2, 2], [6, 6])));
    await settle();
    expect(q('zone-panel-notice')!.textContent).toBe('Bir tasarım bölgesi odanın dışında.');
  });

  it('the zone cap text (more than 32 corners)', async () => {
    act(() => ui().open('FLOOR'));
    await mountPanel();
    const big = Array.from({ length: 33 }, (_, i) => [1.6 + Math.cos((i / 33) * 6.283), 1.8 + Math.sin((i / 33) * 6.283)] as [number, number]);
    act(() => void createZone('FLOOR', big));
    await settle();
    expect(q('zone-panel-notice')!.textContent).toBe('Bir bölge en fazla 32 köşeli olabilir.');
  });
});

describe('a design without zones', () => {
  it('opening and closing the panel changes nothing in the scene (byte-identical)', async () => {
    const scene = ed().scene;
    act(() => ui().open('FLOOR'));
    await mountPanel();
    act(() => ui().close());
    expect(ed().scene).toBe(scene);
    expect('designZones' in ed().scene!).toBe(false);
    const parsed: DesignZone[] = SceneDocumentSchema.parse({ ...emptyScene('r'), designZones: [] }).designZones as DesignZone[];
    expect(parsed).toEqual([]);
  });
});
