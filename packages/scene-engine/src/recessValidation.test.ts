import { describe, expect, it } from 'vitest';
import type { PlacedItem } from '@keyif/scene-schema';
import { previousSurfaceBindingsOf } from './surfaceBindings';
import { validateScene, type PlacementIssue, type ProductDims } from './validation';
import {
  atLocal,
  counterDims,
  hostItem,
  productMap,
  room,
  sceneOf,
  sinkAt,
  sinkDims,
  standardProducts,
  tapDims,
} from './recessTestKit';

const host = hostItem();
const check = (items: PlacedItem[], products = standardProducts(), saved?: PlacedItem[]) =>
  validateScene(room, sceneOf(items), products, {
    skipWalkway: true,
    previousSurfaceBindings: saved && previousSurfaceBindingsOf(sceneOf(saved)),
  });
const reasonOf = (issue: PlacementIssue) => issue.details?.reason;
const reasons = (items: PlacedItem[], products = standardProducts(), saved?: PlacedItem[]) =>
  check(items, products, saved)
    .issues.filter((i) => i.code === 'ANCHOR_SURFACE')
    .map(reasonOf);
const tapAt = (id: string, lx: number, lz: number, y = 0.9): PlacedItem => ({
  ...sinkAt(id, host, lx, lz),
  productId: 'tap',
  position: { ...atLocal(host, lx, lz), y },
});
const asRecord = (r: unknown) => JSON.stringify(r);

describe('gate off: the engine is behaviour-identical to today (S-01)', () => {
  // The gate-off inputs: resolved triple 0/false/null, raw recess data and capability present but inert.
  const inert = (dims: ProductDims): ProductDims => ({
    ...dims,
    resolvedRecessDepth: 0,
    recessEligible: false,
    recessPlacementReason: null,
  });
  const populated = productMap(counterDims(), inert(sinkDims()), tapDims());
  const pristine = productMap(
    { ...counterDims(), acceptsRecessed: undefined, heightMap: counterDims().heightMap },
    { productId: 'sink', width: 0.6, depth: 0.4, height: 0.25, anchorType: 'SURFACE' },
    tapDims(),
  );
  const ordinaryTop = (id: string, lx: number): PlacedItem => ({ ...sinkAt(id, host, lx, 0), position: { ...atLocal(host, lx, 0), y: 0.9 } });
  const scenes: [string, PlacedItem[]][] = [
    ['valid ordinary sink at the top', [host, ordinaryTop('s', 0)]],
    ['sink at the recessed base (legacy base-height)', [host, sinkAt('s', host)]],
    ['overlapping guests and a tap', [host, ordinaryTop('a', 0), ordinaryTop('b', 0.1), tapAt('t', 0, 0)]],
    ['six sinks', [host, ...[-0.9, -0.6, -0.3, 0, 0.3, 0.6].map((lx, i) => ordinaryTop(`s${i}`, lx))]],
    ['out of margin sink', [host, ordinaryTop('s', 0.95)]],
  ];
  it.each(scenes)('%s: validateScene output is byte-identical with populated inert metadata', (_name, items) => {
    expect(asRecord(check(items, populated))).toBe(asRecord(check(items, pristine)));
  });
  it('a FLOOR/WALL/CEILING item with positive authored depth is ordinary even with the gate on', () => {
    const cooker: ProductDims = { productId: 'cooker', width: 0.6, depth: 0.6, height: 0.9, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'], resolvedRecessDepth: 0.2, recessEligible: true, recessShape: 'RECTANGLE' };
    const floorItem: PlacedItem = { ...host, id: 'cooker', productId: 'cooker', position: { x: 1.5, y: 0, z: 1.5 } };
    const withDepth = productMap(counterDims(), cooker);
    const ordinary = productMap(counterDims(), { ...cooker, resolvedRecessDepth: undefined, recessEligible: undefined, recessShape: undefined });
    expect(asRecord(check([host, floorItem], withDepth))).toBe(asRecord(check([host, floorItem], ordinary)));
    expect(check([host, floorItem], withDepth).issues).toEqual([]);
  });
});

describe('gate on: depth, base height and capability', () => {
  it('accepts a supported recessed guest at the derived base and blocks the ordinary top', () => {
    expect(check([host, sinkAt('s', host)]).issues).toEqual([]);
    const atTop = { ...sinkAt('s', host), position: { ...sinkAt('s', host).position, y: 0.9 } };
    expect(reasons([host, atTop])).toEqual(['base-height']);
  });

  it('keeps the 1 cm base tolerance exactly, also for non-finite and a raised floor', () => {
    const at = (y: number, root = host) => ({ ...sinkAt('s', root), position: { ...sinkAt('s', root).position, y } });
    expect(reasons([host, at(0.7 + 0.01)])).toEqual([]);
    expect(reasons([host, at(0.7 - 0.01)])).toEqual([]);
    expect(reasons([host, at(0.7 + 0.0101)])).toEqual(['base-height']);
    expect(reasons([host, at(0.7 - 0.0101)])).toEqual(['base-height']);
    expect(reasons([host, at(Number.NaN)]).includes('base-height')).toBe(true);
    const raised = hostItem({ position: { x: 4, y: 0.15, z: 4 } });
    expect(reasons([raised, sinkAt('s', raised)])).toEqual([]);
  });

  it('reports the 3 cm margin, 2 cm clearance and degenerate cutout as distinct reasons', () => {
    expect(reasons([host, sinkAt('s', host, 0.67)])).toEqual([]);
    expect(reasons([host, sinkAt('s', host, 0.67 + 1e-6)])).toEqual(['recess-margin']);
    expect(reasons([host, sinkAt('s', host, 1.3)])).toEqual(['recess-margin']);
    const low = productMap(counterDims({ height: 0.2, heightMap: null }), sinkDims({ resolvedRecessDepth: 0.19 }));
    const lowSink = { ...sinkAt('s', host), position: { ...sinkAt('s', host).position, y: 0.2 - 0.19 } };
    expect(reasons([host, lowSink], low)).toEqual(['recess-clearance']);
    const tiny = productMap(counterDims(), sinkDims({ width: 0.03 }));
    expect(reasons([host, sinkAt('s', host)], tiny)).toEqual(['cutout-size']);
  });

  it('keeps the existing support reasons: hole, uneven', () => {
    const holed = productMap(counterDims({ heightMap: { n: 2, min: [0, 0, null, 0], max: [0.9, 0.9, null, 0.9] } }), sinkDims());
    expect(reasons([host, sinkAt('s', host, 0, 0)], holed)).toEqual(['hole']);
    const uneven = productMap(counterDims({ heightMap: { n: 2, min: [0, 0, 0, 0], max: [0.9, 0.84, 0.9, 0.84] } }), sinkDims());
    expect(reasons([host, sinkAt('s', host, 0, 0)], uneven)).toEqual(['uneven']);
  });

  it('blocks an unusable request (recess-depth / recess-shape) instead of degrading to ordinary', () => {
    for (const reason of ['recess-depth', 'recess-shape'] as const) {
      const unusable = productMap(counterDims(), sinkDims({ resolvedRecessDepth: 0, recessEligible: false, recessPlacementReason: reason }));
      const atTop = { ...sinkAt('s', host), position: { ...sinkAt('s', host).position, y: 0.9 } };
      expect(reasons([host, atTop], unusable)).toEqual([reason]);
    }
    // Rounded-corner fixture: a positive request without an authored RECTANGLE leaves the host uncut.
    const rounded = productMap(counterDims(), sinkDims({ resolvedRecessDepth: 0, recessEligible: false, recessShape: null, recessPlacementReason: 'recess-shape' }));
    expect(reasons([host, sinkAt('s', host)], rounded)).toContain('recess-shape');
  });

  it('no current asset and no positive default is ordinary: a sink saved at baseY gets the legacy base-height', () => {
    const none = productMap(counterDims(), sinkDims({ resolvedRecessDepth: 0, recessEligible: false, recessShape: null, recessAssetId: null, recessAssetVersion: null }));
    expect(reasons([host, sinkAt('s', host)], none)).toEqual(['base-height']);
  });
});

describe('root capability: acceptsRecessed, carriesItems and wall units', () => {
  it('requires acceptsRecessed on the root; carriesItems is independent for recessed guests only', () => {
    const noRecess = productMap(counterDims({ acceptsRecessed: false }), sinkDims(), tapDims());
    expect(reasons([host, sinkAt('s', host)], noRecess)).toEqual(['recess-host-disabled']);
    const carriesNothing = productMap(counterDims({ carriesItems: false }), sinkDims(), tapDims());
    expect(reasons([host, sinkAt('s', host)], carriesNothing)).toEqual([]);
    // An ordinary guest on the same root still needs carriesItems.
    expect(reasons([host, tapAt('t', 0, 0)], carriesNothing)).toEqual(['host-disabled']);
  });

  it('never lets a WALL kitchen or vanity unit host a recess', () => {
    for (const slug of ['mutfak-dolabi', 'lavabo-dolabi', 'mutfak-modulu']) {
      const wall = hostItem({ anchor: 'WALL', wallIndex: 0, position: { x: 4, y: 0, z: 0.3 } });
      const products = productMap(counterDims({ categorySlug: slug }), sinkDims());
      const guest = sinkAt('s', wall);
      expect(reasons([wall, guest], products)).toEqual(['recess-wall-host']);
    }
    const wall = hostItem({ anchor: 'WALL', wallIndex: 0, position: { x: 4, y: 0, z: 0.3 } });
    expect(reasons([wall, sinkAt('s', wall)], productMap(counterDims({ categorySlug: 'tezgah' }), sinkDims()))).toEqual([]);
  });

  it('keeps a capability downgrade as one WARNING only for the unchanged saved tuple', () => {
    const noRecess = productMap(counterDims({ acceptsRecessed: false }), sinkDims());
    const guest = sinkAt('s', host);
    const saved = [host, guest];
    const warned = check(saved, noRecess, saved);
    expect(warned.ok).toBe(true);
    expect(warned.issues.map((i) => [i.code, i.severity])).toEqual([['SURFACE_HOST_NO_LONGER_ALLOWED', 'WARNING']]);
    // A changed tuple (new id, other host, other product) is a BLOCK.
    expect(reasons([host, { ...guest, id: 'new' }], noRecess, saved)).toEqual(['recess-host-disabled']);
    const other = hostItem({ id: 'other', position: { x: 6, y: 0, z: 6 } });
    expect(reasons([host, other, sinkAt('s', other)], noRecess, saved)).toEqual(['recess-host-disabled']);
    expect(reasons([host, guest], noRecess, [host, { ...guest, productId: 'tap' }])).toEqual(['recess-host-disabled']);
    // Geometry, margin, depth and base height never inherit the warning exemption.
    const off = sinkAt('s', host, 1.3);
    expect(reasons([host, off], noRecess, [host, off])).toEqual(['recess-margin']);
  });
});

describe('pairs: recessed overlap, ordinary warnings and the four-opening cap', () => {
  it('turns two intersecting recessed footprints into one BLOCK and suppresses the legacy warning', () => {
    const result = check([host, sinkAt('b', host, -0.3, 0), sinkAt('a', host, 0, 0)]);
    expect(result.issues.map((i) => [i.code, i.severity, reasonOf(i), i.itemIds])).toEqual([['ANCHOR_SURFACE', 'BLOCK', 'recess-overlap', ['a', 'b']]]);
    expect(result.issues.some((i) => i.code === 'ITEM_OVERLAP')).toBe(false);
  });

  it('allows edge contact, blocks a micro-overlap above 1e-7 and ignores one below it', () => {
    const pair = (gap: number) => check([host, sinkAt('a', host, -0.3, 0), sinkAt('b', host, 0.3 - gap, 0)]).issues;
    expect(pair(0)).toEqual([]);
    expect(pair(5e-8)).toEqual([]);
    expect(pair(2e-7).map(reasonOf)).toEqual(['recess-overlap']);
    // The legacy 1e-4 tolerance is untouched: a plain pair 5e-5 apart in overlap still raises nothing.
    const plain = (gap: number) => check([host, { ...sinkAt('a', host, -0.3, 0), productId: 'tap', position: { ...atLocal(host, -0.3, 0), y: 0.9 } }, { ...sinkAt('b', host, 0.3 - gap, 0), productId: 'tap', position: { ...atLocal(host, 0.3 - gap, 0), y: 0.9 } }], productMap(counterDims(), sinkDims({ width: 0.2 }), tapDims({ width: 0.6 }))).issues;
    expect(plain(5e-5)).toEqual([]);
    expect(plain(2e-3).map((i) => [i.code, i.severity])).toEqual([['ITEM_OVERLAP', 'WARNING']]);
  });

  it('warns once when an ordinary guest (a tap) sits over a recessed opening, and never blocks it', () => {
    const result = check([host, sinkAt('s', host), tapAt('t', 0, 0)]);
    expect(result.ok).toBe(true);
    expect(result.issues.map((i) => [i.code, i.severity, i.itemIds, i.details])).toEqual([
      ['ITEM_OVERLAP', 'WARNING', ['s', 't'], { kind: 'surface-guests' }],
    ]);
    // Beside the sink on the same worktop: no issue at all.
    expect(check([host, sinkAt('s', host, -0.4, 0), tapAt('t', 0.5, 0)]).issues).toEqual([]);
    // Ordinary/ordinary overlap warnings are preserved.
    const twoTaps = check([host, tapAt('t1', 0.5, 0), tapAt('t2', 0.52, 0)]);
    expect(twoTaps.issues.map((i) => [i.code, i.severity])).toEqual([['ITEM_OVERLAP', 'WARNING']]);
  });

  it('marks the host and all five children once when a saved scene has more than four openings', () => {
    const wide = productMap(counterDims({ width: 4, heightMap: null }), sinkDims({ width: 0.2, depth: 0.2 }));
    const at = (id: string, lx: number) => sinkAt(id, host, lx, 0);
    const children = ['c', 'a', 'e', 'b', 'd'].map((id, i) => at(id, -1 + i * 0.4));
    const flagged = (items: PlacedItem[]) => check(items, wide).issues.filter((i) => reasonOf(i) === 'cutout-limit');
    const forward = flagged([host, ...children]);
    expect(forward).toHaveLength(1);
    expect(forward[0]).toMatchObject({ code: 'ANCHOR_SURFACE', severity: 'BLOCK', itemIds: ['host', 'a', 'b', 'c', 'd', 'e'] });
    expect(flagged([...children].reverse().concat(host))).toEqual(forward);
    expect(flagged([host, ...children.slice(0, 4)])).toEqual([]);
    expect(check([host, ...children], wide).ok).toBe(false);
  });

  it('R-02: an over-cap host is one BLOCK, not one recess-overlap per stacked pair', () => {
    const wide = productMap(counterDims({ width: 4, heightMap: null }), sinkDims({ width: 0.2, depth: 0.2 }));
    const stacked = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => sinkAt(id, host, 0, 0));
    const result = check([host, ...stacked], wide);
    expect(result.issues.map(reasonOf)).toEqual(['cutout-limit']);
    // Four stacked openings are within the cap, so each intersecting pair is still its own BLOCK (6 pairs).
    expect(check([host, ...stacked.slice(0, 4)], wide).issues.map(reasonOf)).toEqual(Array(6).fill('recess-overlap'));
    // The skip is per host: a second, valid host with an overlapping pair still reports it.
    const other = hostItem({ id: 'other', position: { x: 6, y: 0, z: 6 } });
    const mixed = check([host, ...stacked, other, sinkAt('x', other, 0, 0), sinkAt('y', other, 0, 0)], wide);
    expect(mixed.issues.map(reasonOf).sort()).toEqual(['cutout-limit', 'recess-overlap']);
  });

  it('R-03: the downgrade warning for a recessed sink names recessed items, not new items', () => {
    const noRecess = productMap(counterDims({ acceptsRecessed: false }), sinkDims());
    const saved = [host, sinkAt('s', host, 0.2, 0.02)];
    const warning = check(saved, noRecess, saved).issues[0]!;
    expect(warning).toMatchObject({ code: 'SURFACE_HOST_NO_LONGER_ALLOWED', message: 'The saved supporting surface no longer accepts recessed items.', details: { kind: 'recess' } });
  });
});

describe('graph strictness reaches the engine through the existing reasons', () => {
  it('breaks the relation for missing, duplicate, nested and cyclic parents (never first/last wins)', () => {
    const guest = sinkAt('s', host);
    expect(reasons([host, { ...guest, parentItemId: 'nope' }])).toEqual(['missing-host']);
    expect(reasons([host, { ...host, position: { x: 1, y: 0, z: 1 } }, guest])).toEqual(['ambiguous-host']);
    expect(reasons([host, guest, { ...guest }])).toEqual(['ambiguous-guest', 'ambiguous-guest']);
    expect(reasons([host, { ...guest, parentItemId: 's' }])).toEqual(['self-host']);
    const nested = { ...sinkAt('inner', host), parentItemId: 's' };
    expect(reasons([host, guest, nested])).toContain('invalid-host');
    const a = { ...sinkAt('a', host), parentItemId: 'b' };
    const b = { ...sinkAt('b', host), parentItemId: 'a' };
    expect(reasons([host, a, b]).every((r) => r === 'invalid-host')).toBe(true);
    expect(reasons([host, guest], productMap(sinkDims()))).toEqual(['unknown-host']);
  });
});
