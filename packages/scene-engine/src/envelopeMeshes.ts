import type { Vec2 } from '@keyif/scene-schema';
import type { MeshData } from './extrude';
import { offsetPolygon } from './offset';
import { boxAlong, EnvelopeBuilder, solidRects, type Rect } from './envelopeBuilder';
import { roofHeightAt } from './envelopeRoof';
import { finite } from './envelopeGeometry';
import {
  ENVELOPE_BAND_HEIGHT,
  ENVELOPE_PARAPET_THICKNESS,
  ENVELOPE_PLINTH_HEIGHT,
  ENVELOPE_SLOT_MATERIAL,
  type BalconyModel,
  type Envelope,
  type EnvelopeDetail,
  type EnvelopeExterior,
  type EnvelopeLevelMeshes,
  type EnvelopeMeshes,
  type EnvelopeMaterialGroup,
  type EnvelopeSlot,
  type EnvelopeStatsResult,
  type FacadeOpening,
  type FacadeSegment,
  type RoofCell,
  type RoofResult,
} from './envelopeTypes';
import { guardEdgeRails } from './stairRailings';

/** The flat cap's edge stands this far outside the wall face, so the slab edge and the skin's band are never coplanar (the shell's cap lift). */
const CAP_EDGE_LIFT = 0.003;
/** A frame bar of a window or door (m). */
const FRAME_BAR = 0.05;
const MULLION = 0.04;
/** A mullion is added to a glazed opening wider than this (m). */
const MULLION_ABOVE = 1.2;
/** Glass and frame sit this much in front of / behind each other so they never share a plane (m). */
const FRAME_LIFT = 0.004;
/** LOW detail draws an opening as one flat quad this far proud of the wall (the shell's `SHELL_OPENING_PROUD`). */
const FLAT_PROUD = 0.01;

type Slots = Map<EnvelopeSlot, EnvelopeBuilder>;
const slot = (s: Slots, name: EnvelopeSlot): EnvelopeBuilder => {
  let b = s.get(name);
  if (!b) {
    b = new EnvelopeBuilder();
    s.set(name, b);
  }
  return b;
};

type V3 = [number, number, number];

// ───────────────────────────── skin ─────────────────────────────

const GLAZED_KINDS = new Set(['WINDOW', 'FIXED', 'FOLDING', 'SLIDING', 'BALCONY_DOOR']);

function openingMeshes(s: Slots, seg: FacadeSegment, o: FacadeOpening, thickness: number, high: boolean): void {
  const dx = (seg.b[0] - seg.a[0]) / seg.length, dz = (seg.b[1] - seg.a[1]) / seg.length;
  const nx = seg.normal[0], nz = seg.normal[1];
  const P = (u: number, y: number, d = 0): V3 => [seg.a[0] + dx * u - nx * d, y, seg.a[1] + dz * u - nz * d];
  const N: V3 = [nx, 0, nz];
  const isDoor = o.kind === 'DOOR' || o.kind === 'ENTRANCE';
  if (!high) {
    // flat dark quad as in the shell: windows (and passages) glass, doors frame
    const slotName: EnvelopeSlot = isDoor ? 'frame' : 'glass';
    slot(s, slotName).quad(P(o.u0, o.y0, -FLAT_PROUD), P(o.u1, o.y0, -FLAT_PROUD), P(o.u1, o.y1, -FLAT_PROUD), P(o.u0, o.y1, -FLAT_PROUD), N, [[o.u0, o.y0], [o.u1, o.y0], [o.u1, o.y1], [o.u0, o.y1]]);
    return;
  }
  const r = Math.min(thickness - 0.05, 0.25);
  const reveal = slot(s, 'reveal');
  if (r >= 0.02) {
    reveal.quad(P(o.u0, o.y0), P(o.u0, o.y0, r), P(o.u0, o.y1, r), P(o.u0, o.y1), [dx, 0, dz]);
    reveal.quad(P(o.u1, o.y0), P(o.u1, o.y0, r), P(o.u1, o.y1, r), P(o.u1, o.y1), [-dx, 0, -dz]);
    reveal.quad(P(o.u0, o.y0), P(o.u1, o.y0), P(o.u1, o.y0, r), P(o.u0, o.y0, r), [0, 1, 0]);
    reveal.quad(P(o.u0, o.y1), P(o.u1, o.y1), P(o.u1, o.y1, r), P(o.u0, o.y1, r), [0, -1, 0]);
  }
  const d = r >= 0.02 ? r : 0;
  const q = (slotName: EnvelopeSlot, u0: number, u1: number, y0: number, y1: number, depth: number) =>
    slot(s, slotName).quad(P(u0, y0, depth), P(u1, y0, depth), P(u1, y1, depth), P(u0, y1, depth), N, [[u0, y0], [u1, y0], [u1, y1], [u0, y1]]);
  if (isDoor) {
    q('frame', o.u0, o.u1, o.y0, o.y1, d); // the door leaf
    return;
  }
  q('glass', o.u0, o.u1, o.y0, o.y1, d);
  if (o.kind === 'PASSAGE') return;
  if (GLAZED_KINDS.has(o.kind)) {
    const w = o.u1 - o.u0, h = o.y1 - o.y0;
    const f = Math.min(FRAME_BAR, w * 0.25, h * 0.25);
    const fd = d - FRAME_LIFT;
    q('frame', o.u0, o.u1, o.y1 - f, o.y1, fd);
    q('frame', o.u0, o.u1, o.y0, o.y0 + f, fd);
    q('frame', o.u0, o.u0 + f, o.y0 + f, o.y1 - f, fd);
    q('frame', o.u1 - f, o.u1, o.y0 + f, o.y1 - f, fd);
    if (w > MULLION_ABOVE + 1e-6) q('frame', (o.u0 + o.u1) / 2 - MULLION / 2, (o.u0 + o.u1) / 2 + MULLION / 2, o.y0 + f, o.y1 - f, fd);
  }
}

function skinSegment(s: Slots, seg: FacadeSegment, thickness: number, ground: boolean, high: boolean): void {
  const dx = (seg.b[0] - seg.a[0]) / seg.length, dz = (seg.b[1] - seg.a[1]) / seg.length;
  const N: V3 = [seg.normal[0], 0, seg.normal[1]];
  const holes: Rect[] = seg.openings.map((o) => ({ u0: o.u0, u1: o.u1, y0: o.y0, y1: o.y1 }));
  const rects = (name: EnvelopeSlot, u0: number, u1: number, ya: number, yb: number) => {
    for (const r of solidRects(u0, u1, ya, yb, holes)) {
      const P = (u: number, y: number): V3 => [seg.a[0] + dx * u, y, seg.a[1] + dz * u];
      slot(s, name).quad(P(r.u0, r.y0), P(r.u1, r.y0), P(r.u1, r.y1), P(r.u0, r.y1), N, [[r.u0, r.y0], [r.u1, r.y0], [r.u1, r.y1], [r.u0, r.y1]]);
    }
  };
  for (const part of seg.profile) {
    const H = part.y1 - part.y0;
    const bandH = Math.min(ENVELOPE_BAND_HEIGHT, H * 0.4);
    const plinthH = ground ? Math.min(ENVELOPE_PLINTH_HEIGHT, (H - bandH) * 0.5) : 0;
    rects('plinth', part.u0, part.u1, part.y0, part.y0 + plinthH);
    rects('skin', part.u0, part.u1, part.y0 + plinthH, part.y1 - bandH);
    rects('band', part.u0, part.u1, part.y1 - bandH, part.y1);
  }
  for (const o of seg.openings) openingMeshes(s, seg, o, thickness, high);
}

// ───────────────────────────── roofs ─────────────────────────────

const quantKey = (p: Vec2): string => `${Math.round(p[0] * 1e5)},${Math.round(p[1] * 1e5)}`;

/** A cell's rings moved by `d` (outer rings out, holes in: plain mitres, for tiny `d`). */
const growCell = (c: RoofCell, d: number): { rings: Vec2[][] } => ({ rings: [c.ring, ...c.holes].map((r) => (d === 0 ? r : offsetPolygon(r, d))) });

function roofSlab(s: Slots, roof: RoofResult, high: boolean): void {
  const top = slot(s, 'roof');
  const bottom = slot(s, 'soffit');
  const T = roof.thickness;
  const lift = roof.type === 'FLAT' ? CAP_EDGE_LIFT : 0;
  const cells = roof.cells.map((c) => ({ c, rings: growCell(c, lift).rings }));
  // an edge two cells share (a crease) has no rim
  const uses = new Map<string, number>();
  const edgeKey = (p: Vec2, q: Vec2) => {
    const a = quantKey(p), b = quantKey(q);
    return a < b ? `${a}|${b}` : `${b}|${a}`;
  };
  for (const { rings } of cells) for (const ring of rings) ring.forEach((p, i) => uses.set(edgeKey(p, ring[(i + 1) % ring.length]!), (uses.get(edgeKey(p, ring[(i + 1) % ring.length]!)) ?? 0) + 1));
  for (const { c, rings } of cells) {
    const [pa, pb, pc] = c.plane;
    const tris = top.face(rings, c.plane, true);
    if (high) bottom.face(rings, [pa, pb, pc - T], false, 0, tris);
    for (const ring of rings) {
      ring.forEach((p, i) => {
        const q = ring[(i + 1) % ring.length]!;
        if ((uses.get(edgeKey(p, q)) ?? 0) > 1) return;
        const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (l < 1e-9) return;
        const hp = pa * p[0] + pb * p[1] + pc, hq = pa * q[0] + pb * q[1] + pc;
        top.quad([p[0], hp, p[1]], [q[0], hq, q[1]], [q[0], hq - T, q[1]], [p[0], hp - T, p[1]], [(q[1] - p[1]) / l, 0, -(q[0] - p[0]) / l]);
      });
    }
  }
}

/** The walls of a pitched roof's free runs that rise to meet the roof plane (the gable ends): from the eave up to the surface. */
function roofWalls(s: Slots, roof: RoofResult): void {
  if (roof.type === 'FLAT') return;
  const skin = slot(s, 'skin');
  for (const run of roof.runs) {
    const len = Math.hypot(run.b[0] - run.a[0], run.b[1] - run.a[1]);
    if (len < 1e-3) continue;
    const cuts = new Set<number>([0, len]);
    for (const c of roof.cells) {
      const ring = c.ring;
      for (let i = 0; i < ring.length; i++) {
        const p = ring[i]!, q = ring[(i + 1) % ring.length]!;
        const rx = run.b[0] - run.a[0], rz = run.b[1] - run.a[1], ex = q[0] - p[0], ez = q[1] - p[1];
        const den = rx * ez - rz * ex;
        if (Math.abs(den) < 1e-12) continue;
        const t = ((p[0] - run.a[0]) * ez - (p[1] - run.a[1]) * ex) / den;
        const u = ((p[0] - run.a[0]) * rz - (p[1] - run.a[1]) * rx) / den;
        if (t > 1e-6 && t < 1 - 1e-6 && u >= -1e-9 && u <= 1 + 1e-9) cuts.add(t * len);
      }
    }
    const ss = [...cuts].sort((a, b) => a - b);
    const at = (v: number): Vec2 => [run.a[0] + ((run.b[0] - run.a[0]) / len) * v, run.a[1] + ((run.b[1] - run.a[1]) / len) * v];
    const hOf = (p: Vec2) => Math.max(roof.eaveY, roofHeightAt(roof.cells, p) ?? roof.eaveY);
    for (let i = 0; i + 1 < ss.length; i++) {
      if (ss[i + 1]! - ss[i]! < 1e-6) continue;
      const p = at(ss[i]!), q = at(ss[i + 1]!);
      const hp = hOf(p), hq = hOf(q);
      if (hp <= roof.eaveY + 1e-4 && hq <= roof.eaveY + 1e-4) continue;
      skin.quad([p[0], roof.eaveY, p[1]], [q[0], roof.eaveY, q[1]], [q[0], hq, q[1]], [p[0], hp, p[1]], [run.normal[0], 0, run.normal[1]]);
    }
  }
}

// ───────────────────────────── balconies ─────────────────────────────

function railingMesh(runs: readonly Vec2[][], floorY: number, height: number): MeshData | null {
  return guardEdgeRails(runs.map((pts) => ({ pts })), floorY, height, { style: 'BAR', setback: 0.04 }).mesh;
}

function balconyMesh(s: Slots, b: BalconyModel, high: boolean): void {
  const band = slot(s, 'band');
  if (b.slab && b.slab.length >= 3) {
    const T = b.slabThickness;
    const tris = band.face([b.slab], [0, 0, b.slabY], true);
    if (high) band.face([b.slab], [0, 0, b.slabY - T], false, 0, tris);
    b.edges.forEach((e) => {
      if (e.attached) return;
      band.wall(e.a, e.b, b.slabY - T, b.slabY, e.normal);
    });
    if (b.kind === 'GLAZED' && b.glazedHeight !== null) {
      const top = b.slabY + b.glazedHeight;
      const glass = slot(s, 'glass');
      const frame = slot(s, 'frame');
      for (const e of b.edges) {
        if (!e.glazed || e.attached) continue;
        const len = Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1]);
        if (len < 1e-3) continue;
        const nx = e.normal[0], nz = e.normal[1];
        const A: V3 = [e.a[0], b.slabY, e.a[1]], B: V3 = [e.b[0], b.slabY, e.b[1]];
        glass.quad(A, B, [B[0], top, B[2]], [A[0], top, A[2]], [nx, 0, nz], [[0, b.slabY], [len, b.slabY], [len, top], [0, top]]);
        if (high) {
          const o = FRAME_LIFT;
          const f = (y0: number, y1: number) => frame.quad([A[0] + nx * o, y0, A[2] + nz * o], [B[0] + nx * o, y0, B[2] + nz * o], [B[0] + nx * o, y1, B[2] + nz * o], [A[0] + nx * o, y1, A[2] + nz * o], [nx, 0, nz]);
          f(b.slabY, b.slabY + FRAME_BAR);
          f(top - FRAME_BAR, top);
        }
      }
      // the roof slab of the glazed balcony
      const rt = band.face([b.slab], [0, 0, top + 0.1], true);
      if (high) band.face([b.slab], [0, 0, top], false, 0, rt);
    }
  }
  if (b.guard) {
    if (b.guard.style === 'SOLID' && b.kind !== 'FRENCH_GUARD') {
      const par = slot(s, 'parapet');
      for (const run of b.guard.runs) {
        for (let i = 0; i + 1 < run.length; i++) {
          const p = run[i]!, q = run[i + 1]!;
          const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
          if (l < 1e-6) continue;
          // the floor is on the right of the run: the outer face looks to the left
          const out: Vec2 = [-(q[1] - p[1]) / l, (q[0] - p[0]) / l];
          boxAlong(par, p, q, out, b.slabY, b.slabY + b.guard.height, ENVELOPE_PARAPET_THICKNESS);
        }
      }
    } else {
      const m = railingMesh(b.guard.runs, b.slabY, b.guard.height);
      if (m) slot(s, 'guard').append(m);
    }
  }
}

// ───────────────────────────── the meshes ─────────────────────────────

/**
 * P3-9 S1: the envelope as merged `MeshData` per level and per MATERIAL SLOT (`skin`, `plinth`, `band`, `frame`, `glass`, `reveal`, `parapet`,
 * `guard`, `roof`, `soffit`; the web layer maps slots to materials, `ENVELOPE_SLOT_MATERIAL` says which share a draw call: at most 6 per level).
 * Home frame, metres. `HIGH` draws the facade minus its openings (exact rectangle decomposition: stacked and elevated apertures included), reveals
 * (depth `min(t - 0.05, 0.25)`), recessed glass with frame bars and a mullion, the plinth and the slab-edge band, soffits (overhangs and roofs) and the
 * balcony details; `LOW` the skin with flat dark quads 1 cm proud (windows `glass`, doors `frame`), no reveals, frames or soffits.
 * Roofs are closed solids (top, underside, rim; the flat cap's edge stands 3 mm outside the wall); gable ends rise from the eave to the roof
 * plane in the skin slot. A part whose build fails is left out; the function never throws. `exterior` is accepted for the web layer's finishes
 * (the engine's geometry does not depend on it).
 */
export function envelopeMeshes(env: Envelope, balconies: readonly BalconyModel[], roofs: readonly RoofResult[], _exterior: EnvelopeExterior, detail: EnvelopeDetail): EnvelopeMeshes {
  const high = detail === 'HIGH';
  const per = new Map<string, Slots>();
  const order: string[] = env.levels.map((l) => l.levelId);
  const slotsOf = (id: string): Slots => {
    let s = per.get(id);
    if (!s) {
      s = new Map();
      per.set(id, s);
      if (!order.includes(id)) order.push(id);
    }
    return s;
  };
  for (const l of env.levels) slotsOf(l.levelId);
  const thickness = env.thickness.value;
  const lowestId = env.levels[0]?.levelId;

  for (const seg of env.segments) {
    try {
      skinSegment(slotsOf(seg.levelId), seg, thickness, seg.levelId === lowestId, high);
    } catch {
      /* a segment that fails is left out */
    }
  }
  if (high) {
    for (const l of env.levels) {
      try {
        if (l.overhang.length > 0) slot(slotsOf(l.levelId), 'soffit').plane(l.overhang, l.baseY, false);
      } catch {
        /* no soffit */
      }
    }
  }
  for (const r of roofs) {
    try {
      const s = slotsOf(r.levelId);
      roofSlab(s, r, high);
      roofWalls(s, r);
      if (r.parapet !== null && finite(r.parapet)) {
        const par = slot(s, 'parapet');
        for (const run of r.runs) boxAlong(par, run.a, run.b, run.normal, r.eaveY, r.eaveY + r.parapet, ENVELOPE_PARAPET_THICKNESS);
      }
    } catch {
      /* a roof that fails is left out */
    }
  }
  for (const b of balconies) {
    try {
      balconyMesh(slotsOf(b.levelId), b, high);
    } catch {
      /* a balcony that fails is left out */
    }
  }

  const levels: EnvelopeLevelMeshes[] = order.map((levelId) => {
    const out: Partial<Record<EnvelopeSlot, MeshData>> = {};
    for (const [name, b] of per.get(levelId) ?? []) {
      const m = b.build();
      if (m) out[name] = m;
    }
    return { levelId, slots: out };
  });
  return { detail, levels };
}

/** Static budget numbers (like `HomeShell.triangles`): triangles and draw calls (one per non-empty material group of a level). */
export function envelopeStats(m: EnvelopeMeshes): EnvelopeStatsResult {
  let triangles = 0, drawCalls = 0, maxDrawCallsPerLevel = 0;
  for (const l of m.levels) {
    const groups = new Set<EnvelopeMaterialGroup>();
    for (const [name, mesh] of Object.entries(l.slots) as [EnvelopeSlot, MeshData][]) {
      if (mesh.indices.length === 0) continue;
      triangles += mesh.indices.length / 3;
      groups.add(ENVELOPE_SLOT_MATERIAL[name]);
    }
    drawCalls += groups.size;
    maxDrawCallsPerLevel = Math.max(maxDrawCallsPerLevel, groups.size);
  }
  return { triangles, drawCalls, maxDrawCallsPerLevel };
}
