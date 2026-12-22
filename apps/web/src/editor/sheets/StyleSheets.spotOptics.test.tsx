// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SPOT_PRODUCT_ID, LIGHT_TYPE_ALLOWED_PROFILES } from '@keyif/scene-engine';
import { emptyScene, rectangularRoomPolygon, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import i18n from '../../i18n';
import { useEditorStore } from '../editor.store';
import { loadScene, product } from '../recessTestKit';
import { RoomSheet } from './StyleSheets';

vi.mock('../../lib/device', () => ({ deviceTier: () => 'desktop', isTouchFirst: () => false }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

const spot = (id: string, name: string, extra: Record<string, unknown> = {}) =>
  product(id, {
    name,
    anchorType: 'CEILING',
    allowedAnchors: ['CEILING'],
    fixtureType: 'SPOT',
    categorySlug: 'spot',
    width: 0.1,
    depth: 0.1,
    height: 0.035,
    ...extra,
  });

const itemOf = (id: string, productId: string, x: number): PlacedItem => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x, y: 2.6, z: 2.5 },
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
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  client.clear();
  vi.unstubAllGlobals();
});

function mountLighting(items: PlacedItem[], prods: ReturnType<typeof product>[]) {
  loadScene({ ...emptyScene('r'), items }, prods, room);
  act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <RoomSheet tab="lighting" onClose={() => {}} />
      </QueryClientProvider>,
    ),
  );
}

describe('S7-02 Lighting sheet unified light profile controls', () => {
  it('offers only allowed profiles for a spot and writes profileId (clearing legacy beam/optic)', () => {
    mountLighting([itemOf('s1', DEFAULT_SPOT_PRODUCT_ID, 0.5)], [spot(DEFAULT_SPOT_PRODUCT_ID, 'Spec Spot')]);
    const section = [...host.querySelectorAll('section')].find((s) => s.textContent?.includes('Spec Spot'))!;
    const profileBtns = [...section.querySelectorAll<HTMLButtonElement>('button[data-profile-id]')];
    expect(profileBtns.map((b) => b.dataset.profileId)).toEqual([...LIGHT_TYPE_ALLOWED_PROFILES.spot]);

    act(() => section.querySelector<HTMLButtonElement>('button[data-profile-id="spot-24"]')!.click());
    const saved = useEditorStore.getState().scene!.lighting.fixtures?.find((f) => f.itemId === 's1');
    expect(saved?.profileId).toBe('spot-24');
    expect(saved?.beam).toBeUndefined();
    expect(saved?.optic).toBeUndefined();
  });

  it('offers 3000 K in non-spec fixture CCT chips alongside preset, warm, neutral and cool', () => {
    mountLighting([itemOf('s2', 'plain-spot', 1.5)], [spot('plain-spot', 'Plain Spot')]);
    const cctGroup = host.querySelector('[role="group"][aria-labelledby^="cct-"]')!;
    const labels = [...cctGroup.querySelectorAll('button')].map((b) => b.textContent);
    expect(labels).toEqual(['Ürün veya profil', 'Sıcak 2700 K', '3000 K', 'Nötr 4000 K', 'Soğuk 5500 K', '6500 K']);
  });
});
