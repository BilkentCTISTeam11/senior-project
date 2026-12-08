// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SPOT_PRODUCT_ID } from '@keyif/scene-engine';
import { emptyScene, rectangularRoomPolygon, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import i18n from '../../i18n';
import { useEditorStore } from '../editor.store';
import { loadScene, product } from '../recessTestKit';
import { RoomSheet } from './StyleSheets';

vi.mock('../../lib/device', () => ({ deviceTier: () => 'desktop', isTouchFirst: () => false }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * S1-03b (L3 + owner 2026-12-08): the Lighting sheet once no lamp is a light object in the live view. No light-quality switch, no "glow
 * only" badge or light-slot hint, no "priority shadow source" picker (its stored `lighting.fixtureItemId` is kept untouched); on/off and
 * dimming stay; a spot's beam/optic choices carry the "used by the render and light baking" note.
 */
const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(6, 5),
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
const spot = (id: string, name: string) =>
  product(id, { name, anchorType: 'CEILING', allowedAnchors: ['CEILING'], fixtureType: 'SPOT', categorySlug: 'spot', width: 0.1, depth: 0.1, height: 0.035 });
const itemOf = (id: string, productId: string, x: number): PlacedItem => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x, y: 2.6, z: 0.5 + (x % 1) },
  rotationY: 0,
  anchor: 'CEILING',
  origin: 'MANUAL',
});

let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
beforeEach(async () => {
  await i18n.changeLanguage('tr');
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('min-width: 768px'), addEventListener() {}, removeEventListener() {} }));
  // Eight spots (more than the old 6 light slots) and a stored priority lamp from an older design.
  const items = Array.from({ length: 8 }, (_, i) => itemOf(`s${i}`, i === 0 ? DEFAULT_SPOT_PRODUCT_ID : 'plain-spot', 0.6 + i * 0.6));
  loadScene(
    { ...emptyScene('r'), items, lighting: { ...emptyScene('r').lighting, fixtureItemId: 's3' } },
    [spot(DEFAULT_SPOT_PRODUCT_ID, 'Spec Spot'), spot('plain-spot', 'Plain Spot')],
    room,
  );
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <RoomSheet tab="lighting" onClose={() => {}} />
      </QueryClientProvider>,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  client.clear();
  vi.unstubAllGlobals();
});

describe('S1-03b Lighting sheet', () => {
  it('has no priority shadow source picker, light-quality switch, "glow only" badge or light-slot hint', () => {
    const text = host.textContent ?? '';
    expect(text).not.toContain('Öncelikli gölge kaynağı');
    expect(text).not.toContain('Gölge oluşturur');
    expect(text).not.toContain('sadece parlıyor');
    expect(text).not.toContain('Gerçekçi panel ışığı');
    expect(host.querySelector('[data-testid="light-quality"]')).toBeNull();
    expect(host.querySelector('[data-testid="glow-only-badge"]')).toBeNull();
    expect(host.querySelector('[data-testid="lamp-priority-hint"]')).toBeNull();
    expect(i18n.exists('editor.priorityShadowSource')).toBe(false);
    expect(i18n.exists('editor.noFixtureLight')).toBe(false);
    expect('setFixture' in useEditorStore.getState()).toBe(false);
  });

  it('keeps on/off and dimming for every lamp, past the old 6 slots; the spec spot carries the render-only note', () => {
    expect(host.querySelectorAll('[role="switch"][aria-label$="ışığı aç/kapat"]')).toHaveLength(8);
    expect(host.querySelectorAll('input[type="range"][aria-label$="parlaklığı"]')).toHaveLength(8);
    const notes = host.querySelectorAll('[data-testid="render-only-note"]');
    // S7-02 (Işık-2): every lighting fixture now has light profile controls under the render-only note.
    expect(notes).toHaveLength(8);
    expect(notes[0]!.textContent).toBe('Render ve ışık pişirmede kullanılır');
  });

  it('switching a lamp keeps the stored fixtureItemId as it is', () => {
    const toggle = host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Plain Spot ışığı aç/kapat"]')!;
    act(() => toggle.click());
    expect(useEditorStore.getState().scene!.lighting.fixtureItemId).toBe('s3');
    expect(useEditorStore.getState().scene!.lighting.fixtures?.some((f) => f.on === false)).toBe(true);
  });
});
