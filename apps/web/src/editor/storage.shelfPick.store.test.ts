/**
 * CV3-09s-5 — placing a catalogue product on the shelf cells of a storage module: the host pick lists the top and every offered
 * cell (door cells only while the view exposes them), a front tap / divider tap picks a cell, the keyboard/phone stepper names
 * the level, a placed guest is dragged between cells, and the commit is one undo step that validates.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { storageShelfHost, validateScene, type MotionGroup, type ShelfCellWorld } from '@keyif/scene-engine';
import { emptyScene, type PlacedItem } from '@keyif/scene-schema';
import { dimsOf, setShelfExposure, type SurfaceCandidate, useEditorStore } from './editor.store';
import { product } from './recessTestKit';
import { type StorageDraft } from './storage';
import { shelfCellExposed } from './storageShelfExposure';
import { surfaceLevelLabel } from './SurfacePlacementUI';
import { PERF_RUNS_ROOM } from './three/cabinetTestKit';
import { STORAGE_LINE_ID, STORAGE_LINE_JSON, storageCatalog, storageProducts, storageProductId } from './three/storageTestKit';

const seedKeys = Object.fromEntries(STORAGE_LINE_JSON.templates.map((t) => [storageProductId(t.seedKey), t.seedKey]));
const templates = storageCatalog();
const s = () => useEditorStore.getState();
const POLY = PERF_RUNS_ROOM.floorPolygon;
const vase = product('vase', {
  anchorType: 'SURFACE',
  allowedAnchors: ['SURFACE', 'FLOOR'],
  width: 0.12,
  depth: 0.1,
  height: 0.08,
  asset: { id: 'vase-asset', version: 1, tier: 'TIER_1', glbUrl: '/vase.glb' },
} as never);
const products = [...storageProducts().map((p) => ({ ...p, carriesItems: true })), vase];

function load() {
  s().load({
    designId: 'd', roomId: 'perf-room', name: 'D', version: 1, room: PERF_RUNS_ROOM, scene: emptyScene('perf-room'),
    products, templates, customFurnitureEnabled: true, customStorageEnabled: true,
  });
  useEditorStore.setState({ storageCatalog: { status: 'ready', lineId: STORAGE_LINE_ID, seedKeys } });
}
const draft = (preset: StorageDraft['preset']): StorageDraft => ({ preset, picks: [{ wallId: 'w0' }], look: { frontFinish: 'mel-white', handle: 'bar-chrome', carcass: 'white' } });
const host = () => s().scene!.items.find((i) => i.runId !== undefined && templates.get(i.productId)?.moduleType?.startsWith('STORAGE'))!;
const cells = (): readonly ShelfCellWorld[] => storageShelfHost(host(), templates, POLY)?.cells ?? [];
const shelfSpots = () => s().surfacePick!.spots.filter((spot) => spot.hostId === host().id && spot.shelf);
const keyOf = (spot: Pick<SurfaceCandidate, 'shelf'>) => (spot.shelf ? `${spot.shelf.zone}:${spot.shelf.cell}` : 'top');

/** A ray from 2 m in front of `cell`'s host aimed at host-local (lx, y) on the shelf front. */
function frontRay(cell: ShelfCellWorld, lx: number, y: number) {
  const { position, rotationY } = cell.pose;
  const c = Math.cos(rotationY), sn = Math.sin(rotationY);
  const lz = cell.z[1];
  const target = { x: position.x + lx * c + lz * sn, y, z: position.z - lx * sn + lz * c };
  const normal = { x: sn, z: c };
  const origin = { x: target.x + 2 * normal.x, y: y + 0.4, z: target.z + 2 * normal.z };
  const d = { x: target.x - origin.x, y: target.y - origin.y, z: target.z - origin.z };
  const n = Math.hypot(d.x, d.y, d.z);
  return [origin, { x: d.x / n, y: d.y / n, z: d.z / n }] as const;
}
const mid = (cell: ShelfCellWorld) => [(cell.x[0] + cell.x[1]) / 2, (cell.floorY + cell.ceilingY) / 2] as const;
const blocks = (id: string) =>
  validateScene(PERF_RUNS_ROOM, s().scene!, dimsOf(s().products), { templates }).issues.filter((i) => i.severity === 'BLOCK' && i.itemIds.includes(id));

beforeEach(() => {
  setShelfExposure(null);
  load();
});
afterEach(() => setShelfExposure(null));

describe('host pick on storage shelves (CV3-09s-5)', () => {
  it('lists the top, then the open cells bottom first, each on its cell floor', () => {
    expect(s().createStorage(draft('bookcase')).ok).toBe(true);
    expect(s().addItem(vase as never).ok).toBe(true);
    const spots = s().surfacePick!.spots.filter((spot) => spot.hostId === host().id);
    expect(keyOf(spots[0]!)).toBe('top');
    expect(cells().every((c) => !c.closedFront)).toBe(true);
    expect(shelfSpots().map(keyOf)).toEqual(cells().map((c) => `${c.zone}:${c.cell}`));
    for (const spot of shelfSpots()) expect(spot.position.y).toBeCloseTo(spot.cell!.floorY, 9);
    // "Raf n" counts the hostable cells of the bölüm bottom first.
    expect(shelfSpots().filter((spot) => spot.cell!.bay === 2).map((spot) => spot.level)).toEqual([1, 2, 3, 4, 5]);
  });

  it('the stepper names each level and places on the chosen cell in one undo step', () => {
    expect(s().createStorage(draft('bookcase')).ok).toBe(true);
    expect(s().addItem(vase as never).ok).toBe(true);
    const t = (key: string, values?: Record<string, unknown>) => (values ? `${key}:${JSON.stringify(values)}` : key);
    const pick = () => s().surfacePick!;
    const at = pick().spots.findIndex((spot) => spot.hostId === host().id && !spot.shelf);
    expect(surfaceLevelLabel(t, pick().spots[at]!, pick().spots)).toBe('editor.surface.topLevel');
    s().cycleSurfaceHost(at + 2 - pick().index);
    const spot = pick().spots[pick().index]!;
    expect(spot.shelf).toBeDefined();
    expect(surfaceLevelLabel(t, spot, pick().spots)).toBe(`editor.surface.shelfLevel:${JSON.stringify({ bay: spot.cell!.bay, shelf: spot.level })}`);
    expect(pick().preview!.shelf).toEqual(spot.shelf);
    const past = s().past.length;
    expect(s().placeSurface()).toBe(true);
    const placed = s().scene!.items.find((i) => i.productId === 'vase')!;
    expect(placed.shelf).toEqual(spot.shelf);
    expect(placed.position.y).toBeCloseTo(spot.cell!.floorY, 9);
    expect(s().past.length).toBe(past + 1);
    expect(blocks(placed.id)).toEqual([]);
    s().undo();
    expect(s().scene!.items.some((i) => i.productId === 'vase')).toBe(false);
  });

  it('a front tap picks the cell, a tap on the shelf edge picks the nearest cell, a door tap goes to the top', () => {
    expect(s().createStorage(draft('bookcase')).ok).toBe(true);
    expect(s().addItem(vase as never).ok).toBe(true);
    const open = cells().filter((c) => !c.closedFront);
    const target = open[2]!;
    const [lx, y] = mid(target);
    s().previewSurface(...frontRay(target, lx, y));
    expect(s().surfacePick!.preview!.shelf).toEqual({ zone: target.zone, cell: target.cell });
    expect(s().surfacePick!.preview!.position.y).toBeCloseTo(target.floorY, 9);
    expect(s().surfacePick!.reason).toBeNull();
    expect(keyOf(s().surfacePick!.spots[s().surfacePick!.index]!)).toBe(`${target.zone}:${target.cell}`);
    // Just under the target's floor (inside the shelf panel): still that cell.
    s().previewSurface(...frontRay(target, lx, target.floorY - 0.004));
    expect(s().surfacePick!.preview!.shelf).toEqual({ zone: target.zone, cell: target.cell });
    // On the middle divider between the two bölüm, at the target's height: the nearer bölüm's cell of that height.
    const right = open.find((c) => c.bay === 2 && c.cell === target.cell)!;
    s().previewSurface(...frontRay(target, right.x[0] - 0.003, y));
    expect(s().surfacePick!.preview!.shelf).toEqual({ zone: right.zone, cell: right.cell });
    expect(s().placeSurface()).toBe(true);
    expect(s().scene!.items.find((i) => i.productId === 'vase')!.shelf).toEqual({ zone: right.zone, cell: right.cell });
  });

  it('a placed shelf guest is dragged from one cell to another; release keeps the new shelf', () => {
    expect(s().createStorage(draft('bookcase')).ok).toBe(true);
    expect(s().addItem(vase as never).ok).toBe(true);
    const open = cells().filter((c) => !c.closedFront);
    const [first, second] = [open[0]!, open[3]!];
    s().previewSurface(...frontRay(first, mid(first)[0], mid(first)[1]));
    expect(s().placeSurface()).toBe(true);
    const id = s().scene!.items.find((i) => i.productId === 'vase')!.id;
    expect(s().scene!.items.find((i) => i.id === id)!.shelf).toEqual({ zone: first.zone, cell: first.cell });
    useEditorStore.setState({ selectedId: id });
    s().setDragging(true, 1);
    expect(s().surfaceDragSpots.some((spot) => spot.shelf?.zone === second.zone && spot.shelf.cell === second.cell)).toBe(true);
    s().moveSurfaceGuest(id, ...frontRay(second, mid(second)[0], mid(second)[1]));
    s().setDragging(false, 1);
    const moved = s().scene!.items.find((i) => i.id === id)!;
    expect(moved.shelf).toEqual({ zone: second.zone, cell: second.cell });
    expect(moved.position.y).toBeCloseTo(second.floorY, 9);
    expect(blocks(id)).toEqual([]);
    s().undo();
    expect(s().scene!.items.find((i) => i.id === id)!.shelf).toEqual({ zone: first.zone, cell: first.cell });
  });

  it('a sliding wardrobe (all shelves behind panels): the top only and a hint until the view exposes them', () => {
    expect(s().createStorage(draft('wardrobe-sliding')).ok).toBe(true);
    const all = cells();
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((c) => c.closedFront)).toBe(true);
    expect(s().addItem(vase as never).ok).toBe(true);
    expect(shelfSpots()).toEqual([]);
    expect(s().surfacePick!.closedHosts?.has(host().id)).toBe(true);
    const cell = all[1]!;
    s().previewSurface(...frontRay(cell, mid(cell)[0], mid(cell)[1]));
    expect(s().surfacePick!.hint).toBe('editor.surface.openDoors');
    expect(s().surfacePick!.preview!.shelf).toBeUndefined();
    setShelfExposure(() => true);
    s().refreshSurfacePick();
    expect(shelfSpots().length).toBe(all.length);
    expect(s().surfacePick!.closedHosts).toBeUndefined();
  });
});

describe('shelfCellExposed (view gating, owner Q1 provisional)', () => {
  const hinge = (key: string, zones: string[]) => ({ key, kind: 'HINGE', zones }) as unknown as MotionGroup;
  const groups = [hinge('d1', ['b1z1']), { key: 's1', kind: 'SLIDE', zones: ['b1z1', 'b2z1'], bays: [1] } as unknown as MotionGroup];
  const door = { zone: 'b1z1', bay: 1, front: 'DOOR' as const, sliding: false };
  it('a door cell: only while a hinged group over its zone is open', () => {
    expect(shelfCellExposed(door, undefined, groups, undefined)).toBe(false);
    expect(shelfCellExposed(door, { groups: { d1: false }, exposedBay: null }, groups, undefined)).toBe(false);
    expect(shelfCellExposed(door, { groups: { d1: true }, exposedBay: null }, groups, undefined)).toBe(true);
    expect(shelfCellExposed({ ...door, zone: 'b2z1' }, { groups: { d1: true }, exposedBay: null }, groups, undefined)).toBe(false);
  });
  it('a sliding cell: only its exposed bay; clear glass always, tinted glass like a door', () => {
    const sliding = { zone: 'b2z1', bay: 2, front: 'OPEN' as const, sliding: true };
    expect(shelfCellExposed(sliding, { groups: {}, exposedBay: 1 }, groups, undefined)).toBe(false);
    expect(shelfCellExposed(sliding, { groups: {}, exposedBay: 2 }, groups, undefined)).toBe(true);
    const glass = { ...door, front: 'GLASS' as const };
    expect(shelfCellExposed(glass, undefined, groups, undefined)).toBe(true);
    expect(shelfCellExposed(glass, undefined, groups, 'bronze')).toBe(false);
  });
});
