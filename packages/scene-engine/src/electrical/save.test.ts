import { describe, expect, it } from 'vitest';
import {
  ELECTRICAL_LIMITS, KitchenRunSchema, PlacedItemSchema, RoomDocumentSchema, SceneDocumentSchema, emptyScene, jsonByteLength,
  type Electrical, type PlacedItem, type SceneDocument,
} from '@keyif/scene-schema';
import { adaptForLoad } from '../ceilingCheck';
import { keepHangingDrops } from '../ceilingFit';
import { addDesignWallOpening, removeDesignWallOpening } from '../designWallOpenings';
import { withSnappedLayer } from '../designZones';
import { stampExternalItems } from '../externalItems';
import { applyHomeDesignOp } from '../homeDesignOps';
import { solveLayout } from '../layout/solve';
import { reconcileOpeningBindings } from '../openingBindings';
import { applyRunPoses } from '../runs';
import { templates } from '../runs/runs.testkit';
import { filterSceneItems } from '../sceneFilter';
import type { ProductDims } from '../validation';
import { reprojectWallItems } from '../wallReproject';
import { changedElectrical, electricalForCopy, electricalSaveIssue, withoutEmptyElectrical } from './save';

const points: Electrical['points'] = [
  { id: 'p1', kind: 'SOCKET', on: { wallId: 'w0' }, along: 1.205, height: 0.4 },
  { id: 'p2', kind: 'SWITCH', on: { wallId: 'gone' }, along: 9, height: 1.1, existing: true },
];
const electrical: Electrical = { points, controls: [{ id: 'c1', switches: ['p2', 'gone'], lights: ['item:lamp', 'cap:7', 'later:1'] }, { id: 'c2', switches: [], lights: [] }], notLights: ['item:shelf'] };
const scene = (value?: Electrical, over: Partial<SceneDocument> = {}): SceneDocument => SceneDocumentSchema.parse({ ...emptyScene('room'), ...over, ...(value ? { electrical: value } : {}) });
const many = <T>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i));

describe('PRO-V2-12 limits of a save', () => {
  const issue = (value?: Electrical) => electricalSaveIssue(scene(), scene(value));

  it('has nothing against dangling links, a point without a wall, an empty group and an unknown reference', () => {
    expect(issue()).toBeNull();
    expect(issue(electrical)).toBeNull();
  });
  it('at each number and one over it', () => {
    const p = (n: number): Electrical => ({ points: many(n, (i) => ({ ...points[0]!, id: `p${i}` })), controls: [] });
    const c = (n: number): Electrical => ({ points: [], controls: many(n, (i) => ({ id: `c${i}`, switches: [], lights: [] })) });
    const l = (n: number): Electrical => ({ points: [], controls: [{ id: 'c', switches: [], lights: many(n - 2, (i) => `item:${i}`) }], notLights: ['item:a', 'item:b'] });
    for (const [what, make] of [['points', p], ['controls', c], ['lights', l]] as const) {
      const limit = ELECTRICAL_LIMITS[what];
      expect(issue(make(limit)), what).toBeNull();
      expect(issue(make(limit + 1))).toEqual({ code: 'ELECTRICAL_LIMIT', details: { what, count: limit + 1, limit } });
    }
  });
  it('in bytes', () => {
    const make = (switches: number, last: number): Electrical => ({ points: [], controls: [{ id: 'c', switches: many(switches, () => 'x'.repeat(16)), lights: ['x'.repeat(last)] }] });
    const sized = (bytes: number): Electrical => {
      const switches = Math.floor((bytes - jsonByteLength(make(0, 1))) / 19);
      return make(switches, 1 + bytes - jsonByteLength(make(switches, 1)));
    };
    const limit = ELECTRICAL_LIMITS.bytes;
    expect(jsonByteLength(sized(limit))).toBe(limit);
    expect(issue(sized(limit))).toBeNull();
    expect(issue(sized(limit + 1))).toEqual({ code: 'ELECTRICAL_TOO_LARGE', details: { bytes: limit + 1, limit } });
  });
  it('a design that is over a number already may keep it or go down, and not up', () => {
    const make = (n: number, switches = 0): Electrical => ({
      points: many(n, (i) => ({ ...points[0]!, id: `p${i}` })),
      controls: many(n, (i) => ({ id: `c${i}`, switches: i ? [] : many(switches, () => 'x'.repeat(16)), lights: [`item:${i}`] })),
    });
    const code = (from: Electrical, to: Electrical) => electricalSaveIssue(scene(from), scene(to))?.code ?? null;
    const over = make(70, 900);
    expect(code(over, over)).toBeNull();
    expect(code(over, make(69, 900))).toBeNull();
    expect(electricalSaveIssue(scene(over), scene({ ...over, points: [...over.points, { ...points[0]!, id: 'q' }] }))).toEqual({ code: 'ELECTRICAL_LIMIT', details: { what: 'points', count: 71, limit: ELECTRICAL_LIMITS.points } });
    expect(code(over, { ...over, notLights: ['item:a'] })).toBe('ELECTRICAL_LIMIT');
    // What is stored cannot be repeated without end: every entry counts, also one that is no change.
    expect(code(over, { ...over, controls: over.controls.map((c) => ({ ...c, lights: [...c.lights, ...c.lights] })) })).toBe('ELECTRICAL_LIMIT');
    expect(code(over, { ...over, controls: over.controls.map((c) => ({ ...c, switches: [...c.switches, ...c.switches] })) })).toBe('ELECTRICAL_TOO_LARGE');
  });
  it('ids that stand twice, in the points and in the controls; one id may be in both', () => {
    expect(issue({ points: [points[0]!, points[0]!], controls: [] })).toEqual({ code: 'ELECTRICAL_DUPLICATE_ID', details: { what: 'points', id: 'p1' } });
    expect(issue({ points, controls: [{ id: 'c1', switches: [], lights: [] }, { id: 'c1', switches: [], lights: [] }] })).toEqual({ code: 'ELECTRICAL_DUPLICATE_ID', details: { what: 'controls', id: 'c1' } });
    expect(issue({ points, controls: [{ id: 'p1', switches: [], lights: [] }] })).toBeNull();
  });
});

describe('PRO-V2-12 with the flag off', () => {
  const changed = (next?: Electrical, stored: Electrical | undefined = electrical) => changedElectrical(scene(stored), scene(next));
  const control = (over: object): Electrical => ({ ...electrical, controls: [{ ...electrical.controls[0]!, ...over }] });

  it('what is stored, in any order, and every part of it is no change', () => {
    expect(changed(electrical)).toBe(false);
    expect(changed(undefined)).toBe(false);
    expect(changed({ points: [...points].reverse(), controls: [...electrical.controls].reverse(), notLights: ['item:shelf'] })).toBe(false);
    expect(changed({ points: [points[1]!], controls: [], notLights: [] })).toBe(false);
    expect(changed(control({ switches: ['gone'], lights: ['later:1', 'cap:7'] }))).toBe(false);
    expect(changed(control({ switches: [], lights: [] }))).toBe(false);
    expect(changedElectrical(scene(control({ outside: true })), scene(control({})))).toBe(false);
  });
  it('anything new or different is one', () => {
    for (const patch of [{ id: 'p3' }, { kind: 'TV' }, { along: 1.206 }, { height: 0.401 }, { on: { wallId: 'w1' } }, { existing: true as const }])
      expect(changed({ ...electrical, points: [{ ...points[0]!, ...patch }] }), JSON.stringify(patch)).toBe(true);
    for (const patch of [{ id: 'c3' }, { outside: true }, { switches: ['p1'] }, { lights: ['item:lamp', 'item:other'] }]) expect(changed(control(patch)), JSON.stringify(patch)).toBe(true);
    // A light that another control had is new to this one.
    expect(changed({ ...electrical, controls: [{ id: 'c2', switches: [], lights: ['item:lamp'] }] })).toBe(true);
    expect(changed({ ...electrical, notLights: ['item:shelf', 'item:lamp'] })).toBe(true);
    expect(changedElectrical(scene(), scene(electrical))).toBe(true);
  });
});

describe('PRO-V2-12 an empty field', () => {
  it('is taken out; everything else is the same scene', () => {
    const empty = scene({ points: [], controls: [], notLights: [] });
    expect(withoutEmptyElectrical(empty)).toEqual(emptyScene('room'));
    expect(withoutEmptyElectrical(empty)).not.toHaveProperty('electrical');
    const filled = scene({ points: [], controls: [], notLights: ['item:a'] });
    expect(withoutEmptyElectrical(filled)).toBe(filled);
  });
});

const item = (id: string, over: Partial<PlacedItem> = {}): PlacedItem =>
  PlacedItemSchema.parse({ id, productId: 'box', assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR', ...over });

describe('PRO-V2-12 a copy for somebody else', () => {
  const edits = [{ capturedId: '7', replacedByItemId: 'new-lamp' }, { capturedId: '8', replacedByItemId: 'not-there' }, { capturedId: '9', hidden: true }];
  const source = scene({
    points,
    controls: [{ id: 'c1', switches: ['p2'], outside: true, lights: ['cap:7', 'item:lamp', 'cap:8', 'cap:10', 'dz:line', 'later:1'] }, { id: 'c2', switches: ['p1'], lights: ['cap:9'] }, { id: 'c3', switches: [], lights: ['item:new-lamp', 'cap:7'] }],
    notLights: ['cap:9', 'cap:7', 'item:shelf'],
  }, { items: [item('new-lamp'), item('lamp')], capturedEdits: edits });

  it('a scanned light becomes the product that replaced it, else it goes; points, switches and the other links stay', () => {
    expect(electricalForCopy(source).electrical).toEqual({
      points,
      controls: [{ id: 'c1', switches: ['p2'], outside: true, lights: ['item:new-lamp', 'item:lamp', 'dz:line', 'later:1'] }, { id: 'c2', switches: ['p1'], lights: [] }, { id: 'c3', switches: [], lights: ['item:new-lamp'] }],
      notLights: ['item:new-lamp', 'item:shelf'],
    });
    expect(JSON.stringify(source.electrical)).toContain('cap:8');
  });
  it('leaves a scene without such references alone, and no empty field behind', () => {
    const none = scene({ points, controls: [] });
    expect(electricalForCopy(none)).toBe(none);
    expect(electricalForCopy(scene())).not.toHaveProperty('electrical');
    expect(electricalForCopy(scene({ points: [], controls: [], notLights: ['cap:9'] }))).not.toHaveProperty('electrical');
  });
  it('drops a reference that would be too long to be read again', () => {
    const id = 'x'.repeat(70);
    const copy = electricalForCopy(scene({ points, controls: [{ id: 'c', switches: [], lights: ['cap:7'] }] }, { items: [item(id)], capturedEdits: [{ capturedId: '7', replacedByItemId: id }] }));
    expect(copy.electrical?.controls[0]?.lights).toEqual([]);
    expect(SceneDocumentSchema.safeParse(copy).success).toBe(true);
  });
});

describe('PRO-V2-12 everything that writes a scene keeps the points', () => {
  const room = RoomDocumentSchema.parse({
    schemaVersion: 1, source: 'CONFIGURATOR_POLYGON', originClass: 'C', floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]], ceilingHeight: 2.7,
    walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }], openings: [{ id: 'o', wallIndex: 1, type: 'WINDOW', width: 1, height: 1.2, sillHeight: 0.9, offset: 1 }],
  });
  const dims = new Map<string, ProductDims>([
    ['box', { productId: 'box', width: 0.4, depth: 0.4, height: 0.6, anchorType: 'FLOOR' }],
    ['base', { productId: 'base', width: 0.6, depth: 0.56, height: 0.72, anchorType: 'FLOOR' }],
    ['shelf', { productId: 'shelf', width: 0.4, depth: 0.2, height: 0.4, anchorType: 'WALL' }],
    ['lamp', { productId: 'lamp', width: 0.4, depth: 0.4, height: 0.4, anchorType: 'CEILING' }],
  ]);
  const products = Object.fromEntries(dims);
  const start = scene(electrical, {
    items: [
      item('sofa'), item('shelf', { productId: 'shelf', anchor: 'WALL', wallIndex: 0, position: { x: 2.5, y: 1.2, z: 0.1 } }), item('lamp', { productId: 'lamp', anchor: 'CEILING', position: { x: 2, y: 2.3, z: 2 } }),
      item('m1', { productId: 'base', runId: 'r1', runOffset: 0, config: { templateRev: 1, width: 0.6, height: 0.72, depth: 0.56, options: {} }, position: { x: 4, y: 0, z: 3 } }),
      item('ext', { productId: 'external:0a8f3f0e-6a0b-7c1d-8e2f-000000000001', external: { kind: 'GENERAL', width: 1, depth: 1, height: 1 } }),
    ],
    kitchenRuns: [KitchenRunSchema.parse({ id: 'r1', kind: 'BASE', wall: { wallId: 'w2' } })],
    designZones: SceneDocumentSchema.parse({ ...emptyScene('room'), designZones: [{ id: 'z', kind: 'FLOOR_ZONE', polygon: [[1.001, 1], [2, 1], [2, 2]], finish: { key: 'floor/oak-light' } }] }).designZones!,
    openings: [{ openingId: 'o' }],
  });
  const wide = { ...room, floorPolygon: [[0, 0], [6, 0], [6, 4], [0, 4]] as [number, number][], ceilingHeight: 2.5 };
  const withOpening = () => {
    const added = addDesignWallOpening(room, start, { type: 'WINDOW', wallId: 'w0', along: 3, width: 0.8 } as never, { newId: () => 'zo' } as never);
    if (!added.ok) throw new Error(added.issue.code);
    return added;
  };

  const writers: Record<string, () => SceneDocument> = {
    'the 1 cm snap of the layer': () => withSnappedLayer(start, room.floorPolygon, room.walls),
    'run poses': () => applyRunPoses(room, start, dims, templates()),
    'the filter of a share': () => filterSceneItems(start, (i) => i.id !== 'sofa'),
    'the size of off-platform items': () => stampExternalItems(start, start, new Map([['external:0a8f3f0e-6a0b-7c1d-8e2f-000000000001', { kind: 'GENERAL', width: 2, depth: 1, height: 1 }]])),
    'a changed outline': () => reprojectWallItems(room, wide, start, dims),
    'a lower ceiling': () => keepHangingDrops(room, wide, start, products as never),
    'loading under another room': () => adaptForLoad({ ...wide, ceilingHeight: 2.4 }, start, dims),
    'a window that went away': () => reconcileOpeningBindings(room, { ...room, openings: [] }, start, dims).scene,
    'a finish for the whole home': () => { const r = applyHomeDesignOp(start, { kind: 'SET_FLOOR', value: { key: 'floor/tile-grey' } }, { allowColorHex: false }); if (!r.ok) throw new Error(r.code); return r.scene; },
    'a designed window': () => withOpening().scene,
    'the designed window taken away': () => { const added = withOpening(); return removeDesignWallOpening(added.scene, added.openingId); },
    'the layout solver': () => solveLayout({ room, scene: start, products: dims, fixtures: new Map(), requests: [{ itemId: 'new', productId: 'box', variantId: null, assetVersion: 1, anchor: 'FLOOR' }], relations: { items: [{ item: 'new' }] } }).scene,
  };
  it.each(Object.keys(writers))('%s', (name) => {
    const next = writers[name]!();
    expect(next).not.toBe(start);
    expect(next.electrical).toEqual(electrical);
  });
});
