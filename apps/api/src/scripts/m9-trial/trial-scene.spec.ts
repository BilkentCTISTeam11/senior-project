import { describe, expect, it } from 'vitest';
import {
  RoomDocumentSchema,
  SceneDocumentSchema,
  type RoomDocument,
  type SceneDocument,
} from '@keyif/scene-schema';
import { effectiveCapturedObjects } from '@keyif/scene-engine';
import {
  buildPlacedItem,
  blockedObjects,
  hangTrialCurtain,
  isCurtainCapture,
  buildTrialScene,
  chosenCandidate,
  replaceRefusal,
  validateTrialScene,
  withReplacement,
  type PlanGroup,
  type PlanObject,
  type TrialPlan,
  type TrialProduct,
} from './trial-scene';
import { parseArgs, parseEnv, renderTable } from './cli';

const ROOM_ID = '00000000-0000-4000-8000-0000000000aa';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const captured = (n: number, over: Record<string, unknown> = {}) => ({
  id: uuid(n),
  category: 'seating.chair',
  width: 0.5,
  depth: 0.6,
  height: 0.9,
  position: { x: 1 + n * 0.8, y: 0, z: 1.5 },
  rotationY: 0,
  visible: true,
  userCorrected: false,
  ...over,
});

const room: RoomDocument = RoomDocumentSchema.parse({
  schemaVersion: 1,
  source: 'CAPTURE',
  originClass: 'A',
  floorPolygon: [
    [0, 0],
    [8, 0],
    [8, 5],
    [0, 5],
  ],
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [
    captured(1),
    captured(2),
    captured(3),
    captured(4, {
      category: 'lighting.chandelier',
      anchor: 'CEILING',
      position: { x: 4, y: 2, z: 2.5 },
    }),
    captured(5, {
      category: 'decor.wall_art',
      anchor: 'WALL',
      width: 0.8,
      depth: 0.05,
      height: 0.6,
      position: { x: 4, y: 1.5, z: 0.03 },
    }),
    captured(6, { category: 'kitchen.base_cabinet', width: 0.6, depth: 0.6, height: 0.9 }),
    captured(7, { category: 'decor.plant', width: 0.4, depth: 0.4, height: 1 }),
    captured(8, { category: 'structure.wall', role: 'structure' }),
  ],
  raisedAreas: [],
  ceilingAreas: [],
});

const baseScene = (over: Partial<SceneDocument> = {}): SceneDocument =>
  SceneDocumentSchema.parse({ schemaVersion: 1, roomId: ROOM_ID, items: [], ...over });

const product = (id: string, over: Partial<TrialProduct> = {}): TrialProduct => ({
  id,
  name: `Product ${id}`,
  width: 0.5,
  depth: 0.55,
  height: 0.95,
  anchorType: 'FLOOR',
  fixtureType: 'NONE',
  categorySlug: 'sandalye',
  asset: {
    version: 3,
    glbUrl: 'https://assets.example/x.glb',
    boundsWidth: 0.5,
    boundsDepth: 0.55,
    boundsHeight: 0.95,
  },
  ...over,
});

const CHAIR = product('11111111-1111-4111-8111-111111111111');
const LAMP = product('22222222-2222-4222-8222-222222222222', {
  anchorType: 'CEILING',
  categorySlug: 'avize-sarkit',
  fixtureType: 'CHANDELIER',
  width: 0.6,
  depth: 0.6,
  height: 0.7,
  asset: {
    version: 1,
    glbUrl: 'https://assets.example/l.glb',
    boundsWidth: 0.6,
    boundsDepth: 0.6,
    boundsHeight: 0.7,
  },
});
const ART = product('33333333-3333-4333-8333-333333333333', {
  anchorType: 'WALL',
  categorySlug: 'tablo',
  fixtureType: 'NONE',
  width: 0.8,
  depth: 0.04,
  height: 0.6,
  asset: {
    version: 1,
    glbUrl: 'https://assets.example/a.glb',
    boundsWidth: 0.8,
    boundsDepth: 0.04,
    boundsHeight: 0.6,
  },
});
const products = new Map([CHAIR, LAMP, ART].map((p) => [p.id, p]));

const candidate = (p: TrialProduct, extra: Record<string, unknown> = {}) => ({
  product_id: p.id,
  name: p.name,
  components: extra,
});
const obj = (n: number, over: Partial<PlanObject> = {}): PlanObject => ({
  object: `o${n}`,
  object_id: uuid(n),
  category: 'seating.chair',
  path: 'B',
  b_decision: 'benzer',
  group: 'G1',
  group_size: 1,
  ...over,
});
const plan = (objects: PlanObject[], groups: PlanGroup[]): TrialPlan => ({
  version: 1,
  room_id: ROOM_ID,
  objects,
  groups,
});
const group = (id: string, members: number[], p: TrialProduct, decision = 'benzer'): PlanGroup => ({
  id,
  category: 'x',
  members: members.map((n) => `o${n}`),
  member_ids: members.map(uuid),
  b_decision: decision,
  candidates: [candidate(p) as never],
});

let counter = 0;
const ids = () => `item-${++counter}`;
const build = (p: TrialPlan, scene = baseScene(), opts = {}) =>
  buildTrialScene({ room, scene, plan: p, products, options: { newId: ids, ...opts } });

describe('group fan-out', () => {
  it('places the group product at every member and records a replacement for each', () => {
    counter = 0;
    const p = plan(
      [obj(1, { group_size: 3 }), obj(2, { group_size: 3 }), obj(3, { group_size: 3 })],
      [group('G1', [1, 2, 3], CHAIR)],
    );
    const out = build(p);
    expect(out.added).toBe(3);
    expect(out.scene.items.map((i) => i.productId)).toEqual([CHAIR.id, CHAIR.id, CHAIR.id]);
    expect(out.scene.items.map((i) => i.id)).toEqual(['item-1', 'item-2', 'item-3']);
    // Each item stands at its own captured object (clamped inside the room only).
    expect(out.scene.items.map((i) => i.position.x)).toEqual(
      room.capturedObjects.slice(0, 3).map((o) => o.position.x),
    );
    expect(out.scene.capturedEdits).toEqual([
      { capturedId: uuid(1), replacedByItemId: 'item-1' },
      { capturedId: uuid(2), replacedByItemId: 'item-2' },
      { capturedId: uuid(3), replacedByItemId: 'item-3' },
    ]);
    expect(
      out.rows.every((r) => r.status === 'replaced' && r.scale === 1 && r.productId === CHAIR.id),
    ).toBe(true);
    // The editor's own read now hides the three boxes.
    expect(effectiveCapturedObjects(room, out.scene).map((o) => o.id)).not.toContain(uuid(1));
  });

  it('uses the group rank-1 product even if a member lists another top-3', () => {
    counter = 0;
    const other = obj(2, { group_size: 2, top3: [candidate(LAMP) as never] });
    const out = build(plan([obj(1, { group_size: 2 }), other], [group('G1', [1, 2], CHAIR)]));
    expect(out.scene.items.map((i) => i.productId)).toEqual([CHAIR.id, CHAIR.id]);
  });
});

describe('capturedEdits merge', () => {
  it('keeps an existing move on a replaced object and edits on other objects', () => {
    counter = 0;
    const move = { dx: 0.3, dz: -0.2, dRotationY: 0 };
    const scene = baseScene({
      capturedEdits: [
        { capturedId: uuid(1), move },
        { capturedId: uuid(2), hidden: true },
      ],
    });
    const out = build(plan([obj(1)], [group('G1', [1], CHAIR)]), scene);
    const edits = out.scene.capturedEdits!;
    expect(edits.find((e) => e.capturedId === uuid(1))).toEqual({
      capturedId: uuid(1),
      move,
      replacedByItemId: 'item-1',
    });
    expect(edits.find((e) => e.capturedId === uuid(2))).toEqual({
      capturedId: uuid(2),
      hidden: true,
    });
    expect(edits).toHaveLength(2);
    // The replacement stands where the moved object stood (the editor replaces the effective object).
    expect(out.scene.items[0]!.position.x).toBeCloseTo(
      room.capturedObjects[0]!.position.x + 0.3,
      6,
    );
    expect(out.scene.items[0]!.position.z).toBeCloseTo(1.5 - 0.2, 6);
  });

  it('does not mutate the source scene and appends after existing items', () => {
    counter = 0;
    const scene = baseScene({
      items: [
        {
          id: 'old',
          productId: CHAIR.id,
          variantId: null,
          assetVersion: 1,
          position: { x: 7, y: 0, z: 4 },
          rotationY: 0,
          anchor: 'FLOOR',
          origin: 'MANUAL',
        },
      ],
    });
    const snapshot = JSON.stringify(scene);
    const out = build(plan([obj(1)], [group('G1', [1], CHAIR)]), scene);
    expect(JSON.stringify(scene)).toBe(snapshot);
    expect(out.scene.items.map((i) => i.id)).toEqual(['old', 'item-1']);
  });

  it('withReplacement merges instead of replacing an edit', () => {
    const scene = baseScene({ capturedEdits: [{ capturedId: 'a', hidden: true }] });
    expect(withReplacement(scene, 'a', 'i').capturedEdits).toEqual([
      { capturedId: 'a', hidden: true, replacedByItemId: 'i' },
    ]);
  });
});

describe('skips', () => {
  it('leaves A-candidates, keep-box objects and excluded ones untouched, with a reason', () => {
    counter = 0;
    const p = plan(
      [
        obj(1),
        obj(2, { path: 'A-candidate', category: 'kitchen.base_cabinet', group: 'G2' }),
        obj(3, {
          path: 'keep-box',
          b_decision: 'keep-box',
          path_reason: 'size does not fit',
          group: 'G3',
        }),
        obj(7, { category: 'decor.plant', group: 'G1' }),
      ],
      [group('G1', [1, 7], CHAIR), group('G2', [2], CHAIR), group('G3', [3], CHAIR, 'keep-box')],
    );
    const out = build(p, baseScene(), { exclude: new Set(['o7']) });
    expect(out.rows.map((r) => [r.status, r.reason.split(':')[0]])).toEqual([
      ['replaced', ''],
      ['skipped', 'A-candidate'],
      ['skipped', 'keep-box'],
      ['skipped', 'excluded by --exclude'],
    ]);
    expect(out.scene.items).toHaveLength(1);
    expect(out.scene.capturedEdits).toHaveLength(1);
  });

  it('skips a missing product, a product without a model, a wrong anchor and a non-replaceable object', () => {
    counter = 0;
    const NOGLB = product('44444444-4444-4444-8444-444444444444', { asset: null });
    const p = plan(
      [
        obj(1, { group: 'GM' }),
        obj(2, { group: 'GN' }),
        obj(4, { category: 'lighting.chandelier', group: 'GA' }),
        obj(8, { category: 'structure.wall', group: 'GS' }),
      ],
      [
        group('GM', [1], product('99999999-9999-4999-8999-999999999999')),
        group('GN', [2], NOGLB),
        group('GA', [4], CHAIR),
        group('GS', [8], CHAIR),
      ],
    );
    const withNoGlb = new Map(products).set(NOGLB.id, NOGLB);
    const out = buildTrialScene({
      room,
      scene: baseScene(),
      plan: p,
      products: withNoGlb,
      options: { newId: ids },
    });
    expect(out.rows.map((r) => r.reason)).toEqual([
      expect.stringContaining('not returned by the catalogue'),
      expect.stringContaining('no 3D model'),
      expect.stringContaining('does not allow anchor CEILING'),
      expect.stringContaining('not replaceable'),
    ]);
    expect(out.added).toBe(0);
    expect(out.scene).toEqual(baseScene());
  });

  it('does not replace an object that is already replaced', () => {
    counter = 0;
    const first = build(plan([obj(1)], [group('G1', [1], CHAIR)]));
    expect(replaceRefusal(room, first.scene, uuid(1), CHAIR)).toContain('not replaceable');
  });

  it('chosenCandidate explains each path', () => {
    const groups = new Map([['G1', group('G1', [1], CHAIR)]]);
    expect(chosenCandidate(obj(1), groups)).toHaveProperty('candidate');
    expect(chosenCandidate(obj(1, { group: 'nope' }), groups)).toHaveProperty('reason');
    expect(chosenCandidate(obj(1, { path: 'A-candidate' }), groups)).toEqual({
      reason: expect.stringContaining('A-candidate'),
    });
  });
});

describe('placement (ported replaceCaptured)', () => {
  it('ceiling product hangs at the ceiling, wall product snaps to the nearest wall facing in', () => {
    counter = 0;
    const p = plan(
      [
        obj(4, { category: 'lighting.chandelier', group: 'GL' }),
        obj(5, { category: 'decor.wall_art', group: 'GW' }),
      ],
      [group('GL', [4], LAMP), group('GW', [5], ART)],
    );
    const out = build(p);
    const [lamp, art] = out.scene.items;
    expect(lamp).toMatchObject({ anchor: 'CEILING', productId: LAMP.id });
    expect(lamp!.position.y).toBeCloseTo(2.7 - 0.7, 6);
    expect(art).toMatchObject({ anchor: 'WALL', wallIndex: 0, rotationY: expect.any(Number) });
    expect(art!.position.z).toBeCloseTo(0.04 / 2, 6);
    expect(art!.position.y).toBeCloseTo(1.5, 6);
  });

  it('keeps the asset version and the scanned yaw, scale is implicit 1', () => {
    const rotated = RoomDocumentSchema.parse({
      ...room,
      capturedObjects: [captured(1, { rotationY: 1.2 })],
    });
    const item = buildPlacedItem(rotated, baseScene(), CHAIR, {
      position: rotated.capturedObjects[0]!.position,
      rotationY: 1.2,
    });
    expect(item).toMatchObject({
      assetVersion: 3,
      rotationY: 1.2,
      variantId: null,
      origin: 'MANUAL',
      anchor: 'FLOOR',
    });
    expect(item).not.toHaveProperty('scale');
  });

  it('reports the signed size error of the product against the scanned box', () => {
    counter = 0;
    const out = build(plan([obj(1)], [group('G1', [1], CHAIR)]));
    // chair 0.5 x 0.55 x 0.95 against a box 0.5 x 0.6 x 0.9
    expect(out.rows[0]!.sizeErrorPct).toEqual([0, -8.3, 5.6]);
  });

  it('flags a plan that matched with swapped width/depth', () => {
    counter = 0;
    const g = group('G1', [1], CHAIR);
    g.candidates[0]!.components = { swapped: true, height_off: true };
    const out = build(plan([obj(1)], [g]));
    expect(out.rows[0]).toMatchObject({
      planSwapped: true,
      planHeightOff: true,
      status: 'replaced',
    });
  });
});

describe('validateScene', () => {
  it('the built scene passes the schema and the engine without BLOCKs', () => {
    counter = 0;
    const out = build(
      plan(
        [obj(1, { group_size: 3 }), obj(2, { group_size: 3 }), obj(3, { group_size: 3 })],
        [group('G1', [1, 2, 3], CHAIR)],
      ),
    );
    const v = validateTrialScene(room, out.scene, products);
    expect(v.schemaOk).toBe(true);
    expect(v.blocks).toEqual([]);
    expect(v.placements).toBe(3);
  });

  it('reports overlapping replacements as WARNINGs and a broken reference as a BLOCK', () => {
    counter = 0;
    const stacked = RoomDocumentSchema.parse({
      ...room,
      capturedObjects: [captured(1), captured(2, { position: { x: 1.8, y: 0, z: 1.5 } })],
    });
    const p = plan(
      [obj(1, { group_size: 2 }), obj(2, { group_size: 2 })],
      [group('G1', [1, 2], CHAIR)],
    );
    const out = buildTrialScene({
      room: stacked,
      scene: baseScene(),
      plan: p,
      products,
      options: { newId: ids },
    });
    expect(validateTrialScene(stacked, out.scene, products).warnings.map((w) => w.code)).toContain(
      'ITEM_OVERLAP',
    );

    // A BLOCK from the engine: an item that points at a kitchen run the scene does not have.
    const broken = {
      ...out.scene,
      items: out.scene.items.map((i, n) => (n === 0 ? { ...i, runId: 'ghost-run' } : i)),
    };
    expect(validateTrialScene(stacked, broken, products).blocks.length).toBeGreaterThan(0);
  });

  it('reports a schema error for a broken scene', () => {
    const bad = {
      ...baseScene(),
      capturedEdits: [
        { capturedId: 'a', replacedByItemId: 'x' },
        { capturedId: 'b', replacedByItemId: 'x' },
      ],
    } as SceneDocument;
    expect(validateTrialScene(room, bad, products).schemaOk).toBe(false);
  });
});

describe('cli helpers', () => {
  it('parses arguments and defaults the plan path from the room', () => {
    const a = parseArgs(['--env', '/x.env', '--exclude', 'a1,b2'], '/home/u');
    expect(a).toMatchObject({ mode: 'dry-run', serverCheck: true, kitchen: false });
    expect(a.planPath).toBe(`/home/u/m9-match-data/trial/${a.roomId}/plan.json`);
    expect([...a.exclude]).toEqual(['a1', 'b2']);
    expect(parseArgs(['--env', 'e', '--apply']).mode).toBe('apply');
    expect(parseArgs(['--env', 'e', '--undo', 'abc'])).toMatchObject({
      mode: 'undo',
      undoId: 'abc',
    });
    expect(() => parseArgs([])).toThrow('--env');
    expect(() => parseArgs(['--env', 'e', '--apply', '--undo', 'x'])).toThrow('exclusive');
    expect(() => parseArgs(['--env', 'e', '--bogus'])).toThrow('unknown');
  });

  it('parses an env file without exporting anything', () => {
    expect(parseEnv('# c\nA=1\nexport B="two words"\nC=\'x\'\n\nbad')).toEqual({
      A: '1',
      B: 'two words',
      C: 'x',
    });
  });

  it('renders one table line per object', () => {
    counter = 0;
    const out = build(
      plan(
        [obj(1), obj(2, { path: 'keep-box', b_decision: 'keep-box', group: 'G2' })],
        [group('G1', [1], CHAIR), group('G2', [2], CHAIR, 'keep-box')],
      ),
    );
    const lines = renderTable(out.rows).split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain('replaced');
    expect(lines[2]).toContain('keep-box');
  });
});

describe('dropping blocked replacements', () => {
  it('traces a BLOCK item back to its object, ignores warnings, and the rebuild leaves that box', () => {
    counter = 0;
    const p = plan(
      [obj(1, { group_size: 2 }), obj(2, { group_size: 2 })],
      [group('G1', [1, 2], CHAIR)],
    );
    const first = build(p);
    const blocked = blockedObjects(first.rows, [
      { severity: 'BLOCK', code: 'VERTICAL_BOUNDARY', itemIds: ['item-2', 'someone-elses-item'] },
      { severity: 'WARNING', code: 'ITEM_OVERLAP', itemIds: ['item-1'] },
    ]);
    expect([...blocked]).toEqual([[uuid(2), 'BLOCK VERTICAL_BOUNDARY']]);
    const second = build(p, baseScene(), { drop: blocked });
    expect(second.scene.items).toHaveLength(1);
    expect(second.rows[1]).toMatchObject({
      status: 'skipped',
      reason: 'dropped: BLOCK VERTICAL_BOUNDARY',
    });
    expect(second.scene.capturedEdits).toEqual([
      { capturedId: uuid(1), replacedByItemId: expect.any(String) },
    ]);
  });
});

describe('curtain runs (planner place / merged_into)', () => {
  it('places one product at the run point and hides the other panel without a second item', () => {
    counter = 0;
    const p = plan(
      [
        obj(1, { group_size: 2, place: { x: 3.0, z: 1.5, width: 1.3 } }),
        obj(2, { group_size: 2, merged_into: uuid(1) }),
      ],
      [group('G1', [1, 2], CHAIR)],
    );
    const out = build(p);
    expect(out.added).toBe(1);
    expect(out.skipped).toBe(0);
    expect(out.scene.items).toHaveLength(1);
    expect(out.scene.items[0]!.position.x).toBeCloseTo(3.0, 6);
    expect(out.scene.capturedEdits).toEqual([
      { capturedId: uuid(1), replacedByItemId: 'item-1' },
      { capturedId: uuid(2), hidden: true },
    ]);
    expect(out.rows[1]).toMatchObject({ status: 'merged', itemId: 'item-1' });
    expect(SceneDocumentSchema.safeParse(out.scene).success).toBe(true);
  });

  it('leaves the other panel as a box when the run head was not replaced', () => {
    counter = 0;
    const p = plan(
      [
        obj(1, { group_size: 2 }),
        obj(2, { group_size: 2, merged_into: uuid(1) }),
      ],
      [group('G1', [1, 2], CHAIR)],
    );
    const out = build(p, baseScene(), { exclude: new Set(['o1']) });
    expect(out.added).toBe(0);
    expect(out.rows[1]).toMatchObject({ status: 'skipped' });
    expect(out.scene.capturedEdits ?? []).toEqual([]);
  });
});

describe('hangTrialCurtain', () => {
  const CURTAIN = product('44444444-4444-4444-8444-444444444444', {
    anchorType: 'WALL',
    categorySlug: 'perde',
    width: 1.4,
    depth: 0.12,
    height: 2.5,
    asset: { version: 1, glbUrl: 'https://assets.example/c.glb', boundsWidth: 1.4, boundsDepth: 0.12, boundsHeight: 2.5 },
  });
  const item = () => ({
    id: 'c1',
    ...buildPlacedItem(room, baseScene(), CURTAIN, { position: { x: 3, z: 0.1 }, rotationY: 0 }),
  });

  it('adds a ceiling korniş over the curtain when its wall has no window, and hangs the curtain from it', () => {
    let n = 0;
    const out = hangTrialCurtain(room, baseScene(), item(), CURTAIN, () => `r${++n}`);
    expect(out.rail).toBe('ceiling');
    expect(out.scene.curtainRails).toHaveLength(1);
    expect(out.scene.curtainRails![0]).toMatchObject({ id: 'r1', wallIndex: 0, mount: 'CEILING' });
    expect(out.item.position.y).toBeGreaterThanOrEqual(0);
    expect(out.item.position.y + 2.5).toBeLessThanOrEqual(2.7);
  });

  it('puts the rail over a window of the same wall and keeps the curtain on it (editor clamp, not re-centred)', () => {
    const withWindow = RoomDocumentSchema.parse({
      ...room,
      openings: [{ id: 'w1', type: 'WINDOW', wallIndex: 0, offset: 3.2, width: 1.2, height: 1.4, sillHeight: 0.9 }],
    });
    let n = 0;
    const out = hangTrialCurtain(withWindow, baseScene(), item(), CURTAIN, () => `r${++n}`);
    expect(out.rail).toBe('window');
    expect(out.scene.curtainRails![0]).toMatchObject({ wallIndex: 0, mount: 'WALL' });
    // rail 3.05..4.55; a 1.4 m curtain asked at 3.0 is clamped to 3.05 + 0.7
    expect(out.item.position.x).toBeCloseTo(3.75, 6);
    const again = hangTrialCurtain(withWindow, out.scene, item(), CURTAIN, () => 'unused');
    expect(again.rail).toBe('existing');
    expect(again.scene.curtainRails).toHaveLength(1);
  });
});

describe('hangTrialCurtain rails never overlap', () => {
  it('trims a new ceiling korniş at an existing rail of the same wall', () => {
    const CURTAIN = product('55555555-5555-4555-8555-555555555555', {
      anchorType: 'WALL', categorySlug: 'perde', width: 1.4, depth: 0.12, height: 2.5,
      asset: { version: 1, glbUrl: 'https://assets.example/c.glb', boundsWidth: 1.4, boundsDepth: 0.12, boundsHeight: 2.5 },
    });
    const scene = baseScene({ curtainRails: [{ id: 'old', wallIndex: 0, offset: 1.0, length: 1.5, height: 2.4, mount: 'WALL' }] });
    const item = { id: 'c2', ...buildPlacedItem(room, scene, CURTAIN, { position: { x: 3.2, z: 0.1 }, rotationY: 0 }) };
    const out = hangTrialCurtain(room, scene, item, CURTAIN, () => 'new');
    expect(out.rail).toBe('ceiling');
    const added = out.scene.curtainRails!.find((r) => r.id === 'new')!;
    expect(added.offset).toBeGreaterThanOrEqual(2.5 - 1e-9);
  });
});

describe('curtain box over a door (detector false positive)', () => {
  const CURTAIN = product('66666666-6666-4666-8666-666666666666', {
    anchorType: 'WALL', categorySlug: 'perde', width: 1.4, depth: 0.12, height: 2.5,
    asset: { version: 1, glbUrl: 'https://assets.example/c.glb', boundsWidth: 1.4, boundsDepth: 0.12, boundsHeight: 2.5 },
  });
  const curtainBox = (n: number, x: number) =>
    captured(n, {
      category: 'textiles.curtain', anchor: 'WALL', width: 1.0, depth: 0.1, height: 2.4,
      position: { x, y: 0, z: 0.05 },
    });
  const doorRoom = (xs: number[], doors: { offset: number; width: number }[]) =>
    RoomDocumentSchema.parse({
      ...room,
      openings: doors.map((d, i) => ({
        id: `d${i}`, type: 'DOOR', wallIndex: 0, offset: d.offset, width: d.width, height: 2.1, sillHeight: 0,
      })),
      capturedObjects: xs.map((x, i) => curtainBox(10 + i, x)),
    });
  const run = (r: RoomDocument, n: number) => {
    const p = plan(
      [obj(n, { category: 'textiles.curtain', group: 'GC' })],
      [group('GC', [n], CURTAIN)],
    );
    return buildTrialScene({
      room: r, scene: baseScene(), plan: p, products: new Map([[CURTAIN.id, CURTAIN]]), options: { newId: ids },
    });
  };

  it('skips a curtain box that lies mostly over an interior door and keeps the box', () => {
    const r = doorRoom([2.95], [{ offset: 2.5, width: 0.9 }]);
    const out = run(r, 10);
    expect(out.added).toBe(0);
    expect(out.rows[0]).toMatchObject({ status: 'skipped' });
    expect(out.rows[0]!.reason).toMatch(
      /^curtain box over a door \(detector false positive\): door d0 90x210 cm on wall 0 \(rule: door < 120 cm, >= 50% of the box over it\)$/,
    );
    expect(out.scene.items).toHaveLength(0);
    expect(out.scene.capturedEdits ?? []).toEqual([]);
  });

  it('applies to every capture category that maps to a curtain catalogue category, and to no other', () => {
    expect(isCurtainCapture('textiles.curtain')).toBe(true);
    expect(isCurtainCapture('textiles.curtain.sheer')).toBe(true); // a child category resolves to `perde` too
    expect(isCurtainCapture('textiles.blind')).toBe(false);
    expect(isCurtainCapture('textiles.curtain_rod')).toBe(false);
    const r = doorRoom([2.95], [{ offset: 2.5, width: 0.9 }]);
    const sheer = RoomDocumentSchema.parse({
      ...r,
      capturedObjects: r.capturedObjects.map((o) => ({ ...o, category: 'textiles.curtain.sheer' })),
    });
    const p = plan([obj(10, { category: 'textiles.curtain.sheer', group: 'GC' })], [group('GC', [10], CURTAIN)]);
    const out = buildTrialScene({
      room: sheer, scene: baseScene(), plan: p, products: new Map([[CURTAIN.id, CURTAIN]]), options: { newId: ids },
    });
    expect(out.rows[0]!.reason).toMatch(/^curtain box over a door/);
  });

  it('hangs the curtain when less than half of the box lies over the door', () => {
    // box 3.3..4.3 (clamped centre 3.8) against a door 2.5..3.4: 0.1 m of 1.0 m
    const r = doorRoom([3.8], [{ offset: 2.5, width: 0.9 }]);
    const out = run(r, 10);
    expect(out.rows[0]).toMatchObject({ status: 'replaced' });
    expect(out.scene.items).toHaveLength(1);
  });

  it('keeps the curtain on a wide (balcony) door of 1.2 m or more', () => {
    const r = doorRoom([5.65], [{ offset: 5.0, width: 1.3 }]);
    expect(run(r, 10).rows[0]).toMatchObject({ status: 'replaced' });
  });

  it('ignores a door on another wall', () => {
    const r = RoomDocumentSchema.parse({
      ...doorRoom([2.95], []),
      openings: [{ id: 'd0', type: 'DOOR', wallIndex: 1, offset: 1, width: 0.9, height: 2.1, sillHeight: 0 }],
    });
    expect(run(r, 10).rows[0]).toMatchObject({ status: 'replaced' });
  });
});
