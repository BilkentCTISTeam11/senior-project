import { describe, expect, it } from 'vitest';
import type { PlacedItem } from '@keyif/scene-schema';
import { surfaceHostOf, surfaceItemIndex } from './surfaceBindings';
import { surfaceSpot } from './surfacePlacement';
import { validateScene } from './validation';
import {
  RECESS_BAND,
  RECESS_CLEARANCE,
  RECESS_INSET,
  RECESS_MARGIN,
  RECESS_MAX_CUTOUTS,
  RECESS_OVERLAP_EPSILON,
  withRootGeometry,
  recessCutoutsByHost,
  recessCutoutOf,
  recessGeometry,
  recessMaskContainsPoint,
  recessOverflowOf,
  recessPlacement,
  type RecessCutout,
} from './recessPlacement';
import {
  atLocal,
  counterDims,
  counterFixture,
  counterMap,
  hostItem,
  polygon,
  productMap,
  room,
  sceneOf,
  sinkAt,
  sinkDims,
  standardProducts,
} from './recessTestKit';

const host = hostItem();
const geometry = (guest: PlacedItem, hostOverride = host, hd = counterDims(), gd = sinkDims()) =>
  recessGeometry(hostOverride, hd, guest, gd, polygon);

describe('recess geometry: support, margin, clearance, base and cutout', () => {
  it('derives baseY = topY - depth and the inset rectangular descriptor', () => {
    const guest = sinkAt('s', host, 0.2, -0.05, { rotationY: 0.3 });
    const result = geometry(guest, host, counterDims({ depth: 1, heightMap: null }));
    expect(result.supported).toBe(true);
    if (!result.supported) return;
    expect(result.topY).toBeCloseTo(0.9, 12);
    expect(result.baseY).toBeCloseTo(0.7, 12);
    expect(result.cutout).toEqual<RecessCutout>({
      guestId: 's',
      cx: guest.position.x,
      cz: guest.position.z,
      hx: 0.3 - 0.015,
      hz: 0.2 - 0.015,
      rotationY: 0.3,
      yMin: result.baseY - 0.001,
      yMax: result.topY + 0.001,
    });
  });

  it('pins the spec constants as literals (the shader of 09b2 mirrors them)', () => {
    expect(RECESS_BAND).toBe(0.001);
    expect(RECESS_INSET).toBe(0.015);
    expect(RECESS_MARGIN).toBe(0.03);
    expect(RECESS_CLEARANCE).toBe(0.02);
    expect(RECESS_MAX_CUTOUTS).toBe(4);
    expect(RECESS_OVERLAP_EPSILON).toBe(1e-7);
  });

  it('uses bounds for the top when the root has no map, and the original map before any virtual hole', () => {
    const bounds = geometry(sinkAt('s', host), host, counterDims({ heightMap: null }));
    expect(bounds).toMatchObject({ supported: true, topY: 0.9 });
    // A pre-cut opening is real data: a sink over it is a hole, not a free opening.
    const precut = counterDims(counterFixture('counter-precut'));
    expect(geometry(sinkAt('s', host), host, precut)).toEqual({ supported: false, reason: 'hole' });
    // Away from the opening the same root supports it.
    expect(geometry(sinkAt('s', host, -0.67), host, precut)).toMatchObject({ supported: true, topY: 0.9 });
  });

  it('takes the supported maximum (a 6 mm lip lifts topY) and rejects uneven and null cells', () => {
    const lipped = counterDims(counterFixture('counter-lipped'));
    const lipResult = geometry(sinkAt('s', host, 0, -0.07), host, lipped);
    expect(lipResult).toMatchObject({ supported: true });
    if (lipResult.supported) expect(lipResult.topY).toBeCloseTo(0.907, 9);
    // The ordinary flatness policy still applies: a lip beyond 2 cm is uneven, not silently averaged.
    const tall = counterDims({ ...counterFixture('counter-lipped'), height: 0.93, heightMap: { ...counterFixture('counter-lipped').heightMap!, max: counterMap('counter-lipped').max.map((v, i) => (i < 16 ? 0.93 : v)) } });
    expect(geometry(sinkAt('s', host, 0, -0.07), host, tall)).toEqual({ supported: false, reason: 'uneven' });
    const heights = counterDims(counterFixture('counter-two-heights'));
    expect(geometry(sinkAt('s', host), host, heights)).toEqual({ supported: false, reason: 'uneven' });
    expect(geometry(sinkAt('s', host, 0.5), host, heights)).toMatchObject({ supported: true, topY: 0.9 });
    const empty = counterDims({ heightMap: { n: 1, min: [null], max: [null] } });
    expect(geometry(sinkAt('s', host), host, empty)).toEqual({ supported: false, reason: 'hole' });
    // An invalid map is not trusted: it falls back to the bounds top.
    const invalid = counterDims({ heightMap: { n: 0, min: [], max: [] } as never });
    expect(geometry(sinkAt('s', host), host, invalid)).toMatchObject({ supported: true, topY: 0.9 });
  });

  it('keeps exactly 3 cm on all four root edges and fails just beyond', () => {
    // Root half extents 1.0 x 0.3, guest half extents 0.3 x 0.2: limits |lx| <= 0.67, |lz| <= 0.07.
    for (const [lx, lz] of [[0.67, 0], [-0.67, 0], [0, 0.07], [0, -0.07]] as const)
      expect(geometry(sinkAt('s', host, lx, lz))).toMatchObject({ supported: true });
    for (const [lx, lz] of [[0.67 + 1e-6, 0], [-0.67 - 1e-6, 0], [0, 0.07 + 1e-6], [0, -0.07 - 1e-6]] as const)
      expect(geometry(sinkAt('s', host, lx, lz))).toEqual({ supported: false, reason: 'recess-margin' });
    // No overhang at all, and the ordinary 2 cm overhang allowance does not apply.
    expect(geometry(sinkAt('s', host, 0.8, 0))).toEqual({ supported: false, reason: 'recess-margin' });
    expect(geometry(sinkAt('s', host, 0.71, 0))).toEqual({ supported: false, reason: 'recess-margin' });
  });

  it('checks every rotated guest corner in root-local XZ, also for a rotated root', () => {
    const rotated = hostItem({ rotationY: 0.6 });
    for (const [lx, lz] of [[0.67, 0], [-0.67, 0], [0, 0.07], [0, -0.07]] as const)
      expect(geometry(sinkAt('s', rotated, lx, lz), rotated)).toMatchObject({ supported: true });
    for (const [lx, lz] of [[0.67 + 1e-6, 0], [-0.67 - 1e-6, 0], [0, 0.07 + 1e-6], [0, -0.07 - 1e-6]] as const)
      expect(geometry(sinkAt('s', rotated, lx, lz), rotated)).toEqual({ supported: false, reason: 'recess-margin' });
    // A guest turned against its root reaches further: 0.6 m now lies across the 0.6 m deep unit.
    expect(geometry(sinkAt('s', rotated, 0, 0, { rotationY: 0.6 + Math.PI / 2 }), rotated)).toEqual({ supported: false, reason: 'recess-margin' });
    const diagonal = { rotationY: Math.PI / 4 };
    expect(geometry(sinkAt('s', host, 0, 0, diagonal))).toEqual({ supported: false, reason: 'recess-margin' });
    // A deep enough unit takes the same turned guest again.
    const deep = counterDims({ depth: 1, heightMap: null });
    expect(geometry(sinkAt('s', host, 0, 0, { rotationY: Math.PI / 2 }), host, deep)).toMatchObject({ supported: true });
  });

  it('uses the wall normal as the root rotation for every wall of the room', () => {
    for (let wallIndex = 0; wallIndex < 4; wallIndex++) {
      const wallRoot = hostItem({ anchor: 'WALL', wallIndex, rotationY: 123 });
      // sinkAt aligns the guest with the wall normal through placedItemRotationY.
      const placed = geometry(sinkAt('s', wallRoot, 0.5, 0), wallRoot);
      expect(placed, `wall ${wallIndex}`).toMatchObject({ supported: true });
      const beyond = geometry(sinkAt('s', wallRoot, 0.67 + 1e-6, 0), wallRoot);
      expect(beyond, `wall ${wallIndex} margin`).toEqual({ supported: false, reason: 'recess-margin' });
    }
  });

  it('measures a raised floor from the root base and keeps the 2 cm clearance exactly', () => {
    const raised = hostItem({ position: { x: 4, y: 0.15, z: 4 } });
    const result = geometry(sinkAt('s', raised), raised);
    expect(result).toMatchObject({ supported: true });
    if (result.supported) expect(result.baseY).toBeCloseTo(0.15 + 0.9 - 0.2, 12);
    // A 20 cm tall root: depth may use at most 18 cm.
    const low = counterDims({ height: 0.2, heightMap: null });
    const exact = sinkDims({ resolvedRecessDepth: 0.18 });
    expect(geometry(sinkAt('s', host), host, low, exact)).toMatchObject({ supported: true });
    expect(geometry(sinkAt('s', host), host, low, sinkDims({ resolvedRecessDepth: 0.18 + 1e-6 }))).toEqual({
      supported: false,
      reason: 'recess-clearance',
    });
    expect(geometry(sinkAt('s', host), host, low, sinkDims({ resolvedRecessDepth: 0.2 }))).toEqual({
      supported: false,
      reason: 'recess-clearance',
    });
  });

  it('blocks a degenerate inset opening instead of enlarging it, and an unusable depth', () => {
    expect(geometry(sinkAt('s', host), host, counterDims(), sinkDims({ width: 0.03 }))).toEqual({
      supported: false,
      reason: 'cutout-size',
    });
    expect(geometry(sinkAt('s', host), host, counterDims(), sinkDims({ width: 0.031 }))).toMatchObject({ supported: true });
    expect(geometry(sinkAt('s', host), host, counterDims(), sinkDims({ depth: 0.03, width: 0.6 }))).toEqual({
      supported: false,
      reason: 'cutout-size',
    });
    expect(recessCutoutOf(sinkAt('s', host), sinkDims({ width: 0.02 }), 0.9, 0)).toBeNull();
    for (const depth of [0, -0.1, Number.NaN, Infinity, 0.25])
      expect(geometry(sinkAt('s', host), host, counterDims(), sinkDims({ resolvedRecessDepth: depth }))).toEqual({
        supported: false,
        reason: 'recess-depth',
      });
  });
});

describe('recessMaskContainsPoint: one boundary behaviour for shader uniforms and picking', () => {
  // Binary fractions keep every boundary exactly representable.
  const cutout: RecessCutout = { guestId: 's', cx: 2, cz: 3, hx: 0.25, hz: 0.125, rotationY: 0, yMin: 0.5, yMax: 1 };
  const at = (x: number, y: number, z: number) => recessMaskContainsPoint(cutout, { x, y, z });
  it('is inclusive on every face of the rotated rectangle and of the vertical band', () => {
    expect(at(2, 0.8, 3)).toBe(true);
    expect(at(2.25, 0.8, 3)).toBe(true);
    expect(at(2.25 + 1e-9, 0.8, 3)).toBe(false);
    expect(at(1.75, 0.8, 3)).toBe(true);
    expect(at(2, 0.8, 3.125)).toBe(true);
    expect(at(2, 0.8, 3.125 + 1e-9)).toBe(false);
    expect(at(2, 0.8, 2.875)).toBe(true);
    expect(at(2, 0.5, 3)).toBe(true);
    expect(at(2, 0.5 - 1e-9, 3)).toBe(false);
    expect(at(2, 1, 3)).toBe(true);
    expect(at(2, 1 + 1e-9, 3)).toBe(false);
  });
  it('follows the footprint rotation convention', () => {
    const turned = { ...cutout, rotationY: Math.PI / 2 };
    // Local +x maps to world -z after a quarter turn, so the long half extent now runs along z.
    expect(recessMaskContainsPoint(turned, { x: 2, y: 0.8, z: 3 - 0.25 })).toBe(true);
    expect(recessMaskContainsPoint(turned, { x: 2 + 0.25, y: 0.8, z: 3 })).toBe(false);
    expect(recessMaskContainsPoint(turned, { x: 2 + 0.125, y: 0.8, z: 3 })).toBe(true);
  });
});

describe('recessCutoutsByHost: the saved-scene feed (S-03)', () => {
  const guests = (ids: string[]) => ids.map((id, i) => sinkAt(id, host, -0.6 + i * 0.3, 0, { rotationY: 0 }));
  const feed = (items: PlacedItem[], dims = standardProducts()) =>
    recessCutoutsByHost(sceneOf(items), dims, polygon);

  it('is independent of scene.items order and holds the first four by ascending id', () => {
    const ids = ['d', 'a', 'e', 'c', 'b'];
    const items = [host, ...guests(ids)];
    const forward = feed(items).get('host')!;
    const shuffled = feed([items[3]!, items[0]!, items[5]!, items[1]!, items[4]!, items[2]!]).get('host')!;
    expect(shuffled).toEqual(forward);
    expect(forward.overflow).toBe(true);
    expect(forward.cutouts.map((c) => c.guestId)).toEqual(['a', 'b', 'c', 'd']);
    expect(forward.cutouts).toHaveLength(RECESS_MAX_CUTOUTS);
  });

  it('matches the cutout-limit itemIds: host plus all children, ascending, nothing dropped', () => {
    const overflow = recessOverflowOf(sceneOf([host, ...guests(['d', 'a', 'e', 'c', 'b'])]), standardProducts());
    expect(overflow).toEqual([{ hostId: 'host', itemIds: ['host', 'a', 'b', 'c', 'd', 'e'] }]);
    expect(recessOverflowOf(sceneOf([host, ...guests(['a', 'b', 'c', 'd'])]), standardProducts())).toEqual([]);
  });

  it('exactly four children are four cutouts and no overflow', () => {
    const result = feed([host, ...guests(['a', 'b', 'c', 'd'])]).get('host')!;
    expect(result.cutouts).toHaveLength(4);
    expect(result.overflow).toBe(false);
  });

  it('draws only positive-depth guests and ordinary or unrelated items stay out', () => {
    const tap = { ...sinkAt('tap1', host, 0.8, 0), productId: 'tap' };
    const floorSink = { ...sinkAt('floor', host), anchor: 'FLOOR' as const, parentItemId: undefined };
    const result = feed([host, sinkAt('s', host), tap, floorSink]);
    expect([...result.keys()]).toEqual(['host']);
    expect(result.get('host')!.cutouts.map((c) => c.guestId)).toEqual(['s']);
  });

  it('uses the stored base when support fails, and yields no cutout for a degenerate inset', () => {
    const off = sinkAt('off', host, 1.5, 0); // beyond the root: support fails, the model is still drawn
    const result = feed([host, off]).get('host')!;
    expect(result.cutouts[0]).toMatchObject({ guestId: 'off', yMax: 0.7 + 0.2 + 0.001 });
    const tiny = recessCutoutsByHost(sceneOf([host, sinkAt('t', host)]), productMap(counterDims(), sinkDims({ width: 0.03 })), polygon);
    expect(tiny.get('host')!.cutouts).toEqual([]);
  });

  it('applies the per-query root geometry override only for the recess path', () => {
    const tall = new Map([['counter', { width: 2, depth: 0.6, height: 1.2, heightMap: null }]]);
    const plain = feed([host, sinkAt('s', host)]).get('host')!.cutouts[0]!;
    const overridden = recessCutoutsByHost(sceneOf([host, sinkAt('s', host)]), standardProducts(), polygon, tall).get('host')!.cutouts[0]!;
    expect(plain.yMax).toBeCloseTo(0.9 + 0.001, 12);
    expect(overridden.yMax).toBeCloseTo(1.2 + 0.001, 12);
  });

  describe('graph rules: only the strict relation counts', () => {
    const ok = [host, sinkAt('s', host)];
    it('rejects duplicate guest ids, duplicate host ids, unknown products and unknown parents', () => {
      expect(feed([...ok, sinkAt('s', host, 0.3)]).size).toBe(0);
      expect(feed([...ok, { ...host, position: { x: 1, y: 0, z: 1 } }]).size).toBe(0);
      expect(feed(ok, productMap(counterDims()))).toEqual(new Map());
      expect(feed(ok, productMap(sinkDims())).size).toBe(0);
      expect(feed([host, sinkAt('s', host, 0, 0, { parentItemId: 'nope' })]).size).toBe(0);
      expect(feed([host, sinkAt('s', host, 0, 0, { parentItemId: 's' })]).size).toBe(0);
    });
    it('rejects nested and cyclic parents and non-FLOOR/WALL roots (depth 2 is out of scope)', () => {
      const nestedRoot = sinkAt('nested-host', host);
      const nestedGuest = { ...sinkAt('inner', host), parentItemId: 'nested-host' };
      expect(feed([host, nestedRoot, nestedGuest]).get('nested-host')).toBeUndefined();
      expect(feed([host, nestedRoot, nestedGuest]).get('host')!.cutouts.map((c) => c.guestId)).toEqual(['nested-host']);
      const a = { ...sinkAt('a', host), parentItemId: 'b' };
      const b = { ...sinkAt('b', host), parentItemId: 'a' };
      expect(feed([host, a, b]).size).toBe(0);
      const ceiling = { ...host, anchor: 'CEILING' as const };
      expect(feed([ceiling, sinkAt('s', ceiling)]).size).toBe(0);
      const surfaceRoot = { ...host, anchor: 'SURFACE' as const };
      expect(feed([surfaceRoot, sinkAt('s', surfaceRoot)]).size).toBe(0);
    });
    it('never builds relations from cloned references: surfaceHostOf keeps its identity contract', () => {
      const guest = sinkAt('s', host);
      const scene = sceneOf([host, guest]);
      const index = surfaceItemIndex(scene);
      expect(surfaceHostOf(guest, index)).toBe(host);
      expect(surfaceHostOf({ ...guest }, index)).toBeUndefined();
      // The candidate query canonicalises the root by unique id: a clone's pose is ignored.
      const clone = { ...host, position: { x: 0, y: 0, z: 0 } };
      const result = recessPlacement(scene, standardProducts(), guest, clone, polygon);
      expect(result).toMatchObject({ supported: true });
      if (result.supported) expect(result.cutout.cx).toBe(guest.position.x);
    });
  });
});

describe('recessPlacement: candidate query on the proposed scene', () => {
  const products = standardProducts();
  const ask = (items: PlacedItem[], guest: PlacedItem, hostId = 'host', dims = products) =>
    recessPlacement(sceneOf(items), dims, guest, { id: hostId }, polygon);

  it('authorises a supported, uncrowded guest and returns the base to stand on', () => {
    const guest = sinkAt('s', host);
    const result = ask([host], guest);
    expect(result).toMatchObject({ supported: true });
    if (result.supported) expect(result.baseY).toBeCloseTo(0.7, 12);
  });

  it('rejects the host rules: wall kitchen/vanity, no capability, nested, unknown, missing, ambiguous', () => {
    const guest = sinkAt('s', host);
    const wall = hostItem({ anchor: 'WALL', wallIndex: 0 });
    const wallGuest = sinkAt('s', wall);
    for (const slug of ['mutfak-dolabi', 'lavabo-dolabi', 'mutfak-modulu'])
      expect(ask([wall], wallGuest, 'host', productMap(counterDims({ categorySlug: slug }), sinkDims()))).toEqual({
        supported: false,
        reason: 'recess-wall-host',
      });
    expect(ask([wall], wallGuest, 'host', productMap(counterDims({ categorySlug: 'tezgah' }), sinkDims()))).toMatchObject({ supported: true });
    // A FLOOR kitchen unit is fine; capability is a separate switch from carriesItems.
    expect(ask([host], guest, 'host', productMap(counterDims({ categorySlug: 'mutfak-dolabi' }), sinkDims()))).toMatchObject({ supported: true });
    expect(ask([host], guest, 'host', productMap(counterDims({ acceptsRecessed: false }), sinkDims()))).toEqual({
      supported: false,
      reason: 'recess-host-disabled',
    });
    expect(ask([host], guest, 'host', productMap(counterDims({ carriesItems: false }), sinkDims()))).toMatchObject({ supported: true });
    const child = sinkAt('mid', host);
    expect(ask([host, child], { ...guest, parentItemId: 'mid' }, 'mid')).toEqual({ supported: false, reason: 'invalid-host' });
    expect(ask([host], guest, 'other')).toEqual({ supported: false, reason: 'missing-host' });
    expect(ask([host, { ...host }], guest)).toEqual({ supported: false, reason: 'ambiguous-host' });
    expect(ask([host], { ...guest, id: 'host' })).toEqual({ supported: false, reason: 'self-host' });
    expect(ask([host], guest, 'host', productMap(sinkDims()))).toEqual({ supported: false, reason: 'unknown-host' });
    expect(ask([host], guest, 'host', productMap(counterDims()))).toEqual({ supported: false, reason: 'unknown-product' });
    expect(ask([host], { ...guest, parentItemId: 'elsewhere' })).toEqual({ supported: false, reason: 'invalid-host' });
  });

  it('reports ordinary guests and unusable requests without borrowing a depth', () => {
    expect(ask([host], { ...sinkAt('t', host), productId: 'tap' })).toEqual({ supported: false, reason: 'not-recessed' });
    expect(ask([host], { ...sinkAt('s', host), anchor: 'FLOOR' })).toEqual({ supported: false, reason: 'not-recessed' });
    const shapeless = productMap(counterDims(), sinkDims({ resolvedRecessDepth: 0, recessEligible: false, recessPlacementReason: 'recess-shape' }));
    expect(ask([host], sinkAt('s', host), 'host', shapeless)).toEqual({ supported: false, reason: 'recess-shape' });
  });

  it('CV2-04g: a CIRCLE guest never recesses into a surface (recess-shape) and is no rectangular cutout', () => {
    const circle = productMap(counterDims(), sinkDims({ recessShape: 'CIRCLE' }));
    expect(ask([host], sinkAt('s', host), 'host', circle)).toEqual({ supported: false, reason: 'recess-shape' });
    expect(recessCutoutsByHost({ items: [host, sinkAt('s', host)] }, circle, polygon).size).toBe(0);
  });

  it('refuses overlap with another recessed guest (SAT 1e-7: touching allowed, micro-overlap not)', () => {
    const first = sinkAt('first', host, -0.4, 0);
    // Width 0.6: centres 0.6 apart touch exactly; 0.6 - 2e-7 overlap by 2e-7 along x.
    expect(ask([host, first], sinkAt('s', host, 0.2, 0))).toMatchObject({ supported: true });
    expect(ask([host, first], sinkAt('s', host, 0.2 - 2e-7, 0))).toEqual({ supported: false, reason: 'recess-overlap' });
    expect(ask([host, first], sinkAt('s', host, 0.2 - 5e-8, 0))).toMatchObject({ supported: true });
    expect(ask([host, first], sinkAt('s', host, 0, 0))).toEqual({ supported: false, reason: 'recess-overlap' });
  });

  it('refuses the fifth opening before commit, and never demotes a placed sink by id order', () => {
    // A 4 m root with 0.2 m basins: four placed 0.3 m apart plus a candidate at the free end.
    const wide = productMap(counterDims({ width: 4, heightMap: null }), sinkDims({ width: 0.2, depth: 0.2 }));
    const at = (id: string, lx: number) => ({ ...sinkAt(id, host, lx, 0), position: { ...atLocal(host, lx, 0), y: 0.7 } });
    const items = [host, at('m1', -0.9), at('m2', -0.6), at('m3', -0.3), at('m4', 0)];
    // A candidate whose UUID sorts below every placed sink is the one refused, not a placed sink.
    expect(ask(items, at('0-lowest', 0.6), 'host', wide)).toEqual({ supported: false, reason: 'cutout-limit' });
    expect(ask(items, at('zz-highest', 0.6), 'host', wide)).toEqual({ supported: false, reason: 'cutout-limit' });
    // Moving one of the four within the same host does not increment the count.
    expect(ask(items, at('m1', 0.6), 'host', wide)).toMatchObject({ supported: true });
    // With only three placed, the fourth is accepted.
    expect(ask(items.slice(0, 4), at('m4', 0.6), 'host', wide)).toMatchObject({ supported: true });
    expect(ask(items.slice(0, 4), at('new', 0.6), 'host', wide)).toMatchObject({ supported: true });
  });

  it('counts reparent and replacement: a move from another root adds to the target root', () => {
    const other = hostItem({ id: 'other', position: { x: 6, y: 0, z: 6 } });
    const moving = sinkAt('mv', other);
    const result = ask([host, other, moving], { ...moving, parentItemId: 'host', position: { ...atLocal(host, 0, 0), y: 0.7 } });
    expect(result).toMatchObject({ supported: true });
  });

});

describe('the per-query root override reaches every entry point and never mutates shared dims', () => {
  const products = standardProducts();
  const guest = sinkAt('s', host);
  const deepFreeze = <T,>(value: T): T => {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
      Object.freeze(value);
      for (const inner of Object.values(value as object)) deepFreeze(inner);
    }
    return value;
  };

  it('recessPlacement uses the override: a shorter strict-current root flips clearance, a narrow one flips the margin', () => {
    const scene = sceneOf([host, guest]);
    const ask = (override?: Map<string, { width: number; depth: number; height: number; heightMap: null }>) =>
      recessPlacement(scene, products, guest, { id: 'host' }, polygon, override);
    expect(ask()).toMatchObject({ supported: true });
    const low = new Map([['counter', { width: 2, depth: 0.6, height: 0.2, heightMap: null }]]);
    expect(ask(low)).toEqual({ supported: false, reason: 'recess-clearance' });
    const narrow = new Map([['counter', { width: 0.6, depth: 0.6, height: 0.9, heightMap: null }]]);
    expect(ask(narrow)).toEqual({ supported: false, reason: 'recess-margin' });
    const tall = ask(new Map([['counter', { width: 2, depth: 0.6, height: 1.5, heightMap: null }]]));
    expect(tall).toMatchObject({ supported: true });
    if (tall.supported) expect(tall.topY).toBeCloseTo(1.5, 12);
  });

  it('surfaceSpot honours a host dims that went through withRootGeometry', () => {
    const base = counterDims();
    const override = { width: 2, depth: 0.6, height: 1.5, heightMap: null };
    const spot = surfaceSpot(host, withRootGeometry(base, new Map([['counter', override]])), guest, sinkDims(), polygon);
    expect(spot!.position.y).toBeCloseTo(1.5 - 0.2, 12);
    expect(surfaceSpot(host, base, guest, sinkDims(), polygon)!.position.y).toBeCloseTo(0.9 - 0.2, 12);
  });

  it('runs validateScene, the feed and the candidate query on deep-frozen dims and override without touching them', () => {
    const frozenProducts = deepFreeze(standardProducts());
    const override = deepFreeze(new Map([['counter', { width: 2, depth: 0.6, height: 0.9, heightMap: null as null }]]));
    const items = [host, guest, sinkAt('t', host, -0.4, 0)];
    const before = JSON.stringify([...frozenProducts]);
    expect(() => {
      validateScene(room, sceneOf(items), frozenProducts, { skipWalkway: true, recessRootGeometry: override });
      recessCutoutsByHost(sceneOf(items), frozenProducts, polygon, override);
      recessPlacement(sceneOf(items), frozenProducts, guest, { id: 'host' }, polygon, override);
      recessOverflowOf(sceneOf(items), frozenProducts);
      surfaceSpot(host, withRootGeometry(frozenProducts.get('counter')!, override), guest, frozenProducts.get('sink')!, polygon);
    }).not.toThrow();
    expect(JSON.stringify([...frozenProducts])).toBe(before);
    expect(frozenProducts.get('counter')).toMatchObject({ height: 0.9, heightMap: expect.anything() });
  });
});
