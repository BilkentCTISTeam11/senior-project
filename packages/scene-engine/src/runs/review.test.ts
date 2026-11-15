/**
 * CV3-03a code review (CV3-03a-code-review.md) regressions: each reproduced case of the review probe, and the baseline
 * coverage it asked for (B1, M1–M4, m1–m6).
 */
import { describe, expect, it } from 'vitest';
import { perfBudget } from '../testing/perfBudget';
import type { KitchenRun, PlacedItem, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { customFurnitureBaselineOf } from '../customFurniture';
import { runGeometryBaselineOf, validateScene, type ProductDims, type ValidationOptions } from '../validation';
import { applyRunPoses, layoutRuns } from './layout';
import { runOwnedPredicate } from './frame';
import { insertIntoRun } from './ops';
import { cornerRoom, dims, faced, item, member, rectRoom, run, sceneOf, templates } from './runs.testkit';

const T = templates();
const carrying = new Map<string, ProductDims>(dims);
carrying.set('base', { ...dims.get('base')!, carriesItems: true });

function check(room: RoomDocument, scene: SceneDocument, stored?: SceneDocument, products: ReadonlyMap<string, ProductDims> = dims, extra: ValidationOptions = {}) {
  return validateScene(room, scene, products, {
    skipWalkway: true,
    templates: T,
    ...extra,
    ...(stored
      ? { previousCustomFurniture: { ...customFurnitureBaselineOf(stored, T), geometry: runGeometryBaselineOf(room, stored, products, T, extra) } }
      : {}),
  });
}
/** BLOCKs other than the template rules (the synthetic catalogue has no revisions, so new modules are CONFIG_*). */
const blocks = (...args: Parameters<typeof check>) =>
  check(...args).issues.filter((i) => i.severity === 'BLOCK' && !i.code.startsWith('CONFIG_')).map((i) => `${i.code}:${i.itemIds.join(',')}`).sort();
const codesOf = (...args: Parameters<typeof check>) =>
  check(...args).issues.filter((i) => /^(RUN_|CORNER_|BLIND_|WALL_UNIT|DOOR_SWING|OPENING_FRAME|ROOM_BOUNDARY)/.test(i.code)).map((i) => `${i.code}:${i.severity}`).sort();
/** The scene as the server stores it: run poses derived. */
const stored = (room: RoomDocument, items: PlacedItem[], runs: KitchenRun[]) => applyRunPoses(room, faced(room, sceneOf(items, runs)), dims, T);

describe('B1: guests of run members follow their host', () => {
  it('a vase on a member stays supported after a room edit; nothing blocks the unchanged design', () => {
    const room = rectRoom(4, 3);
    const base = stored(room, [member('a', 'A', 1)], [run('A', 'w2')]);
    const host = base.items[0]!;
    const vase = item('v', 'vase', { anchor: 'SURFACE', parentItemId: 'a', position: { x: host.position.x + 0.1, y: 0.86, z: host.position.z } });
    const scene = { ...base, items: [...base.items, vase] };
    expect(blocks(room, scene, scene, carrying)).toEqual([]);
    const bigger = rectRoom(4, 4);
    // Wall 2 moved 1 m out: the member and its vase move with it, rigidly.
    const moved = applyRunPoses(bigger, scene, dims, T);
    const v = moved.items.find((i) => i.id === 'v')!;
    const a = moved.items.find((i) => i.id === 'a')!;
    expect(a.position.z).toBeCloseTo(host.position.z + 1, 9);
    expect(v.position.x - a.position.x).toBeCloseTo(0.1, 9);
    expect(v.position.z - a.position.z).toBeCloseTo(0, 9);
    expect(v.position.y).toBe(0.86);
    expect(blocks(bigger, scene, scene, carrying)).toEqual([]);
    expect(blocks(bigger, scene, undefined, carrying)).toEqual([]);
  });

  it('guests on guests and slot guests are carried transitively, exactly once', () => {
    const room = rectRoom(4, 3);
    const base = stored(room, [member('a', 'A', 1)], [run('A', 'w2')]);
    const h = base.items[0]!.position;
    const scene = {
      ...base,
      items: [
        ...base.items,
        item('o', 'oven', { slot: { hostItemId: 'a', key: 'oven' }, position: { ...h, y: 0.1 } }),
        item('v', 'vase', { anchor: 'SURFACE', parentItemId: 'o', position: { ...h, y: 0.7 } }),
      ],
    };
    const bigger = rectRoom(4, 4);
    const once = applyRunPoses(bigger, scene, dims, T);
    for (const id of ['o', 'v']) expect(once.items.find((i) => i.id === id)!.position.z).toBeCloseTo(h.z + 1, 9);
    expect(applyRunPoses(bigger, once, dims, T)).toBe(once);
  });
});

describe('M1: baseline keys tell new states apart', () => {
  it('a new run overlapping a softened span overlap blocks', () => {
    const room = rectRoom(4, 3);
    const s0 = faced(room, sceneOf(
      [member('a', 'A', 0, 'base', { size: { width: 2 } }), member('b', 'B', 0, 'base', { size: { width: 2.5 } })],
      [run('A', 'w0'), run('B', 'w0', { fixedEnd: 'END' })],
    ));
    expect(blocks(room, s0, s0)).toEqual([]);
    const next = faced(room, { ...s0, items: [...s0.items, member('c', 'C', 0.5, 'base', { size: { width: 1 } })], kitchenRuns: [...s0.kitchenRuns!, run('C', 'w0')] });
    // C overlaps A (a new pair); the softened A–B overlap stays a WARNING.
    expect(blocks(room, next, s0).filter((b) => b.startsWith('RUN_SPAN_OVERLAP'))).toEqual(['RUN_SPAN_OVERLAP:']);
    expect(codesOf(room, next, s0).filter((c) => c.startsWith('RUN_SPAN_OVERLAP'))).toEqual(['RUN_SPAN_OVERLAP:BLOCK', 'RUN_SPAN_OVERLAP:WARNING']);
  });

  it('re-review r1: a new member pushing a run further into a softened span overlap blocks', () => {
    const room = rectRoom(4, 3);
    const s0 = faced(room, sceneOf(
      [member('a', 'A', 0, 'base', { size: { width: 2 } }), member('b', 'B', 0, 'base', { size: { width: 2.5 } })],
      [run('A', 'w0'), run('B', 'w0', { fixedEnd: 'END' })],
    ));
    const longer = faced(room, { ...s0, items: [...s0.items, member('a2', 'A', 2, 'base', { size: { width: 0.6 } })] });
    expect(blocks(room, longer, s0)).toContain('RUN_SPAN_OVERLAP:');
  });

  it('a member moved from one door onto a second opening blocks', () => {
    const doors = rectRoom(4, 3, {
      openings: [
        { id: 'd1', wallIndex: 0, type: 'DOOR', width: 0.8, height: 2, sillHeight: 0, offset: 0.2, swing: 'NONE' },
        { id: 'd2', wallIndex: 0, type: 'DOOR', width: 0.8, height: 2, sillHeight: 0, offset: 2.6, swing: 'NONE' },
      ],
    });
    const s0 = stored(doors, [member('a', 'A', 0.3), member('b', 'A', 1.3)], [run('A', 'w0')]);
    expect(blocks(doors, s0, s0)).toEqual([]);
    const moved = { ...s0, items: s0.items.map((i) => (i.id === 'b' ? { ...i, runOffset: 2.8 } : i)) };
    expect(blocks(doors, moved, s0)).toContain('RUN_OPENING_CONFLICT:b');
  });
});

describe('M2: deleting an affected member keeps the rest softened', () => {
  it('a detached run, then one member deleted: still WARNINGs', () => {
    const room = rectRoom(4, 3);
    const s0 = stored(room, [member('a', 'A', 0), member('b', 'A', 0.6)], [run('A', 'w0')]);
    const gone = { ...room, walls: room.walls!.map((w, i) => (i === 0 ? { id: 'w9' } : w)) };
    expect(codesOf(gone, s0, s0)).toEqual(['RUN_DETACHED:WARNING', 'RUN_DETACHED:WARNING']);
    const deleted = { ...s0, items: s0.items.filter((i) => i.id !== 'b') };
    expect(codesOf(gone, deleted, s0)).toEqual(['RUN_DETACHED:WARNING']);
  });

  it('a door added over two members, then one deleted: still WARNINGs', () => {
    const room = rectRoom(4, 3);
    const s0 = stored(room, [member('a', 'A', 0), member('b', 'A', 0.6)], [run('A', 'w0')]);
    const door = rectRoom(4, 3, { openings: [{ id: 'd', wallIndex: 0, type: 'DOOR', width: 0.8, height: 2, sillHeight: 0, offset: 0.2, swing: 'NONE' }] });
    expect(blocks(door, s0, s0)).toEqual([]);
    expect(blocks(door, { ...s0, items: s0.items.filter((i) => i.id !== 'a') }, s0)).toEqual([]);
  });
});

describe('M3: a changed member blocks, an untouched one warns', () => {
  const room = rectRoom(4, 3);
  const s0 = stored(room, [member('a', 'A', 2.8), member('b', 'A', 3.4)], [run('A', 'w0')]);
  const shrunk = rectRoom(3.7, 3);

  it('after a wall shrink: untouched → WARNING; widened or moved → BLOCK; a finish change → WARNING', () => {
    expect(blocks(shrunk, s0, s0)).toEqual([]);
    const widened = { ...s0, items: s0.items.map((i) => (i.id === 'b' ? { ...i, config: { ...i.config!, width: 0.7 } } : i)) };
    expect(blocks(shrunk, widened, s0)).toEqual(expect.arrayContaining(['RUN_OVERFLOW:b']));
    const moved = { ...s0, items: s0.items.map((i) => (i.id === 'b' ? { ...i, runOffset: 3.45 } : i)) };
    expect(blocks(shrunk, moved, s0)).toEqual(expect.arrayContaining(['RUN_OVERFLOW:b', 'ROOM_BOUNDARY:b']));
    // `frontFinish` is a config field (PlacedItemConfigSchema) and options change the module, not its place: both warn
    // (re-review r3: an option change is tested explicitly too).
    const refinished = { ...s0, items: s0.items.map((i) => (i.id === 'b' ? { ...i, config: { ...i.config!, frontFinish: 'oak' } } : i)) };
    expect(refinished.items[1]!.config).not.toEqual(s0.items[1]!.config);
    expect(blocks(shrunk, refinished, s0)).toEqual([]);
    const reoptioned = { ...s0, items: s0.items.map((i) => (i.id === 'b' ? { ...i, config: { ...i.config!, options: { shelves: 2 } } } : i)) };
    expect(blocks(shrunk, reoptioned, s0)).toEqual([]);
    // Re-review r2: swapping the product at the same size changes the module: BLOCK.
    const swapped = { ...s0, items: s0.items.map((i) => (i.id === 'b' ? { ...i, productId: 'drawer' } : i)) };
    expect(blocks(shrunk, swapped, s0)).toEqual(expect.arrayContaining(['RUN_OVERFLOW:b']));
  });

  it('a member moved further into an added door blocks; untouched it warns', () => {
    const door = rectRoom(4, 3, { openings: [{ id: 'd', wallIndex: 0, type: 'DOOR', width: 0.8, height: 2, sillHeight: 0, offset: 2.9, swing: 'INWARD_RIGHT' }] });
    expect(blocks(door, s0, s0)).toEqual([]);
    const moved = { ...s0, items: s0.items.map((i) => (i.id === 'a' ? { ...i, runOffset: 2.7 } : i)) };
    expect(blocks(door, moved, s0)).toEqual(expect.arrayContaining(['DOOR_SWING:a']));
  });
});

describe('M4: a plain butt joint may run either way', () => {
  it('P running into the corner with Q butting against its front clears (implicit and linked)', () => {
    const room = rectRoom(4, 3);
    const implicit = faced(room, sceneOf([member('a', 'r0', 3.4), member('b', 'r1', 0.6)], [run('r0', 'w0'), run('r1', 'w1')]));
    expect(layoutRuns(room, implicit, dims, T).corners[0]).toMatchObject({ owner: 'r0', joiner: 'r1', type: 'NONE' });
    expect(blocks(room, implicit)).toEqual([]);
    const linked = faced(room, sceneOf([member('a', 'P', 0), member('b', 'Q', 0.6)], [run('P', 'w0', { fixedEnd: 'END', corners: { end: 'Q' } }), run('Q', 'w1', { corners: { start: 'P' } })]));
    expect(blocks(room, linked)).toEqual([]);
    expect(codesOf(room, linked)).toEqual(['CORNER_DEAD:WARNING']);
    // Both at the vertex: neither way clears, still a collision.
    const both = faced(room, sceneOf([member('a', 'P', 0), member('b', 'Q', 0)], [run('P', 'w0', { fixedEnd: 'END', corners: { end: 'Q' } }), run('Q', 'w1', { corners: { start: 'P' } })]));
    expect(blocks(room, both)).toEqual(['CORNER_COLLISION:b,a']);
  });
});

describe('m4: corner codes soften like the other G codes', () => {
  const linked = (deg: number, qProduct: string, pDistance: number, qOffset: number, options?: Record<string, string>) => {
    const room = cornerRoom(deg);
    return { room, s: faced(room, sceneOf(
      [member('p1', 'P', pDistance), member('q1', 'Q', qOffset, qProduct, options ? { options } : {})],
      [run('P', 'w0', { fixedEnd: 'END', corners: { end: 'Q' } }), run('Q', 'w1', { corners: { start: 'P' } })],
    )) };
  };
  it.each([
    ['CORNER_COLLISION', linked(90, 'base', 0.5, 0)],
    ['BLIND_CORNER_CLEARANCE', linked(90, 'blind', 0.6, 0.02, { blindSide: 'L' })],
    ['CORNER_MISMATCH', linked(80, 'cornerL', 1, 0)],
  ])('%s', (code, { room, s }) => {
    expect(codesOf(room, s)).toContain(`${code}:BLOCK`);
    expect(codesOf(room, s, s)).toContain(`${code}:WARNING`);
    expect(check(room, s, s).ok).toBe(true);
  });
});

describe('m1, m2, m3, m6', () => {
  it('m2: only slot guests of run members are run-owned', () => {
    const s = sceneOf([member('a', 'A', 0), item('g1', 'oven', { slot: { hostItemId: 'a', key: 'k' } }), item('h', 'sofa', { config: { templateRev: 1, width: 1, height: 1, depth: 1, options: {} } }), item('g2', 'oven', { slot: { hostItemId: 'h', key: 'k' } })], [run('A', 'w0')]);
    const owned = runOwnedPredicate(s);
    expect(s.items.map((i) => owned(i))).toEqual([true, true, false, false]);
  });

  it('m3: a pass-through hatch over a base run is fine for both validation and the editing operations', () => {
    const hatch = rectRoom(4, 3, { openings: [{ id: 'h', wallIndex: 0, type: 'OPENING', width: 0.8, height: 0.6, sillHeight: 0.9, offset: 1.5, swing: 'NONE' }] });
    const s = stored(hatch, [member('a', 'A', 0)], [run('A', 'w0')]);
    expect(codesOf(hatch, s).filter((c) => c.startsWith('RUN_OPENING'))).toEqual([]);
    const layout = layoutRuns(hatch, s, dims, T).runs.get('A')!;
    expect(insertIntoRun(layout, { id: 'x', width: 0.6 }, 1.5, 'refuse')).toMatchObject({ ok: true });
    const floorHatch = rectRoom(4, 3, { openings: [{ id: 'h', wallIndex: 0, type: 'OPENING', width: 0.8, height: 2, sillHeight: 0, offset: 1.5, swing: 'NONE' }] });
    const floorLayout = layoutRuns(floorHatch, s, dims, T).runs.get('A')!;
    expect(insertIntoRun(floorLayout, { id: 'x', width: 0.6 }, 1.5, 'refuse')).toEqual({ ok: false, reason: 'opening' });
  });

  it('m6: the baseline uses the caller tolerances', () => {
    const room = rectRoom(4, 3);
    // A detached wall unit 3 cm into wall 0 (cached pose): through the wall only under a 1 cm tolerance.
    const s = faced(room, sceneOf([member('u', 'W', 0, 'wall', { wallIndex: 0, position: { x: 1, y: 1.5, z: 0.175 - 0.03 } })], [run('W', 'gone', { kind: 'WALL' })]));
    const tight = { wallTolerance: 0.01 };
    expect(blocks(room, s, undefined, dims, tight)).toContain('WALL_PENETRATION:u');
    expect(blocks(room, s, s, dims, tight)).toEqual([]);
    // A baseline judged with the default 5 cm tolerance has no such key, so the tight live check still blocks.
    const loose = validateScene(room, s, dims, {
      skipWalkway: true, templates: T, ...tight,
      previousCustomFurniture: { ...customFurnitureBaselineOf(s, T), geometry: runGeometryBaselineOf(room, s, dims, T) },
    });
    expect(loose.issues.filter((i) => i.severity === 'BLOCK').map((i) => i.code)).toEqual(['WALL_PENETRATION']);
  });

  it('m1: a room-wall run whose cached facing is stale is still attached and derived', () => {
    const room = rectRoom(4, 3);
    const s = sceneOf([member('a', 'A', 0, 'base', { rotationY: 0 })], [run('A', 'w2')]);
    expect(layoutRuns(room, s, dims, T).runs.get('A')!.detach).toBeUndefined();
    expect(Math.cos(applyRunPoses(room, s, dims, T).items[0]!.rotationY)).toBeCloseTo(-1, 12);
  });
});

describe('m5: hand-computed layout checks (independent of the golden snapshots)', () => {
  it('straight-door: the 0.9 m sink after two 0.6 m modules stands at x = 1.2 + 0.45 = 1.65', () => {
    const room = rectRoom(4, 3);
    const s = stored(room, [member('a', 'r0', 0), member('b', 'r0', 0.6), member('c', 'r0', 1.2, 'sink', { size: { width: 0.9 } })], [run('r0', 'w0')]);
    expect(s.items.find((i) => i.id === 'c')!.position).toEqual({ x: 1.65, y: 0, z: 0.3 });
  });

  it('u-blind: a 1.0 m blind (side R) pulled 0.055 m from vertex 1 is centred at x = 4 − 0.055 − 0.5', () => {
    const room = rectRoom(4, 3);
    const s = stored(room, [member('b2', 'b', 2.945, 'blind', { options: { blindSide: 'R' }, size: { width: 1.0 } })], [run('b', 'w0')]);
    expect(s.items[0]!.position.x).toBeCloseTo(4 - 0.055 - 0.5, 12);
  });

  it('a re-anchored room: the END-fixed run follows its wall end, 0.2 + 0.3 m from it', () => {
    const room = rectRoom(4, 3);
    const s = stored(room, [member('a', 'r0', 0.2)], [run('r0', 'w1', { fixedEnd: 'END' })]);
    // Wall 1 runs (4,0)→(4,3); its end is (4,3). Centre 3 − 0.5 = 2.5 along z, 0.3 in from x = 4.
    expect(s.items[0]!.position).toMatchObject({ x: 3.7, z: 2.5 });
    // The room is moved by (−1, +2) and wall 1 made 1 m longer: the member keeps 0.5 m from the new end (4−1, 4+2).
    const moved = { ...room, floorPolygon: [[-1, 2], [3, 2], [3, 6], [-1, 6]] as RoomDocument['floorPolygon'] };
    const out = applyRunPoses(moved, s, dims, T);
    expect(out.items[0]!.position.x).toBeCloseTo(2.7, 12);
    expect(out.items[0]!.position.z).toBeCloseTo(5.5, 12);
  });
});

describe('03b reviews: bounded issues and stable run keys', () => {
  it('security 1: 400 members at offset 0 give linear issue lists, quickly', () => {
    const room = rectRoom(30, 30);
    const overlapping = faced(room, sceneOf(Array.from({ length: 400 }, (_, i) => member(`m${i}`, 'r1', 0)), [run('r1', 'w0')]));
    let started = performance.now();
    const one = validateScene(room, overlapping, dims, { skipWalkway: true, templates: T });
    const elapsed = performance.now() - started;
    expect(one.issues.filter((i) => i.code === 'RUN_MODULE_OVERLAP')).toHaveLength(399);
    // Without the pairwise emission the probe returned 80,201 issues; the remaining quadratic source is the generic
    // floor ITEM_OVERLAP, which is outside this branch (exempt here: one resolved run with derived poses).
    expect(one.issues.length).toBeLessThan(1000);
    expect(elapsed).toBeLessThan(perfBudget(2000));
    const stacked = faced(room, sceneOf([
      ...Array.from({ length: 200 }, (_, i) => member(`w${i}`, 'rw', 0, 'wall')),
      ...Array.from({ length: 200 }, (_, i) => member(`t${i}`, 'rb', 0, 'tall')),
    ], [run('rw', 'w0', { kind: 'WALL' }), run('rb', 'w0')]));
    started = performance.now();
    const two = validateScene(room, stacked, dims, { skipWalkway: true, templates: T });
    expect(two.issues.filter((i) => i.code === 'RUN_STACK_CONFLICT')).toHaveLength(200);
    expect(two.issues.filter((i) => i.code === 'RUN_MODULE_OVERLAP')).toHaveLength(398);
    expect(performance.now() - started).toBeLessThan(perfBudget(2000));
  });

  it('code m1: deleting the module at a run fixed end keeps a softened span overlap a WARNING', () => {
    const room = rectRoom(4, 3);
    const s0 = stored(room, [
      ...[0, 0.6, 1.2].map((at, i) => member(`a${i}`, 'A', at)), ...[0, 0.6, 1.2].map((at, i) => member(`b${i}`, 'B', at)),
    ], [run('A', 'w0'), run('B', 'w0', { fixedEnd: 'END' })]);
    const shrunk = rectRoom(3.2, 3);
    expect(codesOf(shrunk, s0, s0).filter((c) => c.startsWith('RUN_SPAN'))).toEqual(['RUN_SPAN_OVERLAP:WARNING']);
    const deleted = { ...s0, items: s0.items.filter((i) => i.id !== 'b0') };
    expect(codesOf(shrunk, deleted, s0).filter((c) => c.startsWith('RUN_SPAN'))).toEqual(['RUN_SPAN_OVERLAP:WARNING']);
    // Growing the run at its far end still blocks (r1).
    const grown = { ...s0, items: [...s0.items, member('a3', 'A', 1.8)] };
    expect(codesOf(shrunk, grown, s0).filter((c) => c.startsWith('RUN_SPAN'))).toEqual(['RUN_SPAN_OVERLAP:BLOCK']);
  });
});
