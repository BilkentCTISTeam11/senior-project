// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { rectangularRoomPolygon, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import { member } from '../../catalog/family.fixtures';
import { type ProductFamilyDetail } from '../../catalog/family';
import { testI18n } from '../../test-i18n';
import { type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { FamilyOptionsSection } from './FamilyOptionsSection';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  fetchProductsBatch: vi.fn(),
  family: { isPending: false, isError: false, data: null as unknown, refetch: vi.fn() },
  familyFor: vi.fn(),
}));
vi.mock('../editor.api', () => ({
  fetchProductsBatch: mocks.fetchProductsBatch,
  useProductFamily: (id: string) => {
    mocks.familyFor(id);
    return mocks.family;
  },
}));

const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
const editorProduct = (id: string, over: Partial<EditorProduct> = {}): EditorProduct => ({
  displayOnly: false,
  id,
  slug: id,
  name: id,
  price: 1000,
  currency: 'TRY',
  width: 1,
  depth: 0.5,
  height: 0.8,
  anchorType: 'FLOOR',
  allowedAnchors: ['FLOOR'],
  categorySlug: 'kanepe',
  fixtureType: 'NONE',
  thumbnailUrl: null,
  available: true,
  vendor: { id: 'v', slug: 'v', companyName: 'V' },
  variants: [],
  asset: { id: id, version: 1, tier: 'T', glbUrl: 'https://x/y.glb' },
  currentValidatedAsset: { id: id, version: 1, tier: 'T', glbUrl: 'https://x/y.glb' },
  assetVersions: [],
  familyId: 'fam',
  familyAxis: 'COLOUR',
  familyMemberCount: 4,
  ...over,
});
const current = editorProduct('a');
const placed: PlacedItem = {
  id: 'item',
  productId: 'a',
  variantId: null,
  assetVersion: 1,
  position: { x: 2, y: 0, z: 1.5 },
  rotationY: 0,
  anchor: 'FLOOR',
  origin: 'MANUAL',
};
const fam = (members: ReturnType<typeof member>[]): ProductFamilyDetail => ({
  id: 'fam',
  axis: 'COLOUR',
  members,
});

let root: Root;
let host: HTMLDivElement;
async function render(item = placed) {
  const i18n = await testI18n('tr');
  await act(async () =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <FamilyOptionsSection item={item} product={current} />
      </I18nextProvider>,
    ),
  );
}
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  mocks.fetchProductsBatch.mockReset();
  mocks.familyFor.mockClear();
  mocks.family = { isPending: false, isError: false, data: null, refetch: vi.fn() };
  useEditorStore.setState({
    room,
    scene: {
      schemaVersion: 1,
      roomId: 'r',
      items: [placed],
      floor: { key: 'f' },
      defaultWall: { key: 'w' },
      walls: [],
      openings: [],
      lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
    } as never,
    products: { a: current },
    past: [],
    future: [],
    validationBaseline: new Map(),
    surfaceValidationBaseline: new Map(),
    readOnly: false,
    placementNotice: null,
    sheet: 'variant',
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
const radio = (label: string) =>
  host.querySelector<HTMLElement>(`[role="radio"][aria-label="${label}"]`)!;

it('reads the family lazily for the placed product, with a loading state, then lists the options', async () => {
  mocks.family = { isPending: true, isError: false, data: null, refetch: vi.fn() };
  await render();
  expect(mocks.familyFor).toHaveBeenCalledWith('a');
  expect(host.textContent).toContain('Seçenekler yükleniyor…');
  mocks.family = {
    isPending: false,
    isError: false,
    refetch: vi.fn(),
    data: fam([
      member({ productId: 'a', slug: 'a', label: 'Gri', selected: true }),
      member({ productId: 'b', slug: 'b', label: 'Bej' }),
    ]),
  };
  await render();
  expect(host.querySelector('[role="radiogroup"]')).not.toBeNull();
  expect(host.textContent).toContain('Model seçenekleri');
});

it('shows a retry on a failed load', async () => {
  mocks.family = { isPending: false, isError: true, data: null, refetch: vi.fn() };
  await render();
  expect(host.querySelector('[role="alert"]')!.textContent).toContain('Seçenekler yüklenemedi.');
  await act(async () =>
    [...host.querySelectorAll('button')].find((b) => b.textContent === 'Tekrar dene')!.click(),
  );
  expect(mocks.family.refetch).toHaveBeenCalled();
});

it('shows each option state: normal, in place, re-mount, and disabled with an announced reason', async () => {
  const wallItem: PlacedItem = {
    ...placed,
    anchor: 'WALL',
    wallIndex: 0,
    position: { x: 2, y: 1, z: 0.25 },
  };
  useEditorStore.setState({ scene: { ...useEditorStore.getState().scene!, items: [wallItem] } });
  mocks.family = {
    isPending: false,
    isError: false,
    refetch: vi.fn(),
    data: fam([
      member({
        productId: 'a',
        slug: 'a',
        label: 'Gri',
        selected: true,
        anchorType: 'WALL',
        allowedAnchors: ['WALL'],
      }),
      member({
        productId: 'same',
        slug: 'same',
        label: 'Siyah',
        anchorType: 'WALL',
        allowedAnchors: ['WALL'],
      }),
      member({
        productId: 'inplace',
        slug: 'inplace',
        label: 'Zemin',
        anchorType: 'FLOOR',
        allowedAnchors: ['FLOOR', 'WALL'],
        depth: 0.3,
      }),
      member({
        productId: 'floor',
        slug: 'floor',
        label: 'Ayaklı',
        anchorType: 'FLOOR',
        allowedAnchors: ['FLOOR'],
      }),
      member({ productId: 'gone', slug: 'gone', label: 'Eski', available: false }),
      member({ productId: 'nomodel', slug: 'nomodel', label: 'Modelsiz', has3d: false }),
      member({
        productId: 'ceiling',
        slug: 'ceiling',
        label: 'Tavan',
        anchorType: 'CEILING',
        allowedAnchors: ['CEILING'],
      }),
    ]),
  };
  await render(wallItem);
  const note = (label: string) =>
    document.getElementById(radio(label).getAttribute('aria-describedby') ?? '')?.textContent ?? '';
  expect(radio('Siyah').getAttribute('aria-disabled')).toBeNull();
  expect(note('Siyah')).not.toContain('yerinde');
  expect(note('Zemin')).toContain('yerinde değişir');
  expect(note('Ayaklı')).toContain('yere iner');
  expect(radio('Eski').getAttribute('aria-disabled')).toBe('true');
  expect(note('Eski')).toContain('Bu seçenek şu an satışta değil.');
  expect(radio('Modelsiz').getAttribute('aria-disabled')).toBe('true');
  expect(note('Modelsiz')).toContain('Bu seçeneğin 3D modeli yok.');
  expect(radio('Tavan').getAttribute('aria-disabled')).toBe('true');
  expect(note('Tavan')).toContain('katalogdan ekleyin');
});

it('announces the wall guard on a wall item: a deep floor sibling that also allows the wall is disabled', async () => {
  const wallItem: PlacedItem = {
    ...placed,
    anchor: 'WALL',
    wallIndex: 0,
    position: { x: 2, y: 1, z: 0.25 },
  };
  useEditorStore.setState({ scene: { ...useEditorStore.getState().scene!, items: [wallItem] } });
  mocks.family = {
    isPending: false,
    isError: false,
    refetch: vi.fn(),
    data: fam([
      member({ productId: 'a', slug: 'a', label: 'Gri', selected: true }),
      member({
        productId: 'deep',
        slug: 'deep',
        label: 'Derin',
        anchorType: 'FLOOR',
        allowedAnchors: ['FLOOR', 'WALL'],
        depth: 0.9,
      }),
    ]),
  };
  await render(wallItem);
  expect(radio('Derin').getAttribute('aria-disabled')).toBe('true');
  expect(
    document.getElementById(radio('Derin').getAttribute('aria-describedby')!)!.textContent,
  ).toContain('monte edilemeyecek kadar derin');
});

// CV2-23 C0d: a sibling's wall rule reads the lowest ceiling over the sibling's footprint at the item's position.
const tallSibling = () =>
  fam([
    member({ productId: 'a', slug: 'a', label: 'Gri', selected: true }),
    member({
      productId: 'tall',
      slug: 'tall',
      label: 'Boy',
      anchorType: 'FLOOR',
      allowedAnchors: ['FLOOR', 'WALL'],
      width: 1.2,
      depth: 0.1,
      height: 1.5,
    }),
  ]);
const wallItemAt2: PlacedItem = { ...placed, anchor: 'WALL', wallIndex: 0, position: { x: 2, y: 1, z: 0.05 } };
async function renderTall(roomOverride: RoomDocument) {
  useEditorStore.setState({
    room: roomOverride,
    scene: { ...useEditorStore.getState().scene!, items: [wallItemAt2] },
  });
  mocks.family = { isPending: false, isError: false, refetch: vi.fn(), data: tallSibling() };
  await render(wallItemAt2);
}

it('a room without a dropped area is unchanged: a 1.5 m sibling is allowed on the wall', async () => {
  await renderTall(room);
  expect(radio('Boy').getAttribute('aria-disabled')).toBeNull();
});

it('a sibling whose footprint reaches under a dropped area is refused as too tall, though the centre is outside it', async () => {
  await renderTall({ ...room, ceilingAreas: [{ id: 'drop', x: 2.5, z: 0, width: 1.5, depth: 3, elevation: 0.7 }] });
  expect(radio('Boy').getAttribute('aria-disabled')).toBe('true');
  expect(document.getElementById(radio('Boy').getAttribute('aria-describedby')!)!.textContent).toContain('yüksek');
});

it('one tap fetches the present and the chosen product fresh, swaps in one step and closes', async () => {
  mocks.family = {
    isPending: false,
    isError: false,
    refetch: vi.fn(),
    data: fam([
      member({ productId: 'a', slug: 'a', label: 'Gri', selected: true }),
      member({ productId: 'b', slug: 'b', label: 'Bej' }),
    ]),
  };
  mocks.fetchProductsBatch.mockResolvedValue([current, editorProduct('b', { width: 1.1 })]);
  await render();
  await act(async () => radio('Bej').click());
  expect(mocks.fetchProductsBatch).toHaveBeenCalledWith(['a', 'b'], { saved: true });
  expect(useEditorStore.getState().scene!.items[0]!.productId).toBe('b');
  expect(useEditorStore.getState().past).toHaveLength(1);
  expect(useEditorStore.getState().sheet).toBeNull(); // the store closes the variant sheet
});

it('a refused swap shows the reason, changes nothing and keeps the sheet open', async () => {
  mocks.family = {
    isPending: false,
    isError: false,
    refetch: vi.fn(),
    data: fam([
      member({ productId: 'a', slug: 'a', label: 'Gri', selected: true }),
      member({ productId: 'b', slug: 'b', label: 'Bej' }),
    ]),
  };
  // the stale picker said "available"; the fresh fetch says withdrawn
  mocks.fetchProductsBatch.mockResolvedValue([current, editorProduct('b', { available: false })]);
  await render();
  const scene = useEditorStore.getState().scene;
  await act(async () => radio('Bej').click());
  expect(host.querySelector('[role="alert"]')!.textContent).toContain(
    'Bu seçenek şu an satışta değil.',
  );
  expect(useEditorStore.getState().scene).toBe(scene);
  expect(useEditorStore.getState().sheet).toBe('variant');
});

it('reports a network failure without mutating', async () => {
  mocks.family = {
    isPending: false,
    isError: false,
    refetch: vi.fn(),
    data: fam([
      member({ productId: 'a', slug: 'a', label: 'Gri', selected: true }),
      member({ productId: 'b', slug: 'b', label: 'Bej' }),
    ]),
  };
  mocks.fetchProductsBatch.mockRejectedValue(new Error('offline'));
  await render();
  await act(async () => radio('Bej').click());
  expect(host.querySelector('[role="alert"]')!.textContent).toContain('Seçenek değiştirilemedi');
  expect(useEditorStore.getState().past).toHaveLength(0);
});

it('CV2-04g S4: a family with pickerScope EDITOR still lists its options in the variant sheet', async () => {
  mocks.family = {
    isPending: false,
    isError: false,
    refetch: vi.fn(),
    data: {
      ...fam([
        member({ productId: 'a', slug: 'a', label: 'Ø75', selected: true }),
        member({ productId: 'b', slug: 'b', label: 'Ø90' }),
      ]),
      pickerScope: 'EDITOR',
    },
  };
  await render();
  expect(host.querySelector('[role="radiogroup"]')).not.toBeNull();
  expect(radio('Ø90')).not.toBeNull();
});

it('CV2-04g S2b: a swap refused by the ceiling rules shows the clearance numbers in the inline error', async () => {
  mocks.family = {
    isPending: false,
    isError: false,
    refetch: vi.fn(),
    data: fam([
      member({ productId: 'a', slug: 'a', label: 'Gri', selected: true }),
      member({ productId: 'b', slug: 'b', label: 'Bej' }),
    ]),
  };
  mocks.fetchProductsBatch.mockResolvedValue([current, editorProduct('b')]);
  const refuse = vi.fn().mockReturnValue({
    ok: false,
    reason: 'editor.recess.ceiling.clearance',
    params: { need: 12, have: 10 },
  });
  useEditorStore.setState({ swapFamilyMember: refuse as never });
  await render();
  await act(async () => radio('Bej').click());
  expect(host.querySelector('[role="alert"]')!.textContent).toContain(
    '12 cm gerekiyor, burada 10 cm; asma tavan altına koy ya da daha küçük boy seç.',
  );
});
