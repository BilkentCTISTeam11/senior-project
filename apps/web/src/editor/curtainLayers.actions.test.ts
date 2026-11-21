/**
 * CV2-21c: the layered-rail store actions (all behind `curtainLayersEnabled`): layer count (grow, shrink with compaction and confirm, legacy
 * split), addCurtainToLayer with family fit, swap and move, "Katmanlara ayır", the ceiling recess refusals and the one-profile rod notice.
 */
import { describe, expect, it } from 'vitest';
import { curtainOnRail, railHeight, wallsOf } from '@keyif/scene-engine';
import { rectangularRoomPolygon, type CurtainRail, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import { curtainProducts, emptySceneOf } from './windowRailStoreScenario';
import { assetOf, product } from './recessTestKit';
import { type EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';

const window1 = { id: 'w', wallIndex: 0, type: 'WINDOW' as const, width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.4, swing: 'NONE' as const };
const roomOf = (extra: Partial<RoomDocument> = {}): RoomDocument => ({
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(5, 3), ceilingHeight: 2.7,
  openings: [window1], capturedObjects: [], raisedAreas: [], ceilingAreas: [], ...extra,
});
const walls = (room: RoomDocument) => wallsOf(room.floorPolygon);

const curtain = (id: string, name: string, width: number, depth = 0.1, height = 2.2): EditorProduct =>
  product(id, { anchorType: 'WALL', categorySlug: 'perde', name, width, depth, height });
const TUL = curtain('tul', 'Kruşe tül', 1.4);
const FON = curtain('fon', 'Kadife fon', 1.4, 0.13);
const FON200 = curtain('fon200', 'Kadife fon 200', 2.0, 0.13);
const FON280 = curtain('fon280', 'Kadife fon 280', 2.8, 0.13);
const NARROW = curtain('narrow', 'Dar fon', 0.4, 0.1);
const productsMap = Object.fromEntries([TUL, FON, FON200, FON280, NARROW].map((p) => [p.id, p]));

const store = () => useEditorStore.getState();
const railOf = (mount: 'WALL' | 'CEILING', layers?: CurtainRail['layers'], room = roomOf()): CurtainRail => {
  const base: CurtainRail = { id: 'r', wallIndex: 0, offset: 1.25, length: 1.5, height: 2.45, mount, ...(layers ? { layers } : {}) };
  return { ...base, height: railHeight(base, room) };
};
const hung = (room: RoomDocument, rail: CurtainRail, id: string, productId: string, layer: number, along = 2): PlacedItem => {
  const p = productsMap[productId]!;
  const h = curtainOnRail(rail, walls(room)[0]!, along, p.height, railHeight(rail, room), p.width, layer);
  return { id, productId, variantId: null, assetVersion: 1, position: { x: h.x, y: h.y, z: h.z }, rotationY: 0, anchor: 'WALL', wallIndex: 0, origin: 'MANUAL' };
};
const setup = (opts: { enabled?: boolean; room?: RoomDocument; rail?: CurtainRail; items?: PlacedItem[] } = {}) => {
  const room = opts.room ?? roomOf();
  const rail = opts.rail ?? railOf('WALL', undefined, room);
  useEditorStore.setState({
    scene: { ...emptySceneOf(), curtainRails: [rail], items: opts.items ?? [] }, room, products: { ...curtainProducts(), ...productsMap },
    past: [], future: [], dirty: false, selectedId: null, curtainLayersEnabled: opts.enabled ?? true, placementNotice: null,
  });
  return { room, rail };
};
const layers = () => store().scene!.curtainRails![0]!.layers;
const zOf = (id: string) => store().scene!.items.find((i) => i.id === id)!.position.z;

describe('flag off: no layer action writes anything', () => {
  it('every action is refused with the disabled key and the scene is untouched', () => {
    const room = roomOf();
    const rail = railOf('WALL', [{ itemId: 'a' }, {}], room);
    const items = [hung(room, rail, 'a', 'tul', 0)];
    setup({ enabled: false, rail, items });
    const before = store().scene;
    expect(store().setCurtainRailLayerCount('r', 3)).toEqual({ ok: false, reason: 'editor.curtainRail.layers.disabled' });
    expect(store().addCurtainToLayer('r', 1, FON)).toEqual({ ok: false, reason: 'editor.curtainRail.layers.disabled' });
    expect(store().swapCurtainLayers('r', 0, 1)).toEqual({ ok: false, reason: 'editor.curtainRail.layers.disabled' });
    expect(store().moveCurtainLayer('a', 'forward')).toEqual({ ok: false, reason: 'editor.curtainRail.layers.disabled' });
    expect(store().setCurtainLayerOpen('r', 0, 1)).toEqual({ ok: false, reason: 'editor.curtainRail.layers.disabled' });
    expect(store().splitCurtainStack('r')).toEqual({ ok: false, reason: 'editor.curtainRail.layers.disabled' });
    // The picker scope needs the flag too: a stray call opens nothing.
    store().openCurtainLayerPicker('r', 0);
    expect(store().sheet).toBeNull();
    expect(store().layerTarget).toBeNull();
    expect(store().scene).toBe(before);
    expect(store().past).toHaveLength(0);
  });
});

describe('setCurtainRailLayerCount', () => {
  it('a legacy rail with no curtain becomes explicit layers; grow appends empty layers; same count is a no-op', () => {
    setup();
    expect(store().setCurtainRailLayerCount('r', 2)).toEqual({ ok: true, value: undefined });
    expect(layers()).toEqual([{}, {}]);
    expect(store().setCurtainRailLayerCount('r', 3).ok).toBe(true);
    expect(layers()).toEqual([{}, {}, {}]);
    const past = store().past.length;
    expect(store().setCurtainRailLayerCount('r', 3).ok).toBe(true);
    expect(store().past).toHaveLength(past);
    // n = 1 writes layers explicitly, never back to absent.
    store().setCurtainRailLayerCount('r', 1);
    expect(layers()).toEqual([{}]);
  });

  it('a legacy rail with an overlapping stack splits it (SHEER back, DRAPE front), one undo step', () => {
    const room = roomOf();
    const rail = railOf('WALL', undefined, room);
    const items = [hung(room, rail, 'fon', 'fon', 0, 2.0), hung(room, rail, 'tul', 'tul', 0, 2.05)];
    setup({ rail, items });
    const zBefore = zOf('tul');
    expect(store().setCurtainRailLayerCount('r', 2).ok).toBe(true);
    expect(layers()).toEqual([{ itemId: 'tul' }, { itemId: 'fon' }]);
    // Re-hung: the drape is one pitch in front of the tül, the tül did not move.
    expect(zOf('tul')).toBeCloseTo(zBefore, 9);
    expect(zOf('fon') - zOf('tul')).toBeCloseTo(0.1, 9);
    expect(store().past).toHaveLength(1);
    store().undo();
    expect(store().scene!.curtainRails![0]!.layers).toBeUndefined();
  });

  it('O5: only the overlapping stack is split; a side-by-side curtain stays unassigned where it hangs, with no warning', () => {
    const room = roomOf();
    const base = { ...railOf('WALL', undefined, room), offset: 0.2, length: 4.6 };
    const rail = { ...base, height: railHeight(base, room) };
    const items = [hung(room, rail, 'tul', 'tul', 0, 1.7), hung(room, rail, 'fon', 'fon', 0, 1.8), hung(room, rail, 'side', 'narrow', 0, 4.4)];
    setup({ room, rail, items });
    const side = store().scene!.items.find((i) => i.id === 'side')!.position;
    expect(store().setCurtainRailLayerCount('r', 2).ok).toBe(true);
    expect(layers()).toEqual([{ itemId: 'tul' }, { itemId: 'fon' }]);
    expect(store().scene!.items.find((i) => i.id === 'side')!.position).toEqual(side);
    expect(store().validation!.issues.filter((i) => i.code.startsWith('CURTAIN_LAYER'))).toEqual([]);
  });

  it('a legacy rail with a lone curtain slots it by role (a drape goes to the front layer of two)', () => {
    const room = roomOf();
    const rail = railOf('WALL', undefined, room);
    setup({ rail, items: [hung(room, rail, 'fon', 'fon', 0)] });
    store().setCurtainRailLayerCount('r', 2);
    expect(layers()).toEqual([{}, { itemId: 'fon' }]);
  });

  it('shrink compacts into a free lower layer first, and asks before deleting what does not fit', () => {
    const room = roomOf();
    const rail = railOf('WALL', [{ itemId: 'a' }, {}, { itemId: 'c' }], room);
    setup({ rail, items: [hung(room, rail, 'a', 'tul', 0), hung(room, rail, 'c', 'fon', 2)] });
    // 3 -> 2: the front curtain moves into the free middle layer; nothing is deleted.
    expect(store().setCurtainRailLayerCount('r', 2).ok).toBe(true);
    expect(layers()).toEqual([{ itemId: 'a' }, { itemId: 'c' }]);
    expect(zOf('c') - zOf('a')).toBeCloseTo(0.1, 9);
    // 2 -> 1: the front curtain has nowhere to go: confirm first.
    expect(store().setCurtainRailLayerCount('r', 1)).toEqual({ ok: false, reason: 'CONFIRM', params: { count: 1 } });
    expect(store().scene!.items).toHaveLength(2);
    const past = store().past.length;
    expect(store().setCurtainRailLayerCount('r', 1, { confirmed: true }).ok).toBe(true);
    expect(layers()).toEqual([{ itemId: 'a' }]);
    expect(store().scene!.items.map((i) => i.id)).toEqual(['a']);
    expect(store().past).toHaveLength(past + 1);
    store().undo();
    expect(store().scene!.items.map((i) => i.id)).toEqual(['a', 'c']);
    expect(layers()).toEqual([{ itemId: 'a' }, { itemId: 'c' }]);
  });

  it('removing the selected curtain by shrinking clears the selection', () => {
    const room = roomOf();
    const rail = railOf('WALL', [{ itemId: 'a' }, { itemId: 'b' }], room);
    setup({ rail, items: [hung(room, rail, 'a', 'tul', 0), hung(room, rail, 'b', 'fon', 1)] });
    store().select('b');
    store().setCurtainRailLayerCount('r', 1, { confirmed: true });
    expect(store().selectedId).toBeNull();
  });

  it('O2: a front track under a lower ceiling lowers the korniş and the back curtain with it, and says by how much; 2 -> 1 restores', () => {
    const room = roomOf({ ceilingAreas: [{ id: 'a', x: 0, z: 0.265, width: 5, depth: 2.7, elevation: 0.3 }] });
    const rail = railOf('CEILING', undefined, room);
    setup({ room, rail, items: [hung(room, rail, 'a', 'tul', 0)] });
    const rod = store().scene!.curtainRails![0]!.height;
    const y = store().scene!.items[0]!.position.y;
    store().setCurtainRailLayerCount('r', 2);
    expect(rod - store().scene!.curtainRails![0]!.height).toBeCloseTo(0.3, 9);
    expect(y - store().scene!.items[0]!.position.y).toBeCloseTo(0.3, 9);
    expect(store().placementNotice).toBe('editor.curtainRail.layers.rodLowered');
    expect(store().placementNoticeParams).toEqual({ key: 'editor.curtainRail.layers.rodLowered', values: { cm: 30 } });
    store().setCurtainRailLayerCount('r', 1);
    expect(store().scene!.curtainRails![0]!.height).toBeCloseTo(rod, 9);
    expect(store().scene!.items[0]!.position.y).toBeCloseTo(y, 9);
  });
});

describe('recessed spot guards (R2, P1)', () => {
  const spot = product('spot', { anchorType: 'CEILING', fixtureType: 'SPOT', categorySlug: 'spot', width: 0.1, depth: 0.1, height: 0.3, recessEligible: true, resolvedRecessDepth: 0.068, currentValidatedAsset: assetOf('spot-asset', [0.1, 0.1, 0.3], { recessShape: 'CIRCLE', recessDepth: 0.068 }) });
  const spotAt = (z: number): PlacedItem => ({ id: 'spot1', productId: 'spot', variantId: null, assetVersion: 1, position: { x: 2.0, y: 2.7 - 0.068 + 0.065, z }, rotationY: 0, anchor: 'CEILING', origin: 'MANUAL' });
  const withSpot = (z: number, mount: 'WALL' | 'CEILING', n: 1 | 2 | 3) => {
    const room = roomOf();
    const rail = railOf(mount, n === 1 ? undefined : Array.from({ length: n }, () => ({})), room);
    setup({ room, rail, items: [spotAt(z)] });
    useEditorStore.setState((s) => ({ products: { ...s.products, spot } }));
  };

  it('adding a layer whose new track crosses a recessed spot is refused; with the spot moved away it is accepted', () => {
    // Tracks at z = 0.22 (back), 0.31 (second): a spot at z 0.31 sits on the second track.
    withSpot(0.31, 'CEILING', 1);
    const out = store().setCurtainRailLayerCount('r', 2);
    expect(out).toEqual({ ok: false, reason: 'editor.curtainRail.layers.recessBlocked' });
    expect(store().placementNotice).toBe('editor.curtainRail.layers.recessBlocked');
    expect(store().scene!.curtainRails![0]!.layers).toBeUndefined();
    withSpot(1.5, 'CEILING', 1);
    expect(store().setCurtainRailLayerCount('r', 2).ok).toBe(true);
  });

  it('switching a 2-layer wall rail to a korniş over a spot is refused; a 1-layer rail and a free spot pass', () => {
    withSpot(0.31, 'WALL', 2);
    store().setCurtainRailMount('r', 'CEILING');
    expect(store().scene!.curtainRails![0]!.mount).toBe('WALL');
    expect(store().placementNotice).toBe('editor.curtainRail.layers.recessBlockedMount');
    withSpot(1.5, 'WALL', 2);
    store().setCurtainRailMount('r', 'CEILING');
    expect(store().scene!.curtainRails![0]!.mount).toBe('CEILING');
  });
});

describe('addCurtainToLayer, swap, move, split', () => {
  const layered = (slots: (string | undefined)[], items: ((room: RoomDocument, rail: CurtainRail) => PlacedItem)[] = []) => {
    const room = roomOf();
    const rail = railOf('WALL', slots.map((itemId) => (itemId ? { itemId } : {})), room);
    setup({ room, rail, items: items.map((f) => f(room, rail)) });
    return { room, rail };
  };

  it('hangs the curtain on the layer line at the window span centre, writes the slot, selects it; a filled slot is refused', () => {
    layered([undefined, undefined]);
    const out = store().addCurtainToLayer('r', 1, FON);
    if (!out.ok) throw new Error(out.reason);
    expect(layers()).toEqual([{}, { itemId: out.value }]);
    const item = store().scene!.items[0]!;
    expect(item.position.z).toBeCloseTo(0.32, 9);
    expect(item.position.x).toBeCloseTo(2.0, 9);
    expect(store().selectedId).toBe(out.value);
    expect(store().addCurtainToLayer('r', 1, TUL)).toEqual({ ok: false, reason: 'editor.curtainRail.layers.full' });
    expect(store().past).toHaveLength(1);
  });

  it('picks the family member by the layer span: 1.5 m -> 140, 2.1 m -> 200', () => {
    layered([undefined, undefined]);
    // The window span on a rail 1.5 m long is 1.2 + 0.3 = 1.5 m.
    const a = store().addCurtainToLayer('r', 0, FON, { familyMembers: [FON200, FON280] });
    if (!a.ok) throw new Error(a.reason);
    expect(store().scene!.items[0]!.productId).toBe('fon');
    // A 1.8 m window: its span on the rail is 1.8 + 0.3 = 2.1 m.
    const wide = roomOf({ openings: [{ ...window1, width: 1.8, offset: 1.1 }] });
    setup({ room: wide, rail: { ...railOf('WALL', [{}, {}], wide), offset: 0.95, length: 2.1 } });
    const b = store().addCurtainToLayer('r', 0, FON, { familyMembers: [FON200, FON280] });
    if (!b.ok) throw new Error(b.reason);
    expect(store().scene!.items[0]!.productId).toBe('fon200');
  });

  it('family fit only counts SIZE members: an equal-width colour sibling never replaces the picked product, a colour member of another width is ignored', () => {
    layered([undefined, undefined]);
    const sibling = { ...FON, id: 'fonRed', name: 'Kırmızı fon', familyAxis: 'COLOUR' as const };
    const sameWidthSize = { ...FON, id: 'fonCopy', name: 'Aynı genişlik', familyAxis: 'SIZE' as const };
    const wideColour = { ...FON200, id: 'fon200Red', familyAxis: 'COLOUR' as const };
    const out = store().addCurtainToLayer('r', 0, FON, { familyMembers: [sibling, sameWidthSize, wideColour, FON200] });
    if (!out.ok) throw new Error(out.reason);
    // Span 1.5: 140 fits, the 200 does not; the picked product wins the 1.4 tie (the colour sibling is dropped, the equal SIZE copy comes after it).
    expect(store().scene!.items[0]!.productId).toBe('fon');
  });

  it('refuses a non-curtain product, a missing rail and a legacy rail', () => {
    layered([undefined, undefined]);
    expect(store().addCurtainToLayer('r', 0, product('chair', { anchorType: 'FLOOR', categorySlug: 'sandalye' })).ok).toBe(false);
    expect(store().addCurtainToLayer('nope', 0, FON).ok).toBe(false);
    expect(store().addCurtainToLayer('r', 5, FON).ok).toBe(false);
    setup();
    expect(store().addCurtainToLayer('r', 0, FON).ok).toBe(false);
  });

  it('swap exchanges two slots (an empty one too) and re-hangs both on their new lines; move goes one layer forward or back', () => {
    layered(['a', undefined], [(room, rail) => hung(room, rail, 'a', 'tul', 0)]);
    const zBack = zOf('a');
    expect(store().swapCurtainLayers('r', 0, 1).ok).toBe(true);
    expect(layers()).toEqual([{}, { itemId: 'a' }]);
    expect(zOf('a') - zBack).toBeCloseTo(0.1, 9);
    expect(store().moveCurtainLayer('a', 'forward').ok).toBe(false);
    expect(store().moveCurtainLayer('a', 'backward').ok).toBe(true);
    expect(layers()).toEqual([{ itemId: 'a' }, {}]);
    expect(zOf('a')).toBeCloseTo(zBack, 9);
    store().undo();
    expect(layers()).toEqual([{}, { itemId: 'a' }]);
  });

  it('"Katmanlara ayır": only an overlapping stack is split; a rail without a stack has nothing to split', () => {
    const room = roomOf();
    const rail = railOf('WALL', undefined, room);
    setup({ room, rail, items: [hung(room, rail, 'a', 'tul', 0, 1.9), hung(room, rail, 'b', 'fon', 0, 2.1)] });
    expect(store().splitCurtainStack('r').ok).toBe(true);
    expect(layers()).toEqual([{ itemId: 'a' }, { itemId: 'b' }]);
    expect(zOf('b') - zOf('a')).toBeCloseTo(0.1, 9);
    setup({ room, rail, items: [hung(room, rail, 'a', 'tul', 0)] });
    expect(store().splitCurtainStack('r')).toEqual({ ok: false, reason: 'NOT_FOUND' });
  });

  it('openCurtainLayerPicker opens the perde catalogue scoped to the layer; a later plain catalogue open invalidates it', () => {
    layered([undefined, undefined]);
    store().openCurtainLayerPicker('r', 1);
    const s = store();
    expect(s.sheet).toBe('catalog');
    expect(s.catalogBranch).toBe('perde');
    expect(s.layerTarget).toMatchObject({ railId: 'r', layer: 1, session: s.catalogSession });
    store().openCatalog();
    expect(store().layerTarget!.session).not.toBe(store().catalogSession);
  });
});

describe('every layer action is exactly one undo step, and redo restores it', () => {
  const room = roomOf();
  const two = () => railOf('WALL', [{ itemId: 'a' }, { itemId: 'b' }], room);
  const cases: [string, () => void, () => unknown][] = [
    ['setCurtainRailLayerCount grow', () => setup(), () => store().setCurtainRailLayerCount('r', 3)],
    ['setCurtainRailLayerCount shrink (confirmed, deletes a curtain)', () => setup({ rail: two(), items: [hung(room, two(), 'a', 'tul', 0), hung(room, two(), 'b', 'fon', 1)] }), () => store().setCurtainRailLayerCount('r', 1, { confirmed: true })],
    ['setCurtainRailLayerCount legacy split', () => { const r = railOf('WALL', undefined, room); setup({ rail: r, items: [hung(room, r, 'a', 'tul', 0, 1.9), hung(room, r, 'b', 'fon', 0, 2.1)] }); }, () => store().setCurtainRailLayerCount('r', 2)],
    ['addCurtainToLayer', () => setup({ rail: railOf('WALL', [{}, {}], room) }), () => store().addCurtainToLayer('r', 1, FON)],
    ['swapCurtainLayers', () => setup({ rail: two(), items: [hung(room, two(), 'a', 'tul', 0), hung(room, two(), 'b', 'fon', 1)] }), () => store().swapCurtainLayers('r', 0, 1)],
    ['moveCurtainLayer', () => setup({ rail: two(), items: [hung(room, two(), 'a', 'tul', 0), hung(room, two(), 'b', 'fon', 1)] }), () => store().moveCurtainLayer('a', 'forward')],
    ['setCurtainLayerOpen', () => setup({ rail: two(), items: [hung(room, two(), 'a', 'tul', 0), hung(room, two(), 'b', 'fon', 1)] }), () => store().setCurtainLayerOpen('r', 1, 1)],
    ['splitCurtainStack', () => { const r = railOf('WALL', undefined, room); setup({ rail: r, items: [hung(room, r, 'a', 'tul', 0, 1.9), hung(room, r, 'b', 'fon', 0, 2.1)] }); }, () => store().splitCurtainStack('r')],
  ];
  it.each(cases)('%s', (_name, prepare, act) => {
    prepare();
    const before = store().scene!;
    const steps = store().past.length;
    act();
    const after = store().scene!;
    expect(after).not.toEqual(before);
    expect(store().past).toHaveLength(steps + 1);
    store().undo();
    expect(store().scene).toEqual(before);
    store().redo();
    expect(store().scene).toEqual(after);
  });
});

describe('setCurtainLayerOpen (21d)', () => {
  const room = roomOf();
  const open = () => {
    const rail = railOf('WALL', [{ itemId: 'a' }, { itemId: 'b' }, {}], room);
    setup({ room, rail, items: [hung(room, rail, 'a', 'tul', 0), hung(room, rail, 'b', 'fon', 1)] });
  };

  it('sets layers[k].open, removes the key when closed, rounds to 1/1000 and clamps; one undo step each', () => {
    open();
    expect(store().setCurtainLayerOpen('r', 1, 1)).toEqual({ ok: true, value: undefined });
    expect(layers()).toEqual([{ itemId: 'a' }, { itemId: 'b', open: 1 }, {}]);
    expect(store().past).toHaveLength(1);
    store().setCurtainLayerOpen('r', 0, 0.12345);
    expect(layers()![0]).toEqual({ itemId: 'a', open: 0.123 });
    store().setCurtainLayerOpen('r', 0, 7);
    expect(layers()![0]!.open).toBe(1);
    store().setCurtainLayerOpen('r', 1, 0);
    expect(layers()![1]).toEqual({ itemId: 'b' });
    expect('open' in layers()![1]!).toBe(false);
  });

  it('is a no-op (no history entry) when nothing changes, and refuses an empty slot, a missing layer and a legacy rail', () => {
    open();
    const steps = store().past.length;
    expect(store().setCurtainLayerOpen('r', 1, 0).ok).toBe(true);
    expect(store().past).toHaveLength(steps);
    expect(store().setCurtainLayerOpen('r', 2, 1)).toEqual({ ok: false, reason: 'NOT_FOUND' });
    expect(store().setCurtainLayerOpen('r', 9, 1)).toEqual({ ok: false, reason: 'NOT_FOUND' });
    expect(store().setCurtainLayerOpen('nope', 0, 1)).toEqual({ ok: false, reason: 'NOT_FOUND' });
    setup();
    expect(store().setCurtainLayerOpen('r', 0, 1)).toEqual({ ok: false, reason: 'NOT_FOUND' });
  });

  it('an open layer is saved with the rail (the capability the server asks for) and does not move the curtain', () => {
    open();
    const before = store().scene!.items.map((i) => i.position);
    store().setCurtainLayerOpen('r', 1, 1);
    expect(store().scene!.items.map((i) => i.position)).toEqual(before);
    expect(store().validation!.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
  });
});

describe('the open fraction leaves with its curtain (21d review F1)', () => {
  it('deleting an open curtain clears the slot AND its open, so the next curtain added there starts closed', () => {
    const room = roomOf();
    const rail = railOf('WALL', [{ itemId: 'a', open: 1 }, {}], room);
    setup({ room, rail, items: [hung(room, rail, 'a', 'tul', 0)] });
    store().removeItem('a');
    expect(layers()).toEqual([{}, {}]);
    const out = store().addCurtainToLayer('r', 0, FON);
    if (!out.ok) throw new Error(out.reason);
    expect(layers()![0]).toEqual({ itemId: out.value });
    expect('open' in layers()![0]!).toBe(false);
  });

  it('moving a curtain to another rail clears its open; a stale open on a free slot is not inherited', () => {
    const room = roomOf();
    const rail = railOf('WALL', [{ itemId: 'a', open: 0.5 }, { open: 1 }], room);
    setup({ room, rail, items: [hung(room, rail, 'a', 'tul', 0)] });
    const out = store().addCurtainToLayer('r', 1, FON);
    if (!out.ok) throw new Error(out.reason);
    expect(layers()![1]).toEqual({ itemId: out.value });
  });
});
