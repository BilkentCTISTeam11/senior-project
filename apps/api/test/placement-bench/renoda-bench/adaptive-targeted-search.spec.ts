import { destinationOffsets, layoutUnreachableOpenings, type SpatialDestination } from '@keyif/scene-engine';
import { emptyScene, RoomDocumentSchema, type PlacedItem, type RoomStructure, type SceneDocument } from '@keyif/scene-schema';
import { afterEach, expect, it, vi } from 'vitest';
import { World, uuid, type WorldProduct } from '../../../src/ai/propose/__fixtures__/world';
import { graphEntitiesOf } from '../../../src/ai/propose/relation-graph';
import {
  EXECUTOR_ADAPTIVE_MAX_CANDIDATES, EXECUTOR_ADAPTIVE_MAX_PROBES, EXECUTOR_MAX_CANDIDATES,
  runTargetedExecutor, type ExecutorArgs, type ExecutorTrace,
} from '../../../src/ai/propose/targeted-executor';
import { SCENE_SPECS } from '../../live/renoda-intent-cases';
import { footprintGap, poseOfItem, type Size, type Vec2 } from './geometry';
import { build, execute, outcomeOf, type Built, type Run } from './harness';

afterEach(() => vi.unstubAllEnvs());

const DISTANCE_TOLERANCE_M = 0.015;
type Move = Pick<Parameters<typeof execute>[0], 'brief' | 'userRequest' | 'reference'> & {
  target: string;
  clause: SpatialDestination;
};

function incidentRoom(): Built {
  const built = build('living');
  const templates = new Map(built.scene.items.map(item => [item.id, item]));
  const items = SCENE_SPECS.living2.items.map(({ id, product, x, z, rotationY = 0 }) => {
    const templateId = `${product}-1`;
    built.sizes[id] = built.sizes[templateId]!;
    return { ...templates.get(templateId)!, id, position: { x, y: 0, z }, rotationY };
  });
  return { ...built, scene: { ...built.scene, items } };
}

function runMove(built: Built, { target, clause, ...request }: Move) {
  return execute({
    ...request,
    world: built.world,
    scene: built.scene,
    moveItemIds: [target],
    canonical: [clause],
    executor: 'on',
    hierarchical: 'off',
    relations: () => { throw new Error('Unexpected relations call for a canonical move'); },
  });
}

function hardCheck(run: Run) {
  const event = run.events.find(event => event.phase === 'hard-check');
  expect(event?.finalScene).toBeDefined();
  const trace = event?.targetedExecutor as ExecutorTrace | undefined;
  expect(trace).toMatchObject({ mode: 'on', eligible: true });
  expect(trace?.candidates).toBeGreaterThan(0);
  expect(trace?.candidates).toBeLessThanOrEqual(EXECUTOR_MAX_CANDIDATES);
  expect(run.aiCalls).toEqual([]);
  return event!.finalScene!;
}

function itemOf(scene: SceneDocument, id: string) {
  return scene.items.find(item => item.id === id)!;
}

function moveTo(scene: SceneDocument, id: string, [x, z]: Vec2): SceneDocument {
  return {
    ...scene,
    items: scene.items.map(item => item.id === id ? { ...item, position: { ...item.position, x, z } } : item),
  };
}

function expectLocks(before: SceneDocument, after: SceneDocument, target: string) {
  expect(after.items.map(item => item.id).sort()).toEqual(before.items.map(item => item.id).sort());
  expect(after.items.filter(item => item.id !== target)).toEqual(before.items.filter(item => item.id !== target));
  expect(itemOf(after, target).rotationY).toBe(itemOf(before, target).rotationY);
}

function gap(built: Built, scene: SceneDocument, target: string, reference: string) {
  return footprintGap(poseOfItem(itemOf(scene, target)), built.sizes[target]!,
    poseOfItem(itemOf(scene, reference)), built.sizes[reference]!);
}

async function safety(built: Built, candidate: SceneDocument) {
  const { validation, dims } = await built.world.catalog.evaluate(built.scene.roomId, candidate, built.scene);
  return {
    blocks: validation.issues.filter(issue => issue.severity === 'BLOCK').map(({ code, itemIds }) => ({ code, itemIds })),
    unreachable: layoutUnreachableOpenings({ room: built.world.room, products: dims }, candidate),
  };
}

type DistanceMove = Move & { reference: string; clause: Extract<SpatialDestination, { kind: 'distance' }> };

function distanceMove(target: string, reference: string, distanceM: number, brief: string): DistanceMove {
  return { target, reference, brief, userRequest: brief, clause: { kind: 'distance', referenceId: reference, distanceM } };
}

const incidentDistance = distanceMove('chair-2', 'sofa-1', 1.5,
  'Put the armchair nearest the door 1.5 metres away from the sofa.');
const incidentUnsafe = {
  blocks: [{ code: 'DOOR_SWING', itemIds: ['chair-2'] }],
  unreachable: ['window'],
};

// Frozen executable replay s15-safety-probe-exact.jsonl, chat-distance-1.5m:en.
it('proves the focused 1.5 m incident misses an independently verified safe exact pose', async () => {
  const built = incidentRoom();
  const { scene, world } = built;
  const { target, reference, clause } = incidentDistance;
  const item = itemOf(scene, target);
  const { dims } = await world.catalog.evaluate(scene.roomId, scene, scene);
  const offsets = destinationOffsets({
    room: world.room,
    products: dims,
    baseline: scene,
    completeness: { required: new Set([target]), optional: new Map() },
    targetRelations: [{ item: target, destination: [clause] }],
  }, item);

  expect(await safety(built, scene)).toEqual(incidentUnsafe);
  expect(offsets.length).toBeGreaterThan(0);
  for (const [dx, dz] of offsets) {
    const candidate = moveTo(scene, target, [item.position.x + dx, item.position.z + dz]);
    expect((await safety(built, candidate)).blocks).toContainEqual({ code: 'ROOM_BOUNDARY', itemIds: [target] });
  }

  const witness = moveTo(scene, target, [3.5333293172693816, 4.48]);
  expectLocks(scene, witness, target);
  expect(gap(built, witness, target, reference)).toBeCloseTo(1.5, 8);
  expect(await safety(built, witness)).toEqual({ blocks: [], unreachable: [] });
});

async function expectSafeDistance(built: Built, move: DistanceMove) {
  const before = structuredClone(built.scene);
  const run = await runMove(built, move);
  expect(run.thrown).toBeUndefined();
  expect(outcomeOf(run)).toBe('satisfied');
  hardCheck(run);
  const final = run.out!.scene;
  expect(built.scene).toEqual(before);
  expectLocks(before, final, move.target);
  expect(Math.abs(gap(built, final, move.target, move.reference) - move.clause.distanceM)).toBeLessThanOrEqual(DISTANCE_TOLERANCE_M);
  expect(await safety(built, final)).toEqual({ blocks: [], unreachable: [] });
  return final;
}

it('finds a save-safe exact 1.5 m placement through the production targeted executor', async () => {
  await expectSafeDistance(incidentRoom(), incidentDistance);
});

async function directArgs(built: Built, move: DistanceMove): Promise<ExecutorArgs> {
  const { scene, world } = built;
  const { dims } = await world.catalog.evaluate(scene.roomId, scene, scene);
  const scope = new Set([move.target]);
  const locked = new Set(scene.items.filter(i => i.id !== move.target).map(i => i.id));
  return {
    room: world.room, products: dims, baseline: scene,
    intent: { mode: 'targeted', scopeIds: scope, lockedIds: locked, baseline: scene, referenceId: move.reference },
    policy: { scopeMode: 'targeted', scope, locked, baseline: 'fallbackOnly', requireChange: true, preserveSatisfiedEdges: false,
      targeted: { ids: scope, referenceId: move.reference, implicitNear: false } },
    entities: graphEntitiesOf(scene, []),
    completeness: { required: scope, optional: new Map() },
    targets: [move.target], clauses: [move.clause],
  };
}

it('repeats a deterministic repair within the ray and geometry budgets', async () => {
  const args = await directArgs(incidentRoom(), incidentDistance);
  const first = runTargetedExecutor(args);
  const next = runTargetedExecutor(args);
  expect(first.adaptive.status).toBe('found');
  expect(first.adaptive.probes).toBeGreaterThan(0);
  expect(first.adaptive.probes).toBeLessThanOrEqual(EXECUTOR_ADAPTIVE_MAX_PROBES);
  expect(first.adaptive.validated).toBeLessThanOrEqual(EXECUTOR_ADAPTIVE_MAX_CANDIDATES);
  expect(first.candidates).toBeLessThanOrEqual(EXECUTOR_MAX_CANDIDATES);
  expect(next.adaptive).toEqual(first.adaptive);
  expect(next.result.scene).toEqual(first.result.scene);
});

it('reports deadline and budget exhaustion separately from a geometric impossibility bound', async () => {
  const args = await directArgs(incidentRoom(), incidentDistance);
  let checks = 0;
  const deadline = runTargetedExecutor({ ...args, timeLeftMs: () => ++checks < 15 ? 1 : 0 });
  expect(deadline.adaptive.status).toBe('deadline');
  expect(deadline.candidates).toBeLessThan(EXECUTOR_MAX_CANDIDATES);
  // This metric is below the room diagonal, but the sampled rays cannot achieve it with these footprints.
  const tight = fixture(rectangle(3, 3), [
    { id: 'moved', at: [1, 1], size: { width: 0.5, depth: 0.5 } },
    { id: 'reference', at: [2, 2], size: { width: 0.5, depth: 0.5 } },
  ]);
  const tightArgs = await directArgs(tight, distanceMove('moved', 'reference', 3, 'Move it 3 m away.'));
  const bounded = runTargetedExecutor({ ...tightArgs, maxCandidates: 2 });
  expect(bounded.candidates).toBeLessThanOrEqual(2);
  expect(bounded.adaptive.status).toBe('not_found');
  expect(bounded.adaptive.probes).toBeGreaterThan(0);
  const impossible = runTargetedExecutor({ ...args, clauses: [{ ...incidentDistance.clause, distanceM: 30 }] });
  expect(impossible.adaptive).toEqual({ status: 'infeasible', probes: 0, validated: 0 });
});

it.each<Move>([
  {
    target: 'chair-1', reference: 'sofa-1', brief: "TV'ye en yakın berjeri kanepeye yaklaştır",
    userRequest: "TV'ye en yakın berjeri kanepeye yaklaştır.",
    clause: { kind: 'closer', referenceId: 'sofa-1', amount: 'default' },
  },
  {
    target: 'table-1', brief: 'Orta sehpayı 10 cm kuzeye kaydır; berjerler yerinde kalsın.',
    userRequest: 'Berjerler yerinde kalsın. Orta sehpayı 10 cm kuzeye kaydır.',
    clause: { kind: 'displacement', direction: 'north', frame: 'world', distanceM: 0.1 },
  },
])('rejects the original unsafe $clause.kind move of $target and preserves every lock', async move => {
  const built = incidentRoom();
  const original = structuredClone(built.scene);
  const run = await runMove(built, move);

  expect(run.out).toBeUndefined();
  expect(run.thrown).toBe('AiProposalFailedException:{"reason":"SAVE_RULES","stage":"VALIDATION","issueCodes":["DOOR_SWING"],"unreachable":1}');
  const attempted = hardCheck(run);
  expectLocks(original, attempted, move.target);
  expect(await safety(built, attempted)).toEqual(incidentUnsafe);
  expect(built.scene).toEqual(original);
});

interface FixtureItem {
  id: string;
  at: Vec2;
  size: Size;
  category?: string;
  rotationY?: number;
}

function fixture(polygon: Vec2[], entries: FixtureItem[], structures: RoomStructure[] = []): Built {
  const room = RoomDocumentSchema.parse({
    schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', ceilingHeight: 2.8,
    floorPolygon: polygon, openings: [], structures,
  });
  const world = new World(room);
  const sizes: Built['sizes'] = {};
  const items = entries.map(({ id, at: [x, z], size, category = 'sehpa', rotationY = 0 }, index): PlacedItem => {
    const product: WorldProduct = {
      id: uuid(950 + index), name: id, category, kind: 'OBJECT', price: 1000,
      dims: [size.width, size.depth, 0.8], anchor: 'FLOOR', allowed: ['FLOOR'], assetVersion: 2,
    };
    world.products.push(product);
    world.byId.set(product.id, product);
    sizes[id] = size;
    return { id, productId: product.id, variantId: null, assetVersion: 2, position: { x, y: 0, z }, rotationY, anchor: 'FLOOR', origin: 'MANUAL' };
  });
  return { world, sizes, scene: { ...emptyScene(uuid(1)), items } };
}

const rectangle = (width: number, depth: number): Vec2[] => [[0, 0], [width, 0], [width, depth], [0, depth]];
const sample = (target: Vec2, reference: Vec2): FixtureItem[] => [
  { id: 'moved', at: target, size: { width: 0.71, depth: 0.53 }, rotationY: 0.31 },
  { id: 'reference', at: reference, size: { width: 1.43, depth: 0.82 }, rotationY: -0.27, category: 'kanepe' },
];

it.each<{
  name: string;
  polygon: Vec2[];
  entries: FixtureItem[];
  distance: number;
  safeRay: Vec2;
  blocker: string;
  structures?: RoomStructure[];
}>([
  {
    name: 'unseen room and rotated footprint dimensions',
    polygon: rectangle(6.37, 4.91),
    entries: sample([0.8, 2.31], [2.04, 2.31]),
    distance: 1.73, safeRay: [1, 0], blocker: 'ROOM_BOUNDARY',
  },
  {
    name: 'a concave room with the direct ray crossing its notch',
    polygon: [[0, 0], [5.4, 0], [5.4, 2.4], [3.1, 2.4], [3.1, 6.1], [0, 6.1]],
    entries: sample([3.75, 1.91], [2, 1.15]),
    distance: 2.68, safeRay: [0, 1], blocker: 'ROOM_BOUNDARY',
  },
  {
    name: 'a structural obstacle and locked furniture',
    polygon: rectangle(7.31, 6.14),
    entries: [
      ...sample([4, 2.5], [2.4, 2.5]),
      { id: 'cabinet', at: [4.9, 4.4], size: { width: 1.2, depth: 1.27 }, category: 'kitaplik' },
    ],
    structures: [{ id: 'column', kind: 'COLUMN', shape: 'RECT', x: 5.6, z: 2.5, width: 1.2, depth: 1.27, rotationY: 0 }],
    distance: 2.19, safeRay: [0, 1], blocker: 'STRUCTURE_COLLISION',
  },
])('finds a safe exact distance with $name', async ({ polygon, entries, distance, safeRay, blocker, structures }) => {
  const built = fixture(polygon, entries, structures);
  const move = distanceMove('moved', 'reference', distance, `Move the item ${distance} m away from the reference.`);
  const target = itemOf(built.scene, move.target).position;
  const reference = itemOf(built.scene, move.reference).position;

  // Solve the gap on each ray with the bench's independent rectangle measurement.
  const exactOnRay = ([dx, dz]: Vec2) => {
    const length = Math.hypot(dx, dz);
    const at = (r: number) => moveTo(built.scene, move.target, [reference.x + r * dx / length, reference.z + r * dz / length]);
    let low = 0;
    let high = distance + 3;
    for (let step = 0; step < 32; step++) {
      const radius = (low + high) / 2;
      if (gap(built, at(radius), move.target, move.reference) < distance) low = radius;
      else high = radius;
    }
    const exact = at(high);
    expect(gap(built, exact, move.target, move.reference)).toBeCloseTo(distance, 8);
    return exact;
  };

  expect(await safety(built, built.scene)).toEqual({ blocks: [], unreachable: [] });
  const direct = exactOnRay([target.x - reference.x, target.z - reference.z]);
  expect((await safety(built, direct)).blocks.map(issue => issue.code)).toContain(blocker);
  const witness = exactOnRay(safeRay);
  expect(await safety(built, witness)).toEqual({ blocks: [], unreachable: [] });

  const final = await expectSafeDistance(built, move);
  if (structures) expect(gap(built, final, move.target, 'cabinet')).toBeGreaterThan(0);
});
