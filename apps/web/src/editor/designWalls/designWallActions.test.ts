import { beforeEach, describe, expect, it } from 'vitest';
import { designOf, effectiveRoom, structureCorners } from '@keyif/scene-engine';
import { emptyScene, type Joinery, type NewWall, type PlacedItem, type WallZone } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { hostItem, loadScene, product, room as flatRoom, state } from '../recessTestKit';
import { resetDesignZoneEditForTests } from '../designZones/designZones.store';
import { zonesOf } from '../designZones/designZoneActions';
import {
  applyJoineryPreset,
  createJoinery,
  createNewWall,
  createWallZone,
  deleteDesignItem,
  newWallBetween,
  nicheMaxCm,
  nudgeWallItem,
  renameDesignItem,
  setJoineryFinish,
  setJoinerySize,
  setLining,
  setNewWallFinish,
  setNewWallSize,
  setNiche,
  setWallItemRect,
  setWallZoneFinish,
  wallIdOf,
  wallIdsReady,
} from './designWallActions';
import { resetDesignWallEditForTests, useDesignWallEdit } from './designWalls.store';

/** Room 6 x 6, 3 m high, with wall ids w0..w3 (wall 0 runs along z = 0 from x = 0 to 6). */
const walled = { ...flatRoom, walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }] };
const chair = product('chair', { anchorType: 'FLOOR', width: 0.5, depth: 0.5, height: 0.9 });
const undoDepth = () => state().past.length;
const ui = () => useDesignWallEdit.getState();
const layer = () => zonesOf();
const wallZone = (id: string) => layer().find((z) => z.id === id) as WallZone;
const issues = () => {
  const room = state().room!;
  return designOf(effectiveRoom(room, state().scene!)).conflicts;
};

beforeEach(() => {
  resetDesignZoneEditForTests();
  resetDesignWallEditForTests();
  state().setDragging(false);
  loadScene({ ...emptyScene('r'), items: [] }, [chair], walled);
});

describe('wall ids', () => {
  it('a room whose walls[] matches the polygon is ready; one without (old scans) keys nothing', () => {
    expect(wallIdsReady(state().room)).toBe(true);
    expect(wallIdOf(state().room!, 2)).toBe('w2');
    expect(wallIdsReady({ ...walled, walls: undefined })).toBe(false);
    expect(wallIdsReady({ ...walled, walls: [{ id: 'a' }] })).toBe(false);
  });
});

describe('an accent panel (one commit, one undo step)', () => {
  it('draws a panel with the wall base finish; bottom and top only when they differ from floor and ceiling; undo removes it and the key', () => {
    const before = undoDepth();
    const id = createWallZone('w0', { u0: 1, u1: 3, y0: 0.5, y1: 2.2 });
    expect(id).not.toBeNull();
    expect(undoDepth()).toBe(before + 1);
    expect(wallZone(id!)).toMatchObject({ kind: 'WALL_ZONE', wallId: 'w0', from: 1, to: 3, bottom: 0.5, top: 2.2 });
    expect(wallZone(id!).finish).toBeDefined();
    expect(ui().selectedId).toBe(id);
    const full = createWallZone('w1', { u0: 0, u1: 2, y0: 0, y1: 3 });
    const z = wallZone(full!);
    expect(z).not.toHaveProperty('top');
    expect(z).not.toHaveProperty('bottom');
    state().undo();
    state().undo();
    expect(state().scene!.designZones).toBeUndefined();
  });

  it('a wall without an id in this room is refused and adds nothing', () => {
    const before = undoDepth();
    expect(createWallZone('nope', { u0: 0, u1: 1, y0: 0, y1: 1 })).toBeNull();
    expect(undoDepth()).toBe(before);
  });

  it('dragging a side or the body commits the new span once; typing the same value again adds no history', () => {
    const id = createWallZone('w0', { u0: 1, u1: 3, y0: 0, y1: 2 })!;
    const depth = undoDepth();
    expect(setWallItemRect(id, { u0: 1, u1: 3.5, y0: 0, y1: 2 })).toBe('committed');
    expect(wallZone(id).to).toBe(3.5);
    expect(undoDepth()).toBe(depth + 1);
    expect(setWallItemRect(id, { u0: 1, u1: 3.5, y0: 0, y1: 2 })).toBe('unchanged');
    expect(undoDepth()).toBe(depth + 1);
    state().undo();
    expect(wallZone(id).to).toBe(3);
  });

  it('spans snap to 1 cm and a whole-wall span is clamped to the wall length (no refusal from rounding)', () => {
    const id = createWallZone('w0', { u0: 0, u1: 6, y0: 0, y1: 3 })!;
    expect(wallZone(id)).toMatchObject({ from: 0, to: 6 });
    setWallItemRect(id, { u0: 0.004, u1: 5.996, y0: 0, y1: 3 });
    expect(wallZone(id)).toMatchObject({ from: 0, to: 6 });
    expect(issues()).toEqual([]);
  });

  it('keyboard nudge moves the panel 1 cm (Alt 5, Shift 10) and each nudge is its own undo step', () => {
    const id = createWallZone('w0', { u0: 1, u1: 2, y0: 0.5, y1: 1.5 })!;
    const depth = undoDepth();
    expect(nudgeWallItem(id, { u0: 1, u1: 2, y0: 0.5, y1: 1.5 }, 'ArrowRight', { shift: false, alt: false }, { length: 6, height: 3 })).toBe(true);
    expect(wallZone(id)).toMatchObject({ from: 1.01, to: 2.01 });
    expect(nudgeWallItem(id, { u0: 1.01, u1: 2.01, y0: 0.5, y1: 1.5 }, 'ArrowUp', { shift: true, alt: false }, { length: 6, height: 3 })).toBe(true);
    expect(wallZone(id)).toMatchObject({ bottom: 0.6, top: 1.6 });
    expect(undoDepth()).toBe(depth + 2);
  });

  it('an overlap with another panel is KEPT and reported live (earlier wins), like the 8e zones', () => {
    createWallZone('w0', { u0: 1, u1: 3, y0: 0, y1: 2 });
    const second = createWallZone('w0', { u0: 2, u1: 4, y0: 0, y1: 2 })!;
    expect(layer()).toHaveLength(2);
    expect(ui().notice).toMatchObject({ code: 'DESIGN_ZONE_OVERLAPS_ZONE' });
    expect(issues().map((i) => i.code)).toContain('DESIGN_ZONE_OVERLAPS_ZONE');
    expect(wallZone(second)).toBeDefined();
  });

  it('a panel past the wall end is kept and refused with the outside-room code', () => {
    createWallZone('w0', { u0: 5, u1: 7, y0: 0, y1: 2 });
    expect(ui().notice).toMatchObject({ code: 'DESIGN_ZONE_OUTSIDE_ROOM' });
  });

  it('the finish is one commit (library key, free colour, product ref) and rename trims', () => {
    const id = createWallZone('w0', { u0: 1, u1: 3, y0: 0, y1: 2 })!;
    const depth = undoDepth();
    expect(setWallZoneFinish(id, { key: 'wall/paint-white', colorHex: '#aa3322' })).toBe(true);
    expect(wallZone(id).finish).toMatchObject({ colorHex: '#aa3322' });
    expect(undoDepth()).toBe(depth + 1);
    expect(setWallZoneFinish(id, { key: 'wall/paint-white', colorHex: '#aa3322' })).toBe(false); // the same pick again: no history
    expect(undoDepth()).toBe(depth + 1);
    expect(renameDesignItem(id, '  TV duvarı  ')).toBe(true);
    expect(wallZone(id).name).toBe('TV duvarı');
  });

  it('deleting removes it, clears the selection and undo brings it back', () => {
    const id = createWallZone('w0', { u0: 1, u1: 3, y0: 0, y1: 2 })!;
    expect(deleteDesignItem(id)).toBe(true);
    expect(layer()).toHaveLength(0);
    expect(ui().selectedId).toBeNull();
    state().undo();
    expect(layer()).toHaveLength(1);
  });
});

describe('lining and niche (the schema allows one of the two)', () => {
  it('a lining of 8 cm sets protrusion and clears a niche; 0 / null removes it', () => {
    const id = createWallZone('w0', { u0: 1, u1: 3, y0: 0, y1: 3 })!;
    expect(setNiche(id, 5)).toBe(true);
    expect(wallZone(id).niche).toBe(0.05);
    expect(setLining(id, 8)).toBe(true);
    expect(wallZone(id)).toMatchObject({ protrusion: 0.08 });
    expect(wallZone(id)).not.toHaveProperty('niche');
    expect(setLining(id, null)).toBe(true);
    expect(wallZone(id)).not.toHaveProperty('protrusion');
  });

  it('values outside the schema are refused before they enter the history, with their own notice', () => {
    const id = createWallZone('w0', { u0: 1, u1: 3, y0: 0, y1: 3 })!;
    const depth = undoDepth();
    expect(setLining(id, 31)).toBe(false);
    expect(ui().notice).toMatchObject({ code: 'liningRange', params: { min: 1, max: 30 } });
    expect(setLining(id, 0.5)).toBe(false);
    expect(setNiche(id, 1)).toBe(false);
    expect(ui().notice).toMatchObject({ code: 'nicheRange' });
    expect(setNiche(id, 26)).toBe(false);
    expect(undoDepth()).toBe(depth);
  });

  it('a niche deeper than nicheMax (8 cm) is kept, reported with the live code, and rendered clamped', () => {
    expect(nicheMaxCm(state().room!, 0)).toBe(8);
    const id = createWallZone('w0', { u0: 1, u1: 3, y0: 0.5, y1: 2 })!;
    expect(setNiche(id, 12)).toBe(true);
    expect(wallZone(id).niche).toBe(0.12);
    expect(ui().notice).toMatchObject({ code: 'WALL_ZONE_NICHE_TOO_DEEP', params: { max: 0.08 } });
    const resolved = designOf(effectiveRoom(state().room!, state().scene!)).wallZones.find((z) => z.zoneId === id)!;
    expect(resolved).toMatchObject({ niche: 0.12, nicheDepth: 0.08 });
    expect(setNiche(id, 6)).toBe(true);
    expect(ui().notice).toBeNull();
  });

  it('a lining or niche over a scanned door is refused with its own code (kept, red)', () => {
    const room = { ...walled, openings: [{ id: 'd', wallIndex: 0, type: 'DOOR', offset: 2, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' }] } as never;
    loadScene({ ...emptyScene('r') }, [chair], room);
    const id = createWallZone('w0', { u0: 1.5, u1: 3.5, y0: 0, y1: 2.5 })!;
    expect(setNiche(id, 5)).toBe(true);
    expect(ui().notice).toMatchObject({ code: 'WALL_ZONE_NICHE_OVER_OPENING' });
    expect(setLining(id, 5)).toBe(true);
    expect(ui().notice).toMatchObject({ code: 'WALL_ZONE_BLOCKS_OPENING' });
  });

  it('a lining is an obstacle only when it does not span floor to ceiling', () => {
    const full = createWallZone('w0', { u0: 1, u1: 3, y0: 0, y1: 3 })!;
    setLining(full, 10);
    let d = designOf(effectiveRoom(state().room!, state().scene!));
    expect(d.obstacles).toHaveLength(0); // a structure instead
    deleteDesignItem(full);
    const partial = createWallZone('w0', { u0: 1, u1: 3, y0: 0, y1: 1.2 })!;
    setLining(partial, 10);
    d = designOf(effectiveRoom(state().room!, state().scene!));
    expect(d.obstacles).toMatchObject([{ zoneId: partial, kind: 'lining', baseY: 0, topY: 1.2 }]);
  });
});

describe('a new wall', () => {
  it('its centre line runs through both tapped points (the engine rotation convention)', () => {
    for (const [a, b] of [[[1, 2], [4, 2]], [[2, 1], [2, 5]], [[1, 1], [3, 4]], [[5, 5], [1, 2]]] as const) {
      const g = newWallBetween([...a], [...b], 0.1)!;
      const c = structureCorners({ id: 'x', kind: 'WALL', shape: 'RECT', ...g } as never);
      // The centre line is the midline of the two end edges of the rectangle.
      const sorted = c.map((p) => ({ p, d: Math.min(Math.hypot(p[0] - a[0], p[1] - a[1]), Math.hypot(p[0] - b[0], p[1] - b[1])) })).sort((m, n) => m.d - n.d);
      for (const e of [a, b]) {
        const near = sorted.filter(({ p }) => Math.hypot(p[0] - e[0], p[1] - e[1]) < 0.06).map(({ p }) => p);
        expect(near).toHaveLength(2);
        expect((near[0]![0] + near[1]![0]) / 2).toBeCloseTo(e[0], 2);
        expect((near[0]![1] + near[1]![1]) / 2).toBeCloseTo(e[1], 2);
      }
    }
  });

  it('two points under 10 cm apart are refused; otherwise one commit adds it, selected, with the wall finish', () => {
    expect(createNewWall([1, 1], [1.05, 1], 0.1)).toBeNull();
    expect(ui().notice).toMatchObject({ code: 'wallTooShort' });
    const depth = undoDepth();
    const id = createNewWall([1, 3], [4, 3], 0.1)!;
    expect(undoDepth()).toBe(depth + 1);
    expect(layer().find((z) => z.id === id)).toMatchObject({ kind: 'NEW_WALL', x: 2.5, z: 3, width: 3, depth: 0.1 });
    expect(ui().selectedId).toBe(id);
    // it is a structure of the effective room: items collide with it
    expect(effectiveRoom(state().room!, state().scene!).structures).toHaveLength(1);
  });

  it('thickness and hanging are one commit each; out-of-range thickness is refused', () => {
    const id = createNewWall([1, 3], [4, 3], 0.1)!;
    expect(setNewWallSize(id, { thicknessCm: 20 })).toBe(true);
    expect((layer().find((z) => z.id === id) as NewWall).depth).toBe(0.2);
    expect(setNewWallSize(id, { dropCm: 40 })).toBe(true);
    expect((layer().find((z) => z.id === id) as NewWall).drop).toBe(0.4);
    expect(setNewWallSize(id, { dropCm: null })).toBe(true);
    expect(layer().find((z) => z.id === id)).not.toHaveProperty('drop');
    expect(setNewWallSize(id, { thicknessCm: 2 })).toBe(false);
    expect(ui().notice).toMatchObject({ code: 'thicknessRange' });
    expect(setNewWallFinish(id, { key: 'wall/paint-white', colorHex: '#112233' })).toBe(true);
    expect(designOf(effectiveRoom(state().room!, state().scene!)).structureFinishes).toHaveLength(1);
  });

  it('overlap refusals: a new wall over another new wall is kept and reported (earlier wins); one outside the room too', () => {
    createNewWall([1, 3], [4, 3], 0.1);
    createNewWall([2, 3], [5, 3], 0.1);
    expect(ui().notice).toMatchObject({ code: 'NEW_WALL_OVERLAPS_SOLID' });
    createNewWall([5, 3], [8, 3], 0.1);
    expect(ui().notice).toMatchObject({ code: 'DESIGN_ZONE_OUTSIDE_ROOM' });
  });

  it('a new wall across a scanned door is refused with NEW_WALL_BLOCKS_OPENING', () => {
    const room = { ...walled, openings: [{ id: 'd', wallIndex: 0, type: 'DOOR', offset: 2, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' }] } as never;
    loadScene({ ...emptyScene('r') }, [chair], room);
    createNewWall([2.4, 0.04], [2.4, 3], 0.1);
    expect(ui().notice).toMatchObject({ code: 'NEW_WALL_BLOCKS_OPENING' });
  });
});

describe('joinery', () => {
  it('presets set depth, height and base height; the box is unpriced and never takes a product finish', () => {
    const id = createJoinery('w0', 1, 2.6, 'tv-unit')!;
    expect(layer().find((z) => z.id === id)).toMatchObject({ kind: 'JOINERY', wallId: 'w0', from: 1, to: 2.6, depth: 0.4, height: 0.55, baseY: 0.3, type: 'tv-unit' });
    expect(applyJoineryPreset(id, 'wardrobe')).toBe(true);
    expect(layer().find((z) => z.id === id)).toMatchObject({ type: 'wardrobe', depth: 0.6, height: 2.4, baseY: 0 });
    expect(setJoineryFinish(id, { key: 'wall/paint-white', colorHex: '#445566', productId: '11111111-1111-4111-8111-111111111111' })).toBe(true);
    expect((layer().find((z) => z.id === id) as Joinery).finish).toEqual({ key: 'wall/paint-white', colorHex: '#445566' });
    expect(designOf(effectiveRoom(state().room!, state().scene!)).joinery).toHaveLength(1);
  });

  it('sizes are one commit; ranges are refused; a box over a scanned window / over another box is kept and reported', () => {
    const id = createJoinery('w0', 1, 2.6, 'custom')!;
    expect(setJoinerySize(id, { depthCm: 50, heightCm: 80, baseCm: 10 })).toBe(true);
    expect(layer().find((z) => z.id === id)).toMatchObject({ depth: 0.5, height: 0.8, baseY: 0.1 });
    expect(setJoinerySize(id, { depthCm: 10 })).toBe(false);
    expect(ui().notice).toMatchObject({ code: 'depthRange' });
    expect(setJoinerySize(id, { baseCm: 300 })).toBe(false);
    expect(setJoinerySize(id, { heightCm: 400 })).toBe(false);
    createJoinery('w0', 2, 3.5, 'custom');
    expect(ui().notice).toMatchObject({ code: 'JOINERY_OVERLAPS_JOINERY' });
  });

  it('a box becomes a placement obstacle with its base-floor y range (spec 3.4)', () => {
    const id = createJoinery('w0', 1, 3, 'tv-unit')!;
    const o = designOf(effectiveRoom(state().room!, state().scene!)).obstacles;
    expect(o).toMatchObject([{ zoneId: id, kind: 'joinery', baseY: 0.3 }]);
    expect(o[0]!.topY).toBeCloseTo(0.85, 9);
    expect(o[0]!.footprint).toHaveLength(4);
  });

  it('the schema stays the gate: a box taller than the ceiling is reported by the layer', () => {
    const id = createJoinery('w0', 1, 3, 'wardrobe')!;
    expect(setJoinerySize(id, { baseCm: 100 })).toBe(true);
    expect(ui().notice).toMatchObject({ code: 'DESIGN_ZONE_GEOMETRY' });
  });
});

describe('the zone editor and the wall editor share one layer and one history', () => {
  it('a floor-item re-level never runs for a wall edit (nothing else moves)', () => {
    loadScene({ ...emptyScene('r'), items: [hostItem('c', 'chair', { position: { x: 3, y: 0, z: 3 } } as Partial<PlacedItem>)] }, [chair], walled);
    const before = JSON.stringify(state().scene!.items);
    createWallZone('w0', { u0: 1, u1: 3, y0: 0, y1: 2 });
    expect(JSON.stringify(state().scene!.items)).toBe(before);
  });
  it('the store of an untouched design stays without the key', () => {
    expect(state().scene!.designZones).toBeUndefined();
    expect(useEditorStore.getState().past.length).toBe(0);
  });
});
