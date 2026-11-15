import { beforeEach, describe, expect, it } from 'vitest';
import { designOf, effectiveRoom, zoneNetArea } from '@keyif/scene-engine';
import { SceneDocumentSchema, emptyScene, type DesignZone, type PlacedItem } from '@keyif/scene-schema';
import { surfaceRef } from '../surfaceProducts';
import { useEditorStore } from '../editor.store';
import { hostItem, loadScene, product, room as flatRoom, state } from '../recessTestKit';
import {
  commitLayer,
  createZone,
  deleteZone,
  layerIssuesNow,
  levelUnderZone,
  nudgeZoneHandle,
  rectPolygon,
  releaseZoneDrag,
  renameZone,
  setZoneFinish,
  setZoneLevel,
  splitSurface,
  zoneVertexCommand,
  zonesOf,
} from './designZoneActions';
import { resetDesignZoneEditForTests, useDesignZoneEdit } from './designZones.store';

/** Room 6 x 6 (`recessTestKit`). A chair stands on the floor; zone edits go through the editor's `commit()` (one undo step each). */
const chair = product('chair', { anchorType: 'FLOOR', width: 0.5, depth: 0.5, height: 0.9 });
const item = (id: string, x: number, z: number): PlacedItem => hostItem(id, 'chair', { position: { x, y: 0, z } });
const zones = (list: unknown[]): DesignZone[] => SceneDocumentSchema.parse({ ...emptyScene('r'), designZones: list }).designZones as DesignZone[];
const pasteRise = (id = 'rise') => ({ id, kind: 'FLOOR_ZONE', polygon: [[3, 0], [6, 0], [6, 6], [3, 6]], elevation: 0.15, finish: { key: 'floor/tile-grey' } });
const undoDepth = () => state().past.length;

beforeEach(() => {
  resetDesignZoneEditForTests();
  state().setDragging(false);
  loadScene({ ...emptyScene('r'), items: [item('c', 4.5, 3)] }, [chair]);
});

describe('creating zones (one commit, one undo step)', () => {
  it('a rectangle becomes a floor zone with the surface base finish; undo removes it and the key', () => {
    const before = undoDepth();
    const id = createZone('FLOOR', rectPolygon([1, 1], [3, 2]));
    expect(id).not.toBeNull();
    expect(undoDepth()).toBe(before + 1);
    const zone = zonesOf()[0]!;
    expect(zone).toMatchObject({ kind: 'FLOOR_ZONE', polygon: [[1, 1], [3, 1], [3, 2], [1, 2]], finish: state().scene!.floor });
    expect(useDesignZoneEdit.getState().selectedId).toBe(id);
    expect(zoneNetArea(effectiveRoom(flatRoom, state().scene!), id!)).toBeCloseTo(2, 6);
    state().undo();
    expect(state().scene!.designZones).toBeUndefined();
  });

  it('a ceiling zone gets the ceiling finish; a free polygon with 5 corners is kept as drawn (cm rounded)', () => {
    const id = createZone('CEILING', [[1, 1], [2.004, 1], [2.5, 1.5], [2, 2], [1, 2]]);
    const zone = zonesOf().find((z) => z.id === id)!;
    expect(zone.kind).toBe('CEILING_ZONE');
    expect((zone as { polygon: number[][] }).polygon[1]).toEqual([2, 1]);
    expect((zone as { finish: { key: string } }).finish.key).toBe(surfaceRef(state().scene!, 'CEILING').key);
  });

  it('a zone outside the room is refused with the layer code and nothing is committed', () => {
    const before = undoDepth();
    expect(createZone('FLOOR', rectPolygon([5, 5], [8, 8]))).toBeNull();
    expect(useDesignZoneEdit.getState().notice?.code).toBe('DESIGN_ZONE_OUTSIDE_ROOM');
    expect(undoDepth()).toBe(before);
    expect(state().scene!.designZones).toBeUndefined();
  });

  it('a zone overlapping another is kept and flagged (the partition rule shows as a live issue)', () => {
    createZone('FLOOR', rectPolygon([1, 1], [3, 3]));
    createZone('FLOOR', rectPolygon([2, 2], [4, 4]));
    expect(zonesOf()).toHaveLength(2);
    expect(layerIssuesNow().map((i) => i.code)).toContain('DESIGN_ZONE_OVERLAPS_ZONE');
  });

  it('the 33rd corner is refused by the schema-level cap (a polygon over 32 corners never reaches the layer)', () => {
    const big = Array.from({ length: 33 }, (_, i) => [3 + 2 * Math.cos((i / 33) * 2 * Math.PI), 3 + 2 * Math.sin((i / 33) * 2 * Math.PI)] as [number, number]);
    expect(createZone('FLOOR', big)).toBeNull();
    expect(useDesignZoneEdit.getState().notice?.code).toBe('vertexCap');
  });
});

describe('split by a line', () => {
  it('the whole floor: the chosen side becomes one zone', () => {
    const id = splitSurface('FLOOR', null, { a: [3, -1], b: [3, 7] }, 'first');
    expect(zonesOf()).toHaveLength(1);
    const area = zoneNetArea(effectiveRoom(flatRoom, state().scene!), id!)!;
    expect(area).toBeCloseTo(18, 3);
  });

  it('a zone is replaced by two pieces in ONE commit; both keep the finish; undo restores the single zone', () => {
    const id = createZone('FLOOR', rectPolygon([1, 1], [5, 3]))!;
    setZoneFinish(id, { key: 'floor/wood-oak' });
    const before = undoDepth();
    splitSurface('FLOOR', id, { a: [3, 0], b: [3, 4] }, 'first');
    expect(undoDepth()).toBe(before + 1);
    const list = zonesOf();
    expect(list).toHaveLength(2);
    expect(list.map((z) => (z as { finish: { key: string } }).finish.key)).toEqual(['floor/wood-oak', 'floor/wood-oak']);
    expect(list[0]!.id).toBe(id);
    state().undo();
    expect(zonesOf()).toHaveLength(1);
  });

  it('a line that misses the zone is refused with the split code', () => {
    const id = createZone('FLOOR', rectPolygon([1, 1], [2, 2]))!;
    expect(splitSurface('FLOOR', id, { a: [4, 0], b: [4, 6] }, 'first')).toBeNull();
    expect(useDesignZoneEdit.getState().notice?.code).toMatch(/^split\./);
  });
});

describe('edit, finish, delete', () => {
  it('a vertex drag is one commit; a drag outside the room reverts with a notice; vertex commands work', () => {
    const id = createZone('FLOOR', rectPolygon([1, 1], [3, 3]))!;
    const before = undoDepth();
    expect(releaseZoneDrag(id, { type: 'vertex', index: 2 }, [3.5, 3.5], { snap: false })).toBe('committed');
    expect(undoDepth()).toBe(before + 1);
    expect((zonesOf()[0] as { polygon: number[][] }).polygon[2]).toEqual([3.5, 3.5]);
    expect(releaseZoneDrag(id, { type: 'vertex', index: 2 }, [9, 9], { snap: false })).toBe('reverted');
    expect(useDesignZoneEdit.getState().notice?.code).toBe('DESIGN_ZONE_OUTSIDE_ROOM');
    expect(undoDepth()).toBe(before + 1);
    expect(zoneVertexCommand(id, { type: 'insert', edge: 0 })).toBe(true);
    expect((zonesOf()[0] as { polygon: unknown[] }).polygon).toHaveLength(5);
    expect(zoneVertexCommand(id, { type: 'addHole' })).toBe(true);
    expect((zonesOf()[0] as { holes?: unknown[] }).holes).toHaveLength(1);
  });

  it('keyboard nudge moves a vertex 1 cm (Shift 10 cm)', () => {
    const id = createZone('FLOOR', rectPolygon([1, 1], [3, 3]))!;
    expect(nudgeZoneHandle(id, { type: 'vertex', index: 0 }, [1, 1], 'ArrowRight', { shift: false, alt: false })).toBe(true);
    expect((zonesOf()[0] as { polygon: number[][] }).polygon[0]).toEqual([1.01, 1]);
    expect(nudgeZoneHandle(id, { type: 'vertex', index: 0 }, [1.01, 1], 'ArrowDown', { shift: true, alt: false })).toBe(true);
    expect((zonesOf()[0] as { polygon: number[][] }).polygon[0]).toEqual([1.01, 1.1]);
    expect(nudgeZoneHandle(id, { type: 'body', from: [0, 0] }, [1, 1], 'ArrowRight', { shift: false, alt: false })).toBe(false);
  });

  it('the finish pick (product, free colour) and the paint swap are one commit each and undo restores the previous finish', () => {
    const id = createZone('FLOOR', rectPolygon([1, 1], [3, 3]))!;
    const before = undoDepth();
    setZoneFinish(id, { key: 'floor/tile-grey', colorHex: '#a1b2c3' });
    expect((zonesOf()[0] as { finish: { colorHex?: string } }).finish.colorHex).toBe('#a1b2c3');
    setZoneFinish(id, { key: 'floor/tile-grey', productId: '00000000-0000-4000-8000-0000000000a1' });
    expect(undoDepth()).toBe(before + 2);
    const finish = (zonesOf()[0] as { finish: { productId?: string; colorHex?: string } }).finish;
    expect(finish).toEqual({ key: 'floor/tile-grey', productId: '00000000-0000-4000-8000-0000000000a1' });
    state().undo();
    expect((zonesOf()[0] as { finish: { colorHex?: string } }).finish.colorHex).toBe('#a1b2c3');
  });

  it('rename keeps the name within 40 characters; deleting the last zone removes the key (byte-identical design)', () => {
    const id = createZone('FLOOR', rectPolygon([1, 1], [3, 3]))!;
    renameZone(id, 'Tezgâh önü'.padEnd(60, 'x'));
    expect((zonesOf()[0] as { name?: string }).name).toHaveLength(40);
    expect(deleteZone(id)).toBe(true);
    expect('designZones' in state().scene!).toBe(false);
    expect(useDesignZoneEdit.getState().selectedId).toBeNull();
  });
});

describe('level: a designed rise and the same-commit re-level', () => {
  it('a rise lifts the floor items inside it in the SAME commit, the notice counts them, ONE undo returns both; an item outside is untouched', () => {
    loadScene({ ...emptyScene('r'), items: [item('in', 4.5, 3), item('out', 1, 3)] }, [chair]);
    const id = createZone('FLOOR', [[3, 0], [6, 0], [6, 6], [3, 6]])!;
    const before = undoDepth();
    expect(setZoneLevel(id, 15)).toBe(true);
    expect(undoDepth()).toBe(before + 1);
    const y = (i: string) => state().scene!.items.find((x) => x.id === i)!.position.y;
    expect(y('in')).toBe(0.15);
    expect(y('out')).toBe(0);
    expect(useDesignZoneEdit.getState().relevel).toEqual({ count: 1, skipped: 0 });
    state().undo();
    expect(y('in')).toBe(0);
    expect(zonesOf()[0]).not.toHaveProperty('elevation');
  });

  it('an item that was hovering is not moved and is counted as skipped', () => {
    loadScene({ ...emptyScene('r'), items: [item('h', 4.5, 3)] }, [chair]);
    // `load` settles floor items: lift it AFTER loading (a hand-set height).
    useEditorStore.setState((s) => ({ scene: { ...s.scene!, items: s.scene!.items.map((i) => ({ ...i, position: { ...i.position, y: 0.5 } })) } }));
    const id = createZone('FLOOR', [[3, 0], [6, 0], [6, 6], [3, 6]])!;
    setZoneLevel(id, 15);
    expect(state().scene!.items[0]!.position.y).toBe(0.5);
    expect(useDesignZoneEdit.getState().relevel).toEqual({ count: 0, skipped: 1 });
  });

  it('removing the level lowers the item again (also one commit); a rise outside 2..60 cm is refused', () => {
    loadScene({ ...emptyScene('r'), designZones: zones([pasteRise()]), items: [{ ...item('in', 4.5, 3), position: { x: 4.5, y: 0.15, z: 3 } }] }, [chair]);
    expect(levelUnderZone('rise')).toBe(0);
    expect(setZoneLevel('rise', null)).toBe(true);
    expect(state().scene!.items[0]!.position.y).toBe(0);
    expect(setZoneLevel('rise', 90)).toBe(false);
    expect(useDesignZoneEdit.getState().notice?.code).toBe('levelRange');
    expect(setZoneLevel('rise', 1)).toBe(false);
  });

  it('a rise over a scanned podium is refused live (podium overlap code), the zone is kept red', () => {
    const podium = { ...flatRoom, raisedAreas: [{ id: 'p', x: 3, z: 3, width: 2, depth: 2, elevation: 0.2 }] };
    useEditorStore_setRoom(podium);
    const id = createZone('FLOOR', [[3, 3], [5, 3], [5, 5], [3, 5]])!;
    setZoneLevel(id, 10);
    expect(layerIssuesNow().map((i) => i.code)).toContain('DESIGN_ZONE_OVERLAPS_FACT');
    expect(designOf(effectiveRoom(podium, state().scene!)).conflicts.map((c) => c.code)).toContain('DESIGN_ZONE_OVERLAPS_FACT');
  });
});

describe('commitLayer without a change', () => {
  it('returns false and adds no undo step', () => {
    const before = undoDepth();
    expect(commitLayer([])).toBe(false);
    expect(undoDepth()).toBe(before);
  });
});

function useEditorStore_setRoom(room: typeof flatRoom): void {
  // The raw room is a fact: load a design on a room with the scanned podium.
  loadScene({ ...emptyScene('r'), items: [] }, [chair], room);
}

describe('no empty undo steps (review)', () => {
  it('the same level twice, the same finish twice and an unchanged layer add no history entry', () => {
    const id = createZone('FLOOR', [[3, 0], [6, 0], [6, 6], [3, 6]])!;
    expect(setZoneLevel(id, 15)).toBe(true);
    const depth = undoDepth();
    expect(setZoneLevel(id, 15)).toBe(false);
    const finish = { ...(zonesOf()[0] as { finish: object }).finish } as never;
    expect(setZoneFinish(id, finish)).toBe(false);
    expect(commitLayer([...zonesOf()])).toBe(false);
    expect(undoDepth()).toBe(depth);
  });

  it('levelUnderZone samples a point INSIDE a concave zone (an L whose bbox centre is outside)', () => {
    const podium = { ...flatRoom, raisedAreas: [{ id: 'p', x: 3.2, z: 3.2, width: 2.5, depth: 2.5, elevation: 0.2 }] };
    loadScene({ ...emptyScene('r'), items: [] }, [chair], podium);
    // L-shape: its bbox centre (3, 3) is the notch, outside the polygon; the polygon itself lies off the podium.
    const L: [number, number][] = [[0, 0], [6, 0], [6, 1.5], [1.5, 1.5], [1.5, 6], [0, 6]];
    const id = createZone('FLOOR', L)!;
    expect(levelUnderZone(id)).toBe(0);
  });
});
