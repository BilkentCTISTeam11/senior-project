import { describe, expect, it } from 'vitest';
import {
  type KitchenRun,
  type PlacedItem,
  type RoomDocument,
  type SceneDocument,
  SceneDocumentSchema,
  emptyScene,
  rectangularRoomPolygon,
} from '@keyif/scene-schema';
import { summarizeCost, type PricedProduct } from './cost';
import {
  changedCustomFurniture,
  customFurnitureBaselineOf,
  customFurnitureIssues,
  placementCount,
  RUN_ITEM_LIMIT,
  SLOT_GUEST_LIMIT,
  SLOT_GUESTS_PER_HOST,
} from './customFurniture';
import { filterSceneItems } from './sceneFilter';
import { countedPlacements } from './defaultSpots';
import { bagley, compositionOf, membersOf, straightModules } from './compositionTestKit';
import { validateScene, type ProductDims } from './validation';

const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(6, 6),
  ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};
const config = { templateRev: 1, width: 0.6, height: 0.72, depth: 0.56, options: {} };
const item = (id: string, extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id, productId: 'module', variantId: null, assetVersion: 1, position: { x: 1 + Number(id.replace(/\D/g, '') || 0) * 0.7, y: 0, z: 3 },
  rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL',
  // CV3-03: a run member has its offset along the run (distinct per numbered id, so members never overlap).
  ...(extra.runId !== undefined && !('runOffset' in extra) ? { runOffset: Number(id.replace(/\D/g, '') || 0) * 0.7 } : {}),
  ...extra,
});
const run = (id: string, extra: Partial<KitchenRun> = {}): KitchenRun => ({
  id, kind: 'BASE', wall: { wallId: 'w0' }, fixedEnd: 'START', inset: 0, ...extra,
});
const scene = (items: PlacedItem[], kitchenRuns?: KitchenRun[]): SceneDocument => ({
  ...emptyScene('room'), items, ...(kitchenRuns ? { kitchenRuns } : {}),
});
const products = new Map<string, ProductDims>([
  ['module', { productId: 'module', width: 0.6, depth: 0.56, height: 0.72, anchorType: 'FLOOR' }],
]);
const codes = (s: SceneDocument, baseline?: SceneDocument) =>
  customFurnitureIssues(s, baseline && customFurnitureBaselineOf(baseline, null)).map((i) => `${i.code}:${i.severity}:${i.details?.reason ?? i.details?.runId ?? ''}`);

describe('CV3-01a custom-furniture cross-item rules', () => {
  it('a consistent kitchen has no issue', () => {
    const s = scene(
      [item('a1', { config, runId: 'r1' }), item('a2', { config, runId: 'r2' }), item('a3', { slot: { hostItemId: 'a1', key: 'oven' } })],
      [run('r1', { corners: { end: 'r2' } }), run('r2', { corners: { start: 'r1' } })],
    );
    expect(codes(s)).toEqual([]);
    expect(validateScene(room, s, products, { skipWalkway: true }).issues.map((i) => i.code)).not.toContain('RUN_UNKNOWN');
  });

  it('flags every broken reference', () => {
    const s = scene(
      [
        item('a1', { runId: 'gone', config }),
        item('a2', { runId: 'r1' }),
        item('a3', { slot: { hostItemId: 'missing', key: 'oven' } }),
        item('a4', { slot: { hostItemId: 'a5', key: 'oven' } }),
        item('a5'),
        item('a6', { slot: { hostItemId: 'a3', key: 'oven' }, config }),
        item('a7', { slot: { hostItemId: 'a1', key: 'oven' }, parentItemId: 'a1', anchor: 'SURFACE' }),
        item('a8', { slot: { hostItemId: 'a8', key: 'oven' } }),
      ],
      [run('r1', { corners: { end: 'r2' } }), run('r2'), run('r2')],
    );
    expect(codes(s)).toEqual([
      'RUN_DUPLICATE_ID:BLOCK:r2',
      'CORNER_NOT_RECIPROCAL:BLOCK:r1',
      'RUN_UNKNOWN:BLOCK:gone',
      'RUN_ITEM_UNCONFIGURED:BLOCK:r1',
      'SLOT_HOST_INVALID:BLOCK:missing-host',
      'SLOT_HOST_INVALID:BLOCK:unconfigured-host',
      'SLOT_HOST_INVALID:BLOCK:unconfigured-host', // a6's host a3 is a plain (unconfigured) guest
      'SLOT_HOST_INVALID:BLOCK:surface-guest',
      'SLOT_HOST_INVALID:BLOCK:self-host',
    ]);
    const result = validateScene(room, s, products, { skipWalkway: true });
    expect(result.ok).toBe(false);
  });

  it('a slotted host and an ambiguous host are invalid; a self-corner is not reciprocal', () => {
    const slotted = scene([
      item('h1', { config }), item('h2', { config, slot: { hostItemId: 'h1', key: 'a' } }), item('g', { slot: { hostItemId: 'h2', key: 'b' } }),
      item('d', { config }), item('d', { config }), item('g2', { slot: { hostItemId: 'd', key: 'b' } }),
    ], [run('r1', { corners: { end: 'r1' } })]);
    expect(codes(slotted)).toEqual([
      'ITEM_DUPLICATE_ID:BLOCK:', 'CORNER_NOT_RECIPROCAL:BLOCK:r1', 'SLOT_HOST_INVALID:BLOCK:slotted-host',
      'SLOT_HOST_INVALID:BLOCK:ambiguous-host',
    ]);
  });

  it(`blocks more than ${RUN_ITEM_LIMIT} run-owned items`, () => {
    const many = (n: number) => scene(Array.from({ length: n }, (_, i) => item(`m${i}`, { config, runId: 'r1' })), [run('r1')]);
    expect(codes(many(RUN_ITEM_LIMIT))).toEqual([]);
    expect(codes(many(RUN_ITEM_LIMIT + 1))).toEqual(['RUN_ITEM_LIMIT:BLOCK:']);
    // Unchanged or fewer than stored: a WARNING; more than stored: still a BLOCK.
    expect(codes(many(RUN_ITEM_LIMIT + 1), many(RUN_ITEM_LIMIT + 2))).toEqual(['RUN_ITEM_LIMIT:WARNING:']);
    expect(codes(many(RUN_ITEM_LIMIT + 2), many(RUN_ITEM_LIMIT + 1))).toEqual(['RUN_ITEM_LIMIT:BLOCK:']);
  });

  it('unchanged stored issues stay saveable as WARNINGs; new ones block', () => {
    const stored = scene([item('a1', { runId: 'gone', config })]);
    expect(codes(stored, stored)).toEqual(['RUN_UNKNOWN:WARNING:gone']);
    const changed = scene([item('a1', { runId: 'gone', config }), item('a2', { runId: 'gone2', config })]);
    expect(codes(changed, stored)).toEqual(['RUN_UNKNOWN:WARNING:gone', 'RUN_UNKNOWN:BLOCK:gone2']);
    const result = validateScene(room, stored, products, { skipWalkway: true, previousCustomFurniture: customFurnitureBaselineOf(stored, null) });
    expect(result.ok).toBe(true);
    expect(result.issues.find((i) => i.code === 'RUN_UNKNOWN')?.severity).toBe('WARNING');
  });

  it('blocks a second guest in one (host, key) and more guests than a host or a scene may hold', () => {
    const guest = (id: string, host: string, key: string) => item(id, { slot: { hostItemId: host, key } });
    expect(codes(scene([item('h', { config }), guest('g1', 'h', 'oven'), guest('g2', 'h', 'oven'), guest('g3', 'h', 'sink')]))).toEqual([
      'SLOT_DUPLICATE:BLOCK:',
    ]);
    const full = (n: number) => scene([item('h', { config }), ...Array.from({ length: n }, (_, i) => guest(`g${i}`, 'h', `k${i}`))]);
    expect(codes(full(SLOT_GUESTS_PER_HOST))).toEqual([]);
    expect(codes(full(SLOT_GUESTS_PER_HOST + 1))).toEqual(['SLOT_LIMIT:BLOCK:']);
    // The scene-wide cap: 16 hosts with 4 guests each.
    const hosts = Array.from({ length: 16 }, (_, h) => item(`h${h}`, { config }));
    const guests = hosts.flatMap((h) => Array.from({ length: 4 }, (_, k) => guest(`${h.id}g${k}`, h.id, `k${k}`)));
    expect(guests.length).toBeGreaterThan(SLOT_GUEST_LIMIT);
    expect(codes(scene([...hosts, ...guests]))).toEqual(['SLOT_LIMIT:BLOCK:']);
  });

  it('blocks duplicate item ids; stored duplicates stay saveable only while not multiplied', () => {
    const twice = scene([item('a1'), item('a1')]);
    expect(codes(twice)).toEqual(['ITEM_DUPLICATE_ID:BLOCK:']);
    expect(codes(twice, twice)).toEqual(['ITEM_DUPLICATE_ID:WARNING:']);
    expect(codes(scene([item('a1'), item('a1'), item('a1')]), twice)).toEqual(['ITEM_DUPLICATE_ID:BLOCK:']);
    expect(codes(scene([item('a2'), item('a2')]), twice)).toEqual(['ITEM_DUPLICATE_ID:BLOCK:']);
  });

  it('legacy scenes have no custom-furniture issue', () => {
    expect(codes(scene([item('a1'), item('a2')]))).toEqual([]);
  });
});

describe('CV3-01a filterSceneItems', () => {
  const s = scene(
    [
      item('a1', { config, runId: 'r1' }), item('a2', { slot: { hostItemId: 'a1', key: 'oven' } }),
      item('a3', { slot: { hostItemId: 'a2', key: 'x' } }), item('b1', { config, runId: 'r2' }), item('c1'),
    ],
    [run('r1'), run('r2'), run('r3')],
  );

  it('removes items with their slot guests and drops runs left without items', () => {
    const filtered = filterSceneItems(s, (i) => i.id !== 'a1');
    expect(filtered.items.map((i) => i.id)).toEqual(['b1', 'c1']);
    expect(filtered.kitchenRuns?.map((r) => r.id)).toEqual(['r2']);
    expect(SceneDocumentSchema.parse(filtered)).toEqual(filtered);
    expect(customFurnitureIssues(filtered)).toEqual([]);
  });

  it('removes a corner that joined a dropped run', () => {
    const cornered = scene(
      [item('a1', { config, runId: 'r1' }), item('b1', { config, runId: 'r2' })],
      [run('r1', { corners: { end: 'r2' } }), run('r2', { corners: { start: 'r1' } })],
    );
    const filtered = filterSceneItems(cornered, (i) => i.id !== 'b1');
    expect(filtered.kitchenRuns).toEqual([run('r1')]);
    expect(filterSceneItems(cornered, () => true).kitchenRuns).toEqual(cornered.kitchenRuns);
  });

  it('keeps everything that is kept, and a scene without runs keeps its shape', () => {
    expect(filterSceneItems(s, () => true).kitchenRuns?.map((r) => r.id)).toEqual(['r1', 'r2']);
    const legacy = scene([item('c1'), item('c2')]);
    const filtered = filterSceneItems(legacy, (i) => i.id === 'c2');
    expect(filtered).toEqual({ ...legacy, items: [legacy.items[1]] });
    expect(filtered).not.toHaveProperty('kitchenRuns');
  });
});

describe('CV3-01a placementCount (§9: one kitchen run = one placement)', () => {
  it('counts ordinary items one by one', () => {
    expect(placementCount(scene([item('a'), item('b'), item('c', { anchor: 'SURFACE', parentItemId: 'a' })]))).toBe(3);
  });

  it('counts each run once; its modules and slotted appliances are free', () => {
    const modules = Array.from({ length: 30 }, (_, i) => item(`m${i}`, { config, runId: i < 20 ? 'r1' : 'r2' }));
    const s = scene(
      [...modules, item('oven', { slot: { hostItemId: 'm0', key: 'oven' } }), item('sofa'), item('lamp')],
      [run('r1'), run('r2')],
    );
    expect(placementCount(s)).toBe(4);
  });

  it('counts an empty run, and a run named only by an item', () => {
    expect(placementCount(scene([], [run('r1')]))).toBe(1);
    expect(placementCount(scene([item('m', { config, runId: 'ghost' })]))).toBe(1);
  });

  it('counts every structurally invalid CV3 item (no quota bypass)', () => {
    const s = scene(
      [
        item('m0', { config, runId: 'r1' }),
        item('m1', { runId: 'r1' }), // unconfigured
        item('m2', { config, runId: 'ghost' }), // unknown run
        item('g0', { slot: { hostItemId: 'm0', key: 'oven' } }), // valid, free
        item('g1', { slot: { hostItemId: 'm0', key: 'oven' } }), // occupied slot
        item('g2', { slot: { hostItemId: 'nope', key: 'oven' } }), // missing host
        item('g3', { slot: { hostItemId: 'm1', key: 'oven' } }), // unconfigured host
        ...Array.from({ length: 16 }, (_, i) => item(`x${i}`, { slot: { hostItemId: 'm1', key: `k${i}` } })),
      ],
      [run('r1')],
    );
    // 1 run + m1 + m2 + g1 + g2 + g3 + the 16 guests of an unconfigured host.
    expect(placementCount(s)).toBe(1 + 5 + 16);
  });
});

describe('CV3-01a summarizeCost', () => {
  it('leaves configured items out of lines and vendors; without a template catalogue they are unpriced (CV3-01b §7)', () => {
    const priced = new Map<string, PricedProduct>([['module', {
      productId: 'module', name: 'Alt modül', price: 0, currency: 'TRY',
      vendor: { id: 'v', slug: 'renoda', companyName: 'Renoda' }, variants: [],
    }]]);
    const cost = summarizeCost(scene([item('a1', { config, runId: 'r1' }), item('a2', { config, productId: 'gone' }), item('c1')], [run('r1')]), priced);
    expect(cost.lines.map((l) => l.itemId)).toEqual(['c1']);
    expect(cost.vendors.map((v) => v.itemCount)).toEqual([1]);
    expect(cost.configuredLines).toEqual([]);
    expect(cost.unpriced).toEqual(['a1', 'a2']);
  });

  it('CV3-01b §6.2: a template product without a config is unpriced, never a line or a vendor subtotal', () => {
    const priced = new Map<string, PricedProduct>([
      ['module', {
        productId: 'module', name: 'Alt modül', price: 0, currency: 'TRY', configTemplate: { lineId: 'line' },
        vendor: { id: 'platform', slug: 'renoda-standart-seri', companyName: 'Renoda Standart Seri' }, variants: [],
      }],
      ['sofa', { productId: 'sofa', name: 'Kanepe', price: 100, currency: 'TRY', vendor: { id: 'v', slug: 'v', companyName: 'V' }, variants: [] }],
    ]);
    const cost = summarizeCost(scene([item('t1'), item('a1', { config }), item('s1', { productId: 'sofa' })]), priced);
    expect(cost.lines.map((l) => l.itemId)).toEqual(['s1']);
    expect(cost.vendors.map((v) => v.vendorId)).toEqual(['v']);
    expect(cost.unpriced).toEqual(['t1', 'a1']);
    expect(cost.total).toBe(100);
  });
});

describe('CV3-01a changedCustomFurniture (feature-flag rule)', () => {
  const stored = scene([item('a1', { config, runId: 'r1' }), item('c1')], [run('r1')]);
  const ids = (s: SceneDocument) => {
    const changed = changedCustomFurniture(stored, s);
    return { items: changed.items.map((i) => i.id), runs: changed.runs.map((r) => r.id) };
  };

  it('unchanged CV3 content, a moved module, removals and ordinary items are no change', () => {
    expect(ids(stored)).toEqual({ items: [], runs: [] });
    // Same content parsed with a different key order.
    const reordered = { ...stored, items: [{ ...stored.items[0]!, config: { options: {}, depth: 0.56, height: 0.72, width: 0.6, templateRev: 1 } }, stored.items[1]!] };
    expect(ids(reordered)).toEqual({ items: [], runs: [] });
    expect(ids({ ...stored, items: stored.items.map((i) => ({ ...i, position: { x: 2, y: 0, z: 2 } })) })).toEqual({ items: [], runs: [] });
    expect(ids(scene([item('c1'), item('c2')]))).toEqual({ items: [], runs: [] });
  });

  it('a product or variant swap, and repeated stored ids, are changes (review S-F1 probes)', () => {
    const guestScene = scene([item('a1', { config, runId: 'r1' }), item('g0', { slot: { hostItemId: 'a1', key: 'oven' } })], [run('r1')]);
    const copies = scene([...guestScene.items, ...Array.from({ length: 3 }, () => item('g0', { slot: { hostItemId: 'a1', key: 'oven' } }))], [run('r1')]);
    expect(changedCustomFurniture(guestScene, copies).items).toHaveLength(3);
    expect(ids(scene([item('a1', { config, runId: 'r1', productId: 'other' }), item('c1')], [run('r1')]))).toEqual({ items: ['a1'], runs: [] });
    expect(ids(scene([item('a1', { config, runId: 'r1', variantId: 'v2' }), item('c1')], [run('r1')]))).toEqual({ items: ['a1'], runs: [] });
    expect(ids(scene([item('a1', { config, runId: 'r1' }), item('c1')], [run('r1'), run('r1')]))).toEqual({ items: [], runs: ['r1'] });
  });

  it('new or changed configs, run membership, slots and runs are changes', () => {
    expect(ids(scene([item('a1', { config: { ...config, width: 0.9 }, runId: 'r1' })], [run('r1')]))).toEqual({ items: ['a1'], runs: [] });
    expect(ids(scene([item('a1', { config }), item('c1', { slot: { hostItemId: 'a1', key: 'oven' } })], [run('r1')]))).toEqual({ items: ['a1', 'c1'], runs: [] });
    expect(ids(scene([item('a1', { config, runId: 'r1' })], [run('r1', { inset: 0.5 }), run('r2')]))).toEqual({ items: [], runs: ['r1', 'r2'] });
  });
});

describe('CV3-01b changedCustomFurniture with template products (§6.2)', () => {
  const templates = new Set(['module']);
  it('a new, moved-in or re-producted plain item on a template product is CV3 content; an unchanged one is not', () => {
    const stored = scene([item('t1'), item('c1', { productId: 'sofa' })]);
    expect(changedCustomFurniture(stored, stored, templates).items).toEqual([]);
    expect(changedCustomFurniture(stored, scene([item('t1', { position: { x: 3, y: 0, z: 3 } }), item('c1', { productId: 'sofa' })]), templates).items).toEqual([]);
    expect(changedCustomFurniture(stored, scene([...stored.items, item('t2')]), templates).items.map((i) => i.id)).toEqual(['t2']);
    expect(changedCustomFurniture(stored, scene([item('t1'), item('c1')]), templates).items.map((i) => i.id)).toEqual(['c1']);
    // Without the template set the same items are ordinary (01a behaviour).
    expect(changedCustomFurniture(stored, scene([...stored.items, item('t2')])).items).toEqual([]);
  });
});

describe('CV3-03c review M1: deleting a linked run is not a change of its partner', () => {
  it('a partner that only lost the corner entry naming a removed run is unchanged', () => {
    const stored = scene([item('a1', { config, runId: 'r1' }), item('b1', { config, runId: 'r2' })], [run('r1', { corners: { end: 'r2' } }), run('r2', { corners: { start: 'r1' } })]);
    const deleted = scene([item('a1', { config, runId: 'r1' })], [run('r1')]);
    expect(changedCustomFurniture(stored, deleted)).toEqual({ items: [], runs: [] });
    // Unlinking two runs that both stay is still a change.
    const unlinked = scene(stored.items, [run('r1'), run('r2', { corners: { start: 'r1' } })]);
    expect(changedCustomFurniture(stored, unlinked).runs.map((r) => r.id)).toEqual(['r1']);
  });
});

describe('MOD-1a placementCount and filterSceneItems with compositions', () => {
  const comp = compositionOf(straightModules(['laf-loveseat', 'armless-chair', 'raf-loveseat']));
  const members = membersOf(comp, bagley);
  const withComp = (items: PlacedItem[], compositions = [comp], kitchenRuns?: KitchenRun[]): SceneDocument => ({
    ...scene(items, kitchenRuns), compositions,
  });

  it('a structurally valid composition counts 1 and its members are free', () => {
    expect(placementCount(withComp(members))).toBe(1);
    expect(placementCount(withComp([...members, item('sofa')]))).toBe(2);
  });

  it('a structurally invalid composition counts every member, and an unlisted claimant counts 1', () => {
    expect(placementCount(withComp(members, [{ ...comp, anchorItemId: 'ghost' }]))).toBe(3);
    expect(placementCount(withComp(members.map((m) => (m.id === 'm1' ? { ...m, runOffset: 0.2 } : m))))).toBe(3);
    expect(placementCount(withComp(members.slice(0, 2)))).toBe(2);
    expect(placementCount(withComp([...members, { ...members[0]!, id: 'extra' }]))).toBe(4);
    expect(placementCount(withComp(members, [comp, comp]))).toBe(3);
    // Catalogue-free: a composition naming an unknown system still counts 1 (the save refuses it when new).
    expect(placementCount(withComp(members, [{ ...comp, systemId: '00000000-0000-4000-8000-000000000000' }]))).toBe(1);
  });

  it('mixes with a CV3 run and slot guests', () => {
    const cv3 = [item('a1', { config, runId: 'r1' }), item('a2', { config, runId: 'r1' }), item('g', { slot: { hostItemId: 'a1', key: 'oven' } })];
    expect(placementCount(withComp([...members, ...cv3, item('lamp')], [comp], [run('r1')]))).toBe(1 + 1 + 1);
    // countedPlacements passes compositions through (default-spot exemption on top).
    expect(countedPlacements({ ...withComp(members), lighting: emptyScene('r').lighting }, null)).toBe(1);
  });

  it('filterSceneItems drops a composition that lost a member and strips the survivors', () => {
    const s = withComp([...members, item('c1')]);
    const filtered = filterSceneItems(s, (i) => i.id !== 'm1');
    expect(filtered.compositions).toEqual([]);
    expect(filtered.items.map((i) => [i.id, i.compositionId])).toEqual([['m0', undefined], ['m2', undefined], ['c1', undefined]]);
    expect(filtered.items[0]).not.toHaveProperty('compositionId');
    expect(SceneDocumentSchema.parse(filtered)).toEqual(filtered);
    // Nothing removed: kept as it is, issues and all.
    const broken = withComp(members, [{ ...comp, anchorItemId: 'ghost' }]);
    expect(filterSceneItems(broken, () => true)).toEqual(broken);
    expect(filterSceneItems(withComp([...members, item('c1')]), (i) => i.id !== 'c1').compositions).toEqual([comp]);
  });

  it('filterSceneItems: a member removed by the slot cascade dissolves its group too', () => {
    // A (structurally invalid) member that is also a slot guest of a host that is filtered out.
    const guest = { ...members[1]!, slot: { hostItemId: 'a1', key: 'oven' } };
    const s = withComp([members[0]!, guest, members[2]!, item('a1', { config, runId: 'r1' })], [comp], [run('r1')]);
    const filtered = filterSceneItems(s, (i) => i.id !== 'a1');
    expect(filtered.items.map((i) => i.id)).toEqual(['m0', 'm2']);
    expect(filtered.compositions).toEqual([]);
    expect(filtered.items.every((i) => i.compositionId === undefined)).toBe(true);
  });
});
