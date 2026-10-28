import { afterEach, describe, expect, it, vi } from 'vitest';
import { previousSurfaceBindingsOf, recessPlacement, type PlacementIssue } from '@keyif/scene-engine';
import type { PlacedItem } from '@keyif/scene-schema';
import { dimsOf, rayPlanesOf, recessRootGeometryMapOf, recessSpot, surfaceGrabPlaneY, surfaceRepickAvailable, useEditorStore } from './editor.store';
import {
  EMPTY_RECESS_FEED,
  recessGuestIdsOf,
  selectRecessCutouts,
  selectRecessPreview,
} from './recessSelectors';
import { registerSurfaceCameraTarget } from './surfaceCamera';
import {
  counter,
  down,
  gateOffSink,
  guestItem,
  hostItem,
  loadScene,
  product,
  room,
  sceneOf,
  sink,
  state,
  tap,
} from './recessTestKit';

/**
 * CV2-09b1: the real store with the real shared validator and the 09a2 queries (no mocks of either).
 * Geometry used throughout: a 2.0 x 0.6 x 0.9 worktop at (3, 3), a 0.6 x 0.4 sink recessed 0.2 m, so a
 * placed sink stands at baseY = 0.9 - 0.2 = 0.7 while the physical top is 0.9.
 */
const TOP = 0.9;
const BASE = 0.7;
const surfaceIssues = (): PlacementIssue[] =>
  (state().validation?.issues ?? []).filter((i) => i.code === 'ANCHOR_SURFACE');
const reasons = () => surfaceIssues().map((i) => i.details?.reason);
const guests = () => state().scene!.items.filter((i) => i.anchor === 'SURFACE');
const sinkItem = (id: string, x: number, z = 3, extra: Partial<PlacedItem> = {}) =>
  guestItem(id, 'sink', 'host', { x, y: BASE, z }, extra);
const baseline = () => ({ past: state().past.length, dirty: state().dirty, scene: state().scene });

afterEach(() => vi.restoreAllMocks());

describe('gate off: the editor behaves as it does today (S-01)', () => {
  // A catalogue payload that still carries populated raw metadata, with the resolved triple 0/false/null.
  const gateOffProducts = () => [counter(), gateOffSink(), tap()];

  it('has no recess candidate, preview mask, cutout feed or recess notice, and places the basin as an ordinary item', () => {
    loadScene(sceneOf([hostItem()]), gateOffProducts());
    expect(state().addItem(state().products.sink!).ok).toBe(true);
    const pick = state().surfacePick!;
    expect(pick.spots).toHaveLength(1);
    expect(pick.spots[0]!.topY).toBeUndefined();
    expect(pick.spots[0]!.position.y).toBeCloseTo(TOP, 9);
    expect(selectRecessPreview(state())).toBeNull();
    expect(rayPlanesOf(pick.spots)).toBe(pick.spots);
    expect(state().placeSurface()).toBe(true);
    expect(guests()[0]!.position.y).toBeCloseTo(TOP, 9);
    expect(state().validation?.issues).toEqual([]);
    expect(selectRecessCutouts(state())).toBe(EMPTY_RECESS_FEED);
    expect(recessGuestIdsOf(state().scene, state().products).size).toBe(0);
    expect(surfaceGrabPlaneY(guests()[0]!, state().products)).toBeCloseTo(TOP, 9);
  });

  it('a worktop that only accepts recess is not a host for an ordinary basin and the old notice is used', () => {
    loadScene(sceneOf([hostItem()]), [counter('counter', { carriesItems: false }), gateOffSink()]);
    const result = state().addItem(state().products.sink!);
    expect(result).toEqual({ ok: false, reason: 'editor.surface.noHost' });
    expect(state().placementNotice).toBe('editor.surface.noHost');
    expect(state().surfacePick).toBeNull();
  });

  it('a saved ordinary-top basin loads untouched; a basin committed at baseY is the legacy base-height BLOCK', () => {
    loadScene(sceneOf([hostItem(), sinkItem('s', 3, 3, { position: { x: 3, y: TOP, z: 3 } })]), gateOffProducts());
    expect(state().validation?.issues).toEqual([]);
    expect(state().scene!.items[1]!.position.y).toBe(TOP);
    expect(state().dirty).toBe(false);
    state().commit((s) => ({ ...s, items: s.items.map((i) => (i.id === 's' ? { ...i, position: { ...i.position, y: BASE } } : i)) }));
    expect(reasons()).toEqual(['base-height']);
    expect(state().validation!.ok).toBe(false);
    // A basin saved at baseY loads resnapped to the ordinary top, with no dirty flag or history.
    loadScene(sceneOf([hostItem(), sinkItem('s', 3)]), gateOffProducts());
    expect(state().scene!.items[1]!.position.y).toBeCloseTo(TOP, 9);
    expect(state().dirty).toBe(false);
    expect(state().past).toHaveLength(0);
  });

  it('an ordinary surface drag follows the top plane, is one undo step and shows no notice', () => {
    loadScene(sceneOf([hostItem(), guestItem('t', 'tap', 'host', { x: 3, y: TOP, z: 3 })]), [counter(), tap()]);
    state().select('t');
    state().setDragging(true);
    expect(state().surfaceDragSpots[0]!.topY).toBeUndefined();
    state().moveSurfaceGuest('t', down(3.5, 3).origin, down(3.5, 3).direction);
    expect(state().scene!.items.find((i) => i.id === 't')!.position).toMatchObject({ x: 3.5, y: TOP, z: 3 });
    state().setDragging(false);
    expect(state().past).toHaveLength(1);
    expect(state().placementNotice).toBeNull();
    state().undo();
    expect(state().scene!.items.find((i) => i.id === 't')!.position.x).toBe(3);
    // A basin with the gate off drags exactly like an ordinary guest, to the ordinary top.
    loadScene(sceneOf([hostItem(), sinkItem('s', 3, 3, { position: { x: 3, y: TOP, z: 3 } })]), gateOffProducts());
    state().select('s');
    state().setDragging(true);
    state().moveSurfaceGuest('s', down(3.4, 3).origin, down(3.4, 3).direction);
    state().setDragging(false);
    expect(state().scene!.items.find((i) => i.id === 's')!.position).toMatchObject({ x: 3.4, y: TOP });
    expect(reasons()).toEqual([]);
  });

  it('rotate and host move carry an ordinary guest with the rigid carry', () => {
    loadScene(sceneOf([hostItem(), guestItem('t', 'tap', 'host', { x: 3.4, y: TOP, z: 3 })]), [counter(), tap()]);
    state().moveItem('host', { x: 2, y: 0, z: 2 });
    expect(state().scene!.items.find((i) => i.id === 't')!.position).toMatchObject({ x: 1.4 + 1, y: TOP, z: 2 });
    state().setRotation('host', Math.PI / 2);
    expect(state().scene!.items.find((i) => i.id === 't')!.rotationY).toBeCloseTo(Math.PI / 2, 9);
    expect(state().placementNotice).toBeNull();
    expect(state().validation!.issues).toEqual([]);
  });

  it('replaces host and guest as before: capability by carriesItems, refusal leaves the cache and history alone', () => {
    loadScene(sceneOf([hostItem(), guestItem('t', 'tap', 'host', { x: 3, y: TOP, z: 3 })]), [counter(), tap()]);
    const before = baseline();
    const refused = state().replaceItem('host', counter('plain', { carriesItems: false }));
    expect(refused).toEqual({ ok: false, reason: 'editor.surface.replaceRefused' });
    expect(baseline()).toEqual(before);
    expect(state().products.plain).toBeUndefined();
    expect(state().replaceItem('host', counter('tall', { height: 1 })).ok).toBe(true);
    expect(state().scene!.items.find((i) => i.id === 't')!.position.y).toBeCloseTo(1, 9);
    expect(state().past).toHaveLength(1);
    expect(state().products.tall).toBeDefined();
    expect(state().replaceItem('t', tap('tap2')).ok).toBe(true);
    expect(state().scene!.items.find((i) => i.id === 't')).toMatchObject({ productId: 'tap2', parentItemId: 'host' });
  });

  it('adds a bundle with a tap as before and a refused bundle does not touch the product cache', () => {
    loadScene(sceneOf([]), []);
    const member = (p: ReturnType<typeof counter>, ox: number) => ({ offsetX: ox, offsetY: 0, offsetZ: 0, rotationDelta: 0, product: p });
    const ok = product('set', { isBundle: true, anchorType: 'FLOOR', bundleMembers: [member(counter(), 0), member(tap(), 0.3)] });
    expect(state().addBundle(ok, { x: 3, z: 3 }).ok).toBe(true);
    const placed = state().scene!.items;
    expect(placed.find((i) => i.productId === 'tap')).toMatchObject({ parentItemId: placed.find((i) => i.productId === 'counter')!.id });
    expect(state().past).toHaveLength(1);
    loadScene(sceneOf([]), []);
    const stray = product('set2', { isBundle: true, anchorType: 'FLOOR', bundleMembers: [member(counter(), 0), member(tap(), 4)] });
    const before = state().products;
    expect(state().addBundle(stray, { x: 3, z: 3 })).toEqual({ ok: false, reason: 'editor.surface.bundleRefused' });
    expect(state().products).toBe(before);
    expect(state().past).toHaveLength(0);
  });

  it('releases a tap to the floor and deletes a host with its guests as before', () => {
    const floorTap = product('tap', { width: 0.1, depth: 0.1, height: 0.2, allowedAnchors: ['FLOOR', 'SURFACE'] });
    loadScene(sceneOf([hostItem(), guestItem('t', 'tap', 'host', { x: 3, y: TOP, z: 3 })]), [counter(), floorTap]);
    expect(state().setItemAnchor('t', 'FLOOR')).toBe(true);
    expect(state().scene!.items.find((i) => i.id === 't')!.anchor).toBe('FLOOR');
    expect(state().scene!.items.find((i) => i.id === 't')!.parentItemId).toBeUndefined();
    loadScene(sceneOf([hostItem(), guestItem('t', 'tap', 'host', { x: 3, y: TOP, z: 3 })]), [counter(), tap()]);
    state().select('t');
    state().requestRemoveItem('host');
    expect(state().deleteTarget).toBe('host');
    state().confirmRemoveItem();
    expect(state().scene!.items).toEqual([]);
    expect(state().selectedId).toBeNull();
    expect(state().past).toHaveLength(1);
  });
});

describe('add / repick: deferred mutation and query-backed spots', () => {
  it('add is deferred until the pick is placed; cancel changes neither scene, history nor dirty flag', () => {
    loadScene(sceneOf([hostItem()]), [counter(), sink()]);
    const before = baseline();
    expect(state().addItem(state().products.sink!).ok).toBe(true);
    expect(state().scene).toBe(before.scene);
    const pick = state().surfacePick!;
    expect(pick.spots).toHaveLength(1);
    expect(pick.spots[0]).toMatchObject({ hostId: 'host', topY: TOP });
    expect(pick.spots[0]!.position.y).toBeCloseTo(BASE, 9);
    expect(pick.preview!.position.y).toBeCloseTo(BASE, 9);
    // The preview mask belongs to the active host only and is derived, never stored.
    const preview = selectRecessPreview(state())!;
    expect(preview.hostId).toBe('host');
    expect(preview.cutout.yMax).toBeCloseTo(TOP + 0.001, 9);
    state().cancelSurfacePick();
    expect(selectRecessPreview(state())).toBeNull();
    expect(baseline()).toEqual(before);
  });

  it('placing commits one undoable item at the derived base on the picked root', () => {
    loadScene(sceneOf([hostItem()]), [counter(), sink()]);
    state().addItem(state().products.sink!);
    expect(state().placeSurface()).toBe(true);
    const placed = guests()[0]!;
    expect(placed).toMatchObject({ parentItemId: 'host', productId: 'sink' });
    expect(placed.position.y).toBeCloseTo(BASE, 9);
    expect(state().validation?.issues).toEqual([]);
    expect(state().past).toHaveLength(1);
    state().undo();
    expect(guests()).toHaveLength(0);
    state().redo();
    expect(guests()).toHaveLength(1);
  });

  it('a root that does not accept recess is not offered even when it carries ordinary items', () => {
    loadScene(sceneOf([hostItem()]), [counter('counter', { acceptsRecessed: false }), sink()]);
    expect(state().addItem(state().products.sink!)).toEqual({ ok: false, reason: 'editor.recess.noHost' });
    expect(state().placementNotice).toBe('editor.recess.noHost');
    expect(state().surfacePick).toBeNull();
    // An ordinary tap on the same root is still fine.
    loadScene(sceneOf([hostItem()]), [counter('counter', { acceptsRecessed: false }), tap()]);
    expect(state().addItem(state().products.tap!).ok).toBe(true);
  });

  it('lists exactly the roots with a placeable spot, in the same order for keyboard, touch and highlight', () => {
    const wide = hostItem('wide', 'counter', { position: { x: 3, y: 0, z: 1 } });
    const narrow = hostItem('narrow', 'narrow', { position: { x: 3, y: 0, z: 5 } });
    loadScene(sceneOf([wide, narrow]), [counter(), counter('narrow', { width: 0.5 }), sink()]);
    state().addItem(state().products.sink!);
    const pick = state().surfacePick!;
    expect(pick.spots.map((s) => s.hostId)).toEqual(['wide']);
    expect([...pick.hostIds]).toEqual(['wide']);
    state().cycleSurfaceHost(1);
    expect(state().surfacePick!.preview!.parentItemId).toBe('wide');
  });

  it('ranks roots by camera-target distance and breaks ties by id', () => {
    // The default camera target is the origin: (3, 1) and (1, 3) are equidistant, so the id breaks the tie.
    const a = hostItem('b-host', 'counter', { position: { x: 3, y: 0, z: 1 } });
    const b = hostItem('a-host', 'counter', { position: { x: 1, y: 0, z: 3 } });
    loadScene(sceneOf([a, b]), [counter(), sink()]);
    state().addItem(state().products.sink!);
    expect(state().surfacePick!.spots.map((s) => s.hostId)).toEqual(['a-host', 'b-host']);
    state().cancelSurfacePick();
    const unregister = registerSurfaceCameraTarget(() => ({ x: 3, z: 1.2 }));
    try {
      state().addItem(state().products.sink!);
      expect(state().surfacePick!.spots.map((s) => s.hostId)).toEqual(['b-host', 'a-host']);
    } finally {
      unregister();
    }
  });

  it('a second basin never gets the first basin centre and never overlaps it (F5.3)', () => {
    loadScene(sceneOf([hostItem(), sinkItem('first', 3)]), [counter('counter', { width: 3 }), sink()]);
    const spot = recessSpot(state().scene!, state().products, state().scene!.items[0]!, { ...sinkItem('probe', 0), position: { x: 0, y: 0, z: 0 } }, room.floorPolygon);
    expect(spot).not.toBeNull();
    expect(Math.abs(spot!.position.x - 3)).toBeGreaterThanOrEqual(0.6 - 1e-9);
    expect(spot!.position.y).toBeCloseTo(BASE, 9);
    state().addItem(state().products.sink!);
    expect(state().placeSurface()).toBe(true);
    expect(state().validation?.issues).toEqual([]);
  });

  it('a positive request without a usable current model is refused with its reason and never placed ordinary', () => {
    const noCurrent = sink('sink', {
      resolvedRecessDepth: 0,
      recessEligible: false,
      recessPlacementReason: 'recess-depth',
      currentValidatedAsset: null,
    });
    loadScene(sceneOf([hostItem()]), [counter(), noCurrent]);
    expect(state().addItem(state().products.sink!)).toEqual({ ok: false, reason: 'editor.recess.reasons.depth' });
    expect(state().scene!.items).toHaveLength(1);
    expect(state().surfacePick).toBeNull();
    // A positive depth without an authored rectangle is a loud shape refusal, never a silent ordinary basin.
    const round = sink('sink', { currentValidatedAsset: { ...sink().currentValidatedAsset!, recessShape: null } });
    loadScene(sceneOf([hostItem()]), [counter(), round]);
    expect(state().addItem(state().products.sink!)).toEqual({ ok: false, reason: 'editor.recess.reasons.shape' });
  });

  it('hydrates the authoritative batch geometry before adding from a card', () => {
    const stale = sink('sink', { width: 0.6 });
    loadScene(sceneOf([hostItem()]), [counter(), stale]);
    const fresh = sink('sink', { resolvedRecessDepth: 0.15 });
    state().addItem(fresh);
    expect(state().products.sink!.resolvedRecessDepth).toBe(0.15);
    expect(state().surfacePick!.spots[0]!.position.y).toBeCloseTo(TOP - 0.15, 9);
  });
});

describe('four-opening cap and pair rules before commit (D4)', () => {
  const big = () => counter('counter', { width: 3, depth: 1.2 });
  const four = () => [
    sinkItem('s1', 2.3, 2.7),
    sinkItem('s2', 3.7, 2.7),
    sinkItem('s3', 2.3, 3.3),
    sinkItem('s4', 3.7, 3.3),
  ];

  it('refuses the fifth opening and leaves the four existing sinks untouched', () => {
    loadScene(sceneOf([hostItem(), ...four()]), [big(), sink()]);
    expect(reasons()).toEqual([]);
    const before = baseline();
    expect(state().addItem(state().products.sink!)).toEqual({ ok: false, reason: 'editor.recess.noSpot' });
    expect(baseline()).toEqual(before);
  });

  it('a newcomer whose id sorts before every existing sink is refused, never ejecting an existing one', () => {
    loadScene(sceneOf([hostItem(), ...four()]), [big(), sink()]);
    vi.spyOn(crypto, 'randomUUID').mockReturnValue('00000000-0000-4000-8000-000000000000');
    const result = state().addItem(state().products.sink!);
    expect(result.ok).toBe(false);
    expect(state().scene!.items.map((i) => i.id).sort()).toEqual(['host', 's1', 's2', 's3', 's4']);
    // Directly through the shared query on the proposed scene: the newcomer is the one that fails.
    const dims = dimsOf(state().products);
    const placement = recessPlacement(
      state().scene!,
      dims,
      sinkItem('00000000-0000-4000-8000-000000000000', 3, 3),
      { id: 'host' },
      room.floorPolygon,
      recessRootGeometryMapOf(state().products),
    );
    expect(placement).toMatchObject({ supported: false, reason: 'cutout-limit' });
  });

  it('moving a sink within its root keeps the count and is allowed at the cap', () => {
    loadScene(sceneOf([hostItem(), ...four()]), [big(), sink()]);
    state().moveItem('s1', { x: 2.2, y: 0, z: 2.7 });
    expect(state().scene!.items.find((i) => i.id === 's1')!.position.x).toBeCloseTo(2.2, 9);
    expect(reasons()).toEqual([]);
  });

  it('an overlapping move is refused as a whole: last valid position kept, no history entry', () => {
    loadScene(sceneOf([hostItem(), sinkItem('s1', 2.3, 3), sinkItem('s2', 3.7, 3)]), [counter(), sink()]);
    const before = baseline();
    state().moveItem('s1', { x: 3.3, y: 0, z: 3 });
    expect(baseline()).toEqual(before);
  });
});

describe('drag: top plane for the ray, base height for the item (C20)', () => {
  const dragSink = () => {
    loadScene(sceneOf([hostItem(), sinkItem('s', 3)]), [counter(), sink()]);
    state().select('s');
    state().setDragging(true);
  };

  it('grabs on the physical top, not on the recessed base', () => {
    loadScene(sceneOf([hostItem(), sinkItem('s', 3)]), [counter(), sink()]);
    expect(surfaceGrabPlaneY(state().scene!.items[1]!, state().products)).toBeCloseTo(TOP, 9);
    expect(state().scene!.items[1]!.position.y).toBeCloseTo(BASE, 9);
  });

  it('intersects the move ray with the top plane while the item stays at baseY', () => {
    dragSink();
    // This slanted ray crosses y=0.9 at x=3.2 but y=0.7 at x=3.3: the plane decides the result.
    state().moveSurfaceGuest('s', { x: 1.15, y: 5, z: 3 }, { x: 0.5, y: -1, z: 0 });
    const moved = state().scene!.items.find((i) => i.id === 's')!;
    expect(moved.position.x).toBeCloseTo(3.2, 6);
    expect(moved.position.y).toBeCloseTo(BASE, 9);
    state().setDragging(false);
    expect(state().past).toHaveLength(1);
    state().undo();
    expect(state().scene!.items.find((i) => i.id === 's')!.position.x).toBeCloseTo(3, 9);
    state().redo();
    expect(state().scene!.items.find((i) => i.id === 's')!.position.x).toBeCloseTo(3.2, 6);
  });

  it('clamps to the 3 cm margin in host-local axes and stays valid', () => {
    dragSink();
    const { origin, direction } = down(3.98, 3); // inside the root, past the clamp limit
    state().moveSurfaceGuest('s', origin, direction);
    const moved = state().scene!.items.find((i) => i.id === 's')!;
    // host half width 1.0 - 0.03 margin - sink half width 0.3
    expect(moved.position.x).toBeCloseTo(3 + 0.67, 6);
    state().setDragging(false);
    expect(reasons()).toEqual([]);
  });

  it('keeps world rotation when it is carried to another root and ignores a root that cannot hold it', () => {
    const second = hostItem('host2', 'counter', { position: { x: 3, y: 0, z: 1 }, rotationY: Math.PI });
    loadScene(sceneOf([hostItem(), second, sinkItem('s', 3)]), [counter(), sink()]);
    state().select('s');
    state().setDragging(true);
    expect(state().surfaceDragSpots.map((s) => s.hostId).sort()).toEqual(['host', 'host2']);
    const { origin, direction } = down(3, 1);
    state().moveSurfaceGuest('s', origin, direction);
    const moved = state().scene!.items.find((i) => i.id === 's')!;
    expect(moved.parentItemId).toBe('host2');
    expect(moved.rotationY).toBe(0);
    expect(moved.position.y).toBeCloseTo(BASE, 9);
    state().setDragging(false);
  });
});

describe('rotate, move, height, raised floor and room relevel carry direct guests', () => {
  it('rotating a sink that would overhang is refused with the margin copy and no history', () => {
    loadScene(sceneOf([hostItem(), sinkItem('s', 3)]), [counter(), sink()]);
    const before = baseline();
    state().setRotation('s', Math.PI / 2);
    expect(state().placementNotice).toBe('editor.recess.reasons.margin');
    expect(state().past).toHaveLength(before.past);
    expect(state().scene).toBe(before.scene);
  });

  it('rotating a root rotates its sink with it, at the same base, in one undo step', () => {
    loadScene(sceneOf([hostItem(), sinkItem('s', 3.4), guestItem('t', 'tap', 'host', { x: 2.5, y: TOP, z: 3 })]), [counter(), sink(), tap()]);
    state().setRotation('host', Math.PI / 2);
    const sinkAfter = state().scene!.items.find((i) => i.id === 's')!;
    expect(sinkAfter.position.y).toBeCloseTo(BASE, 9);
    expect(sinkAfter.rotationY).toBeCloseTo(Math.PI / 2, 9);
    expect(reasons()).toEqual([]);
    expect(state().past).toHaveLength(1);
    state().undo();
    expect(state().scene!.items.find((i) => i.id === 's')!.rotationY).toBe(0);
  });

  it('moving the root carries the sink; the raised floor lifts it by the same amount', () => {
    loadScene(sceneOf([hostItem(), sinkItem('s', 3)]), [counter(), sink()]);
    state().moveItem('host', { x: 2, y: 0, z: 2 });
    expect(state().scene!.items.find((i) => i.id === 's')!.position).toMatchObject({ x: 2, z: 2 });
    expect(reasons()).toEqual([]);
    state().setRoom({ ...room, raisedAreas: [{ id: 'step', x: 0.5, z: 0.5, width: 3, depth: 3, elevation: 0.4 }] });
    const lifted = state().scene!.items.find((i) => i.id === 's')!;
    expect(state().scene!.items[0]!.position.y).toBeCloseTo(0.4, 9);
    expect(lifted.position.y).toBeCloseTo(0.4 + BASE, 9);
    expect(reasons()).toEqual([]);
  });

  it('a wall kitchen/vanity unit refuses to take the sink with it: atomic, no partial history', () => {
    const unit = counter('unit', { categorySlug: 'mutfak-dolabi', allowedAnchors: ['FLOOR', 'WALL'], depth: 0.35 });
    loadScene(sceneOf([hostItem('host', 'unit'), sinkItem('s', 3)]), [unit, sink()]);
    const before = baseline();
    expect(state().setItemAnchor('host', 'WALL')).toBe(false);
    expect(state().placementNotice).toBe('editor.recess.reasons.wallHost');
    expect(baseline().scene).toBe(before.scene);
    expect(baseline().past).toBe(before.past);
  });
});

describe('replacement', () => {
  it('a host replacement needs acceptsRecessed for a recessed child and refuses atomically otherwise', () => {
    const plain = counter('plain', { acceptsRecessed: false });
    loadScene(sceneOf([hostItem(), sinkItem('s', 3)]), [counter(), sink()]);
    const before = baseline();
    expect(state().replaceItem('host', plain)).toEqual({ ok: false, reason: 'editor.recess.reasons.hostDisabled' });
    expect(baseline()).toEqual(before);
    expect(state().products.plain).toBeUndefined();
    // A capable replacement is accepted in one commit and the sink keeps its derived base on the new height.
    const tall = counter('tall', { height: 1.0 });
    expect(state().replaceItem('host', tall)).toEqual({ ok: true, value: undefined });
    expect(state().past).toHaveLength(1);
    expect(state().scene!.items.find((i) => i.id === 's')!.position.y).toBeCloseTo(0.8, 9);
    expect(reasons()).toEqual([]);
  });

  it('an ordinary tap on the host needs carriesItems, independent of acceptsRecessed', () => {
    const recessOnly = counter('recess-only', { carriesItems: false });
    loadScene(sceneOf([hostItem(), guestItem('t', 'tap', 'host', { x: 2.5, y: TOP, z: 3 })]), [counter(), tap()]);
    expect(state().replaceItem('host', recessOnly)).toEqual({ ok: false, reason: 'editor.surface.replaceRefused' });
  });

  it('replacing the sink rechecks depth, shape and the margin; a bigger sink is refused with its reason', () => {
    const huge = sink('huge', { width: 2, depth: 0.5 });
    const shallow = sink('shallow', { resolvedRecessDepth: 0.15 });
    loadScene(sceneOf([hostItem(), sinkItem('s', 3)]), [counter(), sink(), huge, shallow]);
    const before = baseline();
    const refused = state().replaceItem('s', huge);
    expect(refused).toEqual({ ok: false, reason: 'editor.recess.reasons.margin' });
    expect(baseline()).toEqual(before);
    expect(state().replaceItem('s', shallow).ok).toBe(true);
    const replaced = state().scene!.items.find((i) => i.id === 's')!;
    expect(replaced).toMatchObject({ productId: 'shallow', parentItemId: 'host' });
    expect(replaced.position.y).toBeCloseTo(TOP - 0.15, 9);
    expect(reasons()).toEqual([]);
  });
});

describe('bundles: all or nothing, order independent (D3/C14)', () => {
  const bundleOf = (members: { id: string; ox: number; oz: number; product: ReturnType<typeof counter> }[]) =>
    product('set', {
      isBundle: true,
      anchorType: 'FLOOR',
      bundleMembers: members.map((m) => ({
        offsetX: m.ox,
        offsetY: 0,
        offsetZ: m.oz,
        rotationDelta: 0,
        product: m.product,
      })),
    });

  it('infers the one fellow root from the authored offset, whatever the member order', () => {
    for (const order of [0, 1]) {
      loadScene(sceneOf([]), []);
      const members = [
        { id: 'c', ox: 0, oz: 0, product: counter() },
        { id: 's', ox: 0.3, oz: 0, product: sink() },
      ];
      const set = bundleOf(order ? [...members].reverse() : members);
      expect(state().addBundle(set, { x: 3, z: 3 }).ok).toBe(true);
      const placed = state().scene!.items;
      const root = placed.find((i) => i.productId === 'counter')!;
      const bowl = placed.find((i) => i.productId === 'sink')!;
      expect(bowl.parentItemId).toBe(root.id);
      expect(bowl.position.y).toBeCloseTo(BASE, 9);
      expect(state().past).toHaveLength(1);
    }
  });

  it('refuses the whole bundle for no root, an ambiguous root or a margin failure', () => {
    loadScene(sceneOf([]), []);
    const stray = bundleOf([
      { id: 'c', ox: 0, oz: 0, product: counter() },
      { id: 's', ox: 0, oz: 2, product: sink() },
    ]);
    expect(state().addBundle(stray, { x: 3, z: 3 })).toEqual({ ok: false, reason: 'editor.surface.bundleRefused' });
    const ambiguous = bundleOf([
      { id: 'c1', ox: 0, oz: 0, product: counter() },
      { id: 'c2', ox: 0, oz: 0, product: counter('counter2') },
      { id: 's', ox: 0, oz: 0, product: sink() },
    ]);
    expect(state().addBundle(ambiguous, { x: 3, z: 3 })).toEqual({ ok: false, reason: 'editor.surface.bundleRefused' });
    const edge = bundleOf([
      { id: 'c', ox: 0, oz: 0, product: counter() },
      { id: 's', ox: 0.9, oz: 0, product: sink() },
    ]);
    expect(state().addBundle(edge, { x: 3, z: 3 })).toEqual({ ok: false, reason: 'editor.surface.bundleRefused' });
    expect(state().scene!.items).toHaveLength(0);
    expect(state().past).toHaveLength(0);
  });

  it('a basin with a tap on a vanity places both on the vanity, the tap not on the basin', () => {
    loadScene(sceneOf([]), []);
    const vanity = counter('vanity', { categorySlug: 'lavabo-dolabi' });
    const set = bundleOf([
      { id: 'v', ox: 0, oz: 0, product: vanity },
      { id: 'b', ox: -0.2, oz: 0, product: sink() },
      { id: 't', ox: 0.5, oz: 0, product: tap() },
    ]);
    expect(state().addBundle(set, { x: 3, z: 3 }).ok).toBe(true);
    const items = state().scene!.items;
    const root = items.find((i) => i.productId === 'vanity')!;
    expect(items.filter((i) => i.anchor === 'SURFACE').map((i) => i.parentItemId)).toEqual([root.id, root.id]);
    expect(state().validation?.issues).toEqual([]);
  });
});

describe('delete: leaf is immediate, a root with guests asks once (one undo)', () => {
  it('deletes a leaf immediately, including a tap, and never touches its siblings', () => {
    loadScene(sceneOf([hostItem(), sinkItem('s', 2.5), guestItem('t', 'tap', 'host', { x: 3.6, y: TOP, z: 3 })]), [counter(), sink(), tap()]);
    state().requestRemoveItem('s');
    expect(state().deleteTarget).toBeNull();
    expect(state().scene!.items.map((i) => i.id)).toEqual(['host', 't']);
    state().requestRemoveItem('t');
    expect(state().scene!.items.map((i) => i.id)).toEqual(['host']);
  });

  it('asks once for a root with guests; confirm removes root, guests and their light entries in one undo', () => {
    const lamp = product('lamp', { fixtureType: 'POINT', width: 0.2, depth: 0.2, height: 0.3 });
    loadScene(
      {
        ...sceneOf([hostItem(), sinkItem('s', 2.5), guestItem('l', 'lamp', 'host', { x: 3.6, y: TOP, z: 3 })]),
        lighting: { preset: 'DAYLIGHT', fixtureItemId: 'l', fixtures: [{ itemId: 'l', on: true, intensity: 1 }] },
      },
      [counter(), sink(), lamp],
    );
    const before = state().scene!;
    state().select('s');
    state().setHoveredItem('s');
    state().requestRemoveItem('host');
    expect(state().deleteTarget).toBe('host');
    expect(state().scene).toBe(before);
    state().confirmRemoveItem();
    expect(state().scene!.items).toEqual([]);
    expect(state().scene!.lighting.fixtureItemId).toBeNull();
    expect(state().scene!.lighting.fixtures).toEqual([]);
    expect(state().selectedId).toBeNull();
    expect(state().hoveredItemId).toBeNull();
    expect(state().past).toHaveLength(1);
    state().undo();
    expect(state().scene).toEqual(before);
  });

  it('cancel keeps everything', () => {
    loadScene(sceneOf([hostItem(), sinkItem('s', 3)]), [counter(), sink()]);
    state().requestRemoveItem('host');
    state().cancelRemoveItem();
    expect(state().deleteTarget).toBeNull();
    expect(state().scene!.items).toHaveLength(2);
  });
});

describe('load, baseline and save', () => {
  it('relevels a sink saved at the ordinary top to its derived base without a dirty flag or history', () => {
    loadScene(sceneOf([hostItem(), sinkItem('s', 3, 3, { position: { x: 3, y: TOP, z: 3 } })]), [counter(), sink()]);
    expect(state().scene!.items[1]!.position.y).toBeCloseTo(BASE, 9);
    expect(state().dirty).toBe(false);
    expect(state().past).toHaveLength(0);
    expect(state().validation?.issues).toEqual([]);
  });

  it('a saved sink at baseY stays at baseY (never resnapped to the ordinary top)', () => {
    const saved = sceneOf([hostItem(), sinkItem('s', 3)]);
    loadScene(saved, [counter(), sink()]);
    expect(state().scene!.items[1]).toBe(saved.items[1]);
    expect(reasons()).toEqual([]);
  });

  it('keeps an unsupported saved position and reports it; a crafted overflow marks the host and all children', () => {
    const items = [hostItem(), ...[0, 1, 2, 3, 4].map((i) => sinkItem(`s${i}`, 2.2 + i * 0.35, 3))];
    loadScene(sceneOf(items), [counter(), sink()]);
    expect(state().scene!.items.slice(1).map((i) => i.position.x)).toEqual(items.slice(1).map((i) => i.position.x));
    const limit = surfaceIssues().find((i) => i.details?.reason === 'cutout-limit')!;
    expect(limit.itemIds).toEqual(['host', 's0', 's1', 's2', 's3', 's4']);
    expect(state().dirty).toBe(false);
  });

  it('capability downgrade keeps only a WARNING for the same saved identity; a changed tuple blocks', () => {
    const saved = sceneOf([hostItem(), sinkItem('s', 3)]);
    loadScene(saved, [counter('counter', { acceptsRecessed: false }), sink()]);
    const warning = state().validation!.issues.find((i) => i.code === 'SURFACE_HOST_NO_LONGER_ALLOWED')!;
    expect(warning.details).toEqual({ kind: 'recess' });
    expect(state().validation!.ok).toBe(true);
    state().commit((s) => ({ ...s, items: s.items.map((i) => (i.id === 's' ? { ...i, id: 'new' } : i)) }));
    expect(reasons()).toContain('recess-host-disabled');
    expect(state().validation!.ok).toBe(false);
  });

  it('baseline promotion happens only on an authoritative save', () => {
    const saved = sceneOf([hostItem(), sinkItem('s', 3)]);
    loadScene(saved, [counter(), sink()]);
    const raw = state().surfaceValidationBaseline;
    expect(raw).toEqual(previousSurfaceBindingsOf(saved));
    state().moveItem('s', { x: 2.5, y: 0, z: 3 });
    state().undo();
    state().redo();
    expect(state().surfaceValidationBaseline).toBe(raw);
    state().markSaved(2);
    expect(state().surfaceValidationBaseline).toBe(raw);
    state().markSaved(3, state().scene!);
    expect(state().surfaceValidationBaseline).not.toBe(raw);
    expect(state().dirty).toBe(false);
  });

  it('a stale client (gate off at load) is a base-height BLOCK once the product resolves a depth; reload relevels', () => {
    const saved = sceneOf([hostItem(), sinkItem('s', 3)]);
    const stale = sceneOf([hostItem(), sinkItem('s', 3, 3, { position: { x: 3, y: TOP, z: 3 } })]);
    loadScene(stale, [counter(), gateOffSink()]);
    expect(reasons()).toEqual([]);
    // The API gate flips while the tab stays open: its old ordinary-top basin is now stale geometry.
    useEditorStore.setState({ products: Object.fromEntries([counter(), sink()].map((p) => [p.id, p])) });
    state().commit((s) => ({ ...s, floor: { key: 'x' } }));
    expect(reasons()).toEqual(['base-height']);
    expect(state().validation!.ok).toBe(false);
    loadScene(saved, [counter(), sink()]);
    expect(reasons()).toEqual([]);
  });

  it('a colour variant change keeps the pose and stays valid (tint regression only)', () => {
    loadScene(sceneOf([hostItem(), sinkItem('s', 3)]), [counter(), sink('sink', { variants: [{ id: 'v1', name: 'White', type: 'COLOUR', value: '#ffffff', priceDelta: 0, available: true }] })]);
    const pose = state().scene!.items[1]!.position;
    state().setVariant('s', 'v1');
    expect(state().scene!.items[1]!.position).toEqual(pose);
    expect(reasons()).toEqual([]);
  });
});

describe('ordinary tap boundary (C1/C8)', () => {
  it('an ordinary tap on the worktop is a normal guest; over an opening it warns exactly once', () => {
    loadScene(sceneOf([hostItem(), sinkItem('s', 3), guestItem('t', 'tap', 'host', { x: 3, y: TOP, z: 3 })]), [counter(), sink(), tap()]);
    const overlaps = state().validation!.issues.filter((i) => i.code === 'ITEM_OVERLAP');
    expect(overlaps).toHaveLength(1);
    expect(overlaps[0]!.severity).toBe('WARNING');
    expect(state().validation!.ok).toBe(true);
  });

  it('a tap picks the worktop (carriesItems) and the worktop bounds fallback stays valid without a heightMap', () => {
    loadScene(sceneOf([hostItem()]), [counter(), tap()]);
    expect(state().addItem(state().products.tap!).ok).toBe(true);
    expect(state().surfacePick!.spots[0]!.hostId).toBe('host');
    expect(state().placeSurface()).toBe(true);
    expect(guests()[0]!.position.y).toBeCloseTo(TOP, 9);
  });
});

describe('repick availability', () => {
  const floorSink = guestItem('f', 'sink', 'host', { x: 1, y: 0, z: 1 }, { anchor: 'FLOOR', parentItemId: undefined });
  const ask = (item: PlacedItem) =>
    surfaceRepickAvailable({ room, scene: state().scene!, products: state().products }, item);

  it('offers SURFACE for a recessed product only while a root has a placeable spot', () => {
    loadScene(sceneOf([hostItem('host', 'narrow')]), [counter('narrow', { width: 0.5 }), sink()]);
    expect(ask(floorSink)).toBe(false);
    loadScene(sceneOf([hostItem()]), [counter(), sink()]);
    expect(ask(floorSink)).toBe(true);
    // An ordinary product is never gated by this check.
    expect(ask({ ...floorSink, productId: 'counter' })).toBe(true);
  });
});

describe('graph safety: nested, duplicate, unknown-product and cloned references', () => {
  it('rejects a nested recessed parent and an unknown-product guest or host without resnapping', () => {
    const nested = guestItem('n', 'sink', 's', { x: 3, y: BASE, z: 3 });
    loadScene(sceneOf([hostItem(), sinkItem('s', 3), nested]), [counter(), sink()]);
    expect(reasons()).toContain('invalid-host');
    expect(state().scene!.items.find((i) => i.id === 'n')!.position.y).toBe(BASE); // untouched on load
    loadScene(sceneOf([hostItem(), guestItem('u', 'ghost', 'host', { x: 3, y: BASE, z: 3 })]), [counter(), sink()]);
    expect(state().validation!.issues.some((i) => i.code === 'UNKNOWN_PRODUCT')).toBe(true);
    loadScene(sceneOf([hostItem('host', 'ghost'), sinkItem('s', 3)]), [counter(), sink()]);
    expect(reasons()).toContain('unknown-host');
  });

  it('refuses a duplicate guest id and never lets first or last win', () => {
    loadScene(sceneOf([hostItem(), sinkItem('d', 3), sinkItem('d', 3.4)]), [counter(), sink()]);
    expect(reasons()).toContain('ambiguous-guest');
    const before = baseline();
    state().moveItem('d', { x: 2.5, y: 0, z: 3 });
    state().setRotation('d', 0.2);
    expect(state().scene).toBe(before.scene);
    expect(state().past).toHaveLength(before.past);
  });

  it('a cloned scene (new object references) behaves exactly like the original', () => {
    loadScene(sceneOf([hostItem(), sinkItem('s', 3)]), [counter(), sink()]);
    state().commit((s) => ({ ...s, items: JSON.parse(JSON.stringify(s.items)) as PlacedItem[] }));
    expect(reasons()).toEqual([]);
    state().moveItem('host', { x: 2, y: 0, z: 2 });
    expect(state().scene!.items.find((i) => i.id === 's')!.position).toMatchObject({ x: 2, z: 2 });
    expect(selectRecessCutouts(state()).get('host')!.cutouts).toHaveLength(1);
  });

  it('builds the dims and root-geometry maps once per products identity (the drag path asks per frame)', () => {
    loadScene(sceneOf([hostItem()]), [counter(), sink()]);
    const products = state().products;
    expect(dimsOf(products)).toBe(dimsOf(products));
    expect(recessRootGeometryMapOf(products)).toBe(recessRootGeometryMapOf(products));
    expect(dimsOf({ ...products })).not.toBe(dimsOf(products));
  });
});

describe('mount transitions and read-only modes', () => {
  const floorable = () => sink('sink', { allowedAnchors: ['FLOOR', 'SURFACE'] });

  it('releasing a recessed sink to the floor clears its parent and leaves the other guests alone', () => {
    loadScene(sceneOf([hostItem(), sinkItem('s', 2.5), guestItem('t', 'tap', 'host', { x: 3.6, y: TOP, z: 3 })]), [counter(), floorable(), tap()]);
    expect(state().setItemAnchor('s', 'FLOOR')).toBe(true);
    const released = state().scene!.items.find((i) => i.id === 's')!;
    expect(released.anchor).toBe('FLOOR');
    expect(released.parentItemId).toBeUndefined();
    expect(released.position.y).toBe(0);
    expect(state().scene!.items.find((i) => i.id === 't')!.parentItemId).toBe('host');
    expect(state().past).toHaveLength(1);
  });

  it('an item carrying a recessed child still cannot enter SURFACE (existing nested refusal)', () => {
    const nestable = counter('counter', { allowedAnchors: ['FLOOR', 'SURFACE'] });
    loadScene(sceneOf([hostItem(), sinkItem('s', 3)]), [nestable, sink()]);
    const before = baseline();
    expect(state().setItemAnchor('host', 'SURFACE')).toBe(false);
    expect(state().placementNotice).toBe('editor.surface.nested');
    expect(baseline().scene).toBe(before.scene);
  });

  it('the walkthrough refuses a recessed pick without a notice and without a mutation', () => {
    loadScene(sceneOf([hostItem()]), [counter(), sink()]);
    state().enterWalkthrough();
    const before = baseline();
    expect(state().addItem(state().products.sink!)).toEqual({ ok: false, reason: 'editor.surface.noHost' });
    expect(state().surfacePick).toBeNull();
    expect(state().placementNotice).toBeNull();
    expect(baseline()).toEqual(before);
  });

  it('there is no height handle for a recessed guest: setItemHeight leaves a SURFACE item alone', () => {
    loadScene(sceneOf([hostItem(), sinkItem('s', 3)]), [counter(), sink()]);
    const before = baseline();
    state().setItemHeight('s', 1.5);
    expect(baseline()).toEqual(before);
  });
});

describe('spot search: current pose first, then bounded adjacent, edge and grid probes (R1/R2)', () => {
  const placeable = (sceneItems: PlacedItem[], products = [counter(), sink()], hostId = 'host') => {
    loadScene(sceneOf(sceneItems), products);
    const probe = guestItem('probe', 'sink', hostId, { x: 0, y: 0, z: 0 });
    const host = state().scene!.items.find((i) => i.id === hostId)!;
    return recessSpot(state().scene!, state().products, host, probe, room.floorPolygon);
  };
  const passesQuery = (spot: NonNullable<ReturnType<typeof placeable>>, id = 'probe') =>
    recessPlacement(
      state().scene!,
      dimsOf(state().products),
      { ...guestItem(id, 'sink', 'host', spot.position), rotationY: spot.rotationY },
      { id: 'host' },
      room.floorPolygon,
      recessRootGeometryMapOf(state().products),
    ).supported;

  it('R1: a valid placed sink can always be dragged (two sinks on a 2 m worktop, one at the centre)', () => {
    loadScene(sceneOf([hostItem(), sinkItem('a', 2.35), sinkItem('b', 3)]), [counter(), sink()]);
    expect(reasons()).toEqual([]);
    state().select('a');
    state().setDragging(true);
    // The host stays in the drag list because the guest's own pose is probed first.
    expect(state().surfaceDragSpots.map((s) => s.hostId)).toEqual(['host']);
    expect(state().surfaceDragSpots[0]!.position.x).toBeCloseTo(2.35, 9);
    const { origin, direction } = down(2.38, 3);
    state().moveSurfaceGuest('a', origin, direction);
    expect(state().scene!.items.find((i) => i.id === 'a')!.position.x).toBeCloseTo(2.38, 6);
    state().setDragging(false);
    expect(reasons()).toEqual([]);
    // Repick and the mount switch are offered for the placed sink as well.
    expect(surfaceRepickAvailable({ room, scene: state().scene!, products: state().products }, state().scene!.items.find((i) => i.id === 'a')!)).toBe(true);
    expect(state().startSurfacePick(state().scene!.items.find((i) => i.id === 'a')!)).toBe(true);
  });

  it('R2: a 2 m worktop with a centred sink still offers a legal spot for a second sink', () => {
    const spot = placeable([hostItem(), sinkItem('first', 3)]);
    expect(spot).not.toBeNull();
    // Flush beside the first sink with the 1.5 cm gap, inside the 3 cm margin.
    expect(Math.abs(spot!.position.x - 3)).toBeCloseTo(0.6 + 0.015, 6);
    expect(Math.abs(spot!.position.x - 3)).toBeLessThanOrEqual(0.67 + 1e-9);
    expect(spot!.position.y).toBeCloseTo(BASE, 9);
    expect(passesQuery(spot!)).toBe(true);
    // End to end: add, the host stays in the list, place, validate.
    state().addItem(state().products.sink!);
    expect(state().surfacePick!.hostIds.has('host')).toBe(true);
    expect(state().placeSurface()).toBe(true);
    expect(guests()).toHaveLength(2);
    expect(state().validation!.issues).toEqual([]);
  });

  it('is deterministic whatever the order of scene.items', () => {
    const items = [hostItem(), sinkItem('c', 3.6, 3), sinkItem('a', 2.4), sinkItem('b', 3)];
    const wide = () => counter('counter', { width: 4, depth: 1.2 });
    const forward = placeable(items, [wide(), sink()]);
    const reversed = placeable([...items].reverse(), [wide(), sink()]);
    expect(forward).not.toBeNull();
    expect(reversed).toEqual(forward);
  });

  it('a root with three siblings still finds the fourth slot; a genuinely full root has none', () => {
    const big = () => counter('counter', { width: 3, depth: 1.2 });
    const three = [sinkItem('s1', 2.3, 2.7), sinkItem('s2', 3.7, 2.7), sinkItem('s3', 2.3, 3.3)];
    const spot = placeable([hostItem(), ...three], [big(), sink()]);
    expect(spot).not.toBeNull();
    expect(passesQuery(spot!)).toBe(true);
    const full = placeable([hostItem(), ...three, sinkItem('s4', 3.7, 3.3)], [big(), sink()]);
    expect(full).toBeNull();
  });

  it('finds a 3 cm-margin edge spot when only the edge is free, and none on a worktop too small for the margin', () => {
    // The first sink sits against the left margin of a 1.3 m worktop: the only free space is on the right.
    const narrow = () => counter('counter', { width: 1.3 });
    const spot = placeable([hostItem(), sinkItem('left', 3 - 0.65 + 0.33)], [narrow(), sink()]);
    expect(spot).not.toBeNull();
    expect(passesQuery(spot!)).toBe(true);
    expect(placeable([hostItem()], [counter('counter', { width: 0.62 }), sink()])).toBeNull();
  });

  it('every spot the picker lists passes the full recessPlacement query', () => {
    loadScene(sceneOf([hostItem(), sinkItem('first', 3)]), [counter(), sink()]);
    state().addItem(state().products.sink!);
    for (const spot of state().surfacePick!.spots)
      expect(passesQuery({ ...spot, position: spot.position } as NonNullable<ReturnType<typeof placeable>>, 'new')).toBe(true);
  });

  it('a rotated root and a rotated sink keep the margin in host-local axes', () => {
    const rotated = hostItem('host', 'counter', { rotationY: Math.PI / 6 });
    const spot = placeable([rotated, { ...sinkItem('first', 3), rotationY: Math.PI / 6 }]);
    expect(spot).not.toBeNull();
    expect(passesQuery(spot!)).toBe(true);
  });
});

describe('bundle products: stale recess members are re-hydrated, the cache changes only on success', () => {
  it('uses the authoritative recess geometry of a cached member, and a refusal leaves the cache untouched', () => {
    const member = (p: ReturnType<typeof counter>, ox: number) => ({ offsetX: ox, offsetY: 0, offsetZ: 0, rotationDelta: 0, product: p });
    loadScene(sceneOf([]), [sink('sink', { resolvedRecessDepth: 0.1 })]);
    const set = product('set', { isBundle: true, anchorType: 'FLOOR', bundleMembers: [member(counter(), 0), member(sink(), 0.2)] });
    expect(state().addBundle(set, { x: 3, z: 3 }).ok).toBe(true);
    expect(state().products.sink!.resolvedRecessDepth).toBe(0.2);
    expect(state().scene!.items.find((i) => i.productId === 'sink')!.position.y).toBeCloseTo(BASE, 9);
    loadScene(sceneOf([]), [sink('sink', { resolvedRecessDepth: 0.1 })]);
    const before = state().products;
    const stray = product('set2', { isBundle: true, anchorType: 'FLOOR', bundleMembers: [member(counter(), 0), member(sink(), 3)] });
    expect(state().addBundle(stray, { x: 3, z: 3 }).ok).toBe(false);
    expect(state().products).toBe(before);
    expect(state().products.sink!.resolvedRecessDepth).toBe(0.1);
  });
});

describe('notices that outlast a short timer and a full worktop (R4, R11)', () => {
  it('says "no free spot", not "add a worktop", when the worktops exist but are full', () => {
    loadScene(sceneOf([hostItem(), sinkItem('a', 2.35), sinkItem('b', 3), sinkItem('c', 3.65)]), [counter('counter', { width: 2 }), sink()]);
    // Three 0.6 m sinks fill a 2 m worktop with their margins: nothing else fits.
    const result = state().addItem(state().products.sink!);
    expect(result).toEqual({ ok: false, reason: 'editor.recess.noSpot' });
    loadScene(sceneOf([]), [counter(), sink()]);
    expect(state().addItem(state().products.sink!)).toEqual({ ok: false, reason: 'editor.recess.noHost' });
  });
});
