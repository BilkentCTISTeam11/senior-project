import pc from 'polygon-clipping';
import { describe, expect, it } from 'vitest';
import { rotateY, type Vec2 } from '@keyif/scene-schema';
import { homeContentsOf, homeBoxes, HOME_BOXES_MAX } from './homeBoxes';
import { homeAreaTable, areaTableToCsv, type AreaTable } from './homeAreaTable';
import { homeDollhouse, homeDollhouseRooms, homeDollhouseStairs, isDollhouseDrawable, stairMeshes, type DollhouseInput, type DollhouseSpace } from './homeDollhouse';
import { homePlan, type HomePlan } from './homePlan';
import { homeShellMeshes, homeLevelGrounds, upFacingArea } from './homeShell';
import { homeStairs, planStairsFor } from './homeStairs';
import { homeVoids, spaceVoids, VOID_THRESHOLDS } from './homeVoids';
import { nestedPairs, nestedShare } from './nestedPairs';
import { sessionBlocks, type BlockSpaceLike } from './placementBlock';
import { homePlanDrawing, PLAN_LAYERS, type PlanDrawing } from './planDrawing';
import { planDrawingToDxf } from './planDxf';
import { classifyNesting } from './roomMerge';
import { sharedWalls, SHARED_D_MAX, SHARED_D_MIN } from './sharedWalls';
import type { StairWarningCode } from './stairs';
import { structureCorners } from './structures';
import { perfBudget } from './testing/perfBudget';
import { validateZones, zoneAreas } from './zones';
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
 * the gate stays green while the finding is visible, and turns red the day the engine is fixed (the entry is then removed).
 */
const FINDINGS: Record<string, string> = {
  // Finding F1 (stairwellOpening, the union of the tread polygons in stairwell.ts): the opening a stair cuts in the upper floor is not
  // frame independent. Unrotated it is the clean outline (a straight stair: 4 vertices, a U stair: 10); in a rotated frame the union keeps
  // every tread edge as a vertex on the straight sides (a straight stair: 14 to 24 vertices, a U stair: 17 to 29: cosmetic, areas agree to
  // 0.01 m2). Two real topology defects on top of that, both on the villa's U stairs: at theta 0.7 / shift 13.7, -8.4 the outline of stair-u1 runs
  // back over itself (a zero-width spike, 21 vertices, perimeter 10.02 m instead of 9.48 m) and stair-u2 falls into two rings (15 + 11 vertices);
  // in a sweep of 16 angles with a shift that grows with the angle only (theta 0.05, shift 0) stair-u2 splits as well (21 + 11), the other 30
  // stair poses gave one ring. The result depends on the shift as well as the angle, which points at floating-point near-coincident tread edges.
  'a-evim:stairwell opening: no redundant collinear vertices': 'Evim stair (real data, direction -2.857 rad), unmoved: 17 vertices, 10 of them on a straight line (cosmetic)',
  'b-evim-merged:stairwell opening: no redundant collinear vertices': 'same stair as Evim: 17 vertices, 10 redundant (cosmetic)',
  'a-evim:moved: stairwell opening: no redundant collinear vertices': '17 vertices, 10 redundant (as unmoved; cosmetic)',
  'b-evim-merged:moved: stairwell opening: no redundant collinear vertices': '17 vertices, 10 redundant (as unmoved; cosmetic)',
  'e-duplex:moved: stairwell opening: no redundant collinear vertices': 'straight stair: 4 vertices unmoved, 20 moved (16 on a straight line; cosmetic)',
  'f-villa:moved: stairwell opening: no redundant collinear vertices': 'U stair: 10 vertices unmoved, 21 moved (12 on a straight line; cosmetic)',
  'h-stress17:moved: stairwell opening: no redundant collinear vertices': 'straight stair: 4 vertices unmoved, 14 moved (10 on a straight line; cosmetic)',
  'f-villa:moved: stairwell opening: one spike-free ring per linear stair': 'REAL: stair-u1 has a spike in its outline; stair-u2 splits into two rings (15 + 11 vertices)',
  'f-villa:rigid: the stair outlines of the drawing have the same length': 'REAL, consequence of the stairwell finding: the L1 drawing has A-STAIR-E- polylines 60 882 mm long unmoved and 62 088 mm moved (1 206 mm more, the spike); the L2 drawing has 5 stair polylines unmoved and 7 moved (the split ring)',
  // Finding F2 (planDrawing, minor): the unrotated U stair's stairwell outline carries a repeated vertex (two vertices 1.7e-13 mm apart).
  'f-villa:homePlanDrawing: no polyline repeats a vertex (consecutive vertices at least 1 micrometre apart)': 'A-STAIR-E- closed polyline of the L1 drawing, vertex 1 of 10 repeats vertex 2 (1.7e-13 mm); the DXF text carries two identical consecutive vertices (2290.0,-350.0 twice)',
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
  it('has the eight homes of the gate', () => {
    expect(corpus.map((h) => h.id)).toEqual(['a-evim', 'b-evim-merged', 'c-flat31', 'd-open-plan-l', 'e-duplex', 'f-villa', 'g-unplaced-invalid', 'h-stress17']);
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
          expect(nonEmpty(l.cap), `cap of ${l.levelId}`).toBe(true);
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

// ───────────────────────────── triangle counts (vision section 4, the engine half of gate 2) ─────────────────────────────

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
