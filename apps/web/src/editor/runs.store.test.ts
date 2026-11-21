import { beforeEach, describe, expect, it } from 'vitest';
import { applyRunPoses, layoutRuns } from '@keyif/scene-engine';
import type { PlacedItem, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { dimsOf, useEditorStore } from './editor.store';
import { changesRunContent, isRunLocked, itemWallOf, runCarriedGuests, runFade, runFadeWalls, runLockNotice, RUN_LOCKED, RUN_USE_KITCHEN } from './runs';
import { itemFadeAlpha } from './three/shellFade';
import { lineCatalog, lineProducts, PERF_PARTITION_ROOM, PERF_RUNS_ROOM, perfPartitionScene, perfRunsScene } from './three/cabinetTestKit';
import { product } from './recessTestKit';

/** CV3-03c (§8, §11): the editor store with kitchen runs. */
const templates = lineCatalog();
const products = [
  ...lineProducts(), product('oven', { width: 0.5, depth: 0.5, height: 0.5 }), product('vase', { anchorType: 'SURFACE', width: 0.1, depth: 0.1, height: 0.2 }),
  product('tray', { width: 1, depth: 1, height: 0.5, carriesItems: true }),
];
const dims = dimsOf(Object.fromEntries(products.map((p) => [p.id, p])));
const PERF = perfRunsScene();
/** The first base member of the back wall run (B0) after the L corner, and the first member of the right base run (B1). */
const B0 = 'perf-02';
const B1 = 'perf-11';

const guestsOn = (scene: SceneDocument, hostId: string): PlacedItem[] => {
  const host = scene.items.find((i) => i.id === hostId)!;
  return [
    { id: 'oven', productId: 'oven', variantId: null, assetVersion: 1, position: { x: host.position.x, y: 0.15, z: host.position.z }, rotationY: host.rotationY, anchor: 'FLOOR', origin: 'MANUAL', slot: { hostItemId: hostId, key: 'oven' } },
    { id: 'vase', productId: 'vase', variantId: null, assetVersion: 1, position: { x: host.position.x + 0.1, y: 0.86, z: host.position.z }, rotationY: 0, anchor: 'SURFACE', origin: 'MANUAL', parentItemId: hostId },
  ];
};
/** The perf kitchen as the server stores it (derived), plus a slot guest and a vase on B1 and a free stool. */
function stored(): SceneDocument {
  const derived = applyRunPoses(PERF_RUNS_ROOM, PERF, dims, templates);
  const stool: PlacedItem = { id: 'stool', productId: 'oven', variantId: null, assetVersion: 1, position: { x: 2, y: 0, z: 2 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' };
  return { ...derived, items: [...derived.items, ...guestsOn(derived, B1), stool] };
}
const load = (scene: SceneDocument, room: RoomDocument = PERF_RUNS_ROOM) =>
  useEditorStore.getState().load({ designId: 'd', roomId: 'perf-room', name: 'Mutfak', version: 1, room, scene, products, templates, customFurnitureEnabled: true });
const pose = (scene: SceneDocument | null, id: string) => scene!.items.find((i) => i.id === id)!;
const s = () => useEditorStore.getState();

beforeEach(() => useEditorStore.setState({ placementNotice: null, past: [], future: [] }));

describe('load (§8.2)', () => {
  it('derives run poses, is not dirty and not undoable; the stored kitchen validates without a BLOCK', () => {
    load(PERF);
    expect(s().dirty).toBe(false);
    expect(s().past).toEqual([]);
    expect(s().scene).toEqual(applyRunPoses(PERF_RUNS_ROOM, PERF, dims, templates));
    expect(s().validation!.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
    expect(s().validation!.issues.filter((i) => i.code.startsWith('CORNER_')).map((i) => `${i.code}:${i.severity}`)).toEqual(['CORNER_GAP:WARNING']);
  });
});

describe('setRoom (§8.3–8.4)', () => {
  it('re-derives scene, past and future for the new room; guests move exactly once; a raised slot guest keeps its height', () => {
    load(stored());
    s().setFloor('floor/oak-light');
    s().setFloor('floor/walnut');
    s().undo();
    const before = s().scene!;
    const host0 = pose(before, B1), oven0 = pose(before, 'oven'), vase0 = pose(before, 'vase'), stool0 = pose(before, 'stool');
    // Wall 1 moves 0.5 m out: the room is 4.5 m wide.
    const wider: RoomDocument = { ...PERF_RUNS_ROOM, floorPolygon: [[0, 0], [4.5, 0], [4.5, 3.2], [0, 3.2]] };
    s().setRoom(wider);
    const after = s().scene!;
    expect(pose(after, B1).position.x).toBeCloseTo(host0.position.x + 0.5, 9);
    expect(pose(after, 'oven').position).toEqual({ x: expect.closeTo(oven0.position.x + 0.5, 9), y: 0.15, z: expect.closeTo(oven0.position.z, 9) });
    expect(pose(after, 'vase').position.x).toBeCloseTo(vase0.position.x + 0.5, 9);
    expect(pose(after, 'stool').position).toEqual(stool0.position);
    for (const scene of [...s().past, ...s().future]) {
      expect(pose(scene, B1).position.x).toBeCloseTo(host0.position.x + 0.5, 9);
      expect(pose(scene, 'oven').position.x).toBeCloseTo(oven0.position.x + 0.5, 9);
    }
    expect(s().past.length + s().future.length).toBe(2);
  });
});

describe('locks until 05a (§8.5)', () => {
  it('refuses every listed action on a member (editor.run.useKitchen, 05a m16) and a slot guest of one (editor.run.locked)', () => {
    load(stored());
    const before = s().scene;
    const sibling = s().products['tpl-alt-dolap']!;
    for (const id of [B0, 'oven']) {
      const item = pose(before, id);
      const notice = id === B0 ? RUN_USE_KITCHEN : RUN_LOCKED;
      expect(isRunLocked(before, id)).toBe(true);
      expect(runLockNotice(before, id, true)).toBe(notice);
      expect(runLockNotice(before, id, false)).toBe(RUN_LOCKED);
      s().moveItem(id, { ...item.position, x: item.position.x + 0.1 });
      expect(s().placementNotice).toBe(notice);
      s().clearPlacementNotice();
      s().setItemHeight(id, 1);
      s().setRotation(id, 1);
      s().rotateItem(id, 0.2);
      expect(s().setItemAnchor(id, 'WALL')).toBe(false);
      expect(s().replaceItem(id, sibling)).toEqual({ ok: false, reason: notice });
      expect(s().swapFamilyMember(id, sibling)).toMatchObject({ ok: false, reason: notice });
      expect(s().placementNotice).toBe(notice);
    }
    // A generic commit that changes a member (or adds one) is refused too.
    s().commit((scene) => ({ ...scene, items: scene.items.map((i) => (i.id === B0 ? { ...i, runOffset: 1.0 } : i)) }));
    s().commit((scene) => ({ ...scene, items: [...scene.items, { ...pose(scene, B0), id: 'copy' }] }));
    expect(s().scene).toBe(before);
    expect(s().dirty).toBe(false);
    // The vase on a member is not run-owned: it may move.
    expect(isRunLocked(before, 'vase')).toBe(false);
  });

  it('commit re-derives run poses as its last step', () => {
    const scene = stored();
    load(scene);
    // A stale cache sneaks in (e.g. an older state); an unrelated edit re-derives it.
    useEditorStore.setState({ scene: { ...s().scene!, items: s().scene!.items.map((i) => (i.id === B0 ? { ...i, position: { x: 9, y: 9, z: 9 } } : i)) } });
    s().setFloor('floor/walnut');
    expect(pose(s().scene, B0).position).toEqual(pose(applyRunPoses(PERF_RUNS_ROOM, PERF, dims, templates), B0).position);
  });

  it('delete takes the slot guests; the last member takes its run and the partner corner entry (m10)', () => {
    load(stored());
    s().removeItem(B1);
    expect(s().scene!.items.map((i) => i.id)).not.toContain('oven');
    // The right base run (B1) has more members; delete them all.
    for (const id of s().scene!.items.filter((i) => i.runId === 'perf-run-b1').map((i) => i.id)) s().removeItem(id);
    expect(s().scene!.kitchenRuns!.map((r) => r.id)).not.toContain('perf-run-b1');
    expect(s().scene!.kitchenRuns!.find((r) => r.id === 'perf-run-b0')!.corners).toEqual({ start: 'perf-run-b3' });
    expect(s().placementNotice).toBeNull();
  });

  it('changesRunContent: deletion and corner pruning are not changes; a moved member, a new member or an edited run are', () => {
    const base = stored();
    const pruned = { ...base, kitchenRuns: base.kitchenRuns!.map((r) => (r.id === 'perf-run-b0' ? { ...r, corners: { start: 'perf-run-b3' } } : r)) };
    expect(changesRunContent(base, { ...pruned, items: base.items.filter((i) => i.runId !== 'perf-run-b1') })).toBe(false);
    expect(changesRunContent(base, { ...base, items: base.items.map((i) => (i.id === B0 ? { ...i, variantId: 'v2' } : i)) })).toBe(false);
    expect(changesRunContent(base, { ...base, items: base.items.map((i) => (i.id === B0 ? { ...i, runOffset: 2 } : i)) })).toBe(true);
    expect(changesRunContent(base, { ...base, kitchenRuns: base.kitchenRuns!.map((r) => (r.id === 'perf-run-b1' ? { ...r, inset: 0.1 } : r)) })).toBe(true);
  });
});

describe('D10 fade map (§8.6)', () => {
  it('members of room-wall runs, their slot guests and surface guests follow the run wall; free items and face runs do not', () => {
    const scene = stored();
    const walls = runFadeWalls(PERF_RUNS_ROOM, scene, templates);
    expect(walls.get(B0)).toBe(0);
    expect(walls.get(B1)).toBe(1);
    expect(walls.get('perf-07')).toBe(3);
    expect(walls.get('oven')).toBe(1);
    expect(walls.get('vase')).toBe(1);
    expect(walls.has('stool')).toBe(false);
    expect(runFadeWalls(PERF_RUNS_ROOM, scene, templates)).toBe(walls); // memoised
    expect([...runCarriedGuests(scene)].sort()).toEqual(['oven', 'vase']);
    // A base run on an interior-wall face never fades (its wall does not).
    const partition: RoomDocument = { ...PERF_RUNS_ROOM, structures: [{ id: 's', kind: 'WALL', shape: 'RECT', x: 2, z: 1.8, width: 2, depth: 0.1, rotationY: 0 }] };
    const onFace = { ...scene, kitchenRuns: [...scene.kitchenRuns!, { id: 'face', kind: 'BASE' as const, wall: { structureId: 's', side: 'A' as const }, fixedEnd: 'START' as const, inset: 0 }],
      items: [...scene.items, { ...pose(scene, B0), id: 'f1', runId: 'face', runOffset: 0 }] };
    expect(layoutRuns(partition, onFace, null, templates).runs.get('face')!.frame).not.toBeNull();
    expect(runFadeWalls(partition, onFace, templates).has('f1')).toBe(false);
  });

  it('itemFadeAlpha follows the run wall whatever the anchor', () => {
    const fade = { walls: [0.2, 1, 1, 0.5], ceiling: 1 };
    expect(itemFadeAlpha({ anchor: 'FLOOR' }, fade, 0)).toBe(0.2);
    expect(itemFadeAlpha({ anchor: 'SURFACE' }, fade, 3)).toBe(0.5);
    expect(itemFadeAlpha({ anchor: 'FLOOR' }, fade)).toBe(1);
    expect(itemFadeAlpha({ anchor: 'WALL', wallIndex: 3 }, fade)).toBe(0.5);
    expect(itemFadeAlpha({ anchor: 'WALL', wallIndex: 3 }, fade, 0)).toBe(0.2);
    expect(itemFadeAlpha({ anchor: 'FLOOR' }, { walls: [], ceiling: 1 }, 2)).toBe(1);
  });
});

describe('CV3-03c review', () => {
  const codes = () => s().validation!.issues.filter((i) => /^(RUN_|ROOM_BOUNDARY|CORNER_)/.test(i.code)).map((i) => `${i.code}:${i.severity}:${i.itemIds.join(',')}`).sort();

  it('m7: severities match the server after a room edit; a changed member blocks; markSaved moves the baseline', async () => {
    const { customFurnitureBaselineOf, runGeometryBaselineOf, validateScene } = await import('@keyif/scene-engine');
    const saved = applyRunPoses(PERF_RUNS_ROOM, PERF, dims, templates);
    load(saved);
    // Wall 1 comes 0.2 m in: the blind corner (to 3.94 m) now reaches past the 3.8 m back wall.
    const narrower: RoomDocument = { ...PERF_RUNS_ROOM, floorPolygon: [[0, 0], [3.8, 0], [3.8, 3.2], [0, 3.2]] };
    s().setRoom(narrower);
    expect(codes()).toEqual(expect.arrayContaining(['RUN_OVERFLOW:WARNING:perf-06', 'ROOM_BOUNDARY:WARNING:perf-06']));
    expect(codes().filter((c) => c.includes(':BLOCK:'))).toEqual([]);
    // The server's view of the same request (§7 evaluate: the stored scene's baselines under the current room).
    const server = validateScene(narrower, s().scene!, dims, {
      templates,
      previousCustomFurniture: { ...customFurnitureBaselineOf(saved, templates), geometry: runGeometryBaselineOf(narrower, saved, dims, templates) },
    });
    const mine = (issues: { code: string; severity: string; itemIds: string[] }[]) => issues.map((i) => `${i.code}:${i.severity}:${i.itemIds.join(',')}`).sort();
    expect(mine(s().validation!.issues)).toEqual(mine(server.issues));
    // A changed member (moved 5 cm along its run) is a new state: BLOCK.
    const moved = { ...s().scene!, items: s().scene!.items.map((i) => (i.id === 'perf-06' ? { ...i, runOffset: 2.99 } : i)) };
    useEditorStore.setState({ scene: moved });
    s().setFloor('floor/walnut');
    expect(codes()).toEqual(expect.arrayContaining(['RUN_OVERFLOW:BLOCK:perf-06']));
    // After a save of that scene, it is the baseline: the same issues only warn.
    s().markSaved(5, s().scene!);
    expect(s().customFurnitureBaseline.saved).toBe(s().scene);
    expect(codes().filter((c) => c.includes(':BLOCK:'))).toEqual([]);
  });

  it('m7: the height of a wall unit in a run is locked, with the notice on every call', () => {
    load(stored());
    const unit = 'perf-19'; // ust-dolap on wall 0 (W0)
    expect(pose(s().scene, unit).anchor).toBe('WALL');
    for (let k = 0; k < 3; k++) {
      s().clearPlacementNotice();
      s().setItemHeight(unit, 1 + k * 0.1);
      expect(s().placementNotice).toBe(RUN_USE_KITCHEN);
    }
    expect(s().dirty).toBe(false);
  });

  it('m7: deleting the only member of a run, then undo and redo, restores and removes the run and the partner corner', () => {
    load(stored());
    const corners = () => s().scene!.kitchenRuns!.find((r) => r.id === 'perf-run-w0')!.corners;
    expect(corners()).toEqual({ start: 'perf-run-w3', end: 'perf-run-w1' });
    s().removeItem('perf-24'); // the wall corner unit, the only member of W1
    expect(s().scene!.kitchenRuns!.map((r) => r.id)).not.toContain('perf-run-w1');
    expect(corners()).toEqual({ start: 'perf-run-w3' });
    s().undo();
    expect(s().scene!.kitchenRuns!.map((r) => r.id)).toContain('perf-run-w1');
    expect(corners()).toEqual({ start: 'perf-run-w3', end: 'perf-run-w1' });
    s().redo();
    expect(s().scene!.kitchenRuns!.map((r) => r.id)).not.toContain('perf-run-w1');
    expect(corners()).toEqual({ start: 'perf-run-w3' });
  });

  it('m2: an existing item gaining run fields, or a run removed under its members, is run content', () => {
    const base = stored();
    expect(changesRunContent(base, { ...base, items: base.items.map((i) => (i.id === 'stool' ? { ...i, runOffset: 1 } : i)) })).toBe(true);
    expect(changesRunContent(base, { ...base, items: base.items.map((i) => (i.id === 'stool' ? { ...i, runId: 'perf-run-b0' } : i)) })).toBe(true);
    expect(changesRunContent(base, { ...base, kitchenRuns: base.kitchenRuns!.filter((r) => r.id !== 'perf-run-b1') })).toBe(true);
  });

  it('m3: placeSurface reports a refused commit and keeps the lock notice', () => {
    const base = stored();
    const tray: PlacedItem = { id: 'trayItem', productId: 'tray', variantId: null, assetVersion: 1, position: { x: 2, y: 0, z: 2 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' };
    // A SURFACE item built into a member (slot guest of B1): run-owned, so moving it onto the tray is refused.
    const builtIn: PlacedItem = { ...pose(base, 'vase'), id: 'builtIn', slot: { hostItemId: B1, key: 'shelf' } };
    load({ ...base, items: [...base.items, tray, builtIn] });
    const before = s().scene;
    useEditorStore.setState({
      surfacePick: { guest: builtIn, spots: [], hostIds: new Set(['trayItem']), index: 0, preview: { ...builtIn, parentItemId: 'trayItem', position: { x: 2, y: 0.5, z: 2 } }, reason: null, hint: null },
    });
    expect(s().placeSurface()).toBe(false);
    expect(s().scene).toBe(before);
    expect(s().placementNotice).toBe(RUN_LOCKED);
    expect(s().surfacePick).not.toBeNull();
  });

  it('m4/m5: deleting a member takes guests built into it and the items on those; it asks first', () => {
    const base = stored();
    const onOven: PlacedItem = { id: 'cup', productId: 'vase', variantId: null, assetVersion: 1, position: { x: 3.7, y: 0.65, z: 0.9 }, rotationY: 0, anchor: 'SURFACE', origin: 'MANUAL', parentItemId: 'oven' };
    load({ ...base, items: [...base.items, onOven] });
    s().requestRemoveItem(B1);
    expect(s().deleteTarget).toBe(B1);
    s().confirmRemoveItem();
    expect(s().scene!.items.map((i) => i.id)).not.toEqual(expect.arrayContaining(['oven']));
    for (const id of [B1, 'oven', 'vase', 'cup']) expect(s().scene!.items.map((i) => i.id)).not.toContain(id);
  });

  it('M1: with custom furniture off, a variant change of a CV3 item is refused with a notice (the server would refuse it)', () => {
    load(stored());
    useEditorStore.setState({ customFurnitureEnabled: false });
    const before = s().scene;
    s().setVariant(B0, 'variant-2');
    expect(s().scene).toBe(before);
    expect(s().placementNotice).toBe('editor.customFurniture.disabled');
    useEditorStore.setState({ customFurnitureEnabled: true });
    s().setVariant(B0, 'variant-2');
    expect(pose(s().scene, B0).variantId).toBe('variant-2');
  });

  it('m6/m8: the fade map ignores unrelated edits and names each guest’s run member', () => {
    const scene = stored();
    const first = runFade(PERF_RUNS_ROOM, scene, templates);
    const moved = { ...scene, items: scene.items.map((i) => (i.id === 'stool' ? { ...i, position: { x: 1, y: 0, z: 1 } } : i)) };
    expect(runFade(PERF_RUNS_ROOM, moved, templates)).toBe(first);
    expect(first.roots.get('oven')).toBe(B1);
    expect(first.roots.get('vase')).toBe(B1);
    expect(first.roots.has(B1)).toBe(false);
  });
});

describe('CV3-03d partition runs in the editor', () => {
  const room = PERF_PARTITION_ROOM;
  const loadPartition = () =>
    useEditorStore.getState().load({ designId: 'd', roomId: 'perf-room', name: 'Mutfak', version: 1, room, scene: perfPartitionScene(), products, templates, customFurnitureEnabled: true });

  it('loads derived on face B, validates like the server (no BLOCK, the CORNER_GAP only) and never fades', () => {
    loadPartition();
    const p1 = pose(s().scene, 'perf-p1');
    expect(p1.position.x).toBeCloseTo(1.5, 9);
    expect(p1.position.z).toBeCloseTo(1.65, 9);
    expect(pose(s().scene, 'perf-p3').wallIndex).toBeUndefined();
    expect(s().validation!.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
    expect(s().validation!.issues.map((i) => i.code)).toEqual(['CORNER_GAP']);
    const fade = runFade(room, s().scene, templates);
    for (const id of ['perf-p1', 'perf-p2', 'perf-p3', 'perf-p4']) expect(fade.walls.has(id)).toBe(false);
    // The resolver hangs the wall unit on the face (web call sites: the height handle).
    expect(itemWallOf(room, s().scene, templates, pose(s().scene, 'perf-p3'))?.start).toEqual([1.2, 1.95]);
  });

  it('a structure move re-derives the face runs (setRoom); deleting the partition detaches them as WARNINGs', () => {
    loadPartition();
    const moved: RoomDocument = { ...room, structures: [{ ...room.structures![0]!, x: 2.3 }] };
    s().setRoom(moved);
    expect(pose(s().scene, 'perf-p1').position.x).toBeCloseTo(1.8, 9);
    expect(pose(s().scene, 'perf-p3').position.x).toBeCloseTo(1.8, 9);
    s().setRoom({ ...room, structures: [] });
    const detached = s().validation!.issues.filter((i) => i.code === 'RUN_DETACHED');
    expect(detached.map((i) => i.severity)).toEqual(['WARNING', 'WARNING', 'WARNING', 'WARNING']);
    expect(s().validation!.issues.filter((i) => i.severity === 'BLOCK')).toEqual([]);
  });
});
