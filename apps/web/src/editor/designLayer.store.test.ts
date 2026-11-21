import { beforeEach, describe, expect, it } from 'vitest';
import { designOf, effectiveRoom, floorElevationAt } from '@keyif/scene-engine';
import { SceneDocumentSchema, emptyScene, type DesignZone, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { buildPlacedItem } from './buildPlacedItem';
import { selectEffectiveRoom } from './editor.store';
import { hostItem, loadScene, product, room as flatRoom, state } from './recessTestKit';

/**
 * LV-8 ADR-1 stage 1b, web side: a design that carries a layer keeps it through the store (round trip) and floor items stand on the
 * designed levels. Room 6 x 6 (`recessTestKit`). There is no editor for zones yet: these tests drive the store only.
 */
const chair = product('chair', { anchorType: 'FLOOR', width: 0.5, depth: 0.5, height: 0.9 });
const zones = (list: unknown[]): DesignZone[] => SceneDocumentSchema.parse({ ...emptyScene('r'), designZones: list }).designZones as DesignZone[];
const rise = { id: 'rise', kind: 'FLOOR_ZONE', polygon: [[3, 0], [6, 0], [6, 6], [3, 6]], elevation: 0.15, finish: { key: 'floor/tile-grey' } };
const withLayer = (items: PlacedItem[] = []): SceneDocument => ({ ...emptyScene('r'), items, designZones: zones([rise]) });
const item = (id: string, x: number, z: number): PlacedItem => hostItem(id, 'chair', { position: { x, y: 0, z } });
const pos = (id: string) => state().scene!.items.find((i) => i.id === id)!.position;

beforeEach(() => {
  state().setDragging(false);
});

describe('the store keeps facts raw and the layer whole', () => {
  it('load keeps the raw room (no synthetic rise in it) and the layer in the scene, same array', () => {
    const scene = withLayer();
    loadScene(scene, [chair]);
    expect(state().room).toBe(flatRoom);
    expect(state().room!.raisedAreas).toHaveLength(0);
    expect(state().scene!.designZones).toBe(scene.designZones);
  });

  it('selectEffectiveRoom is the raw room without a layer, the designed room with one', () => {
    loadScene({ ...emptyScene('r') }, [chair]);
    expect(selectEffectiveRoom(state())).toBe(flatRoom);
    loadScene(withLayer(), [chair]);
    const eff = selectEffectiveRoom(state())!;
    expect(eff).not.toBe(flatRoom);
    expect(eff.raisedAreas.map((a) => a.id)).toEqual(['dz:rise']);
    expect(designOf(eff as never).floorFinishes).toHaveLength(1);
    expect(selectEffectiveRoom(state())).toBe(eff); // memoised
  });

  it('an edit (move, add, name, undo, redo) carries the layer through unchanged', () => {
    loadScene(withLayer([item('c', 1, 1)]), [chair]);
    const layer = state().scene!.designZones;
    state().moveItem('c', { x: 2, y: 0, z: 2 }, undefined, { snap: false });
    expect(state().scene!.designZones).toBe(layer);
    state().setName('Yeni');
    state().addItem(chair, { x: 1, z: 4 });
    expect(state().scene!.designZones).toBe(layer);
    state().undo();
    expect(state().scene!.designZones).toBe(layer);
    state().redo();
    expect(state().scene!.designZones).toBe(layer);
    // and the JSON the save sends keeps it whole
    expect(JSON.parse(JSON.stringify(state().scene)).designZones).toEqual(JSON.parse(JSON.stringify(layer)));
  });
});

describe('floor items stand on designed levels (settleOnFloor, addItem, buildPlacedItem)', () => {
  it('moveItem onto a designed rise lifts the item to the zone elevation; off it, back to the floor', () => {
    loadScene(withLayer([item('c', 1, 3)]), [chair]);
    state().moveItem('c', { x: 4.5, y: 0, z: 3 }, undefined, { snap: false });
    expect(pos('c').y).toBe(0.15);
    state().moveItem('c', { x: 1, y: 0, z: 3 }, undefined, { snap: false });
    expect(pos('c').y).toBe(0);
  });

  it('a room without the layer: the same move stays at floor level (byte-identical behaviour)', () => {
    loadScene({ ...emptyScene('r'), items: [item('c', 1, 3)] }, [chair]);
    state().moveItem('c', { x: 4.5, y: 0, z: 3 }, undefined, { snap: false });
    expect(pos('c').y).toBe(0);
  });

  it('addItem at a point on the zone, and buildPlacedItem for a pose on it, take the zone elevation', () => {
    loadScene(withLayer(), [chair]);
    const added = state().addItem(chair, { x: 4.5, z: 3 });
    expect(added.ok).toBe(true);
    expect(state().scene!.items.at(-1)!.position.y).toBe(0.15);
    const built = buildPlacedItem(flatRoom, withLayer(), chair, { position: { x: 4.5, z: 3 }, rotationY: 0 });
    expect(built.position.y).toBe(0.15);
    expect(buildPlacedItem(flatRoom, { ...emptyScene('r') }, chair, { position: { x: 4.5, z: 3 }, rotationY: 0 }).position.y).toBe(0);
  });

  it('the validator reads the designed room too (no STEP_STRADDLE-free item floating: a lifted item on the rise is clean)', () => {
    loadScene(withLayer([item('c', 1, 3)]), [chair]);
    state().moveItem('c', { x: 4.5, y: 0, z: 3 }, undefined, { snap: false });
    const eff = effectiveRoom(flatRoom, state().scene!);
    expect(floorElevationAt(eff, 4.5, 3)).toBe(0.15);
    expect((state().validation?.issues ?? []).filter((i) => i.severity === 'BLOCK')).toEqual([]);
  });
});
