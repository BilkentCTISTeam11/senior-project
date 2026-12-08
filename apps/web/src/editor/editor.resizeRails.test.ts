import { beforeEach, describe, expect, it } from 'vitest';
import { type CurtainRail, type RoomDocument, type RoomOpening, emptyScene, rectangularRoomPolygon } from '@keyif/scene-schema';
import { remapWallSpans, resizeRectangleKeepingVertices, wallsOf } from '@keyif/scene-engine';
import { type EditorProduct } from './editor.api';
import { useEditorStore, validateEditorScene } from './editor.store';
import { roomChangeImpact } from './roomChangeImpact';

// P3-2f5 §5.5 point 4: a rectangle resize carries the open design's curtain rails with their windows.
// x: 0..4, z: 0..3, CCW. Wall 0 along z = 0 (start (0, 0) fixed); wall 2 along z = 3, from (4, 3) to (0, 3), so its
// start corner moves when the width grows.
const top: RoomOpening = { id: 'top', wallIndex: 2, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1, swing: 'NONE' };
const bottom: RoomOpening = { ...top, id: 'bottom', wallIndex: 0, offset: 1.4 };
const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.7,
  openings: [top, bottom],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
const curtain: EditorProduct = {
  displayOnly: false,
  id: 'curtain',
  slug: 'curtain',
  name: 'Curtain',
  price: 0,
  currency: 'TRY',
  width: 1.4,
  depth: 0.1,
  height: 2.1,
  anchorType: 'WALL',
  fixtureType: 'NONE',
  categorySlug: 'perde',
  thumbnailUrl: null,
  available: true,
  vendor: { id: 'vendor', slug: 'vendor', companyName: 'Vendor' },
  variants: [],
  asset: { id: 'asset-curtain', version: 1, tier: 'TIER_1', glbUrl: 'https://example.test/curtain.glb' },
  assetVersions: [],
};

/** The room after the width grows from 4 to 5 m, its openings remapped the way DimensionsTab does. */
const wider = (): RoomDocument => {
  const floorPolygon = resizeRectangleKeepingVertices(room.floorPolygon, 5, 3);
  return { ...room, floorPolygon, openings: remapWallSpans(room.floorPolygon, floorPolygon, room.openings) };
};
const remap = { wallSpanRemap: { from: room.floorPolygon, to: wider().floorPolygon } };

const railOn = (wallIndex: number, scene = useEditorStore.getState().scene!) =>
  scene.curtainRails!.find((r) => r.wallIndex === wallIndex)!;
const covers = (rail: CurtainRail, window: RoomOpening) =>
  rail.offset <= window.offset + 1e-9 && rail.offset + rail.length >= window.offset + window.width - 1e-9;
const curtainItem = () => useEditorStore.getState().scene!.items.find((i) => i.productId === 'curtain')!;
const worldX = (r: RoomDocument, wallIndex: number, along: number) => {
  const wall = wallsOf(r.floorPolygon)[wallIndex]!;
  return wall.start[0] + wall.dir[0] * along;
};

beforeEach(() => {
  useEditorStore.getState().load({
    designId: 'd', roomId: 'room', name: 'D', version: 1, room, scene: emptyScene('room'), products: [curtain],
  });
  const store = useEditorStore.getState();
  store.addCurtainRail('top');
  store.addCurtainRail('bottom');
  const result = store.addItem(curtain);
  if (!result.ok) throw new Error(result.reason);
  // Centred on the top window: x = 4 - (1 + 0.6) = 2.4.
  store.moveItem(result.value, { x: 2.4, y: 1, z: 2.9 }, 2);
  useEditorStore.setState({ dirty: false });
});

describe('setRoom with a wall span remap (P3-2f5)', () => {
  it('moves a rail on the top wall with its window and re-hangs its curtain; a fixed-start wall rail is unchanged', () => {
    const before = useEditorStore.getState().scene!;
    const topRail = railOn(2);
    expect(topRail.offset).toBeCloseTo(0.85, 9);
    expect(curtainItem().position.x).toBeCloseTo(2.4, 9);
    useEditorStore.getState().setRoom(wider(), remap);
    const state = useEditorStore.getState();
    expect(railOn(2).offset).toBeCloseTo(1.85, 9);
    expect(railOn(2).length).toBe(topRail.length);
    expect(covers(railOn(2), wider().openings[0]!)).toBe(true);
    // The rail keeps its place in the room, and the curtain still hangs on it in front of the window.
    expect(worldX(wider(), 2, railOn(2).offset)).toBeCloseTo(worldX(room, 2, topRail.offset), 9);
    expect(curtainItem().position.x).toBeCloseTo(2.4, 9);
    expect(curtainItem().position.y).toBeCloseTo(railOn(2).height - curtain.height, 9);
    expect(railOn(0)).toBe(before.curtainRails!.find((r) => r.wallIndex === 0));
    expect(state.dirty).toBe(true);
  });

  it('clamps a rail that would leave its shorter wall back onto it', () => {
    // The width shrinks to 3 m: the bottom window (1.4..2.6) still fits; its rail (1.25..2.75) fits too. The top window
    // moves from offset 1 to 0, and its rail from 0.85 to -0.15, so it is clamped to 0.
    const floorPolygon = resizeRectangleKeepingVertices(room.floorPolygon, 3, 3);
    const narrower = { ...room, floorPolygon, openings: remapWallSpans(room.floorPolygon, floorPolygon, room.openings) };
    useEditorStore.getState().setRoom(narrower, { wallSpanRemap: { from: room.floorPolygon, to: floorPolygon } });
    expect(railOn(2).offset).toBe(0);
    expect(railOn(0).offset).toBeCloseTo(1.25, 9);
  });

  // Merge with CV2-16d0b: a rail over a window follows that window in every room edit (`reconcileOpeningBindings`), remap or not.
  // The wall-span remap (a rectangle resize) only moves the rails that follow no window, so nothing is moved twice.
  it('without a remap a rail moves only with its window: the same openings leave every rail alone, new ones move it once', () => {
    const rails = useEditorStore.getState().scene!.curtainRails!;
    useEditorStore.getState().setRoom({ ...wider(), openings: room.openings });
    expect(useEditorStore.getState().scene!.curtainRails).toEqual(rails);
    useEditorStore.getState().setRoom(wider());
    expect(railOn(2).offset).toBeCloseTo(1.85, 9);
  });

  it('a rail over no window follows the wall spans of a rectangle resize; one over a window is moved once, by its window', () => {
    const free: CurtainRail = { id: 'free', wallIndex: 2, offset: 2.6, length: 1, height: 2.25, mount: 'WALL' };
    useEditorStore.setState((s) => ({ scene: { ...s.scene!, curtainRails: [...(s.scene!.curtainRails ?? []), free] } }));
    useEditorStore.getState().setRoom(wider(), remap);
    const rails = useEditorStore.getState().scene!.curtainRails!;
    expect(rails.find((r) => r.id === 'free')!.offset).toBeCloseTo(3.6, 9);
    expect(railOn(2, { ...useEditorStore.getState().scene!, curtainRails: rails.filter((r) => r.id !== 'free') }).offset).toBeCloseTo(1.85, 9);
  });

  // Review fix: whether a rail follows a window is decided on the rails as they were before the reconcile. After it the rail
  // already sits over the MOVED window, so a test against the old openings missed it and moved it a second time.
  it('a large growth (more than the window width + 0.15) still moves a rail over a window once, and a free rail once', () => {
    const free: CurtainRail = { id: 'free', wallIndex: 2, offset: 0, length: 0.8, height: 2.25, mount: 'WALL' };
    useEditorStore.setState((s) => ({ scene: { ...s.scene!, curtainRails: [...(s.scene!.curtainRails ?? []), free] } }));
    const floorPolygon = resizeRectangleKeepingVertices(room.floorPolygon, 6, 3);
    const grown = { ...room, floorPolygon, openings: remapWallSpans(room.floorPolygon, floorPolygon, room.openings) };
    const topWindow = grown.openings.find((o) => o.id === 'top')!;
    expect(topWindow.offset).toBeCloseTo(3, 9);
    useEditorStore.getState().setRoom(grown, { wallSpanRemap: { from: room.floorPolygon, to: floorPolygon } });
    const rails = useEditorStore.getState().scene!.curtainRails!;
    const over = rails.find((r) => r.id !== 'free' && r.wallIndex === 2)!;
    // Window 3..4.2 and the rail's 0.15 margin on each side: 2.85..4.35, exactly on the moved window.
    expect(over.offset).toBeCloseTo(2.85, 9);
    expect(covers(over, topWindow)).toBe(true);
    // The free rail (0..0.8, over no window) follows the wall spans once: the start corner moves 2 m, so 2..2.8.
    expect(rails.find((r) => r.id === 'free')!.offset).toBeCloseTo(2, 9);
  });

  // Review fix: the impact preview passes the same wall-span remap as the save, so a curtain on a rail over no window does not
  // get a false CURTAIN_NOT_ON_RAIL block (the rail did not move in the preview, only the curtain did).
  it('the impact preview agrees with the save for a curtain on a rail over no window of a resized wall', () => {
    const free: CurtainRail = { id: 'free', wallIndex: 2, offset: 2.6, length: 1, height: 2.25, mount: 'WALL' };
    useEditorStore.setState((s) => ({ scene: { ...s.scene!, curtainRails: [...(s.scene!.curtainRails ?? []), free] } }));
    const id = curtainItem().id;
    // World x 0.9 is along 3.1 of wall 2: centred on the free rail (2.6..3.6), far from the top window (1..2.2).
    useEditorStore.getState().moveItem(id, { x: 0.9, y: 1, z: 2.9 }, 2);
    const state = useEditorStore.getState();
    const products = { curtain };
    const blocked = (impact: ReturnType<typeof roomChangeImpact>) => impact.blocked.filter((b) => b.code === 'CURTAIN_NOT_ON_RAIL').length;
    const withRemap = roomChangeImpact(room, wider(), state.scene!, products, { wallSpanRemap: remap.wallSpanRemap });
    const withoutRemap = roomChangeImpact(room, wider(), state.scene!, products);
    expect(blocked(withRemap)).toBe(0);
    // What the preview lacked before the fix: the rail stayed while the curtain moved with its wall.
    expect(blocked(withoutRemap)).toBe(1);
    // After the save (setRoom with the remap) the validator agrees with the preview.
    state.setRoom(wider(), remap);
    const after = useEditorStore.getState();
    const issues = validateEditorScene(wider(), after.scene!, products, new Map(), new Map(), after.customFurnitureBaseline).issues;
    expect(issues.filter((i) => i.code === 'CURTAIN_NOT_ON_RAIL')).toHaveLength(blocked(withRemap));
  });

  it('keeps the rail over its window through undo and redo, because past and future were remapped too', () => {
    // History: [no rails] -> [top rail] -> [top + bottom rails] -> current (curtain on the rail; main's addItem + moveItem is one step).
    expect(useEditorStore.getState().past).toHaveLength(3);
    useEditorStore.getState().setRoom(wider(), remap);
    const topOffset = () => useEditorStore.getState().scene!.curtainRails?.find((r) => r.wallIndex === 2)?.offset;
    const bottomOffset = () => useEditorStore.getState().scene!.curtainRails?.find((r) => r.wallIndex === 0)?.offset;
    // Undo walks back through current, top+bottom, top only, no rails.
    const expectedTop = [1.85, 1.85, 1.85, undefined];
    const expectedBottom = [1.25, 1.25, undefined, undefined];
    const seen: [number | undefined, number | undefined][] = [[topOffset(), bottomOffset()]];
    for (let i = 0; i < 3; i++) {
      useEditorStore.getState().undo();
      seen.push([topOffset(), bottomOffset()]);
    }
    expect(seen.map(([t]) => t)).toEqual(expectedTop);
    expect(seen.map(([, b]) => b)).toEqual(expectedBottom);
    const redone: [number | undefined, number | undefined][] = [];
    for (let i = 0; i < 3; i++) {
      useEditorStore.getState().redo();
      redone.push([topOffset(), bottomOffset()]);
    }
    expect(redone).toEqual(seen.slice(0, 3).reverse());
    expect(covers(railOn(2), wider().openings[0]!)).toBe(true);
  });
});
