/**
 * CV3-09s-4 — shelf guests through the editor's storage edits: every run action re-seats the guests of the storage hosts it changed
 * (`reseatShelfGuests` after the run poses), in the same undo step, with one notice; undo/redo restore them exactly.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { shelfSpot, storageShelfHost, validateScene, type ShelfCellWorld } from '@keyif/scene-engine';
import { emptyScene, type PlacedItem } from '@keyif/scene-schema';
import { dimsOf, useEditorStore } from './editor.store';
import { reseatNotice } from './kitchen.store';
import { product } from './recessTestKit';
import { setCount } from './storageInterior';
import { type StorageDraft } from './storage';
import { PERF_RUNS_ROOM } from './three/cabinetTestKit';
import { STORAGE_LINE_ID, STORAGE_LINE_JSON, storageCatalog, storageProducts, storageProductId } from './three/storageTestKit';

const seedKeys = Object.fromEntries(STORAGE_LINE_JSON.templates.map((t) => [storageProductId(t.seedKey), t.seedKey]));
const templates = storageCatalog();
const s = () => useEditorStore.getState();
const POLY = PERF_RUNS_ROOM.floorPolygon;
const vase = product('vase', {
  anchorType: 'SURFACE',
  allowedAnchors: ['SURFACE', 'FLOOR'],
  width: 0.3,
  depth: 0.1,
  height: 0.1,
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
const draft: StorageDraft = { preset: 'bookcase', picks: [{ wallId: 'w0' }], look: { frontFinish: 'mel-white', handle: 'bar-chrome', carcass: 'white' } };
const item = (id: string) => s().scene!.items.find((i) => i.id === id);
const runId = () => s().scene!.kitchenRuns![0]!.id;
const mains = () => s().scene!.items.filter((i) => i.runId !== undefined && templates.get(i.productId)?.moduleType === 'STORAGE');
const cellsOf = (host: PlacedItem): readonly ShelfCellWorld[] => storageShelfHost(host, templates, POLY)?.cells ?? [];

/** A vase on a cell of a bookcase module (default: the lowest of the first), written as the loaded scene (no undo entry). */
function placeGuest(index = 0, pick: (cells: readonly ShelfCellWorld[]) => ShelfCellWorld = (cells) => [...cells].sort((a, b) => a.floorY - b.floorY)[0]!): { hostId: string; guest: PlacedItem } {
  const host = mains()[index]!;
  const cell = pick(cellsOf(host));
  const shelf = { zone: cell.zone, cell: cell.cell };
  const probe: PlacedItem = { id: 'g1', productId: 'vase', variantId: null, assetVersion: 1, anchor: 'SURFACE', origin: 'MANUAL', parentItemId: host.id, position: { x: 0, y: 0, z: 0 }, rotationY: 0 };
  const spot = shelfSpot(host.id, storageShelfHost(host, templates, POLY)!, shelf, probe, dimsOf(s().products).get('vase')!, POLY)!;
  const guest: PlacedItem = { ...probe, position: spot.position, rotationY: spot.rotationY, shelf };
  useEditorStore.setState({ scene: { ...s().scene!, items: [...s().scene!.items, guest] }, past: [], future: [] });
  return { hostId: host.id, guest };
}
const cellOf = (guest: PlacedItem) => cellsOf(item(guest.parentItemId!)!).find((c) => c.zone === guest.shelf!.zone && c.cell === guest.shelf!.cell);
const noticeKey = () => s().runNotice?.refusal.key ?? null;
const blocks = () =>
  validateScene(PERF_RUNS_ROOM, s().scene!, dimsOf(s().products), { templates }).issues.filter((i) => i.severity === 'BLOCK' && i.itemIds.includes('g1'));

beforeEach(() => {
  load();
  expect(s().createStorage(draft).ok).toBe(true);
});

describe('shelf guests follow storage edits (CV3-09s-4)', () => {
  it('fixture: the guest stands on the floor of its cell and validates', () => {
    const { hostId, guest } = placeGuest();
    const cell = cellsOf(item(hostId)!).find((c) => c.zone === guest.shelf!.zone && c.cell === guest.shelf!.cell)!;
    expect(guest.position.y).toBeCloseTo(cell.floorY, 9);
    expect(blocks()).toEqual([]);
  });

  it('swapping the module moves the guest with it on the same shelf: no re-seat, no notice, one undo step', () => {
    const { hostId, guest } = placeGuest();
    const before = item(hostId)!.position;
    expect(s().swapModule(hostId, 1).ok).toBe(true);
    const host = item(hostId)!;
    const moved = item('g1')!;
    expect(host.position.x - before.x).toBeCloseTo(1, 6);
    expect(moved.position.x - guest.position.x).toBeCloseTo(host.position.x - before.x, 9);
    expect(moved.position.y).toBe(guest.position.y);
    expect(moved.shelf).toEqual(guest.shelf);
    expect(noticeKey()).toBeNull();
    expect(s().past).toHaveLength(1);
    expect(blocks()).toEqual([]);
    s().undo();
    expect(item('g1')).toEqual(guest);
  });

  it('a run height change re-levels the guest onto its cell floor; undo puts it back', () => {
    const { guest } = placeGuest(0, (cells) => cells.find((c) => c.zone === 'b1z1' && c.cell === 2)!);
    expect(s().setStorageRun(runId(), { height: 1.6 }).ok).toBe(true);
    const now = item('g1')!;
    const cell = cellOf(now)!;
    expect(cell).toBeDefined();
    expect(now.position.y).toBeCloseTo(cell.floorY, 9);
    expect(now.position.y).not.toBeCloseTo(guest.position.y, 3);
    // Same cell, only re-levelled: no notice (it visibly stays on its shelf).
    expect(noticeKey()).toBeNull();
    expect(s().past).toHaveLength(1);
    expect(blocks()).toEqual([]);
    s().undo();
    expect(item('g1')).toEqual(guest);
    s().redo();
    expect(item('g1')).toEqual(now);
  });

  it('a coalesced stepper chain (module height) re-seats on every press and stays one undo step', () => {
    const { hostId, guest } = placeGuest(0, (cells) => cells.find((c) => c.zone === 'b1z1' && c.cell === 2)!);
    expect(s().resizeModule(hostId, { height: 1.2 }, { coalesce: true }).ok).toBe(true);
    expect(s().resizeModule(hostId, { height: 1.6 }, { coalesce: true }).ok).toBe(true);
    s().flushRunSteps();
    const now = item('g1')!;
    expect(now.position.y).toBeCloseTo(cellOf(now)!.floorY, 9);
    expect(s().past).toHaveLength(1);
    s().undo();
    expect(item('g1')).toEqual(guest);
  });

  it('fewer shelves (interior edit): a guest on a cell that is gone goes to the nearest cell by height, with the notice', () => {
    const { guest } = placeGuest(0, (cells) => cells.find((c) => c.zone === 'b1z1' && c.cell === 4)!);
    const r = s().setRunInterior(runId(), (v) => setCount(v.interior, { bay: 0, zone: 0 }, 2, v.ctx));
    expect(r.ok).toBe(true);
    const now = item('g1')!;
    expect(now.anchor).toBe('SURFACE');
    expect(now.shelf).toBeDefined();
    expect(now.shelf).not.toEqual(guest.shelf);
    expect(now.position.y).toBeCloseTo(cellOf(now)!.floorY, 9);
    expect(s().runNotice?.refusal).toEqual({ key: 'editor.storage.shelf.reseated', params: { count: 1 } });
    expect(s().past).toHaveLength(1);
    expect(blocks()).toEqual([]);
    s().undo();
    expect(item('g1')).toEqual(guest);
  });

  it('a bölüm removed before the host closes the run up: the guest follows its host on the same shelf', () => {
    const { hostId, guest } = placeGuest(1);
    const before = item(hostId)!.position;
    const r = s().removeModule(mains()[0]!.id);
    expect(r.ok).toBe(true);
    const host = item(hostId)!;
    const now = item('g1')!;
    expect(now.parentItemId).toBe(hostId);
    expect(now.shelf).toEqual(guest.shelf);
    expect(now.position.x - guest.position.x).toBeCloseTo(host.position.x - before.x, 9);
    expect(now.position.y).toBeCloseTo(cellOf(now)!.floorY, 9);
    expect(s().past).toHaveLength(1);
    s().undo();
    expect(item('g1')).toEqual(guest);
  });

  it('the host replaced by a module without shelves whose top cannot hold it: the guest goes to the floor in front, with the notice', () => {
    const { hostId, guest } = placeGuest(1);
    const r = s().changeModuleTemplate(hostId, storageProductId('dolap-dolgu'));
    expect(r.ok).toBe(true);
    const now = item('g1')!;
    expect(now.anchor).toBe('FLOOR');
    expect(now.parentItemId).toBeUndefined();
    expect(now.shelf).toBeUndefined();
    expect(s().runNotice?.refusal).toEqual({ key: 'editor.storage.shelf.toFloor', params: { count: 1 } });
    expect(s().past).toHaveLength(1);
    s().undo();
    expect(item('g1')).toEqual(guest);
  });
});

describe('a guest never refuses the storage edit (provisional, owner Q2)', () => {
  it('the module at the room corner replaced by a filler: a wide guest goes to the floor inside the room, the edit is not refused', () => {
    const { hostId } = placeGuest(0);
    const host = item(hostId)!;
    // The guest at the host's corner end (the run starts at the room corner): clamped to the host width it would leave the room.
    const left = host.position.x - host.config!.width / 2;
    expect(left).toBeCloseTo(Math.min(...POLY.map(([x]) => x)), 6);
    const corner = { ...item('g1')!, position: { ...item('g1')!.position, x: left } };
    useEditorStore.setState({ scene: { ...s().scene!, items: s().scene!.items.map((i) => (i.id === 'g1' ? corner : i)) } });
    const r = s().changeModuleTemplate(hostId, storageProductId('dolap-dolgu'));
    expect(r.ok).toBe(true);
    expect(item('g1')!.anchor).toBe('FLOOR');
    expect(item('g1')!.position.x).toBeGreaterThanOrEqual(left + 0.15 - 1e-9);
    expect(blocks()).toEqual([]);
    expect(noticeKey()).toBe('editor.storage.shelf.toFloor');
  });

  it('a floor spot that would still BLOCK (a partition in front of the module): the guest is removed with the notice; undo restores it', () => {
    const { hostId, guest } = placeGuest(1);
    const host = item(hostId)!;
    const front = host.position.z + host.config!.depth / 2;
    useEditorStore.setState({
      room: { ...s().room!, structures: [{ id: 'wall-in-front', kind: 'WALL', shape: 'RECT', x: host.position.x, z: front + 0.06 + 0.5, width: host.config!.width + 0.6, depth: 1, rotationY: 0 }] },
    });
    const r = s().changeModuleTemplate(hostId, storageProductId('dolap-dolgu'));
    expect(r.ok).toBe(true);
    expect(item('g1')).toBeUndefined();
    expect(s().runNotice?.refusal).toEqual({ key: 'editor.storage.shelf.removed', params: { count: 1 } });
    expect(s().past).toHaveLength(1);
    s().undo();
    expect(item('g1')).toEqual(guest);
  });
});

describe('reseatNotice', () => {
  it('names the guests removed first, then the ones put on the floor, then the ones put on another level, else nothing', () => {
    expect(reseatNotice(2, 1, 1)).toEqual({ key: 'editor.storage.shelf.removed', params: { count: 1 } });
    expect(reseatNotice(2, 1)).toEqual({ key: 'editor.storage.shelf.toFloor', params: { count: 1 } });
    expect(reseatNotice(2, 0)).toEqual({ key: 'editor.storage.shelf.reseated', params: { count: 2 } });
    expect(reseatNotice(0, 0)).toBeNull();
  });
});
