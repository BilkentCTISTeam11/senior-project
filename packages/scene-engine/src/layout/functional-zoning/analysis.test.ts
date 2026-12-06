import type { PlacedItem, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { expect, it } from 'vitest';
import { assessDesignKnowledge } from '../design-knowledge/assessment';
import { buildRelationGraph } from '../graph/graph';
import { entityOf, fullIntent } from '../graph/kit.fixture';
import { analyzeFunctionalZoning, type FunctionalZoningOptions } from './analysis';
import { ZONING_BENCHMARK_PRODUCTS, ZONING_BENCHMARK_SCENARIOS } from './benchmark/corpus';
import type { RouteProbe } from './circulation';
import { SPATIAL_KNOWLEDGE_V1 } from './knowledge';

const products = new Map(ZONING_BENCHMARK_PRODUCTS.map((p) => [p.productId, p]));
const openFixture = ZONING_BENCHMARK_SCENARIOS.find((row) => row.id === 'route-missing-evidence')!;
const blank = openFixture.variants[0]!.scene;
const room = openFixture.room;
const through: RouteProbe = { id: 'through', from: { kind: 'opening', id: 'entry', point: [3, 0.48] },
  to: { kind: 'opening', id: 'back-window', point: [3, 4.52] }, widthM: 0.68 };
const query = (room: RoomDocument, scene: SceneDocument, options?: FunctionalZoningOptions) => {
  const graph = buildRelationGraph({ products, baseline: scene, entities: scene.items.map(entityOf), relations: [],
    intent: fullIntent(scene.items.map(({ id }) => id)) });
  return { graph, report: analyzeFunctionalZoning({ room, scene, products, graph, options }) };
};
const across = (room: RoomDocument, scene: SceneDocument, headroomM?: number) =>
  query(room, scene, { circulation: { automatic: false, probes: [through], headroomM } }).report.circulation.connections[0]!;
const tallEntrance = (source: RoomDocument): RoomDocument => ({ ...source, openings: source.openings.map((opening) =>
  opening.type === 'DOOR' ? { ...opening, height: 2.65 } : opening) });

it('records a sampled bottleneck and rejects an interior cut despite an open local doorway', () => {
  const scenario = ZONING_BENCHMARK_SCENARIOS.find((row) => row.id === 'narrow-bottleneck')!;
  const scene = scenario.variants[0]!.scene;
  const { report } = query(scenario.room, scene, { circulation: { automatic: false,
    probes: [through, { ...through, id: 'narrow', widthM: 0.44 }] } });
  const [wide, narrow] = report.circulation.connections;
  expect(wide?.finding.status).toBe('violated');
  expect(narrow?.finding.status).toBe('satisfied');
  expect(wide?.bottleneckM).toEqual({ connectedAtM: 0.44, failedAtM: 0.6 });
  expect(report.circulation.openings.find(({ openingId }) => openingId === 'entry')?.checks[0]?.status).toBe('satisfied');
});

it('requires the exact local throat for a named opening instead of snapping beyond its blocker', () => {
  const first = ZONING_BENCHMARK_SCENARIOS[0]!.variants[0]!.scene.items[0]!;
  const blocker = { ...first, position: { x: 3, y: 0, z: 0.05 } };
  const result = across(room, { ...blank, items: [blocker] });
  expect(result.finding.status).toBe('violated');
  expect(result.attempts.find(({ widthM }) => widthM === 0.68)).toMatchObject({ reason: 'endpoints_blocked' });
  const exactPoint: RouteProbe = { ...through, from: { kind: 'point', id: 'beside-wall', point: [0.301, 1.3] }, widthM: 0.64 };
  const snapped = query(room, blank, { circulation: { automatic: false, probes: [exactPoint] } }).report.circulation.connections[0]!;
  expect(snapped.finding.status).toBe('violated');
});

it('keeps horizontal and vertical clearance distinct and includes a supported overhang only in the height band', () => {
  const hanging = tallEntrance(ZONING_BENCHMARK_SCENARIOS.find((row) => row.id === 'route-under-hanging-partition')!.room);
  expect(across(hanging, blank).finding.status).toBe('satisfied');
  expect(across(hanging, blank, 1.8).finding.status).toBe('satisfied');
  expect(across(hanging, blank, 2.6).finding.status).toBe('violated');
  const base = ZONING_BENCHMARK_SCENARIOS[0]!.variants[0]!.scene.items[0]!;
  const low: PlacedItem = { ...base, id: 'overhang', anchor: 'SURFACE', parentItemId: 'stand', position: { x: 2, y: 0.5, z: 2.5 } };
  const right: PlacedItem = { ...low, id: 'right-overhang', parentItemId: 'right-stand', position: { x: 4.25, y: 0.5, z: 2.5 } };
  // A solid divider and the two guests leave no body-height route. The two small supports do leave a floor route.
  const partition = { ...hanging.structures![0]!, x: 0.5, width: 1, drop: undefined };
  const support: PlacedItem = { ...base, id: 'stand', productId: 'chair', position: { x: 2, y: 0, z: 2.5 } };
  const rightSupport: PlacedItem = { ...support, id: 'right-stand', position: { x: 4.25, y: 0, z: 2.5 } };
  const withOverhang = { ...blank, items: [support, rightSupport, low, right] };
  const target = { ...room, structures: [partition] };
  expect(across(target, withOverhang).finding.status).toBe('satisfied');
  expect(across(target, withOverhang, 1.8).finding.status).toBe('violated');
});

it('reuses interior wall apertures for routes through a known doorway', () => {
  const divided = tallEntrance(ZONING_BENCHMARK_SCENARIOS.find((row) => row.id === 'disconnected-activity-areas')!.room);
  const doorway = { id: 'middle', structureId: divided.structures![0]!.id, type: 'DOOR' as const,
    offset: 2.45, width: 0.9, height: 2.05, sillHeight: 0, swing: 'NONE' as const };
  expect(across(divided, blank).finding.status).toBe('violated');
  const withDoor = { ...divided, structureOpenings: [doorway] };
  expect(across(withDoor, blank, 1.8).finding.status).toBe('satisfied');
  expect(across(withDoor, blank, 2.2).finding.status).toBe('violated');
  const fixed = { ...doorway, type: 'WINDOW' as const, kind: 'FIXED_GLAZING' as const };
  expect(across({ ...divided, structureOpenings: [fixed] }, blank, 1.8).finding.status).toBe('violated');
});

it('checks nominal door height and leaves a non-flat vertical profile unmeasurable', () => {
  const low = { ...room, openings: room.openings.map((opening) => opening.type === 'DOOR' ? { ...opening, height: 0.95 } : opening) };
  expect(across(low, blank, 1.8).attempts.find(({ widthM }) => widthM === 0.68)).toMatchObject({ connected: false, reason: 'aperture' });
  const framed = { ...room, ceilingFrame: { width: 1, elevation: 1 } };
  expect(across(framed, blank, 1.8).finding).toMatchObject({ status: 'unmeasurable', reason: 'profile_unknown' });
  expect(across(framed, blank).finding.status).toBe('satisfied');
});

it('retains a known raster obstruction with incomplete furniture metadata but never certifies an optimistic path', () => {
  const blocked = ZONING_BENCHMARK_SCENARIOS[0]!.variants[1]!.scene;
  const mystery = { ...blocked.items[0]!, id: 'mystery', productId: 'missing', position: { x: 5.4, y: 0, z: 4.2 } };
  expect(across(room, { ...blocked, items: [...blocked.items, mystery] }).finding.status).toBe('violated');
  expect(across(room, { ...blank, items: [mystery] }).finding).toMatchObject({ status: 'unmeasurable', reason: 'missing_geometry' });
});

it('never claims that a horizontal approach proves sill or handle access', () => {
  const missingSill = { ...room, openings: room.openings.map((opening) => opening.type === 'WINDOW'
    ? { ...opening, sillHeight: NaN } : opening) };
  const { report } = query(missingSill, blank);
  const row = report.circulation.openings.find(({ openingId }) => openingId === 'back-window')!;
  expect(row.checks.map(({ ruleId, status, measurement }) => [ruleId, status, measurement?.value])).toEqual([
    ['opening:approach', 'satisfied', 0],
    ['window:sill-band', 'unmeasurable', undefined],
    ['window:operation', 'unmeasurable', undefined],
  ]);
});

it('does not mutate inputs or the existing hard opening-access result and creates advisory-only evidence', () => {
  expect(SPATIAL_KNOWLEDGE_V1).toMatchObject({ version: 'spatial-v1', hash: '94fea5fe', baseHash: '67fe2476' });
  const scene = ZONING_BENCHMARK_SCENARIOS[0]!.variants[1]!.scene;
  const { graph, report } = query(room, scene);
  const before = JSON.stringify({ room, scene, graph });
  const v1 = assessDesignKnowledge(graph, scene, { room, products });
  expect(analyzeFunctionalZoning({ room, scene, graph, products })).toEqual(report);
  expect(JSON.stringify({ room, scene, graph })).toBe(before);
  expect(assessDesignKnowledge(graph, scene, { room, products })).toEqual(v1);
  expect(report.suggestionEvidence).toContainEqual(expect.objectContaining({ ruleId: 'route:connection', requiresApproval: true }));
  expect(report).not.toHaveProperty('score');
});
