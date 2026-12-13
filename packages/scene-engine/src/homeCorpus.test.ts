import pc from 'polygon-clipping';
import { describe, expect, it } from 'vitest';
import { rotateY, type Vec2 } from '@keyif/scene-schema';
import { homeContentsOf, homeBoxes, HOME_BOXES_MAX } from './homeBoxes';
import { homeAreaTable, areaTableToCsv, type AreaTable } from './homeAreaTable';
import { homeDollhouse, homeDollhouseRooms, homeDollhouseStairs, isDollhouseDrawable, stairMeshes, type DollhouseInput, type DollhouseSpace } from './homeDollhouse';
import { homePlan, type HomePlan } from './homePlan';
import { homeShellMeshes, homeLevelGrounds, levelOutline, upFacingArea } from './homeShell';
import { homeStairs, planStairsFor } from './homeStairs';
import { buildHomeWalk, homeWalkProbe, homeWalkSpawn, stepHomeWalk, type HomeWalk, type WalkPose } from './homeWalk';
import { isHangingWall } from './structures';
import { spaceToHome } from '@keyif/scene-schema';
import { homeVoids, spaceVoids, VOID_THRESHOLDS } from './homeVoids';
import { nestedPairs, nestedShare } from './nestedPairs';
import { BLOCK_IDENTITY, blockDraft, blockMemberPose, sessionBlocks, type BlockMember, type BlockSpaceLike } from './placementBlock';
import { homePlanDrawing, PLAN_LAYERS, type PlanDrawing } from './planDrawing';
import { planDrawingToDxf } from './planDxf';
import { classifyNesting, MERGE_MAX_OPENINGS, mergeRoomIntoZone, type MergeSide } from './roomMerge';
import { sharedWalls, SHARED_D_MAX, SHARED_D_MIN } from './sharedWalls';
import type { StairWarningCode } from './stairs';
import { structureCorners } from './structures';
import { perfBudget } from './testing/perfBudget';
import { balconies } from './envelopeBalconies';
import { buildEnvelope } from './envelopeFacade';
import { envelopeMeshes } from './envelopeMeshes';
import { buildRoofs } from './envelopeRoof';
import { buildingChecks, buildingMassing, buildingMeshes, type BuildingLevelInput, type MassingUnit } from './buildingMassing';
import { blockDoorSnap } from './blockDoorSnap';
import { placementToHome } from './placementDraft';
import { snapUnit } from './unitSnap';
import { surroundingsGroundOf, surroundingsInputFor, surroundingsLayout } from './surroundings';
import { expectedFloorArea, lcg, meshArea, unionMinusVoids } from './__fixtures__/homeOracles';
import { resolveZones, validateZones, zoneAreas } from './zones';
import { syntheticContents } from './__fixtures__/homeContentsFixture';
import { corpusHomes, homePolygon, movedHome, MOTION, type CorpusHome, type SpaceWithSession } from './__fixtures__/homeCorpus';
import { polygonArea } from './polygon';

/**
 * P3 acceptance gate 1 (docs/tasks/mobile/P3-gates.md, vision section 3.7): every home-level entry point of the engine runs on every corpus
 * home and must keep its invariants. The invariants are properties, not snapshots of numbers: areas add up, meshes are finite and
 * indexed, drawings are well formed, a rigid motion of the whole home changes nothing that is frame independent.
 *
 * One `it` per (home, invariant), so one failing home never hides the others. A case the engine does not meet today stays in the file with
 * its assertion unchanged: it is listed in `FINDINGS` (key `${homeId}:${invariant}`) with the observed numbers and runs as `it.fails`, so
 * the gate stays green while the finding is visible, and turns red the day the engine is fixed (the entry is then removed). No finding is open now.
 */
const FINDINGS: Record<string, string> = {
  // (none open: F1 stairwellOpening frame dependence and F2 the repeated stair vertex were fixed in stairwell.ts, see STAIRWELL_GRID and cleanOpeningRing)
};

const corpus = corpusHomes();
const named = (h: CorpusHome, name: string) => `${h.id}: ${name}`;
const caseOf = (h: CorpusHome, name: string, fn: () => void): void => {
  const key = `${h.id}:${name}`;
  (FINDINGS[key] !== undefined ? it.fails : it)(named(h, name), fn);
};

// ───────────────────────────── helpers ─────────────────────────────

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Every number reachable from `value` (arrays and plain objects; typed arrays, Maps and Sets are the callers' business) is finite. */
function expectAllFinite(value: unknown, path = 'value', seen = new Set<object>()): void {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`${path} is ${value}`);
    return;
  }
  if (value === null || typeof value !== 'object' || ArrayBuffer.isView(value) || seen.has(value)) return;
  seen.add(value);
  if (value instanceof Map || value instanceof Set) return;
  for (const [k, v] of Object.entries(value)) expectAllFinite(v, `${path}.${k}`, seen);
}

interface MeshLike {
  positions: Float32Array;
  indices: ArrayLike<number>;
  normals?: Float32Array;
}
const isMesh = (v: unknown): v is MeshLike => typeof v === 'object' && v !== null && (v as MeshLike).positions instanceof Float32Array && (v as MeshLike).indices !== undefined && !ArrayBuffer.isView(v);

/** Every mesh (`positions` + `indices`) anywhere in `value`, with its path. Maps and Sets (`sharedWalls.byRoom`) are skipped. */
function meshesIn(value: unknown, path = 'value', out: { path: string; mesh: MeshLike }[] = [], seen = new Set<object>()): { path: string; mesh: MeshLike }[] {
  if (value === null || typeof value !== 'object' || ArrayBuffer.isView(value) || value instanceof Map || value instanceof Set || seen.has(value)) return out;
  seen.add(value);
  if (isMesh(value)) out.push({ path, mesh: value });
  for (const [k, v] of Object.entries(value)) meshesIn(v, `${path}.${k}`, out, seen);
  return out;
}

/** No NaN, buffers a multiple of three, every index in range. Empty meshes are allowed here (the callers say which must not be). */
function expectMeshOk({ path, mesh }: { path: string; mesh: MeshLike }): void {
  const n = mesh.positions.length;
  if (n % 3 !== 0) throw new Error(`${path}: positions length ${n} is not a multiple of 3`);
  for (let i = 0; i < n; i++) if (!Number.isFinite(mesh.positions[i]!)) throw new Error(`${path}: positions[${i}] = ${mesh.positions[i]}`);
  if (mesh.normals) {
    if (mesh.normals.length !== n) throw new Error(`${path}: normals ${mesh.normals.length} vs positions ${n}`);
    for (let i = 0; i < n; i++) if (!Number.isFinite(mesh.normals[i]!)) throw new Error(`${path}: normals[${i}] = ${mesh.normals[i]}`);
  }
  if (mesh.indices.length % 3 !== 0) throw new Error(`${path}: indices length ${mesh.indices.length} is not a multiple of 3`);
  for (let i = 0; i < mesh.indices.length; i++) {
    const ix = mesh.indices[i]!;
    if (!Number.isInteger(ix) || ix < 0 || ix >= n / 3) throw new Error(`${path}: indices[${i}] = ${ix} out of range 0..${n / 3 - 1}`);
  }
}
const expectMeshesOk = (value: unknown, label: string): number => {
  const all = meshesIn(value, label);
  all.forEach(expectMeshOk);
  return all.length;
};
const nonEmpty = (m: MeshLike) => m.indices.length > 0 && m.positions.length > 0;

/** Total triangle area, m2 (3D). */
function surfaceArea(m: MeshLike): number {
  let a = 0;
  for (let i = 0; i < m.indices.length; i += 3) {
    const p = (k: number) => [m.positions[m.indices[i + k]! * 3]!, m.positions[m.indices[i + k]! * 3 + 1]!, m.positions[m.indices[i + k]! * 3 + 2]!] as const;
    const [p0, p1, p2] = [p(0), p(1), p(2)];
    const u = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
    const v = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
    a += Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!) / 2;
  }
  return a;
}
const yRange = (m: MeshLike): [number, number] => {
  let lo = Infinity, hi = -Infinity;
  for (let i = 1; i < m.positions.length; i += 3) {
    lo = Math.min(lo, m.positions[i]!);
    hi = Math.max(hi, m.positions[i]!);
  }
  return [lo, hi];
};
const sum = (xs: readonly number[]) => xs.reduce((s, x) => s + x, 0);
const sorted = (xs: readonly number[]) => [...xs].sort((a, b) => a - b);
const ringArea = (r: readonly (readonly number[])[]): number => Math.abs(sum(r.map((p, i) => p[0]! * r[(i + 1) % r.length]![1]! - r[(i + 1) % r.length]![0]! * p[1]!))) / 2;

const isOutdoor = (s: { kind: string; roomType: string | null }) => s.kind === 'OUTDOOR' || s.roomType === 'OUTDOOR';
const usable = (s: DollhouseSpace) => s.placed && !s.room.invalid && s.room.floorPolygon.length >= 3;
const levelsOf = (input: DollhouseInput) => input.levels.map((l) => l.id);

/** Memoise per input object (the corpus is immutable here). */
const memo = <T>(fn: (input: DollhouseInput) => T): ((input: DollhouseInput) => T) => {
  const cache = new WeakMap<DollhouseInput, T>();
  return (input) => {
    if (!cache.has(input)) cache.set(input, fn(input));
    return cache.get(input)!;
  };
};
const table = memo((i) => homeAreaTable(i));
const plans = memo((i) => Object.fromEntries(levelsOf(i).map((l) => [l, homePlan(i, l)])) as Record<string, HomePlan>);
const stairsOf = memo((i) => homeStairs(i, (sp) => isDollhouseDrawable(sp, i.levels)));
const voidsOf = memo((i) => spaceVoids(i));
const shared = memo((i) => sharedWalls(i));
const roomsCtx = memo((i) => homeDollhouseRooms(i));
const dollhouse = memo((i) => homeDollhouse(i));
const dollhouseShared = memo((i) => homeDollhouse(i, { sharedWalls: shared(i) }));
const shell = memo((i) => homeShellMeshes(i));
const grounds = memo((i) => homeLevelGrounds(i, shell(i)));
const drawings = memo((i) => ({ ...Object.fromEntries(levelsOf(i).map((l) => [l, homePlanDrawing(i, l, { homeName: 'Ev' })])), all: homePlanDrawing(i, null, { homeName: 'Ev' }) }) as Record<string, PlanDrawing>);
const boxesOf = memo((i) => {
  const ctx = roomsCtx(i);
  const contents = syntheticContents(ctx, 6, 7);
  return { ctx, contents, boxes: homeBoxes(ctx, contents) };
});
const homeRingOf = (s: DollhouseSpace): Vec2[] => homePolygon(s);

/** What is wrong with the stairwell opening of a linear stair: more than one ring, a spike (an edge that runs back over the one before it). */
function stairwellProblems(input: DollhouseInput): string[] {
  const out: string[] = [];
  for (const st of homeStairs(input, (sp) => isDollhouseDrawable(sp, input.levels))) {
    if (!st.layout || !st.params || st.layout.radial) continue;
    if (st.stairwell.length !== 1) out.push(`${st.connectionId}: ${st.stairwell.length} rings (${st.stairwell.map((r) => r.length).join(' + ')} vertices), a linear stair has one opening`);
    for (const ring of st.stairwell) {
      let spikes = 0;
      ring.forEach((p, i) => {
        const a = ring[(i + ring.length - 1) % ring.length]!, b = ring[(i + 1) % ring.length]!;
        const u = [p[0] - a[0], p[1] - a[1]], v = [b[0] - p[0], b[1] - p[1]];
        const lu = Math.hypot(u[0]!, u[1]!), lv = Math.hypot(v[0]!, v[1]!);
        if (lu > 1e-6 && lv > 1e-6 && (u[0]! * v[0]! + u[1]! * v[1]!) / (lu * lv) < -0.999) spikes++;
      });
      if (spikes > 0) out.push(`${st.connectionId}: ${spikes} spike vertices (the outline runs back over itself) in a ring of ${ring.length} vertices`);
    }
  }
  return out;
}

/** Vertices that lie on the straight line between their neighbours (redundant). */
const collinearVertices = (ring: readonly (readonly number[])[]): number =>
  ring.filter((p, i) => {
    const a = ring[(i + ring.length - 1) % ring.length]!, b = ring[(i + 1) % ring.length]!;
    const u = [p[0]! - a[0]!, p[1]! - a[1]!], v = [b[0]! - p[0]!, b[1]! - p[1]!];
    const lu = Math.hypot(u[0]!, u[1]!), lv = Math.hypot(v[0]!, v[1]!);
    return lu > 1e-9 && lv > 1e-9 && Math.abs(u[0]! * v[1]! - u[1]! * v[0]!) / (lu * lv) < 1e-6 && u[0]! * v[0]! + u[1]! * v[1]! > 0;
  }).length;

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value as object)) deepFreeze(v);
  }
  return value;
}

// ───────────────────────────── DXF parser (the helper of planExport.test.ts) ─────────────────────────────

type Rec = { type: string; g: [number, string][] };
function parseDxf(dxf: string): Map<string, Rec[]> {
  const lines = dxf.split('\n');
  const sections = new Map<string, Rec[]>();
  let cur: Rec[] | null = null, rec: Rec | null = null;
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i]), val = lines[i + 1]!;
    if (code === 0 && val === 'SECTION') { rec = { type: 'SECTION', g: [] }; continue; }
    if (rec?.type === 'SECTION' && code === 2) { cur = []; sections.set(val, cur); rec = null; continue; }
    if (code === 0) { if (val === 'ENDSEC' || val === 'EOF') { rec = null; continue; } rec = { type: val, g: [] }; cur?.push(rec); continue; }
    rec?.g.push([code, val]);
  }
  return sections;
}
const gv = (r: Rec, code: number) => r.g.find((x) => x[0] === code)?.[1];
const polyOf = (r: Rec): Vec2[] => { const pts: Vec2[] = []; r.g.forEach(([c, v], i) => { if (c === 10) pts.push([Number(v), Number(r.g[i + 1]![1])]); }); return pts; };

// ───────────────────────────── the corpus is what it says it is ─────────────────────────────

describe('the home corpus', () => {
  it('has the fourteen homes of the gate (the eight of the first review and the six of review 2)', () => {
    expect(corpus.map((h) => h.id)).toEqual(['a-evim', 'b-evim-merged', 'c-flat31', 'd-open-plan-l', 'e-duplex', 'f-villa', 'g-unplaced-invalid', 'h-stress17', 'i-void-two-uppers', 'j-stair-and-gallery', 'k-unequal-uppers', 'l-three-storey-void', 'm-clockwise-nest', 'n-small-lowest-level']);
  });
});

for (const home of corpus) {
  const base = home.input;
  const moved = movedHome(base);

  describe(`${home.id}: ${home.title}`, () => {
    // Every invariant below runs on the home as it is AND on the rigidly moved copy (cases of the copy are tagged `moved: `).
    for (const [tag, input] of [['', base], ['moved: ', moved]] as const) {
    // ───────── fixture shape ─────────
    caseOf(home, `${tag}the home has what the corpus entry says`, () => {
      expect(input.spaces.length).toBe(home.expect.rooms);
      expect(input.spaces.filter((s) => s.placed).length).toBe(home.expect.placed);
      expect(homeStairs(input).filter((s) => s.layout).length).toBe(home.expect.stairs);
      expect(voidsOf(input).voids.length).toBeGreaterThanOrEqual(home.expect.galleryVoids);
      expect(nestedPairs(input).length).toBe(home.expect.nestedPairs);
      expect(input.spaces.filter((s) => (s.room.zones?.length ?? 0) > 0).length).toBe(home.expect.zonedRooms);
      expect(sessionBlocks(input.spaces as unknown as BlockSpaceLike[]).length).toBe(home.expect.pendingBlocks);
    });

    // ───────── homePlan ─────────
    caseOf(home, `${tag}homePlan: every placed room has a polygon and a finite area; bounds are finite and contain the rooms`, () => {
      for (const level of input.levels) {
        const plan = plans(input)[level.id]!;
        expectAllFinite(plan, `plan ${level.id}`);
        for (const s of input.spaces.filter((x) => x.levelId === level.id)) {
          const r = plan.rooms.find((x) => x.spaceId === s.id);
          expect(r, `room ${s.id} is in the plan of ${level.id}`).toBeDefined();
          if (s.room.invalid || s.room.floorPolygon.length < 3) {
            expect(r!.polygon, `${s.id} is invalid: no polygon`).toEqual([]);
            expect(r!.area).toBe(0);
            continue;
          }
          expect(r!.polygon.length, `${s.id} polygon`).toBeGreaterThanOrEqual(3);
          expect(r!.labelPoint).not.toBeNull();
          expect(r!.area).toBeGreaterThan(0);
          expect(r!.area).toBeCloseTo(polygonArea(s.room.floorPolygon as Vec2[]), 6); // independent: the local polygon's own area
          expect(r!.netArea).toBeGreaterThan(0);
          expect(r!.netArea).toBeLessThanOrEqual(r!.area + 1e-9);
        }
        const placed = plan.rooms.filter((r) => r.placed && !r.invalid && r.polygon.length >= 3);
        if (placed.length > 0) {
          expect(plan.bounds, `bounds of ${level.id}`).not.toBeNull();
          const b = plan.bounds!;
          for (const r of placed) for (const p of r.polygon) {
            expect(p[0]).toBeGreaterThanOrEqual(b.minX - 1e-9);
            expect(p[0]).toBeLessThanOrEqual(b.maxX + 1e-9);
            expect(p[1]).toBeGreaterThanOrEqual(b.minZ - 1e-9);
            expect(p[1]).toBeLessThanOrEqual(b.maxZ + 1e-9);
          }
          expect(plan.extent).not.toBeNull();
        } else {
          expect(plan.bounds).toBeNull();
        }
        for (const d of plan.doors) {
          expect(d.width).toBeGreaterThan(0);
          expect(Math.hypot(d.inward[0], d.inward[1])).toBeCloseTo(1, 6);
          if (d.host === 'outer') {
            // A door of a room wall lies on that wall (independent check: distance of its centre to the room's own home-frame outline).
            const ring = homeRingOf(input.spaces.find((x) => x.id === d.spaceId)!);
            const dist = Math.min(...ring.map((p, i) => {
              const q = ring[(i + 1) % ring.length]!;
              const l2 = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2;
              const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((d.centre[0] - p[0]) * (q[0] - p[0]) + (d.centre[1] - p[1]) * (q[1] - p[1])) / l2));
              return Math.hypot(d.centre[0] - (p[0] + t * (q[0] - p[0])), d.centre[1] - (p[1] + t * (q[1] - p[1])));
            }));
            expect(dist, `door ${d.openingId} of ${d.spaceId} on its wall`).toBeLessThan(1e-6);
          }
        }
        for (const c of plan.columns) expect(ringArea(c.polygon)).toBeGreaterThan(0);
        // The unplaced strip lies to the right of the placed bounds and its rooms do not overlap each other.
        const strip = plan.rooms.filter((r) => !r.placed && r.polygon.length >= 3);
        if (strip.length > 0 && plan.bounds) for (const r of strip) for (const p of r.polygon) expect(p[0], `strip room ${r.name}`).toBeGreaterThanOrEqual(plan.bounds.maxX + 1 - 1e-9);
        for (let i = 0; i < strip.length; i++) for (let j = i + 1; j < strip.length; j++) {
          expect(nestedShare(strip[i]!.polygon, strip[j]!.polygon), `strip rooms ${strip[i]!.name} / ${strip[j]!.name}`).toBe(0);
        }
      }
    });

    // ───────── homeAreaTable ─────────
    caseOf(home, `${tag}homeAreaTable: rows' counted areas add up to the subtotals; total = INDOOR + CIRCULATION; total <= sum of net areas`, () => {
      const t: AreaTable = table(input);
      expectAllFinite(t.total);
      for (const g of t.groups) expect(Math.abs(g.subtotal - sum(g.rows.map((r) => r.countedArea))), `subtotal ${g.key}`).toBeLessThanOrEqual(0.0051);
      const sub = (k: string) => t.groups.find((g) => g.key === k)!.subtotal;
      expect(Math.abs(t.total - (sub('INDOOR') + sub('CIRCULATION')))).toBeLessThanOrEqual(0.0051);
      for (const r of t.rows) {
        expect(r.countedArea, `${r.name}`).toBeGreaterThanOrEqual(0);
        if (!r.counted || r.nested) expect(r.countedArea, `${r.name} is not counted`).toBe(0);
        if (!r.placed) expect(r.number).toBeNull();
        expect(r.countedArea).toBeLessThanOrEqual(r.netArea + 1e-9);
      }
      const netSum = sum(t.rows.filter((r) => r.counted && r.group !== 'OUTDOOR').map((r) => r.netArea));
      expect(t.total).toBeLessThanOrEqual(netSum + 0.0051);
      expect(t.placedCount).toBe(input.spaces.filter((s) => s.placed && usable(s)).length);
      expect(areaTableToCsv(t)).not.toMatch(/NaN|Infinity/);
    });

    caseOf(home, `${tag}homeAreaTable: the total equals the union of the counted floors minus the stairwell and gallery cuts (0.05 m2)`, () => {
      const t = table(input);
      const nested = new Set(t.rows.filter((r) => r.nested).map((r) => r.spaceId));
      let expected = 0;
      for (const level of input.levels) {
        const floors = input.spaces.filter((s) => s.levelId === level.id && usable(s) && !isOutdoor(s));
        if (floors.length === 0) continue;
        const rings = floors.map((s) => [homeRingOf(s).map((p) => [p[0], p[1]] as [number, number])] as [[number, number][]]);
        let region = pc.union(rings[0]!, ...rings.slice(1));
        // The holes of this level's floor, from the stairs and the voids themselves (not from the table's own columns).
        const holes: pc.Geom[] = [];
        for (const st of stairsOf(input)) if (st.upperLevelId === level.id) for (const r of st.stairwell) holes.push([[r.map((p) => [p[0], p[1]] as [number, number])]] as pc.Geom);
        for (const v of voidsOf(input).voids) if (v.levelId === level.id) for (const c of v.cuts) for (const r of c.rings) holes.push([[r.map((p) => [p[0], p[1]] as [number, number])]] as pc.Geom);
        if (holes.length > 0) region = pc.difference(region, holes[0]!, ...holes.slice(1)) as typeof region;
        const regionArea = sum(region.map((poly) => poly.reduce((a, ring, i) => a + (i === 0 ? 1 : -1) * ringArea(ring), 0)));
        // Standing structures (columns, walls) of the rooms that are not nested under a larger one come off their room, as `netArea` says.
        let structures = 0;
        for (const s of floors) {
          if (nested.has(s.id)) continue;
          const standing = s.room.structures.filter((st) => !(st.kind === 'WALL' && st.drop !== undefined));
          if (standing.length === 0) continue;
          // One structure at a time (the corpus has no overlapping structures): the part of its footprint inside the floor.
          const parts = standing.map((st) => pc.intersection([[(s.room.floorPolygon as Vec2[]).map((p) => [p[0], p[1]] as [number, number])]], [[structureCorners(st).map((p) => [p[0], p[1]] as [number, number])]]));
          structures += sum(parts.map((mp) => sum(mp.map((poly) => poly.reduce((a, ring, i) => a + (i === 0 ? 1 : -1) * ringArea(ring), 0)))));
        }
        expected += regionArea - structures;
      }
      expect(Math.abs(t.total - expected), `table total ${t.total} vs independent union ${expected.toFixed(3)}`).toBeLessThanOrEqual(0.05);
    });

    caseOf(home, `${tag}zones: zoneAreas partitions the net area; the table sub-rows add up to the scanned net area`, () => {
      const t = table(input);
      for (const s of input.spaces) {
        if (!usable(s) || (s.room.zones?.length ?? 0) === 0) continue;
        const v = validateZones(s.room.floorPolygon as Vec2[], s.room.zones!);
        expect(v.ok, `zones of ${s.id} validate`).toBe(true);
        // The plan and the table read the validated zones (polygons snapped to 1 mm), so compare against those.
        const a = zoneAreas({ floorPolygon: s.room.floorPolygon as Vec2[], structures: s.room.structures as never, zones: (v as { zones: never }).zones });
        expect(sum(a.zones.map((z) => z.area)) + a.remainder).toBeCloseTo(a.net, 6);
        for (const z of a.zones) expect(z.area).toBeGreaterThan(0);
        expect(a.remainder).toBeGreaterThanOrEqual(0);
        const row = t.rows.find((r) => r.spaceId === s.id)!;
        expect(row.zoneRows, `zone rows of ${s.id}`).toBeDefined();
        expect(Math.abs(sum(row.zoneRows!.map((z) => z.area)) - row.netAreaScan)).toBeLessThanOrEqual(0.0051);
        const pr = plans(input)[s.levelId]!.rooms.find((r) => r.spaceId === s.id)!;
        expect(pr.zones.length).toBe(s.room.zones!.length);
        expect(sum(pr.zones.map((z) => z.area))).toBeCloseTo(sum(a.zones.map((z) => z.area)), 6);
      }
    });

    // ───────── homePlanDrawing + planDrawingToDxf ─────────
    caseOf(home, `${tag}homePlanDrawing: finite, layers declared, closed outlines have three points, room areas match their outlines`, () => {
      const declared = new Set(PLAN_LAYERS.map((l) => l.name));
      for (const [key, d] of Object.entries(drawings(input))) {
        expectAllFinite(d.entities, `drawing ${key} entities`);
        for (const e of d.entities) {
          expect(declared.has(e.layer), `layer ${e.layer} of a ${e.kind} (${key})`).toBe(true);
          if (e.kind === 'polyline' && e.closed) expect(e.points.length).toBeGreaterThanOrEqual(3);

        }
        for (const r of d.rooms) {
          const mm = r.polygon.map((p) => [p[0] / 1000, p[1] / 1000] as Vec2);
          expect(Math.abs(ringArea(mm) - r.area), `room ${r.number} (${key})`).toBeLessThanOrEqual(0.01);
        }
        const blocks = new Set(d.blocks.map((b) => b.name));
        for (const e of d.entities) if (e.kind === 'insert') expect(blocks.has(e.block), `block ${e.block}`).toBe(true);
      }
    });

    caseOf(home, `${tag}homePlanDrawing: no polyline repeats a vertex (consecutive vertices at least 1 micrometre apart)`, () => {
      for (const [key, d] of Object.entries(drawings(input))) {
        for (const e of d.entities) {
          if (e.kind !== 'polyline') continue;
          e.points.forEach((p, i) => {
            const q = e.points[(i + 1) % e.points.length]!;
            if (i + 1 < e.points.length || e.closed) expect(Math.hypot(q[0] - p[0], q[1] - p[1]), `${e.layer} polyline has a repeated vertex at ${i} of ${e.points.length} (${key})`).toBeGreaterThan(1e-3);
          });
        }
      }
    });

    caseOf(home, `${tag}planDrawingToDxf: parses, every layer and linetype is declared, closed polylines are closed, handles are unique`, () => {
      for (const [key, d] of Object.entries(drawings(input))) {
        const dxf = planDrawingToDxf(d);
        expect(dxf, `dxf ${key}`).not.toMatch(/NaN|Infinity|undefined/);
        const sec = parseDxf(dxf);
        expect([...sec.keys()]).toEqual(['HEADER', 'TABLES', 'BLOCKS', 'ENTITIES', 'OBJECTS']);
        const layers = new Set(sec.get('TABLES')!.filter((r) => r.type === 'LAYER').map((r) => gv(r, 2)!));
        const ltypes = new Set(sec.get('TABLES')!.filter((r) => r.type === 'LTYPE').map((r) => gv(r, 2)!));
        const blocks = new Set(sec.get('BLOCKS')!.filter((r) => r.type === 'BLOCK').map((r) => gv(r, 2)!));
        for (const l of PLAN_LAYERS) expect(layers.has(l.name), `layer ${l.name} declared`).toBe(true);
        for (const r of sec.get('ENTITIES')!) {
          expect(layers.has(gv(r, 8)!), `${r.type} layer ${gv(r, 8)} (${key})`).toBe(true);
          const lt = gv(r, 6);
          if (lt !== undefined) expect(ltypes.has(lt) || lt === 'BYLAYER' || lt === 'BYBLOCK', `${r.type} linetype ${lt}`).toBe(true);
          if (r.type === 'INSERT') expect(blocks.has(gv(r, 2)!), `insert of ${gv(r, 2)}`).toBe(true);
          if (r.type === 'LWPOLYLINE') {
            const pts = polyOf(r);
            expect(pts.length).toBe(Number(gv(r, 90)));
            if ((Number(gv(r, 70)) & 1) === 1) {
              expect(pts.length).toBeGreaterThanOrEqual(3);
              expect(pts[0], 'a closed polyline does not repeat its first vertex').not.toEqual(pts[pts.length - 1]);
            }
          }
        }
        const lines = dxf.split('\n');
        const seedAt = lines.indexOf('$HANDSEED');
        const seed = parseInt(lines[seedAt + 2]!, 16);
        const handles: string[] = [];
        for (let i = 0; i + 1 < lines.length; i += 2) if (lines[i] === '5' || lines[i] === '105') handles.push(lines[i + 1]!);
        const body = handles.filter((_, i) => i !== handles.indexOf(lines[seedAt + 2]!));
        expect(new Set(body).size, `handles of ${key} are unique`).toBe(body.length);
        for (const h of body) expect(parseInt(h, 16)).toBeLessThan(seed);
      }
    });

    // ───────── dollhouse ─────────
    caseOf(home, `${tag}homeDollhouseRooms: every drawable room is built, meshes are finite and indexed, floors and walls are not empty`, () => {
      const ctx = roomsCtx(input);
      const drawable = input.spaces.filter((s) => isDollhouseDrawable(s, input.levels));
      expect(ctx.rooms.map((r) => r.spaceId).sort(), 'no drawable room was silently skipped').toEqual(drawable.map((s) => s.id).sort());
      expect(ctx.spaces.length).toBe(ctx.rooms.length);
      expect(expectMeshesOk(ctx.rooms, 'rooms')).toBeGreaterThan(0);
      expectAllFinite(ctx.bounds);
      for (const r of ctx.rooms) {
        expect(nonEmpty(r.parts.floor), `floor of ${r.spaceId}`).toBe(true);
        expect(r.parts.walls.length, `walls of ${r.spaceId}`).toBeGreaterThan(0);
        expect(r.parts.walls.some((w) => nonEmpty(w)), `a wall mesh of ${r.spaceId}`).toBe(true);
      }
      if (drawable.length > 0) expect(ctx.bounds).not.toBeNull();
    });

    caseOf(home, `${tag}homeDollhouse / homeDollhouseStairs: no NaN, valid indices, every stair with a layout has a mesh, rooms keep their floors`, () => {
      for (const dh of [dollhouse(input), dollhouseShared(input)]) {
        expect(expectMeshesOk(dh, 'dollhouse')).toBeGreaterThan(0);
        expectAllFinite(dh.bounds);
        expect(dh.rooms.length).toBe(roomsCtx(input).rooms.length);
        for (const r of dh.rooms) expect(nonEmpty(r.parts.floor), `floor of ${r.spaceId} after the cuts`).toBe(true);
        const laidOut = stairsOf(input).filter((s) => s.layout && s.params);
        expect(dh.stairs.map((s) => s.connectionId).sort(), 'no stair mesh was silently dropped').toEqual(laidOut.map((s) => s.connectionId).sort());
        for (const s of dh.stairs) expect(nonEmpty(s.mesh), `stair ${s.connectionId}`).toBe(true);
      }
      const split = homeDollhouseStairs(input, roomsCtx(input), { voids: voidsOf(input).voids });
      expect(split.stairs.length).toBe(dollhouse(input).stairs.length);
    });

    // ───────── shell and grounds ─────────
    caseOf(home, `${tag}homeShellMeshes / homeLevelGrounds: finite, valid indices, one shell per level with a room, no approximate fallback`, () => {
      const sh = shell(input);
      expectMeshesOk(sh, 'shell');
      expectAllFinite(sh.triangles);
      expect(sh.unplaced).toBe(input.spaces.filter((s) => !s.placed).length);
      const withRooms = new Set(input.spaces.filter((s) => isDollhouseDrawable(s, input.levels)).map((s) => s.levelId));
      expect(sh.levels.map((l) => l.levelId).sort()).toEqual([...withRooms].sort());
      for (const l of sh.levels) {
        expect(l.approximate, `shell of ${l.levelId} fell back to an approximation`).toBe(false);
        const hasIndoor = input.spaces.some((s) => s.levelId === l.levelId && isDollhouseDrawable(s, input.levels) && !isOutdoor(s));
        if (hasIndoor) {
          expect(l.closed.length, `closed outline of ${l.levelId}`).toBeGreaterThan(0);
          // The cap is the level's roof where nothing stands over it (`capRegion`): a level wholly under the next one has none, by design.
          expect(nonEmpty(l.cap), `cap of ${l.levelId}`).toBe(l.capRegion.length > 0);
        }
        expect(l.capTopY).toBeGreaterThan(l.capBottomY);
      }
      // The closed outline of a level covers every indoor room of it (what is left of the rooms outside the shell is nothing but noise).
      for (const l of sh.levels) {
        const rooms = input.spaces.filter((x) => x.levelId === l.levelId && isDollhouseDrawable(x, input.levels) && !isOutdoor(x) && Math.abs(polygonArea(x.room.floorPolygon as Vec2[])) > 0.01);
        if (rooms.length === 0 || l.closed.length === 0) continue;
        const rings = rooms.map((x) => [homeRingOf(x).map((p) => [p[0], p[1]] as [number, number])] as [[number, number][]]);
        const union = pc.union(rings[0]!, ...rings.slice(1));
        const closed = l.closed.map((poly) => poly.map((r) => r.map((p) => [p[0], p[1]] as [number, number]))) as pc.MultiPolygon;
        const left = pc.difference(union, closed);
        const leftArea = sum(left.map((poly) => poly.reduce((a, ring, i) => a + (i === 0 ? 1 : -1) * ringArea(ring), 0)));
        expect(leftArea, `${leftArea.toFixed(3)} m2 of the rooms of ${l.levelId} lie outside its shell`).toBeLessThan(0.05);
      }
      const g = grounds(input);
      expectMeshesOk(g, 'grounds');
      for (const gr of g) {
        expect(nonEmpty(gr.plate), `ground plate ${gr.levelId}`).toBe(true);
        expect(nonEmpty(gr.occluder), `ground occluder ${gr.levelId}`).toBe(true);
      }
      expect(g.length).toBeLessThanOrEqual(sh.levels.length);
    });

    // ───────── shared walls, nested pairs ─────────
    caseOf(home, `${tag}sharedWalls: bodies are sane (finite, 5..30 cm, a height, known rooms), intervals point at their bodies`, () => {
      const sw = shared(input);
      expectMeshesOk(sw.bodies, 'bodies');
      expectAllFinite(sw.bodies, 'bodies');
      expectAllFinite(sw.notes, 'notes');
      const ids = new Set(sw.bodies.map((b) => b.id));
      expect(ids.size).toBe(sw.bodies.length);
      const byId = new Map(input.spaces.map((s) => [s.id, s]));
      for (const b of sw.bodies) {
        expect(b.thickness).toBeGreaterThanOrEqual(SHARED_D_MIN - 1e-9);
        expect(b.thickness).toBeLessThanOrEqual(SHARED_D_MAX + 1e-9);
        expect(b.yMax).toBeGreaterThan(b.yMin);
        expect(b.u1).toBeGreaterThan(b.u0);
        expect(b.a.spaceId).not.toBe(b.b.spaceId);
        for (const side of [b.a, b.b]) {
          const s = byId.get(side.spaceId);
          expect(s, `room ${side.spaceId}`).toBeDefined();
          expect(side.wallIndex).toBeLessThan(s!.room.floorPolygon.length);
        }
        expect(ringArea(b.polygon)).toBeGreaterThan(0);
      }
      for (const [spaceId, rs] of sw.byRoom) {
        expect(byId.has(spaceId)).toBe(true);
        for (const iv of rs.intervals) {
          expect(ids.has(iv.bodyId), `interval of ${spaceId} names body ${iv.bodyId}`).toBe(true);
          expect(iv.u1).toBeGreaterThan(iv.u0);
          expect(iv.y1).toBeGreaterThan(iv.y0);
        }
      }
    });

    caseOf(home, `${tag}nestedPairs / classifyNesting: pairs are real (share above 30 %), ordered, on one level; classification agrees`, () => {
      const pairs = nestedPairs(input);
      const byId = new Map(input.spaces.map((s) => [s.id, s]));
      expect(pairs.map((p) => `${p.aId}|${p.bId}`)).toEqual(pairs.map((p) => `${p.aId}|${p.bId}`).sort());
      for (const p of pairs) {
        expect(p.aId < p.bId).toBe(true);
        const [a, b] = [byId.get(p.aId)!, byId.get(p.bId)!];
        expect(a.levelId).toBe(b.levelId);
        expect(usable(a) && usable(b)).toBe(true);
        expect(p.share).toBeGreaterThan(0.3);
        expect(p.share).toBeLessThanOrEqual(1 + 1e-9);
        const [pa, pb] = [homeRingOf(a), homeRingOf(b)];
        expect(Math.abs(nestedShare(pa, pb) - p.share)).toBeLessThan(1e-6);
        const c = classifyNesting(pa, pb);
        expect(c.kind, `pair ${a.room.name} / ${b.room.name}`).not.toBe('APART');
        expect(Math.abs(c.share - p.share)).toBeLessThan(1e-6);
        expect(c.smaller).toBe(polygonArea(pa) < polygonArea(pb) ? 'a' : 'b');
      }
      // Nothing nested that the pair list misses: any two usable rooms of a level over 30 % overlap are a pair.
      for (const l of input.levels) {
        const here = input.spaces.filter((s) => s.levelId === l.id && usable(s));
        for (let i = 0; i < here.length; i++) for (let j = i + 1; j < here.length; j++) {
          const share = nestedShare(homeRingOf(here[i]!), homeRingOf(here[j]!));
          const key = [here[i]!.id, here[j]!.id].sort().join('|');
          if (share > 0.3 + 1e-9) expect(pairs.some((p) => `${p.aId}|${p.bId}` === key), `missing pair ${key} (${share})`).toBe(true);
        }
      }
    });

    // ───────── voids ─────────
    caseOf(home, `${tag}spaceVoids / homeVoids / voidGuards: rings are sane, cuts lie on the upper level, guards exist for a gallery, no void is invented`, () => {
      const sv = voidsOf(input);
      expectAllFinite(sv.voids, 'voids');
      const elev = new Map(input.levels.map((l) => [l.id, l.elevation]));
      for (const v of sv.voids) {
        expect(elev.get(v.levelId)!).toBeGreaterThan(elev.get(v.lowerLevelId)!);
        for (const r of v.rings) expect(r.length).toBeGreaterThanOrEqual(3);
        for (const c of v.cuts) {
          expect(input.spaces.find((s) => s.id === c.spaceId)!.levelId).toBe(v.levelId);
          expect(c.area).toBeGreaterThanOrEqual(VOID_THRESHOLDS.cutMinArea - 1e-9);
          expect(Math.abs(c.area - sum(c.rings.map(ringArea)))).toBeLessThan(0.01);
        }
      }
      const hv = homeVoids(input, stairsOf(input), sv);
      expect(hv.voids.length).toBe(sv.voids.length + stairsOf(input).filter((s) => s.layout && s.params && s.stairwell.length > 0).length);
      expect(new Set(hv.voids.map((v) => v.id)).size).toBe(hv.voids.length);
      expect(sv.voids.length, 'a home without a tall room has no gallery void').toBeGreaterThanOrEqual(home.expect.galleryVoids);
      if (home.expect.galleryVoids === 0) expect(sv.voids).toEqual([]);
      const guards = dollhouse(input).voidGuards ?? [];
      expectMeshesOk(guards, 'guards');
      expectAllFinite(guards.map((g) => g.runs), 'guard runs');
      if (home.expect.galleryVoids > 0) expect(guards.length, 'a gallery void has a guard rail in its upper room').toBeGreaterThan(0);
      for (const g of guards) expect(nonEmpty(g.mesh)).toBe(true);
    });

    // ───────── stairs ─────────
    caseOf(home, `${tag}homeStairs: warnings are known codes and finite; layouts are finite; the lower end is below the upper`, () => {
      const KNOWN_CODES = {
        RISER_HIGH: true, RISER_LOW: true, TREAD_SHORT: true, BLONDEL: true, WIDTH_NARROW: true, RISER_UNEVEN: true, RISER_COUNT: true, RISE_INVALID: true,
        WINDER_NARROW: true, WINDER_GOING: true, WINDERS_UNFIT: true, WELL_COLUMN_CLAMPED: true, STRUCTURAL_NOTE: true, STAIRWELL_UNDER_WALL: true,
        SPIRAL_WIDTH: true, SPIRAL_GOING: true, SPIRAL_NARROW: true, SPIRAL_DIAMETER: true, SPIRAL_HEADROOM: true, STAIR_OVERLAP: true,
        STAIR_ROOM_NOT_ELIGIBLE: true, STAIR_FLOOR_MISMATCH: true, RAILING_IN_WALL: true,
      } satisfies Record<StairWarningCode, true>;
      for (const s of stairsOf(input)) {
        expectAllFinite(s.layout, `layout ${s.connectionId}`);
        expectAllFinite(s.stairwell, `stairwell ${s.connectionId}`);
        for (const w of s.warnings) {
          expect(Object.keys(KNOWN_CODES), `warning ${w.code} of ${s.connectionId}`).toContain(w.code);
          expect(isFiniteNumber(w.value)).toBe(true);
          // The clean synthetic homes must not carry a stair error; Evim's own errors would be a finding.
          expect(w.severity, `${w.code} of ${s.connectionId}`).not.toBe('error');
        }
        if (s.layout) {
          expect(s.upperY!).toBeGreaterThan(s.lowerY!);
          expect(s.stairwell.length, `stairwell of ${s.connectionId}`).toBeGreaterThan(0);
          expect(stairMeshes(s), `mesh of ${s.connectionId}`).not.toBeNull();
        }
      }
      for (const level of input.levels) expectAllFinite(planStairsFor(stairsOf(input), level.id), `plan stairs ${level.id}`);
    });

    caseOf(home, `${tag}stairwell opening: one spike-free ring per linear stair`, () => {
      expect(stairwellProblems(input)).toEqual([]);
    });

    caseOf(home, `${tag}stairwell opening: no redundant collinear vertices`, () => {
      for (const s of stairsOf(input)) if (s.layout && !s.layout.radial) for (const r of s.stairwell) {
        expect(collinearVertices(r), `opening of ${s.connectionId}: ${r.length} vertices, ${collinearVertices(r)} on a straight line`).toBe(0);
      }
    });

    caseOf(home, `${tag}stairwell opening: no vertex within 1 mm of the next one`, () => {
      for (const s of stairsOf(input)) if (s.layout && !s.layout.radial) for (const r of s.stairwell) {
        r.forEach((p, i) => {
          const q = r[(i + 1) % r.length]!;
          expect(Math.hypot(q[0] - p[0], q[1] - p[1]), `opening of ${s.connectionId}: vertex ${i} of ${r.length} is next to vertex ${(i + 1) % r.length}`).toBeGreaterThanOrEqual(1e-3);
        });
      }
    });

    // ───────── purity and determinism ─────────
    caseOf(home, `${tag}no entry point changes its input (deep-frozen copy) and the DXF is deterministic`, () => {
      const frozen = deepFreeze(structuredClone(input)) as DollhouseInput;
      const lv = levelsOf(frozen);
      lv.forEach((l) => homePlan(frozen, l));
      homeAreaTable(frozen);
      const dxfs = [lv[0]!, null].map((l) => planDrawingToDxf(homePlanDrawing(frozen, l)));
      const sw = sharedWalls(frozen);
      const st = homeStairs(frozen, (sp) => isDollhouseDrawable(sp, frozen.levels));
      const sv = spaceVoids(frozen);
      homeVoids(frozen, st, sv);
      homeDollhouse(frozen, { sharedWalls: sw });
      homeLevelGrounds(frozen, homeShellMeshes(frozen));
      nestedPairs(frozen);
      sessionBlocks(frozen.spaces as unknown as BlockSpaceLike[]);
      const ctx = homeDollhouseRooms(frozen);
      homeBoxes(ctx, syntheticContents(ctx, 4, 5));
      expect([lv[0]!, null].map((l) => planDrawingToDxf(homePlanDrawing(input, l)))).toEqual(dxfs);
    });

    // ───────── session blocks ─────────
    caseOf(home, `${tag}sessionBlocks: empty for placed homes; one block per scan session otherwise`, () => {
      const blocks = sessionBlocks(input.spaces as unknown as BlockSpaceLike[]);
      expect(blocks.length).toBe(home.expect.pendingBlocks);
      for (const b of blocks) {
        for (const m of b.members) {
          const s = input.spaces.find((x) => x.id === m.id)!;
          expect(s.placed).toBe(false);
          expect((s as SpaceWithSession).sessionPose?.key).toBe(b.key);
        }
      }
      if (home.expect.pendingBlocks === 0) expect(blocks).toEqual([]);
    });

    // ───────── furniture boxes ─────────
    caseOf(home, `${tag}homeBoxes (synthetic contents): finite, inside their rooms, within the cap, nothing lost`, () => {
      const { ctx, contents, boxes } = boxesOf(input);
      const objectsIn = sum(contents.map((c) => c.objects.length));
      expectAllFinite(boxes.rooms.map((r) => [...r.centres, ...r.sizes, ...r.yaws, ...r.colours]), 'boxes');
      const kept = sum(boxes.rooms.map((r) => r.count));
      expect(kept + boxes.truncated + sum(Object.values(boxes.skipped))).toBe(objectsIn);
      const perLevel = new Map<string, number>();
      for (const r of boxes.rooms) {
        expect(r.centres.length).toBe(r.count * 3);
        expect(r.sizes.length).toBe(r.count * 3);
        expect(r.colours.length).toBe(r.count * 3);
        expect(r.ids.length).toBe(r.count);
        perLevel.set(r.levelId, (perLevel.get(r.levelId) ?? 0) + r.count);
        const idx = ctx.rooms.findIndex((x) => x.spaceId === r.spaceId);
        const ring = homeRingOf(ctx.spaces[idx]!);
        const xs = ring.map((p) => p[0]), zs = ring.map((p) => p[1]);
        const floorY = ctx.rooms[idx]!.transform.y;
        for (let k = 0; k < r.count; k++) {
          expect(r.centres[k * 3]!).toBeGreaterThanOrEqual(Math.min(...xs) - 0.6);
          expect(r.centres[k * 3]!).toBeLessThanOrEqual(Math.max(...xs) + 0.6);
          expect(r.centres[k * 3 + 2]!).toBeGreaterThanOrEqual(Math.min(...zs) - 0.6);
          expect(r.centres[k * 3 + 2]!).toBeLessThanOrEqual(Math.max(...zs) + 0.6);
          expect(r.centres[k * 3 + 1]! - r.sizes[k * 3 + 1]! / 2).toBeGreaterThanOrEqual(floorY - 1e-4);
          expect(r.centres[k * 3 + 1]! + r.sizes[k * 3 + 1]! / 2).toBeLessThanOrEqual(floorY + ctx.rooms[idx]!.height + 1e-4);
          for (let c = 0; c < 3; c++) {
            expect(r.sizes[k * 3 + c]!).toBeGreaterThan(0);
            expect(r.colours[k * 3 + c]!).toBeGreaterThanOrEqual(0);
            expect(r.colours[k * 3 + c]!).toBeLessThanOrEqual(1);
          }
        }
      }
      for (const n of perLevel.values()) expect(n).toBeLessThanOrEqual(HOME_BOXES_MAX);
      // The slimming step is its own entry point: a visible, ordinary object survives it.
      expect(homeContentsOf([{ id: 'o1', category: 'seating.sofa', width: 1, depth: 0.5, height: 0.8, position: { x: 1, y: 0, z: 1 }, rotationY: 0, visible: true, userCorrected: false }]).objects.length).toBe(1);
    });

    }

    // ───────── the rigid motion ─────────
    describe('a rigidly moved and turned copy (theta 0.7 rad, shift 13.7 / -8.4 m)', () => {
      const input = base;
      const near = (what: string, a: readonly number[], b: readonly number[], tol: number): void => {
        expect(a.length, `${what}: length`).toBe(b.length);
        const worst = a.reduce((w, x, i) => Math.max(w, Math.abs(x - b[i]!)), 0);
        expect(worst, `${what}: ${JSON.stringify(a.slice(0, 6))} vs ${JSON.stringify(b.slice(0, 6))}`).toBeLessThanOrEqual(tol);
      };

      caseOf(home, 'rigid: homeAreaTable is identical', () => {
        const a = table(input), b = table(moved);
        expect(b.rows.length).toBe(a.rows.length);
        near('total', [a.total], [b.total], 0.011);
        for (const g of a.groups) near(`subtotal ${g.key}`, [g.subtotal], [b.groups.find((x) => x.key === g.key)!.subtotal], 0.011);
        for (const r of a.rows) {
          const o = b.rows.find((x) => x.spaceId === r.spaceId)!;
          near(`row ${r.name}`, [r.netArea, r.netAreaScan, r.stairVoid, r.galleryVoid, r.overlapArea, r.countedArea, r.shortSide ?? -1], [o.netArea, o.netAreaScan, o.stairVoid, o.galleryVoid, o.overlapArea, o.countedArea, o.shortSide ?? -1], 0.011);
          expect([o.counted, o.nested, o.placed, o.invalid, o.group]).toEqual([r.counted, r.nested, r.placed, r.invalid, r.group]);
          expect((o.zoneRows ?? []).length).toBe((r.zoneRows ?? []).length);
          expect(o.notes.length, `notes of ${r.name}`).toBe(r.notes.length);
        }
        expect([b.placedCount, b.roomCount]).toEqual([a.placedCount, a.roomCount]);
      });

      caseOf(home, 'rigid: homePlan counts and room areas are identical', () => {
        for (const l of input.levels) {
          const a = plans(input)[l.id]!, b = plans(moved)[l.id]!;
          expect([b.rooms.length, b.walls.length, b.columns.length, b.doors.length, b.links.length, b.stairs.length, b.voids.length]).toEqual([a.rooms.length, a.walls.length, a.columns.length, a.doors.length, a.links.length, a.stairs.length, a.voids.length]);
          for (const r of a.rooms) {
            const o = b.rooms.find((x) => x.spaceId === r.spaceId)!;
            near(`room ${r.name}`, [r.area, r.netArea, ...r.zones.map((z) => z.area)], [o.area, o.netArea, ...o.zones.map((z) => z.area)], 1e-6);
            expect(o.overlaps).toBe(r.overlaps);
          }
          near('void areas', sorted(a.voids.map((v) => ringArea(v.polygon))), sorted(b.voids.map((v) => ringArea(v.polygon))), 0.01);
          near('door widths', sorted(a.doors.map((d) => d.width)), sorted(b.doors.map((d) => d.width)), 1e-9);
        }
      });

      caseOf(home, 'rigid: the drawing and the DXF have the same entities and lengths per layer', () => {
        const sig = (d: PlanDrawing) => {
          const per = new Map<string, { n: number; length: number }>();
          for (const e of d.entities) {
            const cur = per.get(`${e.layer}|${e.kind}`) ?? { n: 0, length: 0 };
            cur.n++;
            if (e.kind === 'polyline') cur.length += sum(e.points.map((p, i) => (i + 1 < e.points.length || e.closed ? Math.hypot(e.points[(i + 1) % e.points.length]![0] - p[0], e.points[(i + 1) % e.points.length]![1] - p[1]) : 0)));
            if (e.kind === 'line') cur.length += Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1]);
            per.set(`${e.layer}|${e.kind}`, cur);
          }
          return per;
        };
        for (const key of Object.keys(drawings(input))) {
          const a = drawings(input)[key]!, b = drawings(moved)[key]!;
          const [sa, sb] = [sig(a), sig(b)];
          expect([...sb.keys()].sort()).toEqual([...sa.keys()].sort());
          for (const [k, v] of sa) {
            // The stair polylines (the stairwell outline) are compared in their own case below: they carry the stairwell finding.
            if (k === 'A-STAIR-E-|polyline') continue;
            expect(sb.get(k)!.n, `${key} ${k}: entity count`).toBe(v.n);
            expect(Math.abs(sb.get(k)!.length - v.length), `${key} ${k}: length ${v.length} vs ${sb.get(k)!.length}`).toBeLessThanOrEqual(Math.max(1, v.length * 1e-3));
          }
          near('room areas', sorted(a.rooms.map((r) => r.area)), sorted(b.rooms.map((r) => r.area)), 1e-6);
          expect(sorted(b.notes.map((n) => n.length)).length).toBe(a.notes.length);
        }
      });

      caseOf(home, 'rigid: the stair outlines of the drawing have the same length', () => {
        const stairLength = (d: PlanDrawing) => sum(d.entities.flatMap((e) => (e.kind === 'polyline' && e.layer === 'A-STAIR-E-'
          ? [sum(e.points.map((p, i) => (i + 1 < e.points.length || e.closed ? Math.hypot(e.points[(i + 1) % e.points.length]![0] - p[0], e.points[(i + 1) % e.points.length]![1] - p[1]) : 0)))]
          : [])));
        const stairCount = (d: PlanDrawing) => d.entities.filter((e) => e.kind === 'polyline' && e.layer === 'A-STAIR-E-').length;
        for (const key of Object.keys(drawings(input))) {
          const [ca, cb] = [stairCount(drawings(input)[key]!), stairCount(drawings(moved)[key]!)];
          expect(cb, `${key}: ${ca} A-STAIR-E- polylines unmoved, ${cb} moved`).toBe(ca);
          const [a, b] = [stairLength(drawings(input)[key]!), stairLength(drawings(moved)[key]!)];
          expect(Math.abs(a - b), `${key}: the A-STAIR-E- polylines are ${a.toFixed(0)} mm long unmoved and ${b.toFixed(0)} mm moved`).toBeLessThanOrEqual(Math.max(1, a * 1e-3));
        }
      });

      caseOf(home, 'rigid: the stair outlines are congruent at 16 angles x 2 shifts (one simple ring per linear stair, same vertices, perimeter and area)', () => {
        const ringsOf = (inp: DollhouseInput) => homeStairs(inp, (sp) => isDollhouseDrawable(sp, inp.levels)).filter((st) => st.layout && st.params && !st.layout.radial);
        const perimeter = (r: readonly (readonly number[])[]) => sum(r.map((p, i) => Math.hypot(r[(i + 1) % r.length]![0]! - p[0]!, r[(i + 1) % r.length]![1]! - p[1]!)));
        const reference = ringsOf(input);
        if (reference.length === 0) return;
        const shifts: [number, number][] = [[13.7, -8.4], [-61.3, 47.9]];
        for (let k = 0; k < 16; k++) {
          const theta = 0.05 + (k * 2 * Math.PI) / 16;
          for (const [dx, dz] of shifts) {
            const pose = `theta ${theta.toFixed(4)}, shift ${dx} / ${dz}`;
            const m = movedHome(input, { theta, dx, dz });
            expect(stairwellProblems(m), pose).toEqual([]);
            const got = ringsOf(m);
            expect(got.map((st) => st.connectionId), pose).toEqual(reference.map((st) => st.connectionId));
            got.forEach((st, i) => {
              const ref = reference[i]!;
              expect(st.stairwell.map((r) => r.length), `${st.connectionId} vertices per ring (${pose})`).toEqual(ref.stairwell.map((r) => r.length));
              st.stairwell.forEach((r, j) => {
                const o = ref.stairwell[j]!;
                expect(collinearVertices(r), `${st.connectionId} collinear vertices (${pose})`).toBe(0);
                expect(Math.abs(perimeter(r) - perimeter(o)), `${st.connectionId} perimeter ${perimeter(r)} vs ${perimeter(o)} (${pose})`).toBeLessThanOrEqual(1e-3);
                expect(Math.abs(ringArea(r) - ringArea(o)), `${st.connectionId} area ${ringArea(r)} vs ${ringArea(o)} (${pose})`).toBeLessThanOrEqual(1e-4);
                r.forEach((p, v) => {
                  const q = r[(v + 1) % r.length]!;
                  expect(Math.hypot(q[0] - p[0], q[1] - p[1]), `${st.connectionId} vertex ${v} too close to the next (${pose})`).toBeGreaterThanOrEqual(1e-3);
                });
              });
            });
          }
        }
      });

      caseOf(home, 'rigid: dollhouse rooms and stairs are congruent', () => {
        const a = dollhouse(input), b = dollhouse(moved);
        expect(b.rooms.length).toBe(a.rooms.length);
        const uncutA = roomsCtx(input), uncutB = roomsCtx(moved);
        for (const r of uncutA.rooms) {
          // The room before any stairwell or void cut: its mesh is built in the room frame, so it is identical up to the triangulation.
          const o = uncutB.rooms.find((x) => x.spaceId === r.spaceId)!;
          expect(o.parts.floor.indices.length, `floor triangles of ${r.spaceId}`).toBe(r.parts.floor.indices.length);
          near(`uncut floor area of ${r.spaceId}`, [surfaceArea(r.parts.floor)], [surfaceArea(o.parts.floor)], 1e-4);
        }
        for (const r of a.rooms) {
          const o = b.rooms.find((x) => x.spaceId === r.spaceId)!;
          // A floor cut by a stairwell is clipped on 1 mm rings: the triangle count may differ, the area only by the rounding.
          near(`cut floor area of ${r.spaceId}`, [surfaceArea(r.parts.floor)], [surfaceArea(o.parts.floor)], 0.02);
          near(`wall area of ${r.spaceId}`, [sum(r.parts.walls.map(surfaceArea))], [sum(o.parts.walls.map(surfaceArea))], 1e-4);
          near(`y of ${r.spaceId}`, [o.transform.y], [r.transform.y], 1e-9);
        }
        expect(b.stairs.map((s) => s.connectionId)).toEqual(a.stairs.map((s) => s.connectionId));
        for (const s of a.stairs) {
          const o = b.stairs.find((x) => x.connectionId === s.connectionId)!;
          expect(o.mesh.positions.length, `stair ${s.connectionId} vertices`).toBe(s.mesh.positions.length);
          expect(o.mesh.indices.length).toBe(s.mesh.indices.length);
          near(`stair ${s.connectionId} area`, [surfaceArea(s.mesh)], [surfaceArea(o.mesh)], 1e-4);
          near(`stair ${s.connectionId} y`, yRange(s.mesh), yRange(o.mesh), 1e-4);
        }
        near('guards', [(a.voidGuards ?? []).length, sum((a.voidGuards ?? []).map((g) => surfaceArea(g.mesh)))], [(b.voidGuards ?? []).length, sum((b.voidGuards ?? []).map((g) => surfaceArea(g.mesh)))], 1e-3);
        near('shared bodies', [dollhouseShared(input).sharedWalls?.bodies.length ?? 0], [dollhouseShared(moved).sharedWalls?.bodies.length ?? 0], 0);
      });

      caseOf(home, 'rigid: the shell and the grounds are congruent', () => {
        const a = shell(input), b = shell(moved);
        expect(b.levels.map((l) => l.levelId)).toEqual(a.levels.map((l) => l.levelId));
        near('unplaced', [a.unplaced], [b.unplaced], 0);
        for (const l of a.levels) {
          const o = b.levels.find((x) => x.levelId === l.levelId)!;
          expect(o.approximate, `approximate flag of ${l.levelId}`).toBe(l.approximate);
          near(`heights of ${l.levelId}`, [l.floorY, l.baseY, l.capTopY, l.capBottomY], [o.floorY, o.baseY, o.capTopY, o.capBottomY], 1e-6);
          near(`cap area of ${l.levelId}`, [upFacingArea(l.cap)], [upFacingArea(o.cap)], Math.max(0.02, upFacingArea(l.cap) * 2e-3));
          near(`outline area of ${l.levelId}`, [sum(l.closed.map((p) => p.reduce((s, r, i) => s + (i === 0 ? 1 : -1) * ringArea(r), 0)))], [sum(o.closed.map((p) => p.reduce((s, r, i) => s + (i === 0 ? 1 : -1) * ringArea(r), 0)))], 0.05);
        }
        const [ga, gb] = [grounds(input), grounds(moved)];
        expect(gb.map((g) => g.levelId)).toEqual(ga.map((g) => g.levelId));
        for (const g of ga) near(`ground plate of ${g.levelId}`, [upFacingArea(g.plate)], [upFacingArea(gb.find((x) => x.levelId === g.levelId)!.plate)], Math.max(0.05, upFacingArea(g.plate) * 2e-3));
      });

      caseOf(home, 'rigid: stairs, voids, nested pairs and shared walls are identical', () => {
        const sa = stairsOf(input), sb = stairsOf(moved);
        expect(sb.map((s) => s.connectionId)).toEqual(sa.map((s) => s.connectionId));
        sa.forEach((s, i) => {
          const o = sb[i]!;
          expect(o.warnings.map((w) => w.code).sort(), `warning codes of ${s.connectionId}`).toEqual(s.warnings.map((w) => w.code).sort());
          near(`warning values of ${s.connectionId}`, sorted(s.warnings.map((w) => w.value)), sorted(o.warnings.map((w) => w.value)), 1e-6);
          near(`stairwell of ${s.connectionId}`, [sum(s.stairwell.map(ringArea))], [sum(o.stairwell.map(ringArea))], 0.01);
          if (s.layout && o.layout) near(`footprint of ${s.connectionId}`, [ringArea(s.layout.footprint)], [ringArea(o.layout.footprint)], 1e-6);
          expect(!!o.layout).toBe(!!s.layout);
        });
        const [va, vb] = [voidsOf(input), voidsOf(moved)];
        expect(vb.voids.map((v) => v.id)).toEqual(va.voids.map((v) => v.id));
        near('void cuts', sorted(va.voids.flatMap((v) => v.cuts.map((c) => c.area))), sorted(vb.voids.flatMap((v) => v.cuts.map((c) => c.area))), 0.01);
        expect(vb.infos.map((i) => i.code).sort()).toEqual(va.infos.map((i) => i.code).sort());
        near('nested shares', sorted(nestedPairs(input).map((p) => p.share)), sorted(nestedPairs(moved).map((p) => p.share)), 1e-6);
        const [wa, wb] = [shared(input), shared(moved)];
        expect(wb.bodies.length, 'shared wall bodies').toBe(wa.bodies.length);
        near('shared body thickness', sorted(wa.bodies.map((x) => x.thickness)), sorted(wb.bodies.map((x) => x.thickness)), 1e-6);
        near('shared body lengths', sorted(wa.bodies.map((x) => x.u1 - x.u0)), sorted(wb.bodies.map((x) => x.u1 - x.u0)), 1e-6);
        expect(wb.notes.length).toBe(wa.notes.length);
      });

      caseOf(home, 'rigid: the furniture boxes are congruent', () => {
        const a = boxesOf(input).boxes, b = boxesOf(moved).boxes;
        const flat = (bx: typeof a, f: (r: (typeof a)['rooms'][number], k: number) => number) => bx.rooms.flatMap((r) => Array.from({ length: r.count }, (_, k) => f(r, k)));
        expect(b.rooms.map((r) => r.count)).toEqual(a.rooms.map((r) => r.count));
        near('box heights', sorted(flat(a, (r, k) => r.centres[k * 3 + 1]!)), sorted(flat(b, (r, k) => r.centres[k * 3 + 1]!)), 1e-4);
        near('box sizes', sorted(flat(a, (r, k) => r.sizes[k * 3]! * 1e3 + r.sizes[k * 3 + 1]! + r.sizes[k * 3 + 2]! * 1e-3)), sorted(flat(b, (r, k) => r.sizes[k * 3]! * 1e3 + r.sizes[k * 3 + 1]! + r.sizes[k * 3 + 2]! * 1e-3)), 1e-3);
        expect(b.skipped).toEqual(a.skipped);
        expect(b.truncated).toBe(a.truncated);
      });

      caseOf(home, 'rigid: a quarter turn swaps the axes of a room mesh (axis-aligned sizes are only invariant at 90 degrees)', () => {
        const quarter = movedHome(input, { theta: Math.PI / 2, dx: 0, dz: 0 });
        const a = roomsCtx(input), b = roomsCtx(quarter);
        for (const r of a.rooms) {
          const o = b.rooms.find((x) => x.spaceId === r.spaceId)!;
          const ring = (c: typeof a, id: string) => homeRingOf(c.spaces[c.rooms.findIndex((x) => x.spaceId === id)]!);
          const [pa, pb] = [ring(a, r.spaceId), ring(b, r.spaceId)];
          const size = (p: Vec2[]) => [Math.max(...p.map((q) => q[0])) - Math.min(...p.map((q) => q[0])), Math.max(...p.map((q) => q[1])) - Math.min(...p.map((q) => q[1]))];
          near(`box of ${r.spaceId}`, size(pa), [size(pb)[1]!, size(pb)[0]!], 1e-6);
          expect(o.parts.floor.indices.length).toBe(r.parts.floor.indices.length);
        }
        expect(Math.abs(rotateY([1, 0], Math.PI / 2)[1])).toBeCloseTo(1, 9);
        expect(MOTION.theta).toBe(0.7);
      });
    });
  });
}

// ───────────────────────────── the Evim-specific facts ─────────────────────────────

describe('Evim facts the corpus was built from', () => {
  const evim = corpus.find((h) => h.id === 'a-evim')!.input;
  const merged = corpus.find((h) => h.id === 'b-evim-merged')!.input;
  it('the stair hall is nested in the corridor (share about 0.96) and the merge removes the pair', () => {
    const pairs = nestedPairs(evim);
    expect(pairs).toHaveLength(1);
    expect(pairs[0]!.share).toBeGreaterThan(0.9);
    expect(nestedPairs(merged)).toEqual([]);
  });
  it('the merged home keeps the stair and counts the stair hall zone once', () => {
    expect(homeStairs(merged).filter((s) => s.layout)).toHaveLength(1);
    const before = homeAreaTable(evim), after = homeAreaTable(merged);
    expect(before.total).toBeGreaterThan(after.total);
    expect(after.total).toBeGreaterThan(101.8);
    expect(after.total).toBeLessThan(102);
  });
});

// ───────────────────────────── review 2: the wider gate ─────────────────────────────
//
// The first gate moved every home through ONE pose and never called the envelope, the surroundings, the building, the unit snap or the block
// entry points. It would not have caught the gallery floor cut that fails in 1 % of the poses (E1), the void deducted twice in an overlap
// (E2), the trees standing inside the upper floors (E3) or a merge that pushes a room past its opening cap (A4). Below, every home goes through
// 24 seeded rigid motions for the dollhouse floor cut, the area table and the void rings, and through the entry points the gate never called.

const POSES = 24;
/** The seeded rigid motions of a home: the first four are quarter turns, the rest random turns and shifts up to 50 m. */
const posesOf = (seed: number): { theta: number; dx: number; dz: number }[] => {
  const r = lcg(seed);
  return Array.from({ length: POSES }, (_, k) => ({ theta: k < 4 ? (k * Math.PI) / 2 : r() * Math.PI * 2, dx: (r() - 0.5) * 100, dz: (r() - 0.5) * 100 }));
};
const POSE_SEEDS = new Map(corpus.map((h, i) => [h.id, 1000 + i]));
const voidShape = (input: DollhouseInput): string =>
  spaceVoids(input).voids.map((v) => `${v.id}:${v.rings.length}:${v.cuts.map((c) => `${c.spaceId}=${c.rings.length}`).join(',')}`).join('|');

describe('wider gate: 24 seeded rigid motions of every home', () => {
  for (const home of corpus) {
    const poses = posesOf(POSE_SEEDS.get(home.id)!);

    caseOf(home, 'dollhouse: no floor cut fails, and every cut floor has the area of its room minus the cuts (1 cm2)', () => {
      const base = voidShape(home.input);
      for (const m of poses) {
        const input = movedHome(home.input, m);
        const sv = spaceVoids(input);
        const stairs = homeStairs(input, (sp) => isDollhouseDrawable(sp, input.levels));
        const d = homeDollhouse(input, { voids: sv.voids });
        expect(d.floorCutFailures, `a floor cut failed at ${JSON.stringify(m)}`).toBeUndefined();
        for (const room of d.rooms) {
          const s = input.spaces.find((sp) => sp.id === room.spaceId)!;
          const cutRings = sv.voids.flatMap((v) => v.cuts.filter((c) => c.spaceId === s.id)).flatMap((c) => c.rings);
          if (cutRings.length === 0) continue;
          const wells = stairs.filter((st) => st.upperLevelId === s.levelId).flatMap((st) => st.stairwell);
          // A stair opening is measured at the room's own floor: only a room on its level's floor shares the level's opening.
          if (wells.length > 0 && s.elevation !== 0) continue;
          const want = expectedFloorArea(homePolygon(s), [...cutRings, ...wells]);
          expect(meshArea(room.parts.floor), `${s.id} at ${JSON.stringify(m)}`).toBeCloseTo(want, 3);
        }
        expect(voidShape(input), 'the void rings do not depend on the frame').toBe(base);
      }
    });

    caseOf(home, 'area table: the total is the union of the floors minus the voids (0.02 m2), in every pose', () => {
      for (const m of [{ theta: 0, dx: 0, dz: 0 }, ...poses]) {
        const input = movedHome(home.input, m);
        const t = homeAreaTable(input);
        expect(Math.abs(t.total - unionMinusVoids(input)), `total ${t.total} at ${JSON.stringify(m)}`).toBeLessThan(0.02);
      }
    });
  }
});

describe('wider gate: the envelope, the balconies, the roofs and their meshes', () => {
  const key = (p: number[]) => p.map((v) => Math.round(v / 1e-5)).join(',');
  /** Directed edges of the welded meshes: every edge is used once in each direction (a closed solid). Returns the number of bad edges. */
  const openEdges = (meshes: (MeshLike | undefined)[]): number => {
    const d = new Map<string, number>();
    for (const m of meshes) {
      if (!m) continue;
      for (let i = 0; i < m.indices.length / 3; i++) {
        const k = [0, 1, 2].map((j) => {
          const v = m.indices[i * 3 + j]! * 3;
          return key([m.positions[v]!, m.positions[v + 1]!, m.positions[v + 2]!]);
        });
        for (const [a, b] of [[k[0]!, k[1]!], [k[1]!, k[2]!], [k[2]!, k[0]!]] as [string, string][]) if (a !== b) d.set(`${a}>${b}`, (d.get(`${a}>${b}`) ?? 0) + 1);
      }
    }
    let bad = 0;
    for (const [k, n] of d) {
      const [a, b] = k.split('>');
      if (n !== 1 || d.get(`${b}>${a}`) !== 1) bad++;
    }
    return bad;
  };
  for (const home of corpus) {
    caseOf(home, 'buildEnvelope + balconies + buildRoofs + envelopeMeshes: finite meshes, closed pitched roofs, the same levels and facade in another frame', () => {
      const sig = (input: DollhouseInput) => {
        const env = buildEnvelope(input, { wallThickness: 0.3 });
        const bal = balconies(input, env);
        const flat = buildRoofs(env, null);
        const flatMeshes = envelopeMeshes(env, bal, flat, null, 'HIGH');
        expectMeshesOk(flatMeshes, 'flat envelope meshes');
        for (const type of ['GABLE', 'HIP'] as const) {
          const roofs = buildRoofs(env, { v: 1, roof: { type, scope: 'TOP', pitchDeg: 30, overhang: 0.4 } });
          const built = envelopeMeshes(env, bal, roofs, null, 'HIGH');
          expectMeshesOk(built, `${type} envelope meshes`);
          for (const [i, roof] of roofs.entries()) {
            if (roof.fallback || roof.type === 'FLAT' || roof.type === 'TERRACE') continue;
            // The `soffit` slot also holds the underside of an overhang (a floor standing out over the one below): the pair is one solid only without one.
            if ((env.levels.find((l) => l.levelId === roof.levelId)?.overhang.length ?? 0) > 0) continue;
            const slots = built.levels.find((l) => l.levelId === roof.levelId)?.slots;
            expect(openEdges([slots?.roof, slots?.soffit]), `${type} roof ${i} of ${home.id} is one closed solid`).toBe(0);
          }
        }
        return { levels: env.levels.length, segments: env.segments.length, outer: env.levels.map((l) => Math.round(Math.abs(sum(l.outer.map((poly) => ringArea(poly[0]!) - sum(poly.slice(1).map(ringArea))))) * 10) / 10), balconies: bal.length };
      };
      const a = sig(home.input);
      const b = sig(movedHome(home.input, { theta: 2.1, dx: 31, dz: -17 }));
      expect(b.levels).toBe(a.levels);
      expect(b.segments).toBe(a.segments);
      expect(b.balconies).toBe(a.balconies);
      b.outer.forEach((v, i) => expect(v).toBeCloseTo(a.outer[i]!, 0));
    });

    caseOf(home, 'surroundingsLayout: no tree and no neighbour inside the home\'s whole footprint (every level), 12 seeds', () => {
      const env = buildEnvelope(home.input, { wallThickness: 0.3 });
      const ground = surroundingsGroundOf(home.input, { wallThickness: 0.3 });
      if (env.levels.length === 0) {
        expect(ground).toBeNull();
        return;
      }
      expect(ground).not.toBeNull();
      const rings = env.levels.flatMap((l) => l.outer.map((poly) => poly[0]! as Vec2[]));
      const inside = (p: readonly number[]) => rings.some((r) => pointInRing([p[0]!, p[1]!], r));
      for (let seed = 0; seed < 12; seed++) {
        const lay = surroundingsLayout(surroundingsInputFor(ground!, { homeId: home.id, plot: { style: 'SUBURB', seed } as never, lod: 'HIGH' }));
        for (const t of lay.trees) expect(inside([t.x, t.z]), `tree at ${t.x.toFixed(2)}, ${t.z.toFixed(2)} (seed ${seed})`).toBe(false);
        for (const n of lay.neighbours) {
          expect(n.corners.some((c) => inside(c)), `neighbour corner inside (seed ${seed})`).toBe(false);
          expect(rings.some((r) => r.some((c) => pointInRing(c, n.corners))), `home corner inside a neighbour (seed ${seed})`).toBe(false);
        }
        if (lay.plot) for (const r of rings) expect(r.every((c) => Number.isFinite(c[0]) && Number.isFinite(c[1]))).toBe(true);
      }
    });
  }
});

/** Even-odd containment of a point in a ring. */
function pointInRing(p: readonly [number, number], ring: readonly (readonly number[])[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!, b = ring[j]!;
    if (a[1]! > p[1] !== b[1]! > p[1] && p[0] < ((b[0]! - a[0]!) * (p[1] - a[1]!)) / (b[1]! - a[1]!) + a[0]!) inside = !inside;
  }
  return inside;
}

describe('wider gate: a building made of two corpus homes, and the unit snap', () => {
  const unitOf = (h: CorpusHome, bx: number, bz: number): MassingUnit => ({
    homeId: h.id,
    kind: 'FLAT',
    placement: { bx, bz, bRotationY: 0 },
    by: 0,
    levels: h.input.levels.flatMap((l) => {
      const closed = levelOutline(h.input, l.id).closed;
      if (closed.length === 0) return [];
      const ceilings = h.input.spaces.filter((s) => s.levelId === l.id && usable(s)).map((s) => s.room.ceilingHeight);
      return [{ levelId: l.id, outline: closed, floorY: l.elevation, maxCeiling: Math.max(...ceilings) }];
    }),
  });
  const widthOf = (h: CorpusHome) => Math.max(...h.input.spaces.filter(usable).flatMap((s) => homePolygon(s).map((p) => p[0]))) - Math.min(...h.input.spaces.filter(usable).flatMap((s) => homePolygon(s).map((p) => p[0])));
  const pairs: [string, string][] = [['c-flat31', 'e-duplex'], ['f-villa', 'h-stress17'], ['n-small-lowest-level', 'l-three-storey-void'], ['j-stair-and-gallery', 'm-clockwise-nest']];
  for (const [aId, bId] of pairs) {
    it(`buildingMassing + buildingChecks + buildingMeshes: ${aId} next to ${bId}`, () => {
      const a = corpus.find((h) => h.id === aId)!, b = corpus.find((h) => h.id === bId)!;
      const levels: BuildingLevelInput[] = LEVELS_OF(a, b);
      // B stands clear of A: the outlines are home-frame and far apart, so no overlap warning is expected.
      const ua = unitOf(a, -Math.min(...a.input.spaces.filter(usable).flatMap((s) => homePolygon(s).map((p) => p[0]))), 0);
      const ub = unitOf(b, widthOf(a) + 6 - Math.min(...b.input.spaces.filter(usable).flatMap((s) => homePolygon(s).map((p) => p[0]))), 0);
      const input = { levels, units: [ua, ub] };
      const massing = buildingMassing(input);
      expectAllFinite(massing, 'massing');
      expect(massing.fallback).toBe(false);
      expect(massing.levels.map((l) => l.id)).toEqual(levels.map((l) => l.id));
      for (const u of [ua, ub]) for (const l of u.levels) {
        expect(massing.levels.find((x) => x.id === l.levelId)!.prisms.some((p) => p.homeId === u.homeId), `${u.homeId} has a prism on ${l.levelId}`).toBe(true);
      }
      const checks = buildingChecks(input);
      for (const u of [ua, ub]) expect(checks.byUnit[u.homeId]!.filter((w) => w.code === 'OVERLAP'), `${u.homeId} overlaps nothing`).toEqual([]);
      const meshes = buildingMeshes(massing);
      expectMeshesOk(meshes.levels.map((l) => [l.units, l.slab]), 'building meshes');
      for (const l of meshes.levels) {
        expect(sum(l.ranges.map((r) => r.triCount)), `${l.levelId}: the face ranges cover the units mesh`).toBe(l.units.indices.length / 3);
        expect(Array.from(l.edges).every(Number.isFinite)).toBe(true);
      }
      // A moved unit moves its prisms and nothing else.
      const moved = buildingMassing({ levels, units: [ua, { ...ub, placement: { ...ub.placement!, bx: ub.placement!.bx + 10 } }] });
      expect(moved.levels.map((l) => l.prisms.length)).toEqual(massing.levels.map((l) => l.prisms.length));
    });
  }
  const LEVELS_OF = (...homes: CorpusHome[]): BuildingLevelInput[] => {
    const all = new Map<string, BuildingLevelInput>();
    for (const h of homes) for (const l of h.input.levels) all.set(l.id, { id: l.id, kind: l.id === 'L0' ? 'GROUND' : 'NORMAL', sortOrder: l.sortOrder, elevation: l.elevation });
    return [...all.values()].sort((x, y) => x.sortOrder - y.sortOrder);
  };

  it('snapUnit: a unit dropped near another snaps to a finite pose that stays put when the gesture continues', () => {
    const a = corpus.find((h) => h.id === 'c-flat31')!, b = corpus.find((h) => h.id === 'e-duplex')!;
    const outlineOf = (h: CorpusHome) => levelOutline(h.input, 'L0').closed;
    const w = widthOf(a);
    for (const gap of [0.05, 0.14, 0.3, 0.45, 2]) {
      const raw = { x: w + gap, z: 0.3, rotationY: 0.01 };
      const input = { id: b.id, outline: outlineOf(b), start: { x: w + 6, z: 0, rotationY: 0 }, pose: raw, others: [{ id: a.id, outline: outlineOf(a), pose: { x: 0, z: 0, rotationY: 0 } }] };
      const r1 = snapUnit(input, { radius: 0.15 });
      expectAllFinite(r1, `snap at ${gap}`);
      expect(Math.hypot(r1.pose.x - raw.x, r1.pose.z - raw.z), `the snap moves the unit by less than the band at gap ${gap}`).toBeLessThan(0.9);
      const r2 = snapUnit({ ...input, pose: r1.pose }, { radius: 0.15, previous: r1.state });
      expect(r2.pose.x).toBeCloseTo(r1.pose.x, 6);
      expect(r2.pose.z).toBeCloseTo(r1.pose.z, 6);
      expect(r2.pose.rotationY).toBeCloseTo(r1.pose.rotationY, 6);
    }
  });
});

describe('wider gate: scan-session blocks of the pending-block home', () => {
  const g = corpus.find((h) => h.id === 'g-unplaced-invalid')!;
  const blocks = sessionBlocks(g.input.spaces as unknown as BlockSpaceLike[]);
  it('sessionBlocks finds the one pending block with its two members; blockDraft puts each member at its session pose turned and shifted by the block pose', () => {
    expect(blocks).toHaveLength(1);
    const { members } = blocks[0]!;
    expect(members.map((m) => m.id)).toEqual(['pending1', 'pending2']);
    expect(blockDraft(members, BLOCK_IDENTITY)).toEqual({ pending1: { x: 0, z: 0, rotationY: 0 }, pending2: { x: 3.6, z: 0.4, rotationY: 0.1 } });
    for (const yaw of [0, 0.9, -2.4, Math.PI]) {
      const block = { dx: 12.5, dz: -7.25, yaw };
      const draft = blockDraft(members, block);
      for (const m of members) {
        const want = rotateY([m.pose.x, m.pose.z], yaw);
        expect(draft[m.id]!.x).toBeCloseTo(want[0] + block.dx, 9);
        expect(draft[m.id]!.z).toBeCloseTo(want[1] + block.dz, 9);
        expect(draft[m.id]!.rotationY).toBeCloseTo(m.pose.rotationY + yaw, 9);
        expect(blockMemberPose(m.pose, block)).toEqual(draft[m.id]);
      }
      // Turning the whole block keeps the distances inside it.
      const d0 = Math.hypot(members[0]!.pose.x - members[1]!.pose.x, members[0]!.pose.z - members[1]!.pose.z);
      expect(Math.hypot(draft.pending1!.x - draft.pending2!.x, draft.pending1!.z - draft.pending2!.z)).toBeCloseTo(d0, 9);
    }
  });
  it('blockDoorSnap puts the new door against the old one: the door centres end up a wall apart, across the wall, in every block pose it proposes', () => {
    const { members } = blocks[0]!;
    const placed = g.input.spaces.filter((s) => s.placed) as never[];
    const old = g.input.spaces.find((s) => s.id === 'living')!;
    const oldDoor = old.room.openings.find((o) => o.id === 'd-liv')!;
    // The pending room gets a door to snap with (the corpus room has none).
    const withDoor: BlockMember[] = members.map((m) => (m.id === 'pending1' ? { ...m, room: { ...m.room, openings: [{ id: 'd-new', wallIndex: 3, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1.0, swing: 'INWARD_RIGHT' } as never] } } : m));
    const res = blockDoorSnap({ levels: g.input.levels, placed, oldSpaceId: 'living', oldDoorId: 'd-liv', members: withDoor, newSpaceId: 'pending1', newDoorId: 'd-new' });
    expect(['OK', 'AMBIGUOUS', 'NO_MATCH', 'LEVEL', 'WIDTH']).toContain(res.reason);
    expect(res.reason === 'OK' || res.reason === 'AMBIGUOUS').toBe(true);
    expect(res.block).not.toBeNull();
    expectAllFinite(res, 'door snap');
    for (const cand of res.candidates) {
      const pose = blockDraft(withDoor, cand.block).pending1!;
      const poly = withDoor[0]!.room.floorPolygon as Vec2[];
      const wallA = poly[3]!, wallB = poly[0]!;
      const along = Math.hypot(wallB[0] - wallA[0], wallB[1] - wallA[1]);
      const u = (1.0 + 0.45) / along;
      const newCentre = placementToHome(pose, [wallA[0] + (wallB[0] - wallA[0]) * u, wallA[1] + (wallB[1] - wallA[1]) * u]);
      const op = old.room.floorPolygon as Vec2[];
      const oa = op[oldDoor.wallIndex]!, ob = op[(oldDoor.wallIndex + 1) % op.length]!;
      const ol = Math.hypot(ob[0] - oa[0], ob[1] - oa[1]);
      const ou = (oldDoor.offset + oldDoor.width / 2) / ol;
      const oc = rotateY([oa[0] + (ob[0] - oa[0]) * ou, oa[1] + (ob[1] - oa[1]) * ou], old.rotationY);
      const oldCentre: Vec2 = [oc[0] + old.x, oc[1] + old.z];
      expect(Math.hypot(newCentre[0] - oldCentre[0], newCentre[1] - oldCentre[1])).toBeCloseTo(Math.hypot(cand.offsetAlong, cand.gapAcross), 6);
    }
  });
});

describe('wider gate: mergeRoomIntoZone on every nested pair, resolveZones on every zoned room', () => {
  const sideOf = (input: DollhouseInput, id: string): MergeSide => {
    const s = input.spaces.find((x) => x.id === id)!;
    const lvl = input.levels.find((l) => l.id === s.levelId)!;
    const r = s.room;
    return {
      spaceId: s.id, roomId: r.id, name: r.name, kind: s.kind as MergeSide['kind'], roomType: s.roomType as MergeSide['roomType'],
      pose: { x: s.x, z: s.z, rotationY: s.rotationY, elevation: s.elevation }, levelElevation: lvl.elevation, hasLiveItemsDesign: false,
      document: deepFreeze(structuredClone({
        schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: r.floorPolygon.map((p) => [p[0], p[1]] as Vec2), ceilingHeight: r.ceilingHeight,
        openings: [...r.openings], capturedObjects: [], raisedAreas: [], ceilingAreas: [], structures: [...r.structures], structureOpenings: [...r.structureOpenings],
        ...(r.zones ? { zones: [...r.zones] } : {}),
      })) as unknown as MergeSide['document'],
    };
  };
  for (const home of corpus) {
    const pairs = nestedPairs(home.input);
    if (pairs.length === 0) continue;
    for (const pair of pairs) {
      caseOf(home, `mergeRoomIntoZone(${pair.aId}, ${pair.bId}) is a value, mutates nothing, keeps the openings of B on A's walls and stays under the opening cap`, () => {
        for (const input of [home.input, movedHome(home.input)]) {
          const a = sideOf(input, pair.aId), b = sideOf(input, pair.bId);
          const r = mergeRoomIntoZone(a, b, { mint: (() => { let n = 0; return () => `mg${++n}`; })() });
          if (!r.ok) {
            expect(['MERGE_NOT_NESTED', 'MERGE_FLOOR_MISMATCH', 'MERGE_HAS_AREAS', 'MERGE_TOO_LARGE', 'MERGE_KIND_MISMATCH', 'ROOM_HAS_DESIGN']).toContain(r.code);
            continue;
          }
          expect(r.document.openings.length).toBeLessThanOrEqual(MERGE_MAX_OPENINGS);
          expect(r.summary.moved.openings + r.summary.matchedOpenings + r.summary.dropped.openings).toBe(b.document.openings.length);
          expect(r.document.zones?.some((z) => z.id === `zm_${pair.bId}`)).toBe(true);
          expectAllFinite(r.document.openings, 'merged openings');
          expect(r.document.openings.every((o) => o.wallIndex >= 0 && o.wallIndex < r.document.floorPolygon.length)).toBe(true);
        }
      });
    }
  }
  it('a clockwise nook keeps its window and door on the walls it shares with the clockwise big room (none dropped)', () => {
    const input = corpus.find((h) => h.id === 'm-clockwise-nest')!.input;
    const r = mergeRoomIntoZone(sideOf(input, 'big'), sideOf(input, 'nook'), { mint: (() => { let n = 0; return () => `mg${++n}`; })() });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.summary.dropped.openings).toBe(0);
    expect(r.summary.moved.openings + r.summary.matchedOpenings).toBe(2);
  });
  for (const home of corpus) {
    for (const s of home.input.spaces.filter((x) => (x.room.zones?.length ?? 0) > 0)) {
      caseOf(home, `resolveZones(${s.id}): the stored zones resolve to themselves, also on the reversed floor, and their areas fit in the room`, () => {
        const zones = s.room.zones!;
        const floor = s.room.floorPolygon as Vec2[];
        for (const f of [floor, [...floor].reverse()]) {
          const res = resolveZones(f, zones);
          expect(res.ok, JSON.stringify(res)).toBe(true);
          if (!res.ok) continue;
          expect(res.zones.map((z) => z.id)).toEqual(zones.map((z) => z.id));
          const areas = zoneAreas({ floorPolygon: f, structures: [...s.room.structures], zones: res.zones });
          expect(sum(areas.zones.map((z) => z.area)) + (areas.remainder ?? 0)).toBeCloseTo(areas.net ?? polygonArea(f), 3);
        }
      });
    }
  }
});

// ───────────────────────────── triangle counts (vision section 4, the engine half of gate 2) ─────────────────────────────

// The independent walk oracle (shared by both walk gates below): it re-derives rooms, columns, voids, stairwells and stair heights from the input.
const roomPoly = (s: DollhouseSpace): [number, number][] => s.room.floorPolygon.map((p) => {
  const h = spaceToHome(s, 0, p);
  return [h.x, h.z] as [number, number];
});
const solidOutlines = (s: DollhouseSpace): [number, number][][] =>
  (s.room.structures ?? []).filter((st) => !isHangingWall(st)).map((st) => structureCorners(st).map((p) => {
    const h = spaceToHome(s, 0, p);
    return [h.x, h.z] as [number, number];
  }));
const strictlyInside = (p: [number, number], ring: readonly (readonly [number, number])[]): boolean => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i]!;
    const [xj, zj] = ring[j]!;
    if (zi > p[1] !== zj > p[1] && p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi) + xi) inside = !inside;
  }
  if (!inside) return false;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!, b = ring[(i + 1) % ring.length]!;
    const l2 = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2;
    const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / l2));
    if (Math.hypot(p[0] - a[0] - t * (b[0] - a[0]), p[1] - a[1] - t * (b[1] - a[1])) < 1e-4) return false;
  }
  return true;
};
type Stairs = ReturnType<typeof homeStairs>;
type Voids = ReturnType<typeof spaceVoids>['voids'];
const segDist = (p: readonly [number, number], a: readonly [number, number], b: readonly [number, number]): number => {
  const l2 = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / l2));
  return Math.hypot(p[0] - a[0] - t * (b[0] - a[0]), p[1] - a[1] - t * (b[1] - a[1]));
};
const ringDist = (p: readonly [number, number], ring: readonly (readonly [number, number])[]): number => Math.min(...ring.map((a, i) => segDist(p, a, ring[(i + 1) % ring.length]!)));
const inRing = (p: [number, number], ring: readonly (readonly [number, number])[], tol = 1e-4): boolean => strictlyInside(p, ring) || ringDist(p, ring) < tol;
/** The stair's own walking height at a point, from the layout's treads, landings and winders (not the engine's ramp): null off the stair. */
const treadTopAt = (st: Stairs[number], p: [number, number]): number | null => {
  const l = st.layout;
  if (!l) return null;
  let best: number | null = null;
  const take = (poly: readonly (readonly [number, number])[], y: number) => {
    if (inRing(p, poly, 1e-4) && (best === null || y > best)) best = y;
  };
  for (const f of l.flights) for (const t of f.treads) take(t.polygon as [number, number][], t.y);
  for (const g of l.landings) take(g.polygon as [number, number][], g.y);
  for (const w of l.winders) take(w.polygon as [number, number][], w.y);
  return best;
};
/** The tread tops are 0.2 m apart, so the ramp between two of them is up to half a riser under the top: the oracle allows that much. */
const RAMP_SLACK = 0.1;
/** A walker is "inside the stair" on a lower floor when a tread top there is higher than the floor by more than a step plus the ramp slack. */
const insideStairOnFloor = (stairs: Stairs, levelId: string, p: [number, number], floor: number, rooms: readonly DollhouseSpace[]): string | null => {
  for (const st of stairs) {
    if (!st.layout || st.lowerLevelId !== levelId || !inRing(p, st.layout.footprint as [number, number][], 1e-4)) continue;
    const top = treadTopAt(st, p);
    if (top !== null && top - floor > 0.45 + RAMP_SLACK + 1e-6) return `inside the stair ${st.connectionId} (tread top ${(top - floor).toFixed(2)} m over the floor)`;
  }
  void rooms;
  return null;
};
/** Over a hole of the floor `levelId` in room `s`: a void cut, or a stairwell (legal only off the stair's own footprint: the way off the top). */
const overHole = (stairs: Stairs, voids: Voids, s: DollhouseSpace, p: [number, number]): string | null => {
  for (const v of voids) {
    if (v.levelId !== s.levelId) continue;
    for (const c of v.cuts) if (c.spaceId === s.id) for (const ring of c.rings) if (strictlyInside(p, ring as [number, number][])) return `inside the void ${v.id}`;
  }
  for (const st of stairs) {
    if (!st.layout || st.upperLevelId !== s.levelId) continue;
    // The exemption comes from the stair's geometry: the part of the opening that overhangs the stair's own outline is the exit zone.
    if (!strictlyInside(p, st.layout.footprint as [number, number][]) && ringDist(p, st.layout.footprint as [number, number][]) > 1e-4) continue;
    for (const ring of st.stairwell) if (strictlyInside(p, ring as [number, number][])) return `over the stair ${st.connectionId} on the floor above (inside its stairwell)`;
  }
  return null;
};
/** Independent of the engine's probe. Returns a description of what is wrong, or null. All three pose kinds. */
const violation = (input: DollhouseInput, pose: WalkPose, stairs: Stairs, voids: Voids, walk: HomeWalk): string | null => {
  const p: [number, number] = [pose.x, pose.z];
  if (![pose.x, pose.z, pose.y, pose.eye].every(Number.isFinite)) return 'a non-finite pose';
  const space = input.spaces.find((s) => s.id === pose.spaceId);
  if (!space) return `no room ${pose.spaceId}`;
  const poly = roomPoly(space);
  const polyDist = ringDist(p, poly);
  const inside = strictlyInside(p, poly) || polyDist < 1e-4;
  if (pose.surface === 'ROOM') {
    if (!inside) return `outside its room ${space.id}`;
    for (const o of solidOutlines(space)) if (strictlyInside(p, o)) return `inside a column or wall of ${space.id}`;
    const hole = overHole(stairs, voids, space, p);
    if (hole) return hole;
    return insideStairOnFloor(stairs, space.levelId, p, pose.y, input.spaces);
  }
  if (pose.surface === 'PORTAL') {
    const q = walk.portals.find((x) => `portal:${x.id}` === pose.surfaceId);
    if (!q) return `unknown portal ${pose.surfaceId}`;
    if (!inRing(p, q.quad as [number, number][], 1e-3)) return `outside its portal corridor ${q.id}`;
    const a = input.spaces.find((x) => x.id === q.spaceAId);
    const b = input.spaces.find((x) => x.id === q.spaceBId);
    if (!a || !b) return `portal ${q.id} without rooms`;
    // A door of the input: the opening named by the portal exists in room A (a wall opening, or a gap of an interior wall).
    if (q.openingId && !a.room.openings.some((o) => o.id === q.openingId) && !b.room.openings.some((o) => o.id === q.openingId) && !a.room.structureOpenings.some((o) => o.id === q.openingId)) return `portal ${q.id} names no opening`;
    const nearest = Math.min(ringDist(p, roomPoly(a)), ringDist(p, roomPoly(b)));
    if (!(inRing(p, roomPoly(a)) || inRing(p, roomPoly(b))) && nearest > 0.5 + 1e-6) return `a portal pose ${nearest.toFixed(2)} m from its rooms`;
    for (const r of [a, b]) {
      const hole = overHole(stairs, voids, r, p);
      if (hole) return `portal pose ${hole}`;
      const floor = insideStairOnFloor(stairs, r.levelId, p, pose.y, input.spaces);
      if (floor) return `portal pose ${floor}`;
    }
    return null;
  }
  // STAIR: on a stair of the home, between its floors, inside its outline, over a room of one of its two levels; the room named is the room under it.
  const st = stairs.find((x) => x.connectionId === pose.stairId);
  if (!st || !st.layout || st.lowerY === null || st.upperY === null) return `no stair ${pose.stairId}`;
  if (!inRing(p, st.layout.footprint as [number, number][], 1e-3)) return `a stair pose outside the outline of ${st.connectionId}`;
  if (pose.y < st.lowerY - 1e-6 || pose.y > st.upperY + 1e-6) return `a stair pose at ${pose.y.toFixed(2)} outside ${st.lowerY}..${st.upperY}`;
  const expectLevel = pose.y >= (st.lowerY + st.upperY) / 2 ? st.upperLevelId : st.lowerLevelId;
  if (pose.levelId !== expectLevel) return `a stair pose at ${pose.y.toFixed(2)} reports level ${pose.levelId}, not ${expectLevel}`;
  if (space.levelId !== pose.levelId) return `a stair pose in room ${space.id} of another level`;
  if (!inside && polyDist > 0.02) return `a stair pose ${polyDist.toFixed(2)} m outside the room ${space.id} it reports`;
  return null;
};


/**
 * Walk gate (P3-7 S11b/c): on every corpus home (as scanned and rigidly moved) the walk starts on a valid spot and a seeded random walk never ends
 * inside a wall, a column, a stairwell or a void. The oracle below does not call the walk's own probe: it re-derives the rooms, columns, stairwell
 * rings and void cuts from the input with the polygon helpers. Validity, not reachability: stress17's doors mostly do not face the hall.
 */
describe('walk gate: spawn and a seeded random walk on every home', () => {
  const STEPS = 220;
  const motions = [{ name: 'as scanned', move: (i: DollhouseInput) => i }, { name: 'rigidly moved', move: (i: DollhouseInput) => movedHome(i, MOTION) }];
  for (const h of corpus) {
    for (const mo of motions) {
      const input = mo.move(h.input);
      const stairs = homeStairs(input, (s) => isDollhouseDrawable(s as DollhouseSpace, input.levels));
      const voids = spaceVoids(input).voids;
      const walk = buildHomeWalk(input, { voids });
      caseOf(h, `walk: spawn is valid (${mo.name})`, () => {
        const spawn = homeWalkSpawn(walk);
        expect(spawn, 'a home with placed rooms has a valid spawn').not.toBeNull();
        expect(violation(input, spawn!, stairs, voids, walk)).toBeNull();
        expect(homeWalkProbe(walk, [spawn!.x, spawn!.z], spawn!.y)?.surfaceId).toBe(spawn!.surfaceId);
        // A spawn asked for in every room is valid too, or falls to another valid room.
        for (const r of walk.rooms) {
          const s = homeWalkSpawn(walk, { spaceId: r.spaceId });
          if (s) expect(violation(input, s, stairs, voids, walk), `spawn in ${r.spaceId}`).toBeNull();
        }
      });
      caseOf(h, `walk: ${STEPS} seeded steps from every spawn never end inside a wall, column, stairwell or void (${mo.name})`, () => {
        const rand = lcg(1234 + h.id.length);
        for (const r of walk.rooms) {
          let pose: WalkPose | null = homeWalkSpawn(walk, { spaceId: r.spaceId });
          if (!pose) continue;
          let heading = rand() * Math.PI * 2;
          for (let i = 0; i < STEPS; i++) {
            const stride = rand() < 0.08 ? 1.0 : 0.08; // an occasional long stride would tunnel a thin wall
            heading += (rand() - 0.5) * 0.9;
            const next = stepHomeWalk(walk, pose, [pose.x + Math.cos(heading) * stride, pose.z + Math.sin(heading) * stride]);
            if (next === pose) heading = rand() * Math.PI * 2;
            pose = next;
            const bad = violation(input, pose, stairs, voids, walk);
            if (bad) throw new Error(`${r.spaceId} step ${i}: ${bad} at (${pose.x.toFixed(2)}, ${pose.z.toFixed(2)}, y ${pose.y.toFixed(2)})`);
          }
        }
      });
    }
  }
});

/**
 * Walk gate, part 2 (P3-7 S11, review of 728c1fdd): the stairs and the doors of every corpus home are walked, not only sampled. For each stair the walker
 * starts on the floor before the first tread, follows `layout.arrow` (and 0.8 m past its end, over the top edge), must change level exactly once with a
 * monotone height, and comes back down the same way. For each portal it walks from a point inside room A through the door's centre to a point inside
 * room B and must end there. Anything that cannot be walked is listed in EXPECTED with the reason; the test also fails when an expected failure
 * stops failing, so the list cannot rot. There is no silent skip: a stair or a door with no valid start or end reports why.
 */
describe('walk gate: every stair is climbed and descended, every door is crossed', () => {
  const motions = [{ name: 'as scanned', move: (i: DollhouseInput) => i }, { name: 'rigidly moved', move: (i: DollhouseInput) => movedHome(i, MOTION) }];
  /** `homeId:connectionId` (stair) or `homeId:portal:<portal id>` (door) -> why it cannot be walked. */
  const EXPECTED: Record<string, string> = {
    'c-flat31:portal:wall:bed2:0|corridor:2#0': 'the aperture is 0.32 m wide (a door clipped by the room corner), narrower than the walker (2 x 0.2 m)',
    'g-unplaced-invalid:portal:wall:bed2:0|corridor:2#0': 'the aperture is 0.32 m wide (a door clipped by the room corner), narrower than the walker (2 x 0.2 m)',
    'e-duplex:portal:wall:A:1|R:3#1': 'the aperture is a 0.10 m sliver of the shared wall, narrower than the walker (2 x 0.2 m)',
    'j-stair-and-gallery:portal:wall:A:1|R:3#1': 'the aperture is a 0.10 m sliver of the shared wall, narrower than the walker (2 x 0.2 m)',
    'f-villa:portal:wall:attic1:3|hall2:1#1': 'the door opens straight onto the stairwell opening of stair-u2: its hall2 side is a hole, there is no floor behind it',
    'f-villa:portal:wall:hall1:1|master:3#0': 'the hall1 side of the door is the high end of stair-u2, 0.3 m away (a gap under the walker 0.4 m): the footprint is a wall there',
    'j-stair-and-gallery:portal:wall:T:3|W:1#0': 'the door opens onto the edge of the gallery void in W: the room side is a hole, there is no floor behind it',
    'm-clockwise-nest:portal:near:nook:d-nook': 'the nook door lies on the outer wall of its host room (the NEIGHBOUR search finds the host at distance 0): it opens to the outside, no room B lies beyond it',
  };
  const flips = (levels: (string | null)[]): number => levels.reduce((n, l, i) => (i > 0 && l !== levels[i - 1] ? n + 1 : n), 0);
  const roomContains = (s: DollhouseSpace, p: [number, number]): boolean => {
    const ring = s.room.floorPolygon.map((q) => {
      const h = spaceToHome(s, 0, q);
      return [h.x, h.z] as [number, number];
    });
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, zi] = ring[i]!;
      const [xj, zj] = ring[j]!;
      if (zi > p[1] !== zj > p[1] && p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi) + xi) inside = !inside;
    }
    return inside;
  };
  /**
   * Walks the points in order in steps of 5 cm. A walker that stalls short of a waypoint steers: it sidesteps up to 0.6 m either way (a door jamb 0.1 m
   * off the stair's axis is no reason to stop) and carries on; `steers` counts the sidesteps so a path that needs many is visible.
   */
  const walkLine = (walk: HomeWalk, start: WalkPose, points: [number, number][], reach = 0.02): { pose: WalkPose; trail: WalkPose[]; stuck: boolean; steers: number } => {
    let pose = start;
    const trail: WalkPose[] = [start];
    let steers = 0;
    const move = (to: [number, number]): boolean => {
      const next = stepHomeWalk(walk, pose, to);
      if (Math.hypot(next.x - pose.x, next.z - pose.z) < 1e-9) return false;
      pose = next;
      trail.push(pose);
      return true;
    };
    for (const wp of points) {
      let pt: [number, number] = wp; // steering shifts the target sideways for the rest of the approach
      for (let i = 0, budget = 4000; i < budget; i++) {
        const d = Math.hypot(pt[0] - pose.x, pt[1] - pose.z);
        if (d < reach) break;
        const k = Math.min(0.05, d) / d;
        if (move([pose.x + (pt[0] - pose.x) * k, pose.z + (pt[1] - pose.z) * k])) continue;
        const px = -(pt[1] - pose.z) / d;
        const pz = (pt[0] - pose.x) / d;
        let moved = false;
        for (const off of [0.15, -0.15, 0.3, -0.3, 0.45, -0.45, 0.6, -0.6]) {
          if (move([pose.x + px * off, pose.z + pz * off])) {
            moved = true;
            steers++;
            pt = [pt[0] + px * off, pt[1] + pz * off];
            break;
          }
        }
        if (!moved || steers > 24) return { pose, trail, stuck: true, steers };
      }
    }
    return { pose, trail, stuck: false, steers };
  };

  const walked = new Set<string>();
  const check = (key: string, label: string, run: () => string | null) => {
    const why = EXPECTED[key];
    const got = run();
    if (why) expect(got, `${label} is listed as an expected failure (${why}) but now works: remove it from EXPECTED`).not.toBeNull();
    else {
      expect(got, label).toBeNull();
      walked.add(key);
    }
  };

  for (const h of corpus) {
    for (const mo of motions) {
      const input = mo.move(h.input);
      const stairs = homeStairs(input, (s) => isDollhouseDrawable(s as DollhouseSpace, input.levels));
      const voids = spaceVoids(input).voids;
      const walk = buildHomeWalk(input, { voids });
      for (const st of stairs) {
        if (!st.layout || st.lowerLevelId === null || st.upperLevelId === null || st.lowerY === null || st.upperY === null) continue;
        const layout = st.layout;
        const lower = st.lowerLevelId;
        caseOf(h, `walk: stair ${st.connectionId.slice(0, 8)} is climbed along its arrow and descended (${mo.name})`, () => {
          check(`${h.id}:${st.connectionId}`, `${h.id} stair ${st.connectionId}`, () => {
            const a0 = layout.arrow[0]!;
            // The nearest valid spot on the lower floor to the foot of the arrow (the usual one is straight before the first tread; a stair that starts
            // against a wall is entered from beside its bottom treads).
            let start: WalkPose | null = null;
            let bestD = Infinity;
            for (let dx = -1.6; dx <= 1.6; dx += 0.1) {
              for (let dz = -1.6; dz <= 1.6; dz += 0.1) {
                const at: [number, number] = [a0[0] + dx, a0[1] + dz];
                const d = Math.hypot(dx, dz);
                if (d >= bestD) continue;
                const pose = homeWalkProbe(walk, at, st.lowerY!);
                if (pose && pose.surface === 'ROOM' && pose.levelId === lower) {
                  start = pose;
                  bestD = d;
                }
              }
            }
            if (!start) return 'no valid spot on the lower floor within 1.6 m of the foot of the arrow';
            const n = layout.arrow.length;
            const l1 = layout.arrow[n - 1]!;
            const l0 = layout.arrow[n - 2]!;
            const ll = Math.hypot(l1[0] - l0[0], l1[1] - l0[1]);
            const beyond: [number, number] = [l1[0] + ((l1[0] - l0[0]) / ll) * 0.8, l1[1] + ((l1[1] - l0[1]) / ll) * 0.8];
            // The leading arrow points that are no valid place (a stair that starts within the wall clearance) are not waypoints: the bottom treads are
            // entered from beside. The exit 0.8 m beyond the top edge is best effort: a top edge beside a wall has no floor to stand on past it.
            const arrowPts = layout.arrow.map((q): [number, number] => [q[0], q[1]]);
            let first = 0;
            while (first < arrowPts.length - 1 && !homeWalkProbe(walk, arrowPts[first]!, st.lowerY!)) first++;
            const wayUp = arrowPts.slice(first);
            const up = walkLine(walk, start, wayUp, 0.25);
            const at = (p: WalkPose) => `(${p.x.toFixed(2)}, ${p.z.toFixed(2)}, y ${p.y.toFixed(2)}, ${p.surface})`;
            if (up.stuck) return `stuck going up at ${at(up.pose)}`;
            const exit = walkLine(walk, up.pose, [beyond], 0.1);
            up.trail.push(...exit.trail.slice(1));
            up.pose = exit.pose;
            if (exit.stuck && !(up.pose.surface === 'ROOM' && up.pose.levelId === st.upperLevelId)) return `stuck at the top edge at ${at(up.pose)}`;
            if (up.pose.levelId !== st.upperLevelId) return `up: ended on level ${up.pose.levelId} at ${at(up.pose)}, not ${st.upperLevelId}`;
            // The floor above may be a raised area of its room: the end is on or at most a step above the stair's upper floor.
            if (up.pose.y < st.upperY! - 0.05 || up.pose.y > st.upperY! + 0.45) return `up: ended at y ${up.pose.y.toFixed(2)}, the upper floor is ${st.upperY!.toFixed(2)}`;
            if (flips(up.trail.map((q) => q.levelId)) !== 1) return `up: ${flips(up.trail.map((q) => q.levelId))} level changes, not 1`;
            const firstStair = up.trail.findIndex((q) => q.surface === 'STAIR');
            if (firstStair < 0) return 'up: never on the stair';
            for (let i = Math.max(1, firstStair); i < up.trail.length; i++) if (up.trail[i]!.y < up.trail[i - 1]!.y - 1e-6) return `up: height drops ${up.trail[i - 1]!.y.toFixed(3)} -> ${up.trail[i]!.y.toFixed(3)} at ${at(up.trail[i]!)}`;
            // Down again along the way it came up (every 0.3 m of the ascent, reversed): the descent is the same walk the other way round.
            const back: [number, number][] = [];
            let lastKept = up.trail[up.trail.length - 1]!;
            for (let i = up.trail.length - 2; i >= 0; i--) {
              const q = up.trail[i]!;
              if (Math.hypot(q.x - lastKept.x, q.z - lastKept.z) >= 0.3) {
                back.push([q.x, q.z]);
                lastKept = q;
              }
            }
            const down = walkLine(walk, up.pose, [...back, [start.x, start.z]], 0.05);
            if (down.stuck) return `stuck coming down at ${at(down.pose)}`;
            if (down.pose.levelId !== lower) return `down: ended on level ${down.pose.levelId}, not ${lower}`;
            if (down.pose.y < st.lowerY! - 0.15 || down.pose.y > st.lowerY! + 0.45) return `down: ended at y ${down.pose.y.toFixed(2)}, the lower floor is ${st.lowerY!.toFixed(2)}`;
            if (flips(down.trail.map((q) => q.levelId)) !== 1) return `down: ${flips(down.trail.map((q) => q.levelId))} level changes, not 1`;
            for (const q of [...up.trail, ...down.trail]) {
              const bad = violation(input, q, stairs, voids, walk);
              if (bad) return `${bad} at ${at(q)}`;
            }
            return null;
          });
        });
      }
      for (const q of walk.portals) {
        caseOf(h, `walk: door ${q.id.slice(0, 40)} is crossed from room A to room B (${mo.name})`, () => {
          check(`${h.id}:portal:${q.id}`, `${h.id} door ${q.id}`, () => {
            const a = input.spaces.find((x) => x.id === q.spaceAId)!;
            const b = input.spaces.find((x) => x.id === q.spaceBId)!;
            const roomA = walk.rooms.find((r) => r.spaceId === q.spaceAId)!;
            const gap = q.length - 0.6;
            const alongDir = (t: number): [number, number] => [q.centre[0] + q.dir[0] * t, q.centre[1] + q.dir[1] * t];
            let start: WalkPose | null = null;
            for (let t = 0.2; t <= 1.5 && !start; t += 0.05) {
              const pt = alongDir(-t);
              const pose = homeWalkProbe(walk, pt, roomA.baseY);
              if (pose && pose.surface !== 'PORTAL' && roomContains(a, pt)) start = pose;
            }
            if (!start) return `no valid start inside room ${a.id} on the line before the door centre (door ${q.width.toFixed(2)} m wide)`;
            let end: [number, number] | null = null;
            for (let t = gap + 0.2; t <= gap + 1.5 && !end; t += 0.05) {
              const pt = alongDir(t);
              const pose = homeWalkProbe(walk, pt, walk.rooms.find((r) => r.spaceId === b.id)!.baseY);
              if (pose && pose.surface !== 'PORTAL' && roomContains(b, pt)) end = pt;
            }
            if (!end) return `no valid end inside room ${b.id} on the line past the door (door ${q.width.toFixed(2)} m wide)`;
            const r = walkLine(walk, start, [alongDir(gap / 2), end]);
            if (r.stuck) return `stuck at (${r.pose.x.toFixed(2)}, ${r.pose.z.toFixed(2)}, ${r.pose.surface} ${r.pose.surfaceId}) on the way through`;
            if (Math.hypot(r.pose.x - end[0], r.pose.z - end[1]) > 0.05 || !roomContains(b, [r.pose.x, r.pose.z])) return `ended in ${r.pose.spaceId} at (${r.pose.x.toFixed(2)}, ${r.pose.z.toFixed(2)}), not in ${b.id}`;
            for (const p of r.trail) {
              const bad = violation(input, p, stairs, voids, walk);
              if (bad) return `${bad} at (${p.x.toFixed(2)}, ${p.z.toFixed(2)})`;
            }
            return null;
          });
        });
      }
    }
  }
  it('reports the expected failures', () => {
    const keys = [...walked].sort();
    console.info(`[walk gate] stairs climbed and descended (${keys.filter((k) => !k.includes(':portal:')).length}): ${keys.filter((k) => !k.includes(':portal:')).join(', ')}`);
    console.info(`[walk gate] doors crossed: ${keys.filter((k) => k.includes(':portal:')).length}`);
    console.info(`[walk gate] expected failures: ${Object.keys(EXPECTED).length}\n${Object.entries(EXPECTED).map(([k, v]) => `  ${k}: ${v}`).join('\n')}`);
    // Every expected failure names a stair or door of a corpus home that exists.
    for (const k of Object.keys(EXPECTED)) expect(corpus.some((h) => k.startsWith(`${h.id}:`)), k).toBe(true);
    expect(keys.length).toBeGreaterThan(40);
  });
});

describe('triangle budget: what the engine hands to the renderer', () => {
  const triangles = (value: unknown) => meshesIn(value).reduce((n, { mesh }) => n + mesh.indices.length / 3, 0);
  for (const home of corpus) {
    it(`${home.id}: the shell stays under 5 000 triangles (P3-3e budget); the other parts are reported`, () => {
      const sh = shell(home.input);
      const dh = dollhouse(home.input);
      const perStair = dh.stairs.map((s) => `${s.connectionId} ${triangles(s)}`).join(', ');
      console.info(`[homeCorpus triangles] ${home.id}: shell ${sh.triangles}, rooms ${triangles(dh.rooms)}, stairs ${triangles(dh.stairs)} (${perStair || 'none'}), guards ${triangles(dh.voidGuards ?? [])}`);
      expect(sh.triangles).toBeLessThan(5000);
    });
  }
});

// ───────────────────────────── timing budget on the 17-room home ─────────────────────────────

/** Best of `runs` after one warm-up, in ms; each run gets a fresh deep copy so nothing is served from an identity cache. */
function bestOf<T>(make: () => T, fn: (x: T) => unknown, runs = 5): number {
  fn(make());
  let best = Infinity;
  for (let i = 0; i < runs; i++) {
    const x = make();
    const t0 = performance.now();
    fn(x);
    best = Math.min(best, performance.now() - t0);
  }
  return best;
}

/**
 * Measured on this machine (the author's Mac, Node under vitest), three separate runs, each the best of 5 after one warm-up, in ms:
 * homePlan (4 levels) 17.6 to 25.8 (one run under load: 194.7), homeAreaTable 5.7 to 6.5, drawing + DXF (4 levels and the whole home) 61.5 to
 * 135.3, sharedWalls 0.1, spaceVoids 2.8 to 4.5, homeStairs 0.4, homeDollhouse 6.3 to 11.4, homeDollhouse with shared walls 5.4 to 39.6,
 * shell + level grounds 3.5 to 8.8, homeBoxes 0.1 to 0.2, nestedPairs 0.0 to 0.1.
 * The budgets are about 5 to 10 times the worst of those figures (CI multiplies them by PERF_BUDGET_SCALE): they catch an order-of-magnitude
 * regression, not noise. Ratios of tiny timings are not compared. The phone budget (vision section 4) is a rendering budget and is measured on
 * the device, see docs/tasks/mobile/P3-gates.md (gate 2).
 */
describe('performance budget: the 17-room four-level home (best of 5 after a warm-up on a fresh copy of the input)', () => {
  const stress = corpus.find((h) => h.id === 'h-stress17')!;
  const fresh = () => structuredClone(stress.input) as DollhouseInput;
  const levels = stress.input.levels.map((l) => l.id);

  const ctx17 = homeDollhouseRooms(stress.input);
  const contents17 = syntheticContents(ctx17, 6, 3);
  const entries: [string, (i: DollhouseInput) => unknown, number][] = [
    ['homePlan (all levels)', (i) => levels.map((l) => homePlan(i, l)), 500],
    ['homeAreaTable', (i) => homeAreaTable(i), 100],
    ['homePlanDrawing + planDrawingToDxf (all levels and the whole home)', (i) => [...levels, null].map((l) => planDrawingToDxf(homePlanDrawing(i, l))), 1000],
    ['sharedWalls', (i) => sharedWalls(i), 100],
    ['spaceVoids', (i) => spaceVoids(i), 100],
    ['homeStairs', (i) => homeStairs(i), 50],
    ['homeDollhouse (rooms, stairs, cuts)', (i) => homeDollhouse(i), 500],
    ['homeDollhouse with shared walls', (i) => homeDollhouse(i, { sharedWalls: sharedWalls(i) }), 500],
    ['homeShellMeshes + homeLevelGrounds', (i) => homeLevelGrounds(i, homeShellMeshes(i)), 500],
    ['homeBoxes (17 rooms x 6 objects; the room meshes and contents are built outside the timer)', () => homeBoxes(ctx17, contents17), 50],
    ['nestedPairs', (i) => nestedPairs(i), 20],
  ];
  for (const [name, fn, budget] of entries) {
    it(`${name} stays under ${budget} ms`, () => {
      const best = bestOf(fresh, fn);
      expect(best, `${name}: best of 5 = ${best.toFixed(1)} ms`).toBeLessThan(perfBudget(budget));
    });
  }
});
