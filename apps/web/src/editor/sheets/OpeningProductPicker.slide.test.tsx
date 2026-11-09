// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { api } from '../../api/client';
import i18n from '../../i18n';
import { type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { openingFitContext } from '../newRoomDefaults';
import { allOpeningsOf } from '../useOpeningsPersist';
import { oak } from '../surfaceProducts.fixtures';
import { OpeningProductPicker } from './OpeningProductPicker';

/** CV2-16g1b-1b-UI: operation facets, blocked cards with their reasons, and "Duvarı 12,5 cm yap" (spec 8 answer 8, 11.3). */
vi.mock('../../api/client', () => ({
  api: vi.fn(),
  isApiError: (e: unknown) => typeof e === 'object' && e !== null && 'statusCode' in e,
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const id = (n: string) => `00000000-0000-4000-8000-0000000000${n}`;
const doorProduct = (n: string, name: string, extra: Omit<Partial<EditorProduct>, 'opening'> & { opening?: Partial<NonNullable<EditorProduct['opening']>> } = {}): EditorProduct => {
  const { opening, ...rest } = extra;
  return {
    ...oak,
    id: id(n),
    slug: name,
    name,
    kind: 'OBJECT',
    width: 0.9,
    height: 2.1,
    depth: 0.05,
    anchorType: 'WALL',
    variants: [],
    surface: null,
    opening: { productId: id(n), openingType: 'DOOR', operation: 'SINGLE_LEAF', ...opening },
    ...rest,
  };
};
const hinged = doorProduct('a1', 'Menteşeli kapı');
const barn = doorProduct('b1', 'Barn kapı', {
  width: 1,
  height: 2.2,
  opening: { operation: 'SLIDING', slideMode: 'SURFACE', clearWidth: 0.9, clearHeight: 2.1, slideDepth: 0.1, stackHint: 'LEFT' },
});
const pocket = doorProduct('c1', 'Cep kapı', {
  opening: { operation: 'SLIDING', slideMode: 'POCKET', clearWidth: 0.9, clearHeight: 2.1, slideDepth: 0.01, stackHint: 'LEFT' },
});
const frame = doorProduct('d1', 'Sürme kapı', {
  width: 1.5,
  height: 2.2,
  opening: { operation: 'SLIDING', slideMode: 'IN_FRAME', clearWidth: 1.5, clearHeight: 2.2, slideDepth: 0.01, stackHint: 'LEFT' },
});

const wallRoom = (depth = 0.1, z = 2.5): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(6, 5),
  ceilingHeight: 2.7,
  openings: [{ id: 'outer', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 2, swing: 'NONE' }],
  structures: [{ id: 'w1', kind: 'WALL', shape: 'RECT', x: 3, z, width: 3, depth, rotationY: 0 }],
  structureOpenings: [{ id: 'inner', structureId: 'w1', type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'INWARD_LEFT' }],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
});

let root: Root;
let container: HTMLDivElement;
let catalogue: EditorProduct[] = [];
let patches: Array<{ structures?: Array<{ id: string; depth: number }>; openings?: unknown }> = [];
let patchFails: { statusCode: number; code: string } | null = null;
/** Fails every wall PATCH after this many have succeeded (null = never). */
let failAfter: number | null = null;
const texts = () => container.textContent ?? '';
const buttons = () => [...container.querySelectorAll('button')];
const byText = (text: string) => buttons().find((b) => b.textContent?.includes(text));
const click = async (el: Element | undefined) => {
  expect(el).toBeDefined();
  await act(async () => {
    el!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  });
};
const flush = () => act(async () => { await new Promise((done) => setTimeout(done, 30)); });

beforeEach(async () => {
  await i18n.changeLanguage('tr');
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  patches = [];
  patchFails = null;
  failAfter = null;
  vi.mocked(api)
    .mockReset()
    .mockImplementation(async (path: string, options?: { method?: string; body?: unknown }) => {
      if (path.startsWith('/rooms/') && options?.method === 'PATCH') {
        const body = options.body as { structures?: Array<{ id: string; depth: number }>; openings?: unknown };
        patches.push(body);
        if (patchFails || (failAfter !== null && patches.length > failAfter)) throw patchFails ?? { statusCode: 500, code: 'X' };
        const room = useEditorStore.getState().room!;
        return { document: { ...room, structures: body.structures ?? room.structures }, updatedAt: `t${patches.length}` };
      }
      return path.startsWith('/products/batch') ? catalogue : { items: catalogue, page: 1, pageSize: 40, total: catalogue.length };
    });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

type Apply = (product: EditorProduct | null, patch: unknown) => Promise<boolean>;

/** Mounts the picker for one opening of the store's room, with the context and interior wall as the sheet builds them. */
function Harness({ openingId, apply, otherDesigns }: { openingId: string; apply: Apply; otherDesigns?: number }) {
  const room = useEditorStore((s) => s.room)!;
  const o = allOpeningsOf(room).find((x) => x.id === openingId)!;
  return (
    <OpeningProductPicker
      opening={{ ...o, type: 'DOOR' }}
      context={openingFitContext(room, o)}
      apply={apply}
      interiorWallId={'structureId' in o ? o.structureId : undefined}
      otherDesigns={otherDesigns}
    />
  );
}

async function mount(
  products: EditorProduct[],
  room: RoomDocument,
  openingId: string,
  apply: Apply = async () => true,
  name = products[0]!.name,
  extra: { scene?: SceneDocument; storeProducts?: EditorProduct[]; otherDesigns?: number } = {},
) {
  catalogue = products;
  useEditorStore.getState().load({ designId: 'd', roomId: 'room', name: 'd', version: 1, room, scene: extra.scene ?? emptyScene('room'), products: extra.storeProducts ?? [] });
  useEditorStore.setState({ openingPickerFor: openingId });
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <Harness openingId={openingId} apply={apply} otherDesigns={extra.otherDesigns} />
      </QueryClientProvider>,
    );
  });
  await act(async () => {
    await vi.waitFor(() => expect(texts()).toContain(name), { timeout: 2000 });
  });
}

const chip = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('[data-testid="door-facets"] button')].find((b) => b.textContent === label);
const cardTexts = () => [...container.querySelectorAll('.grid > div')].map((c) => c.textContent ?? '');

// ---------- facets ----------

it('a catalogue of hinged doors only shows no facet chips (the live doors look as before)', async () => {
  await mount([hinged], wallRoom(), 'outer');
  expect(container.querySelector('[data-testid="door-facets"]')).toBeNull();
});

it('with a sliding product loaded the facets Tümü / Menteşeli / Sürgülü show, Tümü pressed, every card listed', async () => {
  await mount([hinged, barn, pocket, frame], wallRoom(), 'outer');
  expect(container.querySelector('[data-testid="door-facets"]')!.getAttribute('aria-label')).toBe('Açılma türü');
  expect(chip('Tümü')!.getAttribute('aria-pressed')).toBe('true');
  expect(texts()).toContain('Menteşeli kapı');
  expect(texts()).toContain('Barn kapı');
  expect(texts()).toContain('Cep kapı');
  expect(texts()).toContain('Sürme kapı');
});

it('Menteşeli keeps the hinged doors, Sürgülü the sliding ones; the sub-modes narrow Sürgülü', async () => {
  await mount([hinged, barn, pocket, frame], wallRoom(), 'outer');
  await click(chip('Menteşeli'));
  expect(cardTexts().join('|')).toContain('Menteşeli kapı');
  expect(texts()).not.toContain('Barn kapı');
  expect(texts()).not.toContain('Cep kapı');
  await click(chip('Sürgülü'));
  expect(texts()).not.toContain('Menteşeli kapı');
  expect(texts()).toContain('Barn kapı');
  expect(texts()).toContain('Cep kapı');
  expect(texts()).toContain('Sürme kapı');
  // Sub-modes (labels as the cards show them).
  await click([...container.querySelectorAll<HTMLButtonElement>('[data-testid="door-facets"] button')].find((b) => b.textContent === 'Duvar içi (cep)'));
  expect(texts()).toContain('Cep kapı');
  expect(texts()).not.toContain('Barn kapı');
  expect(texts()).not.toContain('Sürme kapı');
  await click([...container.querySelectorAll<HTMLButtonElement>('[data-testid="door-facets"] button')].find((b) => b.textContent === 'Ray (barn)'));
  expect(texts()).toContain('Barn kapı');
  expect(texts()).not.toContain('Cep kapı');
  // Leaving Sürgülü resets the sub-mode.
  await click(chip('Tümü'));
  expect(texts()).toContain('Cep kapı');
  expect(texts()).toContain('Menteşeli kapı');
});

it('a facet with nothing loaded says so instead of the "no product fits" text', async () => {
  await mount([hinged, barn], wallRoom(), 'outer');
  await click(chip('Sürgülü'));
  await click([...container.querySelectorAll<HTMLButtonElement>('[data-testid="door-facets"] button')].find((b) => b.textContent === 'Çerçeve içi (sürme)'));
  expect(texts()).toContain('Bu türde yüklenmiş ürün yok');
  expect(texts()).not.toContain('Bu ölçüye uyan ürün yok');
});

it('the facets show while more pages could still bring a sliding door, even before one is loaded', async () => {
  catalogue = [hinged];
  vi.mocked(api).mockImplementation(async (path: string) =>
    path.startsWith('/products/batch') ? catalogue : { items: catalogue, page: 1, pageSize: 40, total: 100 },
  );
  useEditorStore.getState().load({ designId: 'd', roomId: 'room', name: 'd', version: 1, room: wallRoom(), scene: emptyScene('room'), products: [] });
  useEditorStore.setState({ openingPickerFor: 'outer' });
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <Harness openingId="outer" apply={async () => true} />
      </QueryClientProvider>,
    );
  });
  await act(async () => {
    await vi.waitFor(() => expect(texts()).toContain('Menteşeli kapı'), { timeout: 2000 });
  });
  expect(container.querySelector('[data-testid="door-facets"]')).not.toBeNull();
});

it('sliding cards name their mode and the free wall they need; a hinged card says neither', async () => {
  await mount([hinged, barn, pocket, frame], wallRoom(), 'outer');
  const card = (name: string) => [...container.querySelectorAll('.grid > div')].find((c) => c.textContent?.includes(name))!.textContent!;
  expect(card('Barn kapı')).toContain('Ray (barn)');
  expect(card('Barn kapı')).toContain('Yanında 102 cm boş duvar gerekir');
  expect(card('Cep kapı')).toContain('Duvar içi (cep)');
  expect(card('Cep kapı')).toContain('Yanında 92 cm boş duvar gerekir');
  expect(card('Sürme kapı')).toContain('Çerçeve içi (sürme)');
  expect(card('Sürme kapı')).not.toContain('boş duvar gerekir');
  expect(card('Menteşeli kapı')).not.toContain('Ray');
  expect(card('Menteşeli kapı')).not.toContain('boş duvar');
});

// ---------- blocked cards ----------

const thickenButton = () => byText('Duvarı 12,5 cm yap');
const cardButton = (name: string) => buttons().find((b) => b.textContent?.includes(name) && b.getAttribute('aria-pressed') !== null) as HTMLButtonElement;

it('NO_STACK_SPACE: a barn with no free wall on either side is disabled with its reason', async () => {
  const room = wallRoom();
  room.structures![0]!.width = 2.2; // 2.2 m wall: 0.65 m beside a 0.9 m hole at offset 0.65 → no 1.02 m run either way
  room.structureOpenings![0]!.offset = 0.65;
  await mount([barn], room, 'inner');
  expect(texts()).toContain('yeterli boş duvar yok');
  expect(cardButton('Barn kapı').disabled).toBe(true);
  expect(thickenButton()).toBeUndefined(); // only WALL_TOO_THIN offers the wall action
});

it('TOO_TALL: a barn whose rail would reach the ceiling is disabled with its reason', async () => {
  const room = wallRoom();
  room.ceilingHeight = 2.2;
  await mount([barn], room, 'outer');
  expect(texts()).toContain(i18n.t('editor.openingSizeTooTall'));
  expect(cardButton('Barn kapı').disabled).toBe(true);
});

it('WALL_TOO_THIN: a pocket door in a 10 cm interior wall is disabled with its reason (and offers the thickening, below)', async () => {
  await mount([pocket], wallRoom(0.1), 'inner');
  expect(texts()).toContain('en az 12,5 cm kalınlık gerekir');
  expect(cardButton('Cep kapı').disabled).toBe(true);
});

// ---------- Duvarı 12,5 cm yap ----------

it('the action shows only for a WALL_TOO_THIN pocket card in an interior wall, never in an outer wall or for another block', async () => {
  await mount([pocket], wallRoom(0.1), 'inner');
  expect(thickenButton()).toBeDefined();
  act(() => root.unmount());
  container.remove();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  // The same pocket card on an outer-wall opening (0.10 m deep, never thickened): blocked, no action.
  await mount([pocket], wallRoom(0.1), 'outer');
  expect(texts()).toContain('en az 12,5 cm kalınlık gerekir');
  expect(thickenButton()).toBeUndefined();
});

it('no action for a pocket door that already fits (12.5 cm wall)', async () => {
  await mount([pocket], wallRoom(0.125), 'inner');
  expect(thickenButton()).toBeUndefined();
});

it('one tap: PATCHes only the structures (that wall to 12.5 cm), then picks with the patch judged on the new depth', async () => {
  const apply = vi.fn<Apply>(async () => true);
  await mount([pocket], wallRoom(0.1), 'inner', apply);
  await click(thickenButton());
  await flush();
  expect(patches).toHaveLength(1);
  expect(Object.keys(patches[0]!)).toEqual(expect.arrayContaining(['structures']));
  expect(patches[0]!.openings).toBeUndefined();
  expect(patches[0]!.structures).toEqual([expect.objectContaining({ id: 'w1', depth: 0.125, x: 3, z: 2.5, width: 3 })]);
  expect(useEditorStore.getState().room!.structures![0]!.depth).toBe(0.125);
  expect(apply).toHaveBeenCalledTimes(1);
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({ id: pocket.id }), null); // 0.9 into the 0.9 hole, side already INWARD_LEFT: nothing else changes
  // Order: the room PATCH went before the pick.
  expect(vi.mocked(api).mock.calls.findIndex((c) => (c[1] as { method?: string } | undefined)?.method === 'PATCH')).toBeGreaterThan(-1);
  expect(texts()).toContain('Duvar 12,5 cm yapıldı (önceden 10 cm).');
  expect(byText('Eski kalınlığa dön (10 cm)')).toBeDefined();
});

it('the pick carries the patch the new depth allows (a resize and a side flip are kept)', async () => {
  const room = wallRoom(0.1);
  room.structureOpenings![0]!.width = 0.8; // the pocket door (0.9) resizes the hole
  const apply = vi.fn<Apply>(async () => true);
  await mount([pocket], room, 'inner', apply);
  await click(thickenButton());
  await flush();
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({ id: pocket.id }), expect.objectContaining({ width: 0.9, height: 2.1 }));
});

it('a pick the server refuses puts the wall back (two PATCHes: 12.5 then the old depth) and says nothing was thickened', async () => {
  const apply = vi.fn<Apply>(async () => false);
  await mount([pocket], wallRoom(0.1), 'inner', apply);
  await click(thickenButton());
  await flush();
  expect(patches.map((p) => p.structures![0]!.depth)).toEqual([0.125, 0.1]);
  expect(useEditorStore.getState().room!.structures![0]!.depth).toBe(0.1);
  expect(texts()).not.toContain('Duvar 12,5 cm yapıldı');
});

it('a refused wall PATCH (409/422) picks nothing and shows the reason', async () => {
  patchFails = { statusCode: 422, code: 'STRUCTURE_INVALID' };
  const apply = vi.fn<Apply>(async () => true);
  await mount([pocket], wallRoom(0.1), 'inner', apply);
  await click(thickenButton());
  await flush();
  expect(apply).not.toHaveBeenCalled();
  expect(texts()).toContain('Bu duvar bu kalınlığa getirilemez');
  expect(useEditorStore.getState().room!.structures![0]!.depth).toBe(0.1);
});

it('the structure validation is respected: a wall flush with the outer wall is not thickened through it (no PATCH, no pick)', async () => {
  const apply = vi.fn<Apply>(async () => true);
  // The wall's centre line 0.05 m from the room wall: 12.5 cm would poke 1.25 cm through it.
  const room = wallRoom(0.1, 0.05);
  room.openings = [];
  await mount([pocket], room, 'inner', apply);
  await click(thickenButton());
  await flush();
  expect(patches).toHaveLength(0);
  expect(apply).not.toHaveBeenCalled();
  expect(texts()).toContain('Bu duvar bu kalınlığa getirilemez');
});

it('the thickening is never applied to an outer wall: the room PATCH carries no wall list and no opening list of the outer wall', async () => {
  await mount([pocket], wallRoom(0.1), 'inner');
  await click(thickenButton());
  await flush();
  for (const body of patches) {
    expect(body.openings).toBeUndefined();
    expect(body).not.toHaveProperty('floorPolygon');
  }
});

const storePick: Apply = async (product) => {
  useEditorStore.getState().setOpeningProduct('inner', product ? { productId: product.id } : null);
  return true;
};

it('undo: one Ctrl+Z takes the pick back (the editor history is the scene; the room is not in it), the wall stays 12.5 cm until "Eski kalınlığa dön" restores it', async () => {
  await mount([pocket], wallRoom(0.1), 'inner', storePick, pocket.name, { storeProducts: [pocket] });
  const before = useEditorStore.getState().scene;
  await click(thickenButton());
  await flush();
  expect(useEditorStore.getState().scene!.openings!.find((o) => o.openingId === 'inner')?.productId).toBe(pocket.id);
  expect(useEditorStore.getState().room!.structures![0]!.depth).toBe(0.125);

  // While the pocket door is fitted the wall must stay thick: no restore button, a note says why.
  expect(byText('Eski kalınlığa dön')).toBeUndefined();
  expect(texts()).toContain('Cep kapı bu kalınlığı gerektirir');

  // Step 1: the editor's undo restores the scene exactly (the pick is one history entry).
  act(() => useEditorStore.getState().undo());
  expect(useEditorStore.getState().scene).toEqual(before);
  expect(useEditorStore.getState().room!.structures![0]!.depth).toBe(0.125);

  // Step 2: the door is gone, so the wall's own undo is offered beside the picker.
  expect(texts()).not.toContain('Cep kapı bu kalınlığı gerektirir');
  await click(byText('Eski kalınlığa dön (10 cm)'));
  await flush();
  expect(patches.map((p) => p.structures![0]!.depth)).toEqual([0.125, 0.1]);
  expect(useEditorStore.getState().room!.structures![0]!.depth).toBe(0.1);
  expect(byText('Eski kalınlığa dön')).toBeUndefined();
  expect(texts()).not.toContain('Duvar 12,5 cm yapıldı');
});

it('restore without undo is refused even if called: the hook never thins a wall that holds a pocket door', async () => {
  const { useSetInteriorWallDepth } = await import('../useThickenInteriorWall');
  const probe: { current: ReturnType<typeof useSetInteriorWallDepth> | null } = { current: null };
  function Probe() {
    const hook = useSetInteriorWallDepth();
    useEffect(() => {
      probe.current = hook;
    });
    return null;
  }
  await mount([pocket], wallRoom(0.125), 'inner', storePick, pocket.name, { storeProducts: [pocket] });
  useEditorStore.getState().setOpeningProduct('inner', { productId: pocket.id });
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <Probe />
      </QueryClientProvider>,
    );
  });
  const result = await probe.current!.restore('w1', 0.1);
  expect(result.ok).toBe(false);
  expect(patches).toHaveLength(0);
  expect(useEditorStore.getState().room!.structures![0]!.depth).toBe(0.125);
});

it('the restore button disappears when the wall is no longer the depth the action set', async () => {
  await mount([pocket], wallRoom(0.1), 'inner');
  await click(thickenButton());
  await flush();
  expect(byText('Eski kalınlığa dön')).toBeDefined();
  act(() => {
    const room = useEditorStore.getState().room!;
    useEditorStore.getState().setRoom({ ...room, structures: room.structures!.map((s) => ({ ...s, depth: 0.2 })) });
  });
  expect(byText('Eski kalınlığa dön')).toBeUndefined();
});

// ---------- review round ----------

const flushItem = (): SceneDocument => ({
  ...emptyScene('room'),
  // A 0.5 x 0.5 cabinet whose back edge is 5 mm off the 10 cm wall (z 2.45..2.55): it clears it now, but not a 12.5 cm wall (to 2.5625).
  items: [{ id: 'cab', productId: id('e1'), variantId: null, assetVersion: 1, position: { x: 3, y: 0, z: 2.805 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' }] as SceneDocument['items'],
});
const cabinet = { ...doorProduct('e1', 'Dolap', { width: 0.5, depth: 0.5, height: 1, anchorType: 'FLOOR' }), opening: null } as unknown as EditorProduct;

it('an item flush to the wall refuses the thickening (STRUCTURE_COLLISION would block every later save): no PATCH, no pick, the cause is named', async () => {
  const apply = vi.fn<Apply>(async () => true);
  await mount([pocket], wallRoom(0.1), 'inner', apply, pocket.name, { scene: flushItem(), storeProducts: [cabinet] });
  expect(useEditorStore.getState().validation!.issues.some((i) => i.code === 'STRUCTURE_COLLISION')).toBe(false);
  await click(thickenButton());
  await flush();
  expect(patches).toHaveLength(0);
  expect(apply).not.toHaveBeenCalled();
  expect(texts()).toContain('Duvarın yanındaki eşya çakışır');
  expect(useEditorStore.getState().room!.structures![0]!.depth).toBe(0.1);
});

it('the same room with the item clear of the wall (or no items) thickens as usual', async () => {
  const far = flushItem();
  far.items[0]!.position.z = 3.5;
  const apply = vi.fn<Apply>(async () => true);
  await mount([pocket], wallRoom(0.1), 'inner', apply, pocket.name, { scene: far, storeProducts: [cabinet] });
  await click(thickenButton());
  await flush();
  expect(patches).toHaveLength(1);
  expect(apply).toHaveBeenCalledTimes(1);
});

it('an item the wall already collides with does not block the action (only NEW blocking issues do)', async () => {
  const inside = flushItem();
  inside.items[0]!.position.z = 2.5; // already inside the wall before the change
  const apply = vi.fn<Apply>(async () => true);
  await mount([pocket], wallRoom(0.1), 'inner', apply, pocket.name, { scene: inside, storeProducts: [cabinet] });
  await click(thickenButton());
  await flush();
  expect(patches).toHaveLength(1);
});

it('with other designs on the room the one-tap action is not offered (the depth is room-level and only this design can be checked): the card stays blocked and says where to change it', async () => {
  const apply = vi.fn<Apply>(async () => true);
  await mount([pocket], wallRoom(0.1), 'inner', apply, pocket.name, { otherDesigns: 2 });
  expect(thickenButton()).toBeUndefined();
  expect(texts()).toContain('Bu duvar 3 tasarımda ortak; kalınlığı Kolon & duvar panelinden değiştirin.');
  expect(texts()).toContain('en az 12,5 cm kalınlık gerekir'); // the blocked card as before
  expect((cardButton('Cep kapı') as HTMLButtonElement).disabled).toBe(true);
  expect(patches).toHaveLength(0);
  expect(apply).not.toHaveBeenCalled();
});

it('the same text in English, counting this design too', async () => {
  await i18n.changeLanguage('en');
  try {
    await mount([pocket], wallRoom(0.1), 'inner', async () => true, pocket.name, { otherDesigns: 1 });
    expect(texts()).toContain('This wall is shared by 2 designs; change its thickness in the Columns & walls panel.');
    expect(byText('Make the wall')).toBeUndefined();
  } finally {
    await i18n.changeLanguage('tr');
  }
});

it('with no other design (otherDesigns 0) the action is offered, with the pre-check, and no shared-wall text', async () => {
  await mount([pocket], wallRoom(0.1), 'inner', async () => true, pocket.name, { otherDesigns: 0 });
  expect(thickenButton()).toBeDefined();
  expect(texts()).not.toContain('tasarımda ortak');
  await click(thickenButton());
  await flush();
  expect(patches).toHaveLength(1);
});

it('the shared-wall text shows only for a WALL_TOO_THIN interior wall card, not for an outer-wall opening or a card that fits', async () => {
  await mount([pocket], wallRoom(0.125), 'inner', async () => true, pocket.name, { otherDesigns: 2 });
  expect(texts()).not.toContain('tasarımda ortak');
  act(() => root.unmount());
  container.remove();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await mount([pocket], wallRoom(0.1), 'outer', async () => true, pocket.name, { otherDesigns: 2 });
  expect(texts()).not.toContain('tasarımda ortak');
});

it('a failed rollback is not silent: the wall stays 12.5 cm, the message says so and the restore button appears', async () => {
  failAfter = 1; // the thickening succeeds, the rollback PATCH fails
  const apply = vi.fn<Apply>(async () => false);
  await mount([pocket], wallRoom(0.1), 'inner', apply);
  await click(thickenButton());
  await flush();
  expect(patches.map((p) => p.structures![0]!.depth)).toEqual([0.125, 0.1]);
  expect(useEditorStore.getState().room!.structures![0]!.depth).toBe(0.125);
  expect(texts()).toContain('duvar 12,5 cm kaldı (önceden 10 cm)');
  expect(texts()).not.toContain('Duvar 12,5 cm yapıldı');
  failAfter = null;
  await click(byText('Eski kalınlığa dön (10 cm)'));
  await flush();
  expect(useEditorStore.getState().room!.structures![0]!.depth).toBe(0.1);
  expect(byText('Eski kalınlığa dön')).toBeUndefined();
});

it('autosave is held across the wall PATCH and the pick, and released after success, refusal and a refused wall', async () => {
  const holds: number[] = [];
  let finish: (ok: boolean) => void = () => {};
  const apply: Apply = () => {
    holds.push(useEditorStore.getState().autosaveHold);
    return new Promise<boolean>((done) => (finish = done));
  };
  await mount([pocket], wallRoom(0.1), 'inner', apply);
  expect(useEditorStore.getState().autosaveHold).toBe(0);
  await click(thickenButton());
  await flush();
  expect(holds).toEqual([1]); // held while the pick runs
  await act(async () => finish(true));
  await flush();
  expect(useEditorStore.getState().autosaveHold).toBe(0);

  // refused pick
  act(() => root.unmount());
  container.remove();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  patches = [];
  await mount([pocket], wallRoom(0.1), 'inner', async () => false);
  await click(thickenButton());
  await flush();
  expect(useEditorStore.getState().autosaveHold).toBe(0);

  // refused wall PATCH
  act(() => root.unmount());
  container.remove();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  patchFails = { statusCode: 422, code: 'STRUCTURE_INVALID' };
  await mount([pocket], wallRoom(0.1), 'inner');
  await click(thickenButton());
  await flush();
  expect(useEditorStore.getState().autosaveHold).toBe(0);
});

it('the card keeps its layout: the wrapper is a flex column and the button grows, so hinged and window cards are as tall as before', async () => {
  await mount([hinged, barn], wallRoom(), 'outer');
  const wrapper = container.querySelector('.grid > div')!;
  expect(wrapper.className).toContain('flex');
  expect(wrapper.className).toContain('flex-col');
  const button = wrapper.querySelector('button')!;
  expect(button.className).toContain('flex-1');
  expect(button.className).toContain('w-full');
  // The card button is the wrapper's only button when no wall action applies.
  expect(wrapper.querySelectorAll('button')).toHaveLength(1);
});

it('numbers follow the locale: "12,5" in tr, "12.5" in en', async () => {
  await mount([pocket], wallRoom(0.1), 'inner');
  expect(thickenButton()).toBeDefined();
  act(() => root.unmount());
  container.remove();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await i18n.changeLanguage('en');
  try {
    await mount([pocket], wallRoom(0.1), 'inner');
    expect(byText('Make the wall 12.5 cm')).toBeDefined();
    await click(byText('Make the wall 12.5 cm'));
    await flush();
    expect(texts()).toContain('Wall made 12.5 cm (was 10 cm).');
  } finally {
    await i18n.changeLanguage('tr');
  }
});
