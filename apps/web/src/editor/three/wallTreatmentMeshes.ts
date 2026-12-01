import { BufferAttribute, BufferGeometry } from 'three';
import { ledRuns, recessParts, wallPanelDepth, wallPanelParts, type LedRun, type TreatmentZone, type WallBox, type WallHole } from '@keyif/scene-engine';
import type { MaterialRef } from '@keyif/scene-schema';
import { wallZonePieces, type Rect } from '../designWalls/wallFrame';
import { LED_WASH_REACH } from './ledLook';
import type { WallFrameLike } from './designWallGeometry';

/**
 * CV3-10-2 (spec §4.1-§4.3, §7) — the meshes of one wall treatment zone, built from the engine's pure boxes (`wallPanelParts`, `recessParts`,
 * `ledRuns`) in the wall frame (`s` along the wall, `y` up, `d` into the room) and mapped to world space with the wall's frame. Pure; the caller
 * owns and disposes every geometry. Each part is ONE merged static geometry (one draw call):
 * - `panel`: every slat / board / moulding / sheet of the relief panel, cut around openings and recesses (1 cm reveal, engine);
 * - `lining`: the lining body (front face at the panel's back with the recess holes, ends, top / bottom where visible), each recess cavity
 *   (sides, top, floor), its back (unless it has its own `backFinish`) and its shelves;
 * - `recessBacks`: backs with a `backFinish`, one geometry per finish (only when set);
 * - `strips`: every LED strip of the zone (8 × 16 mm boxes); `diffuser`: one quad per strip on its 16 mm face (hidden live, the Render
 *   view's emitter); `wash`: one additive gradient quad per lit edge, 25 cm on the wall / ceiling / floor / recess back next to the strip.
 * Every geometry carries metre UVs with U along a face's longer side (the wood grain runs along U, like the storage fronts) and the
 * edge-band attribute `aEdge` (09r-2), so the cabinet materials (grain, relief, env map, edge band) apply unchanged.
 */

/** A wash or diffuser quad stands this far off the surface it lies on (clear of z-fighting with finish overlays at 3 mm). */
export const WALL_LED_SURFACE_LIFT = 0.004;
/** The diffuser quad stands this far off the strip face (the tracer's emitter must not be coplanar with the strip). */
export const WALL_LED_DIFFUSER_LIFT = 0.0005;

type Axis = 's' | 'y' | 'd';
type V3 = [number, number, number];

/** Accumulates axis-aligned quads in the wall frame as one indexed geometry. */
class QuadBuilder {
  readonly positions: number[] = [];
  readonly normals: number[] = [];
  readonly uvs: number[] = [];
  readonly edges: number[] = [];
  readonly indices: number[] = [];
  constructor(private readonly wall: WallFrameLike) {}

  private world(s: number, y: number, d: number): V3 {
    const { start, dir, inwardNormal: n } = this.wall;
    return [start[0] + dir[0] * s + n[0] * d, y, start[1] + dir[1] * s + n[1] * d];
  }

  private worldDir(ns: number, ny: number, nd: number): V3 {
    const { dir, inwardNormal: n } = this.wall;
    return [dir[0] * ns + n[0] * nd, ny, dir[1] * ns + n[1] * nd];
  }

  /**
   * A rectangle with its normal along `axis` (`sign` ±1) at `at`, spanning `a` × `b` on the two other axes (s/y for a d face, d/y for an s face,
   * s/d for a y face). `uvOverride` gives a wash quad its own (u, v) per corner.
   */
  face(axis: Axis, sign: 1 | -1, at: number, a: readonly [number, number], b: readonly [number, number], uvOverride?: readonly [number, number][]): void {
    if (a[1] - a[0] <= 1e-7 || b[1] - b[0] <= 1e-7) return;
    const corners: [number, number][] = [
      [a[0], b[0]],
      [a[1], b[0]],
      [a[1], b[1]],
      [a[0], b[1]],
    ];
    const toSyd = ([p, q]: [number, number]): V3 => (axis === 'd' ? [p, q, at] : axis === 's' ? [at, q, p] : [p, at, q]);
    const normal = this.worldDir(axis === 's' ? sign : 0, axis === 'y' ? sign : 0, axis === 'd' ? sign : 0);
    const base = this.positions.length / 3;
    const pts = corners.map((c) => this.world(...toSyd(c)));
    for (const p of pts) this.positions.push(...p);
    for (let i = 0; i < 4; i++) this.normals.push(...normal);
    const wa = a[1] - a[0];
    const wb = b[1] - b[0];
    const alongA = wa >= wb;
    corners.forEach(([p, q], i) => {
      const uv = uvOverride?.[i];
      if (uv) this.uvs.push(uv[0], uv[1]);
      else this.uvs.push(alongA ? p : q, alongA ? q : p);
      const lu = alongA ? p - a[0] : q - b[0];
      const lv = alongA ? q - b[0] : p - a[0];
      this.edges.push(lu, lv, alongA ? wa : wb, alongA ? wb : wa);
    });
    const e1 = pts[1]!.map((v, k) => v - pts[0]![k]!) as V3;
    const e2 = pts[2]!.map((v, k) => v - pts[0]![k]!) as V3;
    const cross: V3 = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const forward = cross[0] * normal[0] + cross[1] * normal[1] + cross[2] * normal[2] >= 0;
    this.indices.push(...(forward ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]).map((i) => base + i));
  }

  /** A box's faces; `skip` names faces that are never seen (e.g. 'd-' against the lining). */
  box(b: Pick<WallBox, 's' | 'y' | 'd'>, skip: ReadonlySet<string> = NO_SKIP): void {
    const { s, y, d } = b;
    if (!skip.has('d+')) this.face('d', 1, d[1], s, y);
    if (!skip.has('d-')) this.face('d', -1, d[0], s, y);
    if (!skip.has('s+')) this.face('s', 1, s[1], d, y);
    if (!skip.has('s-')) this.face('s', -1, s[0], d, y);
    if (!skip.has('y+')) this.face('y', 1, y[1], s, d);
    if (!skip.has('y-')) this.face('y', -1, y[0], s, d);
  }

  get empty(): boolean {
    return this.indices.length === 0;
  }

  build(): BufferGeometry | null {
    if (this.empty) return null;
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.positions), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.normals), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(this.uvs), 2));
    g.setAttribute('aEdge', new BufferAttribute(new Float32Array(this.edges), 4));
    g.setIndex(this.indices);
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }
}

const NO_SKIP: ReadonlySet<string> = new Set();
/** A panel member's back lies on the lining (or the back board): never seen. */
const PANEL_SKIP: ReadonlySet<string> = new Set(['d-']);

export interface WallTreatmentGeometry {
  panel: BufferGeometry | null;
  lining: BufferGeometry | null;
  recessBacks: { finish: MaterialRef; geometry: BufferGeometry }[];
  strips: BufferGeometry | null;
  diffuser: BufferGeometry | null;
  wash: BufferGeometry | null;
  runs: LedRun[];
}

export interface WallTreatmentOptions {
  /** The wall's openings (scanned and designed) as wall-frame rectangles. */
  openings?: readonly Rect[];
  ceilingHeight: number;
  /** `backFinish` identity, so equal finishes share one geometry. */
  finishKey?: (f: MaterialRef) => string;
}

const holeOf = (r: Rect): WallHole => ({ offset: r.u0, width: r.u1 - r.u0, sillHeight: r.y0, height: r.y1 - r.y0 });
const EPS = 1e-6;

/** The LED wash quads of one run (spec §4.2), into `q`: v = 0 at the strip, 1 at `LED_WASH_REACH`. */
function washOf(q: QuadBuilder, run: LedRun, zone: TreatmentZone, ceilingHeight: number): void {
  const front = zone.protrusion ?? 0;
  const lift = WALL_LED_SURFACE_LIFT;
  const s = run.box.s;
  const y0 = zone.bottom ?? 0;
  const y1 = zone.top;
  // uv corners in the face's (a, b) order: a = s along the wall, b = the second axis of the face.
  const vAlongB = (bStripSide: 'lo' | 'hi'): [number, number][] =>
    bStripSide === 'lo'
      ? [
          [0.5, 0],
          [0.5, 0],
          [0.5, 1],
          [0.5, 1],
        ]
      : [
          [0.5, 1],
          [0.5, 1],
          [0.5, 0],
          [0.5, 0],
        ];
  if (run.kind === 'PANEL_TOP') {
    const room = ceilingHeight - y1;
    // On the wall above the lining; a lining up to the ceiling washes the ceiling in front of it instead.
    if (room >= 0.02) q.face('d', 1, lift, s, [y1, Math.min(ceilingHeight, y1 + LED_WASH_REACH)], vAlongB('lo'));
    else q.face('y', -1, ceilingHeight - lift, s, [front, front + LED_WASH_REACH], vAlongB('lo'));
  } else if (run.kind === 'PANEL_BOTTOM') {
    // On the wall below a raised lining; a lining on the floor washes the floor in front of it.
    if (y0 >= 0.02) q.face('d', 1, lift, s, [Math.max(0, y0 - LED_WASH_REACH), y0], vAlongB('hi'));
    else q.face('y', 1, lift, s, [front, front + LED_WASH_REACH], vAlongB('lo'));
  } else {
    const recess = zone.recesses?.find((r) => r.id === run.recessId);
    if (!recess) return;
    const back = front - recess.depth;
    const reach = Math.min(LED_WASH_REACH, recess.top - recess.bottom);
    q.face('d', 1, back + lift, [recess.from, recess.to], [recess.top - reach, recess.top], vAlongB('hi'));
  }
}

/** The emitter face of one strip (its 16 mm face), into `q`: up for a top strip, down for a recess or a raised bottom strip. */
function diffuserOf(q: QuadBuilder, run: LedRun): void {
  const { s, y, d } = run.box;
  if (run.kind === 'PANEL_TOP') q.face('y', 1, y[1] + WALL_LED_DIFFUSER_LIFT, s, d);
  else if (run.kind === 'PANEL_BOTTOM' && y[0] <= 0.001) q.face('d', 1, d[1] + WALL_LED_DIFFUSER_LIFT, s, y);
  else q.face('y', -1, y[0] - WALL_LED_DIFFUSER_LIFT, s, d);
}

/**
 * Every geometry of one treated zone (a lining with a `panel` and/or `recesses`), or null for an untreated zone. Pure.
 */
export function wallTreatmentGeometry(zone: TreatmentZone, wall: WallFrameLike, options: WallTreatmentOptions): WallTreatmentGeometry | null {
  if (zone.protrusion === undefined || (!zone.panel && !zone.recesses?.length)) return null;
  const front = zone.protrusion;
  const y0 = zone.bottom ?? 0;
  const y1 = zone.top;
  const recesses = zone.recesses ?? [];
  const recessRects: Rect[] = recesses.map((r) => ({ u0: r.from, u1: r.to, y0: r.bottom, y1: r.top }));

  // Panel: cut around openings and recesses (the engine adds the 1 cm reveal).
  const panelQ = new QuadBuilder(wall);
  const parts = wallPanelParts(zone, [...(options.openings ?? []), ...recessRects].map(holeOf));
  for (const b of parts?.boxes ?? []) panelQ.box(b, PANEL_SKIP);
  const face = Math.max(0, front - (zone.panel ? Math.min(wallPanelDepth(zone.panel), front) : 0));

  // Lining body: its face at the panel's back (or at the front without a panel), the recesses cut out.
  const liningQ = new QuadBuilder(wall);
  if (face > EPS) {
    for (const r of wallZonePieces({ u0: zone.from, u1: zone.to, y0, y1 }, recessRects)) liningQ.face('d', 1, face, [r.u0, r.u1], [r.y0, r.y1]);
    liningQ.face('s', -1, zone.from, [0, face], [y0, y1]);
    liningQ.face('s', 1, zone.to, [0, face], [y0, y1]);
    if (y1 < options.ceilingHeight - 1e-3) liningQ.face('y', 1, y1, [zone.from, zone.to], [0, face]);
    if (y0 > 1e-3) liningQ.face('y', -1, y0, [zone.from, zone.to], [0, face]);
  }
  // Recess cavities: the sides, top and floor from the back to the lining face; then the back and the shelves (engine boxes).
  const backs = new Map<string, { finish: MaterialRef; q: QuadBuilder }>();
  const recessBoxes = recessParts(zone);
  recesses.forEach((r, i) => {
    const back = front - r.depth;
    const to = Math.max(back, face);
    liningQ.face('s', 1, r.from, [back, to], [r.bottom, r.top]);
    liningQ.face('s', -1, r.to, [back, to], [r.bottom, r.top]);
    liningQ.face('y', -1, r.top, [r.from, r.to], [back, to]);
    liningQ.face('y', 1, r.bottom, [r.from, r.to], [back, to]);
    for (const b of recessBoxes[i]?.boxes ?? []) {
      if (b.role === 'RECESS_BACK') {
        if (r.backFinish) {
          const key = options.finishKey?.(r.backFinish) ?? JSON.stringify(r.backFinish);
          let entry = backs.get(key);
          if (!entry) backs.set(key, (entry = { finish: r.backFinish, q: new QuadBuilder(wall) }));
          entry.q.face('d', 1, b.d[1], b.s, b.y);
        } else liningQ.face('d', 1, b.d[1], b.s, b.y);
      } else liningQ.box(b, PANEL_SKIP);
    }
  });

  // LED: strips, their diffuser faces and the washes.
  const runs = ledRuns(zone);
  const stripQ = new QuadBuilder(wall);
  const diffuserQ = new QuadBuilder(wall);
  const washQ = new QuadBuilder(wall);
  for (const run of runs) {
    stripQ.box(run.box);
    diffuserOf(diffuserQ, run);
    washOf(washQ, run, zone, options.ceilingHeight);
  }
  return {
    panel: panelQ.build(),
    lining: liningQ.build(),
    recessBacks: [...backs.values()].flatMap(({ finish, q }) => {
      const geometry = q.build();
      return geometry ? [{ finish, geometry }] : [];
    }),
    strips: stripQ.build(),
    diffuser: diffuserQ.build(),
    wash: washQ.build(),
    runs,
  };
}

/** Releases every geometry of a zone. */
export function disposeWallTreatment(g: WallTreatmentGeometry | null): void {
  if (!g) return;
  for (const x of [g.panel, g.lining, g.strips, g.diffuser, g.wash, ...g.recessBacks.map((b) => b.geometry)]) x?.dispose();
}

const trisOf = (g: BufferGeometry | null): number => (g?.index ? g.index.count / 3 : 0);

/**
 * Live draw calls and triangles of one zone (spec §7): panel, lining, recess backs, strips and (with the LED on) the wash; the diffuser is hidden
 * live and costs nothing.
 */
export function wallTreatmentStats(g: WallTreatmentGeometry | null, ledOn = true): { calls: number; triangles: number; panel: number; lining: number; led: number } {
  if (!g) return { calls: 0, triangles: 0, panel: 0, lining: 0, led: 0 };
  const led = trisOf(g.strips) + (ledOn ? trisOf(g.wash) : 0);
  const lining = trisOf(g.lining) + g.recessBacks.reduce((n, b) => n + trisOf(b.geometry), 0);
  const calls = (g.panel ? 1 : 0) + (g.lining ? 1 : 0) + g.recessBacks.length + (g.strips ? 1 : 0) + (ledOn && g.wash ? 1 : 0);
  return { calls, triangles: trisOf(g.panel) + lining + led, panel: trisOf(g.panel), lining, led };
}
