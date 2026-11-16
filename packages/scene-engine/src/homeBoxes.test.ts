import { describe, expect, it } from 'vitest';
import {
  emptyScene,
  rotateY,
  spaceToHome,
  toCaptureKey,
  type CapturedEdit,
  type CapturedObject,
  type PlacedItem,
  type Vec2,
} from '@keyif/scene-schema';
import { perfBudget } from './testing/perfBudget';
import { HOME_BAKE_COLORS } from './homeShell';
import {
  HOME_BOX_COLORS,
  HOME_BOXES_MAX,
  homeBoxGroup,
  homeBoxes,
  homeContentsOf,
  homeItemBoxesOf,
  type HomeContentObject,
  type HomeItemDims,
} from './homeBoxes';
import { captured, evimRooms, KEPT_CATEGORIES, stressHome, syntheticContents, syntheticHome, syntheticObjects } from './__fixtures__/homeContentsFixture';
import evimBoxes from './__fixtures__/evimStairBoxes.json';

const slim = (over: Partial<HomeContentObject> & { i: string }): HomeContentObject => ({
  c: 'seating.sofa', x: 1, y: 0, z: 1, w: 1, d: 0.5, h: 0.8, r: 0, ...over,
});
const ids = (o: { objects: HomeContentObject[] }) => o.objects.map((x) => x.i);
const room = { floorPolygon: [[0, 0], [6, 0], [6, 4], [0, 4]] as Vec2[], ceilingHeight: 2.6 };
const hex = (h: string): [number, number, number] => [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16) / 255) as [number, number, number];
const lum = (h: string): number => {
  const f = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = hex(h);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const contrast = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

describe('homeContentsOf: slimming', () => {
  it('returns the slim wire shape rounded to 1 cm and 3 decimals, the resolved capture key in c, colour in k', () => {
    const r = homeContentsOf([
      captured({ id: 'a', category: 'seating.sofa', rawCategory: 'sofa', width: 1.234, depth: 0.5678, height: 0.801, position: { x: 1.006, y: 0.004, z: 2.5 }, rotationY: 0.123456, colorHex: '#aabbcc' }),
    ]);
    expect(r.objects).toEqual([{ i: 'a', c: 'seating.sofa', x: 1.01, y: 0, z: 2.5, w: 1.23, d: 0.57, h: 0.8, r: 0.123, k: '#aabbcc' }]);
    expect(Object.is(r.objects[0]!.y, -0)).toBe(false);
  });
  it('omits k without a colour; an invalid colour string is not passed on', () => {
    const r = homeContentsOf([captured({ id: 'a' }), captured({ id: 'b', colorHex: '#AABBCC' })]);
    expect(r.objects.every((o) => !('k' in o))).toBe(true);
  });
  it('resolves a legacy record without rawCategory through the same key the editor uses', () => {
    const legacy = captured({ id: 'legacy', category: 'storage' });
    const r = homeContentsOf([legacy]);
    expect(r.objects[0]!.c).toBe(toCaptureKey('storage', undefined, undefined));
    expect(r.skipped).toMatchObject({ role: 0 });
  });
  it('a tiny height never rounds to zero', () => {
    expect(homeContentsOf([captured({ id: 'a', height: 0.004 })]).objects[0]!.h).toBe(0.01);
  });
  it('does not mutate its input', () => {
    const input = [captured({ id: 'a' }), captured({ id: 'b', visible: false })];
    const snapshot = structuredClone(input);
    homeContentsOf(input, { capturedEdits: [{ capturedId: 'a', hidden: true }], items: [] });
    expect(input).toEqual(snapshot);
  });
  it('an empty or missing object list gives nothing', () => {
    expect(homeContentsOf([])).toEqual({ objects: [], skipped: expect.objectContaining({ hidden: 0 }) });
  });
});

describe('homeContentsOf: skip table (one case per rule)', () => {
  const keep = captured({ id: 'keep' });
  const run = (...extra: CapturedObject[]) => homeContentsOf([keep, ...extra], undefined, room);

  it('visible: false is skipped (hidden)', () => {
    const r = run(captured({ id: 'x', visible: false }));
    expect(ids(r)).toEqual(['keep']);
    expect(r.skipped.hidden).toBe(1);
  });
  it.each([
    ['structure', 'structure.column'],
    ['structure (utilities)', 'utilities.duct_box'],
    ['structure (stairs)', 'structure.stairs'],
    ['opening', 'openings.door'],
    ['opening (window)', 'openings.window'],
    ['surface', 'surfaces.floor.wood'],
  ])('role %s (%s) is skipped', (_name, category) => {
    const r = run(captured({ id: 'x', category }));
    expect(ids(r)).toEqual(['keep']);
    expect(r.skipped.role).toBe(1);
  });
  it('keeps fixture role, WALL anchors and unknown', () => {
    const r = run(
      captured({ id: 'kitchen', category: 'kitchen.base_cabinet' }),
      captured({ id: 'wall', category: 'seating.sofa', anchor: 'WALL', position: { x: 1, y: 1.5, z: 1 } }),
      captured({ id: 'wallDefault', category: 'climate.radiator' }),
      captured({ id: 'unk', category: 'unknown' }),
    );
    expect(ids(r)).toEqual(['keep', 'kitchen', 'wall', 'wallDefault', 'unk']);
    expect(r.skipped).toEqual({ hidden: 0, role: 0, ceiling: 0, size: 0, footprint: 0, outside: 0, aboveCeiling: 0 });
  });
  it('CEILING anchor is skipped: by default (chandelier) and set explicitly', () => {
    const r = run(captured({ id: 'chandelier', category: 'lighting.chandelier' }), captured({ id: 'set', anchor: 'CEILING' }));
    expect(ids(r)).toEqual(['keep']);
    expect(r.skipped.ceiling).toBe(2);
  });
  it('an explicit FLOOR anchor on a lighting key overrides the CEILING default', () => {
    expect(ids(run(captured({ id: 'lamp', category: 'lighting.chandelier', anchor: 'FLOOR' })))).toEqual(['keep', 'lamp']);
  });
  it('non-finite or zero size is skipped', () => {
    const r = run(
      captured({ id: 'nan', width: Number.NaN }),
      captured({ id: 'inf', height: Number.POSITIVE_INFINITY }),
      captured({ id: 'zero', depth: 0 }),
      captured({ id: 'badpos', position: { x: Number.NaN, y: 0, z: 1 } }),
    );
    expect(ids(r)).toEqual(['keep']);
    expect(r.skipped.size).toBe(4);
  });
  it('footprint under 0.1 m on BOTH sides is skipped; a thin tall pole or a slat stays', () => {
    const r = run(
      captured({ id: 'dot', width: 0.09, depth: 0.09, height: 2 }),
      captured({ id: 'pole', width: 0.09, depth: 0.5, height: 2 }),
      captured({ id: 'edge', width: 0.1, depth: 0.09, height: 1 }),
    );
    expect(ids(r)).toEqual(['keep', 'pole', 'edge']);
    expect(r.skipped.footprint).toBe(1);
  });
  it('a centre outside the floor polygon by more than 0.5 m is skipped; up to 0.5 m stays', () => {
    const r = run(
      captured({ id: 'far', position: { x: 6.6, y: 0, z: 2 } }),
      captured({ id: 'near', position: { x: 6.4, y: 0, z: 2 } }),
      captured({ id: 'faraway', position: { x: -9, y: 0, z: -9 } }),
    );
    expect(ids(r)).toEqual(['keep', 'near']);
    expect(r.skipped.outside).toBe(2);
  });
  it('a box whose bottom is above the ceiling is skipped', () => {
    const r = run(captured({ id: 'high', position: { x: 1, y: 2.7, z: 1 } }), captured({ id: 'ok', position: { x: 2, y: 2.5, z: 1 } }));
    expect(ids(r)).toEqual(['keep', 'ok']);
    expect(r.skipped.aboveCeiling).toBe(1);
  });
  it('the top is clamped to the ceiling, not the height alone', () => {
    const r = run(captured({ id: 'tall', position: { x: 1, y: 1.5, z: 1 }, height: 3 }), captured({ id: 'low', height: 9, position: { x: 2, y: 0, z: 1 } }));
    expect(r.objects.find((o) => o.i === 'tall')!.h).toBe(1.1);
    expect(r.objects.find((o) => o.i === 'low')!.h).toBe(2.6);
  });
  it('the room rules are not applied without a room', () => {
    const r = homeContentsOf([captured({ id: 'far', position: { x: 60, y: 9, z: 20 } })]);
    expect(ids(r)).toEqual(['far']);
  });
  it('the real evim stair boxes (structure.stairs) are all skipped', () => {
    const stairs = (evimBoxes.stairs as Partial<CapturedObject>[]).map((s, n) =>
      captured({ ...(s as CapturedObject), id: `stair-${n}` }),
    );
    expect(stairs.length).toBeGreaterThan(0);
    const r = homeContentsOf(stairs);
    expect(r.objects).toEqual([]);
    expect(r.skipped.role).toBe(stairs.length);
  });
});

describe('homeContentsOf: the latest design edits', () => {
  const objs = [
    captured({ id: 'hide', position: { x: 1, y: 0, z: 1 } }),
    captured({ id: 'replaced', position: { x: 2, y: 0, z: 1 } }),
    captured({ id: 'stale', position: { x: 3, y: 0, z: 1 } }),
    captured({ id: 'move', position: { x: 4, y: 0, z: 1 } }),
    captured({ id: 'wallThing', category: 'climate.radiator', anchor: 'WALL', position: { x: 5, y: 1, z: 1 } }),
    captured({ id: 'tint', position: { x: 1, y: 0, z: 3 } }),
    captured({ id: 'untouched', position: { x: 2, y: 0, z: 3 } }),
  ];
  const edits: CapturedEdit[] = [
    { capturedId: 'hide', hidden: true },
    { capturedId: 'replaced', replacedByItemId: 'live' },
    { capturedId: 'stale', replacedByItemId: 'gone', hidden: true },
    { capturedId: 'move', move: { dx: 0.5, dz: 1, dRotationY: 0.25 } },
    { capturedId: 'wallThing', move: { dx: 2, dz: 2, dRotationY: 1 } },
    { capturedId: 'tint', colorHex: '#102030' },
    { capturedId: 'nobody', hidden: true },
  ];
  const scene = { capturedEdits: edits, items: [{ id: 'live' }] };

  it('without a scene slice the raw scan is used (hidden/replaced ones come back)', () => {
    expect(ids(homeContentsOf(objs))).toHaveLength(7);
  });
  it('honours hidden, live replacement, move, colour; a stale replacement ignores the whole edit', () => {
    const r = homeContentsOf(objs, scene);
    expect(ids(r)).toEqual(['stale', 'move', 'wallThing', 'tint', 'untouched']);
    const by = (i: string) => r.objects.find((o) => o.i === i)!;
    expect(by('move')).toMatchObject({ x: 4.5, z: 2, r: 0.25 });
    expect(by('wallThing')).toMatchObject({ x: 5, z: 1, r: 0 }); // a WALL object cannot be moved
    expect(by('tint').k).toBe('#102030');
    expect(by('stale').k).toBeUndefined();
  });
  it('counts an edit-hidden object as hidden', () => {
    const r = homeContentsOf(objs, scene);
    // effectiveCapturedObjects keeps a hidden object with visible:false, so the skip table counts it.
    expect(r.skipped.hidden).toBe(1);
  });
  it('a missing items list makes every replacement stale', () => {
    const r = homeContentsOf(objs, { capturedEdits: [{ capturedId: 'replaced', replacedByItemId: 'live' }] });
    expect(ids(r)).toContain('replaced');
  });
  it('accepts a full SceneDocument slice', () => {
    const s = { ...emptyScene('room'), capturedEdits: [{ capturedId: 'hide', hidden: true }] };
    expect(ids(homeContentsOf(objs, s))).not.toContain('hide');
  });
});

describe('homeBoxes: frame', () => {
  const { ctx } = syntheticHome();
  const spaceOf = (id: string) => ctx.spaces.find((s) => s.id === id)!;
  const levelElevation = (levelId: string) => (levelId === 'L1' ? 2.8 : 0);

  it.each([
    ['A', 1.5, 0.5, 0.4, 0.2],
    ['B', 2.25, 3.1, -0.7, 0],
    ['C', 4, 3, 1.1, 0.5],
  ])('room %s: centre, bottom and yaw agree with spaceToHome', (id, x, z, yaw, y) => {
    const s = spaceOf(id);
    const w = 1.2, d = 0.6, h = 0.8;
    const out = homeBoxes(ctx, [{ spaceId: id, objects: [slim({ i: 'o', x, y, z, w, d, h, r: yaw })] }]);
    expect(out.rooms).toHaveLength(1);
    const box = out.rooms[0]!;
    expect(box.spaceId).toBe(id);
    expect(box.levelId).toBe(s.levelId);
    expect(box.count).toBe(1);
    const home = spaceToHome(s, levelElevation(s.levelId), [x, z]);
    expect(box.centres[0]).toBeCloseTo(home.x, 4);
    expect(box.centres[1]).toBeCloseTo(home.y + y + h / 2, 4); // position.y is the BOTTOM
    expect(box.centres[2]).toBeCloseTo(home.z, 4);
    expect(Array.from(box.sizes)).toEqual([w, h, d].map(Math.fround));
    expect(box.yaws[0]).toBeCloseTo(s.rotationY + yaw, 4); // room yaw + object yaw
    expect(box.ids).toEqual(['o']);
  });

  it('every corner of the box lands where spaceToHome puts it (rotated 90 and 37 degrees, elevation > 0)', () => {
    for (const id of ['A', 'B', 'C']) {
      const s = spaceOf(id);
      const [x, z, yaw, w, d, h, y] = [2.2, 1.7, 0.6, 1.4, 0.7, 1, 0.3];
      const box = homeBoxes(ctx, [{ spaceId: id, objects: [slim({ i: 'o', x, y, z, w, d, h, r: yaw })] }]).rooms[0]!;
      const cx = box.centres[0]!, cy = box.centres[1]!, cz = box.centres[2]!;
      const sx = box.sizes[0]!, sz = box.sizes[2]!;
      const homeYaw = box.yaws[0]!;
      for (const [kx, kz] of [[-1, -1], [-1, 1], [1, -1], [1, 1]] as const) {
        // Corner as the editor draws it: in the room frame, rotated by the object's yaw about its centre.
        const [ox, oz] = rotateY([(kx * w) / 2, (kz * d) / 2], yaw);
        const expected = spaceToHome(s, levelElevation(s.levelId), [x + ox, z + oz]);
        // Corner as an instance matrix (scale, rotate by the home yaw, translate by the centre) yields it:
        const [mx, mz] = rotateY([(kx * sx) / 2, (kz * sz) / 2], homeYaw);
        expect(cx + mx).toBeCloseTo(expected.x, 3);
        expect(cz + mz).toBeCloseTo(expected.z, 3);
        expect(cy - h / 2).toBeCloseTo(expected.y + y, 4); // the bottom face
      }
    }
  });

  it('a room with the transform of the evim layout (levels, elevations) agrees as well', () => {
    const evim = evimRooms();
    const upper = evim.rooms.findIndex((r) => r.transform.y > 3);
    expect(upper).toBeGreaterThanOrEqual(0);
    const r = evim.rooms[upper]!;
    const s = evim.spaces[upper]!;
    const poly = s.room.floorPolygon as Vec2[];
    const x = poly[0]![0] + 0.5, z = poly[0]![1] + 0.5; // not inside every polygon: test the frame through a generous outside margin
    const out = homeBoxes(evim, [{ spaceId: r.spaceId, objects: [slim({ i: 'o', x, y: 0.2, z, r: 0.3 })] }]);
    const box = out.rooms.find((b) => b.spaceId === r.spaceId);
    expect(box).toBeDefined();
    const home = spaceToHome({ ...r.transform, elevation: 0 }, r.transform.y, [x, z]);
    expect(box!.centres[0]).toBeCloseTo(home.x, 4);
    expect(box!.centres[1]).toBeCloseTo(r.transform.y + 0.2 + 0.4, 4);
    expect(box!.centres[2]).toBeCloseTo(home.z, 4);
    expect(box!.yaws[0]).toBeCloseTo(r.transform.rotationY + 0.3, 4);
  });

  it('compact output: aligned typed arrays, ids in the same order', () => {
    const contents = syntheticContents(ctx, 6, 7);
    const out = homeBoxes(ctx, contents);
    for (const box of out.rooms) {
      expect(box.centres).toBeInstanceOf(Float32Array);
      expect(box.sizes).toBeInstanceOf(Float32Array);
      expect(box.yaws).toBeInstanceOf(Float32Array);
      expect(box.colours).toBeInstanceOf(Float32Array);
      expect(box.centres.length).toBe(box.count * 3);
      expect(box.sizes.length).toBe(box.count * 3);
      expect(box.colours.length).toBe(box.count * 3);
      expect(box.yaws.length).toBe(box.count);
      expect(box.ids).toHaveLength(box.count);
    }
  });
});

describe('homeBoxes: room rules (defence in depth)', () => {
  const { ctx } = syntheticHome(); // A: 6 x 4, ceiling 2.6
  const one = (o: Partial<HomeContentObject> & { i: string }) => homeBoxes(ctx, [{ spaceId: 'A', objects: [slim(o)] }]);

  it('drops a centre more than 0.5 m outside the polygon, keeps one within 0.5 m', () => {
    expect(one({ i: 'far', x: 6.7, z: 2 }).rooms).toEqual([]);
    expect(one({ i: 'far', x: 6.7, z: 2 }).skipped.outside).toBe(1);
    expect(one({ i: 'near', x: 6.4, z: 2 }).rooms[0]!.ids).toEqual(['near']);
  });
  it('drops a box standing above the ceiling and clamps the top to the ceiling', () => {
    expect(one({ i: 'high', y: 2.7 }).skipped.aboveCeiling).toBe(1);
    const tall = one({ i: 'tall', y: 1.5, h: 3 }).rooms[0]!;
    expect(tall.sizes[1]).toBeCloseTo(1.1, 5);
    expect(tall.centres[1]).toBeCloseTo(ctx.rooms[0]!.transform.y + 1.5 + 0.55, 4);
  });
  it('drops structure, opening and surface keys that reached the wire', () => {
    const out = homeBoxes(ctx, [{ spaceId: 'A', objects: [slim({ i: 'col', c: 'structure.column' }), slim({ i: 'door', c: 'openings.door' }), slim({ i: 'floor', c: 'surfaces.floor.wood' }), slim({ i: 'ok' })] }]);
    expect(out.rooms[0]!.ids).toEqual(['ok']);
    expect(out.skipped.role).toBe(3);
  });
  it('drops non-finite numbers', () => {
    expect(one({ i: 'nan', w: Number.NaN }).rooms).toEqual([]);
  });
  it('a room without objects, an empty list and an unknown space give nothing', () => {
    expect(homeBoxes(ctx, []).rooms).toEqual([]);
    expect(homeBoxes(ctx, [{ spaceId: 'A', objects: [] }]).rooms).toEqual([]);
    expect(homeBoxes(ctx, [{ spaceId: 'nowhere', objects: [slim({ i: 'a' })] }]).rooms).toEqual([]);
    expect(homeBoxes({ rooms: [], spaces: [], bounds: null }, []).rooms).toEqual([]);
  });
  it('only the chosen level is drawn when the contents name one', () => {
    const both = [{ spaceId: 'A', objects: [slim({ i: 'a' })] }, { spaceId: 'C', objects: [slim({ i: 'c' })] }];
    expect(homeBoxes(ctx, { levelId: 'L1', rooms: both }).rooms.map((r) => r.spaceId)).toEqual(['C']);
    expect(homeBoxes(ctx, { levelId: 'L0', rooms: both }).rooms.map((r) => r.spaceId)).toEqual(['A']);
    expect(homeBoxes(ctx, both).rooms.map((r) => r.spaceId)).toEqual(['A', 'C']);
  });
});

describe('homeBoxes: cap', () => {
  const { ctx } = syntheticHome();
  /** 450 distinct volumes in room A, the volume rising with the number. */
  const many = (n: number): HomeContentObject[] =>
    Array.from({ length: n }, (_, k) => slim({ i: `o${String(k).padStart(3, '0')}`, x: 1 + (k % 40) * 0.1, z: 1 + Math.floor(k / 40) * 0.2, w: 0.3 + k * 0.001, d: 0.5, h: 0.5 }));

  it('the default cap is 400', () => {
    expect(HOME_BOXES_MAX).toBe(400);
  });
  it('keeps the 400 largest by volume and counts the rest as truncated', () => {
    const out = homeBoxes(ctx, [{ spaceId: 'A', objects: many(450) }]);
    expect(out.rooms[0]!.count).toBe(400);
    expect(out.truncated).toBe(50);
    expect(out.rooms[0]!.ids).not.toContain('o000');
    expect(out.rooms[0]!.ids).not.toContain('o049');
    expect(out.rooms[0]!.ids).toContain('o050');
    expect(out.rooms[0]!.ids[0]).toBe('o449'); // largest first
    expect(out.rooms[0]!.ids.at(-1)).toBe('o050');
  });
  it('is independent of the input order', () => {
    const list = many(450);
    const shuffled = [...list].reverse();
    const a = homeBoxes(ctx, [{ spaceId: 'A', objects: list }]).rooms[0]!;
    const b = homeBoxes(ctx, [{ spaceId: 'A', objects: shuffled }]).rooms[0]!;
    expect(b.ids).toEqual(a.ids);
    expect(Array.from(b.centres)).toEqual(Array.from(a.centres));
  });
  it('breaks equal volumes by id, then by space', () => {
    const same = ['d', 'b', 'a', 'c'].map((i) => slim({ i, w: 1, d: 1, h: 1 }));
    const out = homeBoxes(ctx, [{ spaceId: 'A', objects: same }], { maxBoxes: 2 });
    expect(out.rooms[0]!.ids).toEqual(['a', 'b']);
    expect(out.truncated).toBe(2);
    const spaces = homeBoxes(ctx, [{ spaceId: 'B', objects: [slim({ i: 'x' })] }, { spaceId: 'A', objects: [slim({ i: 'x' })] }], { maxBoxes: 1 });
    expect(spaces.rooms.map((r) => r.spaceId)).toEqual(['A']);
  });
  it('the cap is per level, shared by the rooms of that level', () => {
    const out = homeBoxes(
      ctx,
      [
        { spaceId: 'A', objects: many(300) },
        { spaceId: 'B', objects: many(300).map((o) => ({ ...o, i: `b${o.i}` })) },
        { spaceId: 'C', objects: many(300).map((o) => ({ ...o, i: `c${o.i}` })) },
      ],
    );
    const per = (id: string) => out.rooms.find((r) => r.spaceId === id)?.count ?? 0;
    expect(per('A') + per('B')).toBe(400); // L0
    expect(per('C')).toBe(300); // L1 has its own cap
    expect(out.truncated).toBe(200);
  });
  it('a cap of 0 draws nothing', () => {
    const out = homeBoxes(ctx, [{ spaceId: 'A', objects: many(3) }], { maxBoxes: 0 });
    expect(out.rooms).toEqual([]);
    expect(out.truncated).toBe(3);
  });
  it('volume is width x depth x height, not one side', () => {
    const out = homeBoxes(ctx, [{ spaceId: 'A', objects: [slim({ i: 'wide', w: 2, d: 0.2, h: 0.2 }), slim({ i: 'tall', w: 0.5, d: 0.5, h: 2 }), slim({ i: 'deep', w: 0.2, d: 2, h: 0.5 })] }]);
    expect(out.rooms[0]!.ids).toEqual(['tall', 'deep', 'wide']); // 0.5, 0.2, 0.08
  });
  it('orders inside a room by volume descending, then id', () => {
    const out = homeBoxes(ctx, [{ spaceId: 'A', objects: [slim({ i: 'small', w: 0.4 }), slim({ i: 'big', w: 2 }), slim({ i: 'mid-b', w: 1 }), slim({ i: 'mid-a', w: 1 })] }]);
    expect(out.rooms[0]!.ids).toEqual(['big', 'mid-a', 'mid-b', 'small']);
  });
});

describe('homeBoxes: clipTop and determinism', () => {
  const { ctx } = syntheticHome();
  const contents = syntheticContents(ctx, 25, 3);
  it('clipTop is accepted in v1 and changes nothing', () => {
    const plain = homeBoxes(ctx, contents);
    const clipped = homeBoxes(ctx, contents, { clipTop: () => 0.5 });
    expect(clipped).toEqual(plain);
  });
  it('two runs are identical and the inputs are not mutated', () => {
    const snapshot = structuredClone(contents);
    const a = homeBoxes(ctx, contents);
    const b = homeBoxes(ctx, contents);
    expect(b).toEqual(a);
    expect(contents).toEqual(snapshot);
  });
});

describe('colours by category group', () => {
  const { ctx } = syntheticHome();
  const colourOf = (o: Partial<HomeContentObject> & { i: string }) => {
    const c = homeBoxes(ctx, [{ spaceId: 'A', objects: [slim(o)] }]).rooms[0]!.colours;
    return [c[0]!, c[1]!, c[2]!];
  };
  const expectHex = (rgb: number[], h: string) => hex(h).forEach((v, n) => expect(rgb[n]).toBeCloseTo(v, 5));

  it.each([
    ['seating.sofa', 'textile'],
    ['beds.bed', 'textile'],
    ['tables.dining', 'wood'],
    ['storage.wardrobe', 'wood'],
    ['kitchen.base_cabinet', 'light'],
    ['appliances.refrigerator', 'light'],
    ['bathroom.bathtub', 'light'],
    ['electronics.tv', 'dark'],
    ['decor.plant', 'green'],
    ['decor.rug', 'green'],
    ['climate.radiator', 'other'],
    ['textiles.curtain', 'other'],
    ['outdoor.table', 'other'],
    ['unknown', 'other'],
  ] as const)('%s uses the %s tone', (category, group) => {
    expect(homeBoxGroup(category)).toBe(group);
    expectHex(colourOf({ i: 'o', c: category }), HOME_BOX_COLORS[group]);
  });
  it('a valid colorHex wins over the tone; an invalid one falls back', () => {
    expectHex(colourOf({ i: 'o', k: '#102030' }), '#102030');
    expectHex(colourOf({ i: 'o', k: '#ABCDEF' }), HOME_BOX_COLORS.textile);
    expectHex(colourOf({ i: 'o', k: 'red' }), HOME_BOX_COLORS.textile);
  });
  it('an alias or legacy key resolves to its group', () => {
    expect(homeBoxGroup('SEATING.SOFA')).toBe('textile');
    expect(homeBoxGroup('seating.nonexistent_thing')).toBe('textile'); // nearest registered parent
  });
  it('every tone is a hex and contrasts with every home floor tone', () => {
    for (const tone of Object.values(HOME_BOX_COLORS)) {
      expect(tone).toMatch(/^#[0-9a-f]{6}$/);
      for (const floor of Object.values(HOME_BAKE_COLORS.floor)) expect(contrast(tone, floor)).toBeGreaterThan(1.2);
    }
  });
  it('the synthetic categories cover every tone group', () => {
    const groups = new Set(KEPT_CATEGORIES.map((c) => homeBoxGroup(c)));
    expect([...groups].sort()).toEqual(['dark', 'green', 'light', 'textile', 'wood']);
  });
});

describe('integration with the synthetic fixture', () => {
  it('objects from syntheticObjects (all in the polygon) survive end to end, in the home frame', () => {
    const { ctx } = syntheticHome();
    const contents = syntheticContents(ctx, 20, 5);
    const out = homeBoxes(ctx, contents);
    expect(out.skipped).toEqual({ hidden: 0, role: 0, ceiling: 0, size: 0, footprint: 0, outside: 0, aboveCeiling: 0 });
    expect(out.rooms.map((r) => r.count)).toEqual([20, 20, 20]);
    expect(out.truncated).toBe(0);
    const poly = syntheticObjects([[0, 0], [6, 0], [6, 4], [0, 4]], 2.6, 3, 5, 'x');
    expect(poly).toHaveLength(3);
  });
});

describe('stress: 17 rooms x 150 objects', () => {
  it('caps at 400 on the level and runs inside the budget', () => {
    const { ctx, contents } = stressHome(17, 150);
    expect(contents.reduce((n, r) => n + r.objects.length, 0)).toBe(17 * 150);
    homeBoxes(ctx, contents); // warm-up
    const t0 = performance.now();
    const out = homeBoxes(ctx, contents);
    const ms = performance.now() - t0;
    const kept = out.rooms.reduce((n, r) => n + r.count, 0);
    expect(kept).toBe(400);
    expect(out.truncated).toBe(17 * 150 - 400);
    // The spec's target is under 5 ms on a desktop; asserted loosely (10x) and scaled for a loaded CI runner.
    expect(ms).toBeLessThan(perfBudget(50));
  });
  it('homeContentsOf alone slims 17 x 150 raw objects inside the budget', () => {
    const { ctx } = stressHome(17, 1);
    const raw = ctx.spaces.flatMap((s, i) => syntheticObjects(s.room.floorPolygon as Vec2[], 2.6, 150, i, `r${i}`));
    const t0 = performance.now();
    const r = homeContentsOf(raw);
    expect(performance.now() - t0).toBeLessThan(perfBudget(100));
    expect(r.objects).toHaveLength(2550);
  });
});

// P3-7 S3: the boxes of a design's placed items.
describe('homeItemBoxesOf: design items as boxes', () => {
  const item = (id: string, over: Record<string, unknown> = {}) => ({
    id, productId: 'p', variantId: null, assetVersion: 1, position: { x: 2, y: 0, z: 1.5 }, rotationY: 0.5, anchor: 'FLOOR' as const, origin: 'MANUAL' as const, ...over,
  }) as PlacedItem;
  // sofa 2.0 x 0.9 x 0.8; a stretchable radiator (REPEAT-less SCALE width 0.4..2.0 step 0.1, default 0.8); a door product.
  const dims = new Map<string, HomeItemDims & Record<string, unknown>>([
    ['p', { width: 2, depth: 0.9, height: 0.8 }],
    ['stretch', { width: 0.8, depth: 0.1, height: 0.6, paramAxes: [{ axis: 'width', min: 0.4, max: 2, step: 0.1, default: 0.8, mode: 'SCALE' }] }],
    ['door', { width: 0.9, depth: 0.1, height: 2.1, opening: { openingType: 'DOOR' } }],
  ]);
  const boxes = (items: PlacedItem[]) => homeItemBoxesOf(items, dims, room);

  it('sizes a plain item by its product, rounded like the scan boxes, with c = unknown and no colour', () => {
    expect(boxes([item('a')]).objects).toEqual([{ i: 'a', c: 'unknown', x: 2, y: 0, z: 1.5, w: 2, d: 0.9, h: 0.8, r: 0.5 }]);
  });

  it('a configured item (a run member among them) uses its own config size, not the product', () => {
    const run = item('m1', { runId: 'run', config: { templateRev: 1, width: 0.6, height: 0.72, depth: 0.56, options: {} }, rotationY: 1.2 });
    expect(boxes([run]).objects[0]).toMatchObject({ w: 0.6, h: 0.72, d: 0.56, r: 1.2 }); // a run member keeps its derived rotation
  });

  it('a stretched item takes the clamped, snapped params value on its axis and the product size on the others', () => {
    const [a, b, c] = [item('s1', { productId: 'stretch', params: { width: 1.26 } }), item('s2', { productId: 'stretch', params: { width: 9 } }), item('s3', { productId: 'stretch' })];
    const out = boxes([a, b, c]).objects;
    expect(out.map((o) => [o.w, o.d, o.h])).toEqual([[1.3, 0.1, 0.6], [2, 0.1, 0.6], [0.8, 0.1, 0.6]]);
  });

  it('a WALL item faces into the room from its wall (stored yaw ignored)', () => {
    // wall 0 of the 6 x 4 room runs along +x at z = 0; its inward normal points to +z: yaw atan2(0, 1) = 0
    expect(boxes([item('w', { anchor: 'WALL', wallIndex: 0, rotationY: 2.2, position: { x: 3, y: 1.2, z: 0.05 } })]).objects[0]!.r).toBe(0);
  });

  it('skips door/window products, ceiling-anchored items, unknown products and tiny footprints, each under its own counter', () => {
    const r = boxes([
      item('door', { productId: 'door' }), item('lamp', { anchor: 'CEILING', position: { x: 2, y: 2.2, z: 1 } }), item('ghost', { productId: 'gone' }),
      item('far', { position: { x: 20, y: 0, z: 1 } }), item('high', { position: { x: 2, y: 3, z: 1 } }), item('ok'),
    ]);
    expect(r.objects.map((o) => o.i)).toEqual(['ok']);
    expect(r.skipped).toMatchObject({ role: 1, ceiling: 1, size: 1, outside: 1, aboveCeiling: 1 });
  });

  it('clamps the height to the ceiling like the scan boxes', () => {
    expect(boxes([item('t', { position: { x: 2, y: 2.2, z: 1 } })]).objects[0]!.h).toBe(0.4);
  });

  // The §10 doubt of P3-7: `position.y` is the box BOTTOM for every anchor (the editor mounts the item as a group at `position` with the box at
  // [0, height / 2, 0] and `ceilingFit` / `lighting` read `position.y + height` as the top), so `y` goes to the wire unchanged and the home
  // frame centre is `transform.y + y + h / 2` (`homeBoxes`).
  it('FIXTURE: y is the bottom for FLOOR (raised too), WALL and SURFACE items alike', () => {
    const cases: [string, Record<string, unknown>, number][] = [
      ['FLOOR', { anchor: 'FLOOR', position: { x: 2, y: 0, z: 1 } }, 0],
      ['FLOOR on a raised floor', { anchor: 'FLOOR', position: { x: 2, y: 0.15, z: 1 } }, 0.15],
      ['WALL (mounted 1.2 m up)', { anchor: 'WALL', wallIndex: 0, position: { x: 3, y: 1.2, z: 0.05 } }, 1.2],
      ['SURFACE (on a 0.75 m table top)', { anchor: 'SURFACE', parentItemId: 'table', position: { x: 2, y: 0.75, z: 1 } }, 0.75],
    ];
    for (const [name, over, y] of cases) {
      const o = boxes([item('x', over)]).objects[0]!;
      expect(o.y, name).toBe(y);
      expect(o.y + o.h, `${name}: the top is bottom + height`).toBeCloseTo(y + 0.8, 5);
    }
  });
});
