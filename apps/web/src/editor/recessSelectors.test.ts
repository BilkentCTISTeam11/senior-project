import { describe, expect, it } from 'vitest';
import { recessCutoutsByHost } from '@keyif/scene-engine';
import { dimsOf, recessRootGeometryMapOf } from './editor.store';
import {
  EMPTY_RECESS_FEED,
  recessGuestIdsOf,
  selectHostRecessCutouts,
  selectRecessCutouts,
  selectRecessPreview,
} from './recessSelectors';
import { counter, gateOffSink, guestItem, hostItem, loadScene, room, sceneOf, sink, state } from './recessTestKit';

const sinkAt = (id: string, x: number, z = 3) => guestItem(id, 'sink', 'host', { x, y: 0.7, z });
const saved = () => sceneOf([hostItem(), sinkAt('b', 3.4), sinkAt('a', 2.6)]);

describe('selectRecessCutouts (S-03)', () => {
  it('returns exactly recessCutoutsByHost for the saved scene', () => {
    loadScene(saved(), [counter(), sink()]);
    const expected = recessCutoutsByHost(
      state().scene!,
      dimsOf(state().products),
      room.floorPolygon,
      recessRootGeometryMapOf(state().products),
    );
    expect(selectRecessCutouts(state())).toEqual(expected);
    expect(selectRecessCutouts(state()).get('host')!.cutouts.map((c) => c.guestId)).toEqual(['a', 'b']);
    expect(selectHostRecessCutouts('host')(state())).toBe(selectRecessCutouts(state()).get('host'));
    expect(selectHostRecessCutouts('nobody')(state())).toBeUndefined();
  });

  it('is stable under shuffled item order and memoises on an unchanged scene', () => {
    loadScene(saved(), [counter(), sink()]);
    const first = selectRecessCutouts(state());
    expect(selectRecessCutouts(state())).toBe(first);
    // An edit that does not move an opening (a wall colour) reuses the very same feed.
    state().setWall('paint-1');
    expect(selectRecessCutouts(state())).toBe(first);
    // Reordering the items changes nothing structurally and keeps every host entry's identity.
    state().commit((s) => ({ ...s, items: [...s.items].reverse() }));
    expect(selectRecessCutouts(state())).toBe(first);
    // Moving a sink produces a new entry for that host only.
    state().moveItem('a', { x: 2.55, y: 0, z: 3 });
    expect(selectRecessCutouts(state()).get('host')).not.toBe(first.get('host'));
  });

  it('caps at four openings with overflow, matching the engine (no renderer-side slicing)', () => {
    const many = [0, 1, 2, 3, 4].map((i) => sinkAt(`s${i}`, 2.2 + i * 0.35));
    loadScene(sceneOf([hostItem(), ...many]), [counter(), sink()]);
    const entry = selectRecessCutouts(state()).get('host')!;
    expect(entry.overflow).toBe(true);
    expect(entry.cutouts.map((c) => c.guestId)).toEqual(['s0', 's1', 's2', 's3']);
  });

  it('feeds the read-only, walkthrough and undo scenes from the stored scene', () => {
    loadScene(saved(), [counter(), sink()]);
    state().enterWalkthrough();
    expect(selectRecessCutouts(state()).get('host')!.cutouts).toHaveLength(2);
    state().exitWalkthrough();
    state().commit((s) => ({ ...s, items: s.items.filter((i) => i.id !== 'a') }));
    expect(selectRecessCutouts(state()).get('host')!.cutouts).toHaveLength(1);
    state().undo();
    expect(selectRecessCutouts(state()).get('host')!.cutouts).toHaveLength(2);
  });

  it('is the shared empty feed with no scene, with no recessed guest, and while the gate is off', () => {
    expect(selectRecessCutouts({ scene: null, room: null, products: {} })).toBe(EMPTY_RECESS_FEED);
    loadScene(sceneOf([hostItem()]), [counter(), sink()]);
    expect(selectRecessCutouts(state())).toBe(EMPTY_RECESS_FEED);
    // Populated raw metadata with the resolved triple 0/false/null draws nothing.
    loadScene(sceneOf([hostItem(), guestItem('s', 'sink', 'host', { x: 3, y: 0.9, z: 3 })]), [counter(), gateOffSink()]);
    expect(selectRecessCutouts(state())).toBe(EMPTY_RECESS_FEED);
  });

  it('recessGuestIdsOf lists the placed items that resolve a depth and is empty with the gate off', () => {
    loadScene(saved(), [counter(), sink()]);
    expect([...recessGuestIdsOf(state().scene, state().products)].sort()).toEqual(['a', 'b']);
    loadScene(saved(), [counter(), gateOffSink()]);
    expect(recessGuestIdsOf(state().scene, state().products).size).toBe(0);
    expect(recessGuestIdsOf(null, {}).size).toBe(0);
  });
});

describe('selectRecessPreview', () => {
  it('exists only while a valid recessed pick is active, for the active host, and leaves history alone', () => {
    loadScene(sceneOf([hostItem()]), [counter(), sink()]);
    expect(selectRecessPreview(state())).toBeNull();
    state().addItem(state().products.sink!);
    const preview = selectRecessPreview(state())!;
    expect(preview.hostId).toBe('host');
    expect(selectRecessPreview(state())).toBe(preview); // memoised on the unchanged pick
    expect(state().dirty).toBe(false);
    expect(state().past).toHaveLength(0);
    // Tapping the host with an unplaceable pose reports the reason and removes the mask.
    state().previewSurface({ x: 3.98, y: 5, z: 3 }, { x: 0, y: -1, z: 0 });
    expect(state().surfacePick!.reason).toBe('editor.recess.reasons.margin');
    expect(selectRecessPreview(state())).toBeNull();
    state().previewSurface({ x: 3, y: 5, z: 3 }, { x: 0, y: -1, z: 0 });
    expect(selectRecessPreview(state())).not.toBeNull();
    // Cancel, a camera-mode change and a sheet exit all drop the pick and with it the mask.
    state().cancelSurfacePick();
    expect(selectRecessPreview(state())).toBeNull();
    state().addItem(state().products.sink!);
    state().setCameraMode('TOP_DOWN');
    expect(selectRecessPreview(state())).toBeNull();
    state().addItem(state().products.sink!);
    state().openSheet('room');
    expect(selectRecessPreview(state())).toBeNull();
    expect(state().dirty).toBe(false);
    expect(state().past).toHaveLength(0);
  });

  it('is null for an ordinary pick', () => {
    loadScene(sceneOf([hostItem()]), [counter(), gateOffSink()]);
    state().addItem(state().products.sink!);
    expect(state().surfacePick).not.toBeNull();
    expect(selectRecessPreview(state())).toBeNull();
  });
});
