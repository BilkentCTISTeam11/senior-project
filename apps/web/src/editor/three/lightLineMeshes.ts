import { BufferAttribute, BufferGeometry } from 'three';
import { LED_STRIP, LIGHT_WASH, offsetPolygonPerEdge, wallsOf, type LightLineGeometry, type LightRun, type LineFrame, type ResolvedWallZone, type WallBox } from '@keyif/scene-engine';
import type { RoomDocument, Vec2 } from '@keyif/scene-schema';
import { openingRects, wallZonePieces, zoneRect, type Rect } from '../designWalls/wallFrame';
import { QuadBuilder, WALL_LED_DIFFUSER_LIFT, WALL_LED_SURFACE_LIFT } from './wallTreatmentMeshes';
import type { WallFrameLike } from './designWallGeometry';

/**
 * CV3-11 (spec §4.1-§4.5, §7, §8) — the meshes of ALL the room's light lines, merged room-wide, from the engine's pure runs, profile bodies and
 * wash descriptors (`designOf(room).lightLines`). Pure; the caller disposes. One draw call each:
 * - `strips`: every strip (a slot's and a washer's sit inside the ceiling; a shadow gap's inside its channel: the glow is seen, not the strip);
 * - `profile`: the dark shadow-gap channels (closed boxes on the wall) and the thin reveal round every slot and washer face;
 * - `faces`: the flush diffuser faces of slots and washers, just under their ceiling plane (visible, and the Render view's emitters);
 * - `emitters`: hidden live, the Render view's emitters of coves (on the lip and between two steps) and shadow gaps (whose strips are not seen);
 * - `wash`: every additive gradient quad, one geometry; the per-line strength is the vertex alpha.
 * Each geometry knows which index range belongs to which wall or to the ceiling (`parts`), so `showShell` hides what stands on a faded surface.
 */

/** The cove wash hangs this far under the ceiling (spec §8). */
export const COVE_WASH_DROP = 0.002;
/** The flush diffuser face hangs this far under its ceiling plane. */
export const LINE_FACE_DROP = 0.003;
/** The reveal lies just above the faces, so where two slots cross a face covers the other's reveal. */
export const LINE_REVEAL_DROP = 0.002;
/** The dark reveal round a slot / washer face, metres. */
export const LINE_REVEAL = 0.006;
const WASH_END_FADE = 0.12;
/** The engine's own span tolerance: a span end this close to a wall's end is in the corner. */
const CORNER_TOLERANCE = 0.001;
const EPS = 1e-6;

/** A part shows while its wall or the ceiling is at least half shown (`shellFade`). */
export const SHOWN_FROM = 0.5;

/** What a part stands on: a room wall (its index) or the ceiling. */
export type ShellSurface = number | 'ceiling';
export interface LinePart {
  on: ShellSurface;
  start: number;
  count: number;
}
export interface LineMesh {
  geometry: BufferGeometry;
  parts: LinePart[];
  /** The full index, to restore what `showShell` blanked. */
  index: Uint32Array;
}
export interface LightLineMeshes {
  strips: LineMesh | null;
  profile: LineMesh | null;
  faces: LineMesh | null;
  emitters: LineMesh | null;
  wash: LineMesh | null;
}

export interface LightLineMeshOptions {
  room: Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight'> & { openings: RoomDocument['openings'] };
  /** The design's wall zones: a wall-hosted groove or wash lies on a lining's face, not behind it. */
  wallZones?: readonly Pick<ResolvedWallZone, 'wallIndex' | 'from' | 'to' | 'top' | 'bottom' | 'protrusion'>[];
}

const asWall = (f: LineFrame): WallFrameLike => ({ start: f.origin, dir: f.dir, inwardNormal: f.normal });

class Merge {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly uvs: number[] = [];
  private readonly colors: number[] = [];
  private readonly indices: number[] = [];
  private readonly parts: LinePart[] = [];
  constructor(private readonly tinted = false) {}

  add(q: QuadBuilder, on: ShellSurface, alpha = 1): void {
    if (q.empty) return;
    const base = this.positions.length / 3;
    this.parts.push({ on, start: this.indices.length, count: q.indices.length });
    this.positions.push(...q.positions);
    this.normals.push(...q.normals);
    this.uvs.push(...q.uvs);
    if (this.tinted) for (let i = 0; i < q.positions.length / 3; i++) this.colors.push(1, 1, 1, alpha);
    this.indices.push(...q.indices.map((i) => base + i));
  }

  build(): LineMesh | null {
    if (!this.indices.length) return null;
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.positions), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.normals), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(this.uvs), 2));
    if (this.tinted) g.setAttribute('color', new BufferAttribute(new Float32Array(this.colors), 4));
    g.setIndex(new BufferAttribute(new Uint32Array(this.indices), 1));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return { geometry: g, parts: this.parts, index: new Uint32Array(this.indices) };
  }
}

/** `rect` split into the pieces on the bare wall (`d` 0) and on each lining it crosses (`d` its protrusion). */
function onWallFaces(rect: Rect, wallIndex: number, zones: LightLineMeshOptions['wallZones']): { rect: Rect; d: number }[] {
  const linings = (zones ?? []).filter((z) => z.wallIndex === wallIndex && z.protrusion !== undefined);
  if (!linings.length) return [{ rect, d: 0 }];
  const out = wallZonePieces(rect, linings.map(zoneRect)).map((r) => ({ rect: r, d: 0 }));
  for (const z of linings) {
    const zr = zoneRect(z);
    const r: Rect = { u0: Math.max(rect.u0, zr.u0), u1: Math.min(rect.u1, zr.u1), y0: Math.max(rect.y0, zr.y0), y1: Math.min(rect.y1, zr.y1) };
    if (r.u1 - r.u0 > EPS && r.y1 - r.y0 > EPS) out.push({ rect: r, d: z.protrusion! });
  }
  return out;
}

/**
 * A gradient patch of the wash on a wall: the `piece` of the `whole` rectangle, at depth `d`, brightest at `from` (the strip side) and fading
 * out towards the strip's two ends.
 */
function wallWash(q: QuadBuilder, d: number, piece: Rect, whole: Rect, from: 'top' | 'bottom', corner: { start: boolean; end: boolean }): void {
  const e = Math.min(WASH_END_FADE, (whole.u1 - whole.u0) / 2);
  // An end in a room corner runs full into it (no fade, no notch).
  const uAt = (x: number) =>
    !corner.start && x < whole.u0 + e ? (0.5 * (x - whole.u0)) / e : !corner.end && x > whole.u1 - e ? 1 - (0.5 * (whole.u1 - x)) / e : 0.5;
  const vAt = (y: number) => (from === 'top' ? whole.y1 - y : y - whole.y0) / (whole.y1 - whole.y0);
  const cuts = [whole.u0, whole.u0 + e, whole.u1 - e, whole.u1];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const p: [number, number] = [Math.max(piece.u0, cuts[i]!), Math.min(piece.u1, cuts[i + 1]!)];
    if (p[1] - p[0] <= EPS) continue;
    q.face('d', 1, d, p, [piece.y0, piece.y1], [
      [uAt(p[0]), vAt(piece.y0)],
      [uAt(p[1]), vAt(piece.y0)],
      [uAt(p[1]), vAt(piece.y1)],
      [uAt(p[0]), vAt(piece.y1)],
    ]);
  }
}

/** One side of a wash band: a ring of the ceiling frame (vertex `i` on the wall `i`), the height it lies at and the place in the gradient (0 = at the strip). */
interface BandEdge {
  ring: readonly Vec2[];
  y: number;
  v: number;
}

/**
 * A mitred band of a cove's wash between two rings, one quad per wall (per piece where an opening that reaches above `cutAbove` breaks the strip).
 * It faces down, or with `facing` WALL into the room like the wall it runs along.
 */
function washBand(out: Merge, line: LightLineGeometry, room: LightLineMeshOptions['room'], from: BandEdge, to: BandEdge, cutAbove: number, facing: 'DOWN' | 'WALL' = 'DOWN'): void {
  for (const wall of wallsOf(room.floorPolygon)) {
    const run = line.runs.find((r) => r.wallIndex === wall.index);
    if (!run) continue;
    const next = (wall.index + 1) % from.ring.length;
    const along = (p: Vec2) => (p[0] - wall.start[0]) * wall.dir[0] + (p[1] - wall.start[1]) * wall.dir[1];
    const [p0, p1, q0, q1] = [from.ring[wall.index]!, from.ring[next]!, to.ring[wall.index]!, to.ring[next]!];
    const [a0, a1, b0, b1] = [along(p0), along(p1), along(q0), along(q1)];
    // The same openings as the strip's (those reaching up to it).
    let spans: [number, number][] = [[a0, a1]];
    for (const o of room.openings) {
      if (o.wallIndex !== wall.index || o.sillHeight + o.height <= cutAbove) continue;
      spans = spans
        .flatMap(([a, b]): [number, number][] => [
          [a, Math.min(b, o.offset)],
          [Math.max(a, o.offset + o.width), b],
        ])
        .filter(([a, b]) => b - a > 0.001);
    }
    const at = (edge: [Vec2, Vec2], y: number, start: number, end: number, s: number): [number, number, number] => {
      const t = (s - start) / (end - start);
      return [edge[0][0] + (edge[1][0] - edge[0][0]) * t, y, edge[0][1] + (edge[1][1] - edge[0][1]) * t];
    };
    const { normal } = run.frame;
    const q = new QuadBuilder(asWall(run.frame));
    for (const [a, b] of spans) {
      // A whole end keeps the mitre; a cut end is square.
      const ia = Math.abs(a - a0) < 1e-6 ? b0 : Math.max(a, b0);
      const ib = Math.abs(b - a1) < 1e-6 ? b1 : Math.min(b, b1);
      q.quad(
        [at([p0, p1], from.y, a0, a1, a), at([p0, p1], from.y, a0, a1, b), at([q0, q1], to.y, b0, b1, ib), at([q0, q1], to.y, b0, b1, ia)],
        facing === 'DOWN' ? [0, -1, 0] : [normal[0], 0, normal[1]],
        [
          [0.5, from.v],
          [0.5, from.v],
          [0.5, to.v],
          [0.5, to.v],
        ],
      );
    }
    out.add(q, 'ceiling', line.wash!.opacity);
  }
}

/** The wash of a cove on the lip: on the main ceiling, inward from the lip edge. */
function coveWash(out: Merge, line: LightLineGeometry, room: LightLineMeshOptions['room']): void {
  const wash = line.wash;
  const ring = wash?.ring;
  // The edges are paired with the room's walls by index, so a ring of another vertex count draws no wash.
  if (!wash || !ring || !line.runs.length || ring.length !== room.floorPolygon.length || wash.height <= EPS) return;
  if (wash.between) return gapWash(out, line, room, ring, wash.height, wash.between);
  const inset = offsetPolygonPerEdge(ring, ring.map(() => wash.height));
  if (!inset.ok || inset.polygon.length !== ring.length) return;
  const y = room.ceilingHeight - COVE_WASH_DROP;
  washBand(out, line, room, { ring, y, v: 0 }, { ring: inset.polygon, y, v: 1 }, line.runs[0]!.box.y[0] - 0.05);
}

/**
 * GENEL-28: the wash of a cove between two steps: on the gap's own ceiling from the strip (`ring`) toward the wall, and down the face of the outer
 * step, which is what one sees from the room. The light reaches as far as that of a lip; in a gap wider than that the face gets less of it.
 */
function gapWash(out: Merge, line: LightLineGeometry, room: LightLineMeshOptions['room'], ring: readonly Vec2[], width: number, between: NonNullable<NonNullable<LightLineGeometry['wash']>['between']>): void {
  const { outer, riser } = between;
  // The engine's own test of an opening: one that ends at the step's underside does not break the line.
  const cutAbove = between.underside + CORNER_TOLERANCE;
  const reach = LIGHT_WASH.cove.maxHeight;
  if (outer.length !== ring.length) return;
  const y = between.y - COVE_WASH_DROP;
  // The two bands meet in front of the step's face and never overlap: together they would draw a bright line there.
  const face = offsetPolygonPerEdge(outer, outer.map(() => WALL_LED_SURFACE_LIFT));
  if (!face.ok || face.polygon.length !== ring.length) return;
  const share = Math.min(1, reach / width);
  const far = ring.map(([x, z], i): Vec2 => [x + (face.polygon[i]![0] - x) * share, z + (face.polygon[i]![1] - z) * share]);
  washBand(out, line, room, { ring, y, v: 0 }, { ring: far, y, v: Math.min(1, width / reach) }, cutAbove);
  const top = Math.max(0, width / reach - 1);
  const down = Math.min(riser, (1 - top) * reach);
  if (top < 1 && down > EPS) washBand(out, line, room, { ring: face.polygon, y, v: top }, { ring: face.polygon, y: between.y - down, v: top + down / reach }, cutAbove, 'WALL');
}

/** The flush face of a slot or washer and its dark reveal, under the ceiling plane the profile body starts at. */
function ceilingFace(faces: Merge, profile: Merge, frame: LineFrame, box: WallBox): void {
  const y = box.y[0] - LINE_REVEAL_DROP;
  const wall = asWall(frame);
  const face = new QuadBuilder(wall);
  face.face('y', -1, box.y[0] - LINE_FACE_DROP, box.s, box.d);
  faces.add(face, 'ceiling');
  const reveal = new QuadBuilder(wall);
  const s: [number, number] = [box.s[0] - LINE_REVEAL, box.s[1] + LINE_REVEAL];
  reveal.face('y', -1, y, s, [box.d[0] - LINE_REVEAL, box.d[0]]);
  reveal.face('y', -1, y, s, [box.d[1], box.d[1] + LINE_REVEAL]);
  reveal.face('y', -1, y, [s[0], box.s[0]], box.d);
  reveal.face('y', -1, y, [box.s[1], s[1]], box.d);
  profile.add(reveal, 'ceiling');
}

/** Between two steps the strip's top lies on the gap's ceiling and its inner side on the next step: never seen, and they would z-fight. */
const GAP_STRIP_SKIP: ReadonlySet<string> = new Set(['y+', 'd+']);
const surfaceOf = (line: LightLineGeometry, run: LightRun): ShellSurface => (line.type === 'SHADOW_GAP' ? run.wallIndex! : 'ceiling');

/** Every merged geometry of the room's light lines. Null members have nothing to draw. */
export function lightLineGeometry(lines: readonly LightLineGeometry[], { room, wallZones }: LightLineMeshOptions): LightLineMeshes {
  const strips = new Merge();
  const profile = new Merge();
  const faces = new Merge();
  const emitters = new Merge();
  const wash = new Merge(true);
  for (const line of lines) {
    if (line.type === 'COVE') {
      for (const run of line.runs) {
        const strip = new QuadBuilder(asWall(run.frame));
        strip.box(run.box, line.gap ? GAP_STRIP_SKIP : undefined);
        strips.add(strip, 'ceiling');
        const emit = new QuadBuilder(asWall(run.frame));
        // On the lip the light goes up. Between two steps the strip touches the gap's ceiling, so it goes toward the wall, out of the same 16 mm.
        if (line.gap) emit.face('d', -1, run.box.d[0] - WALL_LED_DIFFUSER_LIFT, run.box.s, [run.box.y[1] - LED_STRIP.depth, run.box.y[1] - WALL_LED_DIFFUSER_LIFT]);
        else emit.face('y', 1, run.box.y[1] + WALL_LED_DIFFUSER_LIFT, run.box.s, run.box.d);
        emitters.add(emit, 'ceiling');
      }
      coveWash(wash, line, room);
      continue;
    }
    const run = line.runs[0];
    const body = line.profile[0];
    if (!run || !body) continue;
    const on = surfaceOf(line, run);
    // A shadow gap's end at the wall's start or end is in a corner.
    const length = line.type === 'SHADOW_GAP' ? wallsOf(room.floorPolygon)[run.wallIndex!]!.length : Number.POSITIVE_INFINITY;
    const atStart = (u: number) => line.type === 'SHADOW_GAP' && u <= CORNER_TOLERANCE;
    const atEnd = (u: number) => u >= length - CORNER_TOLERANCE;
    if (line.type === 'SHADOW_GAP') {
      const atCeiling = line.wash!.dir === 'DOWN';
      const index = run.wallIndex!;
      const wall = asWall(run.frame);
      const channel: Rect = { u0: body.box.s[0], u1: body.box.s[1], y0: body.box.y[0], y1: body.box.y[1] };
      for (const { rect, d } of onWallFaces(channel, index, wallZones)) {
        const groove = new QuadBuilder(wall);
        // No end face in a corner: it would z-fight the neighbouring wall's face.
        const skip = new Set(['d-', ...(atStart(rect.u0) ? ['s-'] : []), ...(atEnd(rect.u1) ? ['s+'] : [])]);
        groove.box({ s: [rect.u0, rect.u1], y: [rect.y0, rect.y1], d: [d + body.box.d[0], d + body.box.d[1]] }, skip);
        profile.add(groove, on);
        const strip = new QuadBuilder(wall);
        strip.box({ s: [rect.u0, rect.u1], y: run.box.y, d: [d + run.box.d[0], d + run.box.d[1]] });
        strips.add(strip, on);
        const emit = new QuadBuilder(wall);
        emit.face('y', atCeiling ? -1 : 1, atCeiling ? rect.y0 - WALL_LED_DIFFUSER_LIFT : rect.y1 + WALL_LED_DIFFUSER_LIFT, [rect.u0, rect.u1], [d, d + LED_STRIP.depth]);
        emitters.add(emit, on);
      }
    } else {
      const strip = new QuadBuilder(asWall(run.frame));
      strip.box(run.box);
      strips.add(strip, on);
      ceilingFace(faces, profile, body.frame, body.box);
    }
    if (!line.wash) continue;
    // Shadow gap and washer: a wash on the wall face, away from the line, never across a door or window.
    const index = run.wallIndex!;
    const up = line.wash.dir === 'UP';
    const edge = up ? body.box.y[1] : body.box.y[0];
    const whole: Rect = { u0: run.box.s[0], u1: run.box.s[1], y0: up ? edge : Math.max(0, edge - line.wash.height), y1: up ? edge + line.wash.height : edge };
    const q = new QuadBuilder(asWall(run.frame));
    for (const open of wallZonePieces(whole, openingRects(room, index)))
      for (const { rect, d } of onWallFaces(open, index, wallZones)) wallWash(q, d + WALL_LED_SURFACE_LIFT, rect, whole, up ? 'bottom' : 'top', { start: atStart(whole.u0), end: atEnd(whole.u1) });
    wash.add(q, index, line.wash.opacity);
  }
  return { strips: strips.build(), profile: profile.build(), faces: faces.build(), emitters: emitters.build(), wash: wash.build() };
}

/**
 * Hides (as zero-area triangles, so nothing is reallocated) every part standing on a surface `visible` says is faded away. Returns whether the mesh
 * still has anything to draw.
 */
export function showShell(mesh: LineMesh, visible: (on: ShellSurface) => boolean): boolean {
  const index = mesh.geometry.index!;
  const array = index.array as Uint32Array;
  let any = false;
  for (const part of mesh.parts) {
    const show = visible(part.on);
    any ||= show;
    if (show) array.set(mesh.index.subarray(part.start, part.start + part.count), part.start);
    else array.fill(0, part.start, part.start + part.count);
  }
  index.needsUpdate = true;
  return any;
}

const trisOf = (m: LineMesh | null): number => (m ? m.index.length / 3 : 0);

/** Live draw calls and triangles (spec §7): strips, profile, faces and, with the LED on, the wash; the emitters are hidden live. */
export function lightLineStats(g: LightLineMeshes, ledOn = true): { calls: number; tris: number } {
  const drawn = [g.strips, g.profile, g.faces, ledOn ? g.wash : null];
  return { calls: drawn.filter(Boolean).length, tris: drawn.reduce((n, m) => n + trisOf(m), 0) };
}

/** Releases every geometry. */
export function disposeLightLines(g: LightLineMeshes): void {
  for (const m of Object.values(g) as (LineMesh | null)[]) m?.geometry.dispose();
}
