/**
 * CV3-09d §4.8 — `STORAGE_FRONT_BLOCKED`: a hinged leaf or an external drawer that cannot open because of a wall, a structure, an
 * opening frame or a floor item outside its run. Static geometry only (never the editor's open state); sliding panels never raise it.
 */
import { describe, expect, it } from 'vitest';
import { emptyScene, type KitchenRun, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { deriveRuns } from '../runs/layout';
import { window } from '../runs/plan.testkit';
import { rectRoom, run as runOf } from '../runs/runs.testkit';
import { validateScene, type ProductDims } from '../validation';
import { storageFrontIssues, storageFrontSwings } from './front';
import { STORAGE_CATALOG, storageDims, storageMember } from './storageRuns.testkit';

const DIMS: ReadonlyMap<string, ProductDims> = new Map([
  ...storageDims,
  ['sofa', { productId: 'sofa', width: 2, depth: 0.9, height: 0.8, anchorType: 'FLOOR' } as ProductDims],
  ['rug', { productId: 'rug', width: 2, depth: 1.5, height: 0.02, anchorType: 'FLOOR' } as ProductDims],
]);
const sceneOf = (items: PlacedItem[], runs: KitchenRun[]): SceneDocument => ({ ...emptyScene('room'), items, kitchenRuns: runs });
const free = (id: string, productId: string, x: number, z: number): PlacedItem => ({
  id, productId, variantId: null, assetVersion: 1, position: { x, y: 0, z }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL',
});
const issuesOf = (room: RoomDocument, scene: SceneDocument) => validateScene(room, scene, DIMS, { skipWalkway: true, templates: STORAGE_CATALOG }).issues;
const blocked = (room: RoomDocument, scene: SceneDocument) => issuesOf(room, scene).filter((i) => i.code === 'STORAGE_FRONT_BLOCKED');

/** One hanging bay behind a door set: a narrow module cannot hold the preset's two bays. */
const ONE_BAY = { bays: [{ zones: [{ kind: 'HANG' as const, front: 'DOOR' as const }] }] };
const wardrobe = (width = 1.2) => sceneOf([storageMember('a', 'r', 0, 'wardrobe', { width }, width < 0.9 ? { interior: ONE_BAY } : {})], [runOf('r', 'w0')]);

describe('STORAGE_FRONT_BLOCKED: hinged leaves', () => {
  it('a free front raises nothing', () => {
    expect(blocked(rectRoom(4.4, 3), wardrobe())).toEqual([]);
  });

  it('a wall in the leaf swing: the room is too shallow for the leaf to open (a WARNING, details runId and zone)', () => {
    // Wardrobe depth 0.6 m, one leaf of a 0.45 m module is 0.41 m: the swing rectangle ends 1.01 m from the wall.
    const narrow = wardrobe(0.45);
    expect(blocked(rectRoom(4.4, 1.2), narrow)).toEqual([]);
    const issues = blocked(rectRoom(4.4, 1.0), narrow);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ severity: 'WARNING', itemIds: ['a'], details: { runId: 'r', zone: 'b1z1' } });
  });

  it('a structure in front of the leaf', () => {
    const column = { id: 'col', kind: 'COLUMN' as const, shape: 'RECT' as const, x: 0.6, z: 0.9, width: 0.3, depth: 0.3, rotationY: 0 };
    expect(blocked(rectRoom(4.4, 3, { structures: [column] }), wardrobe())).toHaveLength(2); // both leaves of the 1.2 m module
    const away = { ...column, x: 3.5 };
    expect(blocked(rectRoom(4.4, 3, { structures: [away] }), wardrobe())).toEqual([]);
  });

  it('a floor item taller than 0.15 m outside the run; a low one (a rug) and one out of reach do not', () => {
    const room = rectRoom(4.4, 3);
    const withItem = (item: PlacedItem) => blocked(room, { ...wardrobe(), items: [...wardrobe().items, item] });
    expect(withItem(free('s', 'sofa', 0.6, 1.0)).length).toBeGreaterThan(0);
    expect(withItem(free('g', 'rug', 0.6, 1.0))).toEqual([]);
    expect(withItem(free('s', 'sofa', 3.4, 2.4))).toEqual([]);
  });

  it('a member of another run in front blocks, a member of the same run beside it does not', () => {
    const room = rectRoom(4.4, 3);
    // A run on the opposite wall, the two fronts face each other.
    const other = sceneOf(
      [storageMember('a', 'r', 0, 'wardrobe', { width: 1.2 }), storageMember('b', 's', 0, 'wardrobe', { width: 1.2 })],
      [runOf('r', 'w0'), runOf('s', 'w2', { inset: 3.2 })],
    );
    // Wall 2 (the far wall, z = 3) members face -z and stand 0.6 m deep: their fronts are 2.4 m from wall 0 - clear of the leaves.
    expect(blocked(room, other)).toEqual([]);
    const near = rectRoom(4.4, 1.6);
    expect(blocked(near, other).map((i) => i.itemIds[0]).sort()).toEqual(['a', 'a', 'b', 'b']);
    const same = sceneOf([storageMember('a', 'r', 0, 'wardrobe', { width: 1.2 }), storageMember('b', 'r', 1.2, 'wardrobe', { width: 1.2 })], [runOf('r', 'w0')]);
    expect(blocked(room, same)).toEqual([]);
  });

  it('an opening frame: the sill ledge of a window on the side wall blocks the leaf next to it only', () => {
    // Wall 1 is x = 4.4; its window starts 0.1 m along it, so its ledge reaches into the room in front of the last leaf.
    const room = rectRoom(4.4, 3, { openings: [window('w', 1, 0.1, 0.8, 0.9)] });
    const end = sceneOf([storageMember('a', 'r', 3.2, 'wardrobe', { width: 1.2 })], [runOf('r', 'w0')]);
    expect(blocked(room, end).map((i) => i.details!.group)).toEqual(['door-b2-1']);
    // The same window on the far wall (z = 3) is nowhere near the leaves.
    expect(blocked(rectRoom(4.4, 3, { openings: [window('w', 2, 0.5, 0.8, 0.9)] }), end)).toEqual([]);
  });

  it('a top box has its own hinged leaves: a low ceiling-height room is no input, only plan geometry', () => {
    const topped = sceneOf([storageMember('a', 'r', 0, 'wardrobe', { width: 0.45, height: 2.6 }, { options: { topBox: 300 }, interior: ONE_BAY })], [runOf('r', 'w0')]);
    const issues = blocked(rectRoom(4.4, 1.0), topped);
    expect(issues.map((i) => i.details!.zone).sort()).toEqual(['b1z1', 'top']);
  });
});

describe('STORAGE_FRONT_BLOCKED: drawers, corner leaves, sliding panels', () => {
  it('an external drawer needs 0.45 m in front of its front; a drawer behind a door is covered by the door', () => {
    const tv = sceneOf([storageMember('t', 'r', 0, 'tv', { width: 1.6 })], [runOf('r', 'w0')]);
    // tv: depth 0.4 m, two external drawers in bay 2.
    expect(blocked(rectRoom(4.4, 1.0), tv)).toEqual([]);
    const tight = blocked(rectRoom(4.4, 0.8), tv);
    expect(tight.length).toBeGreaterThan(0);
    expect(tight.every((i) => i.details!.group!.toString().startsWith('drawer-'))).toBe(true);
    // The wardrobe default has internal drawers behind a door: only the door leaves are reported.
    const w = blocked(rectRoom(4.4, 1.0), wardrobe(1.2));
    expect(w.every((i) => i.details!.group!.toString().startsWith('door-'))).toBe(true);
  });

  it('a corner has two independent leaves; only the one that cannot open is reported', () => {
    // A 1.0 x 1.0 corner, leg depth 0.58: leaf A (on the Z plane) opens into z 0.58 .. 1.01.
    const corner = sceneOf([storageMember('c', 'r', 0, 'corner', { width: 1.0, depth: 1.0 })], [runOf('r', 'w0')]);
    expect(blocked(rectRoom(4.4, 3), corner)).toEqual([]);
    const issues = blocked(rectRoom(4.4, 1.0), corner);
    expect(issues.map((i) => i.details!.group)).toEqual(['door-b1-1']);
  });

  it('sliding panels never raise it, however shallow the room', () => {
    const sliding = sceneOf([storageMember('s', 'r', 0, 'sliding', { width: 3.0 })], [runOf('r', 'w0')]);
    expect(blocked(rectRoom(4.4, 0.8), sliding)).toEqual([]);
    const { layout } = deriveRuns(rectRoom(4.4, 3), sliding, DIMS, STORAGE_CATALOG);
    expect(storageFrontSwings(layout.runs.get('r')!.members[0]!, STORAGE_CATALOG)).toEqual([]);
  });

  it('is a WARNING only and adds no BLOCK of its own (ITEM_OVERLAP, walkway and the envelope never change)', () => {
    const issues = issuesOf(rectRoom(4.4, 1.0), wardrobe(0.45));
    expect(issues.filter((i) => i.code === 'STORAGE_FRONT_BLOCKED').every((i) => i.severity === 'WARNING')).toBe(true);
    expect(issues.filter((i) => i.severity === 'BLOCK').map((i) => i.code)).toEqual([]);
  });

  it('depends on the scene only: the function takes no open state, and the same scene gives the same answer', () => {
    expect(storageFrontIssues.length).toBe(5);
    const room = rectRoom(4.4, 1.0);
    const scene = wardrobe(0.45);
    expect(blocked(room, scene)).toEqual(blocked(room, { ...scene }));
  });
});
