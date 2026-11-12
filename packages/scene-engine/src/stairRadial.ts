import { isRadialStairType, radialDerived, rotateY, type Vec2 } from '@keyif/scene-schema';
import type { MeshData } from './extrude';
import { MeshBuilder, type V3 } from './meshBuilder';
import { ensureCounterClockwise } from './polygon';
import type { StairInput, StairLayout, StairWarning, StairWinder } from './stairs';

/**
 * P3-6f f2: radial (spiral / helical) stair geometry in the home frame.
 *
 * Angles: a point at radius `r` and angle `phi` is `centre + r * rotateY([1, 0], phi)`, so a positive `phi` runs
 * counter-clockwise on screen (x right, z down) like every other stair angle. `rotation` CCW walks toward larger `phi`.
 * `direction` is the start angle (of the first riser's radial line); `radial.totalAngle` (degrees) runs from the first riser
 * to the arrival edge, with `delta = total / riserCount` (R5).
 *
 * Layout. `riserCount` = N. Wedge `i` (i = 0..N-1) spans `[i*delta, (i+1)*delta]` and has its own riser on its front edge
 * (the first included, R8). Its walking surface is `lowerY + (i + 1) * rise`, so the last wedge (N-1) is the arrival tread at
 * `upperY`: it belongs to the upper floor (not meshed as a tread, never cut by the stairwell) and its far edge, at
 * `start + total`, is the `topEdge`. The footprint is the outer circle (full disc for SPIRAL, the outer ring contour for
 * HELICAL) when the sweep covers 360 degrees or more, else the swept sector plus a 7.5 degree margin.
 *
 * Walking line: `walkR` from `radialDerived` (mid-width when the walkway <= 1.0 m, else 0.40 m from the inner edge; SPIRAL:
 * from the pole surface). `walkingGoing` is the arc length of one wedge on it; `narrowEnd` is the chord at the inner radius.
 */
export const RADIAL_SAMPLE_STEP = (7.5 * Math.PI) / 180;
/** Comfort guide for the going on the walking line of a radial stair (DIN 18065 spiral values are secondary), m. */
export const SPIRAL_GOING_MIN = 0.2;
/** Smallest clear walkway (outer - inner radius) before `SPIRAL_WIDTH`, m. */
export const SPIRAL_WIDTH_MIN = 0.6;
/** Winder-like narrow end of a HELICAL tread, m. */
export const SPIRAL_NARROW_MIN = 0.1;
/** Comfort guide for the outer diameter, m. */
export const SPIRAL_DIAMETER_MIN = 1.4;
/** In-flat head clearance for one turn above another (R1), m. */
export const SPIRAL_HEADROOM_MIN = 2.1;
/** Thickness subtracted from the rise-per-turn when computing the clearance (an open tread slab), m. */
export const SPIRAL_TREAD_THICKNESS = 0.04;

const EPS = 1e-9;
const emptyLayout = (): StairLayout => ({ flights: [], landings: [], footprint: [], arrow: [], topEdge: null, rises: [], winders: [], radial: null });

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** The validated radial inputs, or null when they are unusable (never a throw). */
export function radialInputs(p: StairInput): { centre: Vec2; start: number; dir: 1 | -1; outerR: number; innerR: number; total: number; n: number; kind: 'SPIRAL' | 'HELICAL' } | null {
  if (!isRadialStairType(p.type) || !p.radial) return null;
  const r = p.radial;
  if (!finite(r.outerRadius) || !finite(r.innerRadius) || !finite(r.totalAngle) || !finite(p.direction) || !p.origin || !finite(p.origin[0]) || !finite(p.origin[1]) || !finite(p.riserCount)) return null;
  if (r.innerRadius < 0 || r.outerRadius - r.innerRadius < 1e-3 || r.totalAngle <= 0) return null;
  const n = Math.round(p.riserCount);
  if (n < 1) return null;
  return {
    centre: [p.origin[0], p.origin[1]],
    start: p.direction,
    dir: r.rotation === 'CW' ? -1 : 1,
    outerR: r.outerRadius,
    innerR: r.innerRadius,
    total: (r.totalAngle * Math.PI) / 180,
    n,
    kind: p.type as 'SPIRAL' | 'HELICAL',
  };
}

const at = (c: Vec2, r: number, phi: number): Vec2 => {
  const d = rotateY([1, 0], phi);
  return [c[0] + r * d[0], c[1] + r * d[1]];
};

/** Plan angle (radians) of boundary `i` (0..N). */
const boundary = (a: { start: number; dir: number; total: number; n: number }, i: number): number => a.start + a.dir * ((a.total * i) / a.n);

/** Angles from `p0` to `p1` (inclusive) with spacing at most `RADIAL_SAMPLE_STEP`; the ends are exactly p0 and p1. */
function arcAngles(p0: number, p1: number): number[] {
  const k = Math.max(1, Math.ceil(Math.abs(p1 - p0) / RADIAL_SAMPLE_STEP - 1e-9));
  const out: number[] = [p0];
  for (let s = 1; s < k; s++) out.push(p0 + ((p1 - p0) * s) / k);
  out.push(p1);
  return out;
}

export function radialLayout(p: StairInput, lowerY: number, upperY: number): StairLayout {
  const a = radialInputs(p);
  if (!a) return emptyLayout();
  const rise = (upperY - lowerY) / a.n;
  const { centre, innerR, outerR } = a;
  const walkR = radialDerived(p.radial!, a.n).walkR;
  const delta = a.total / a.n;
  const winders: StairWinder[] = [];
  for (let i = 0; i < a.n; i++) {
    const p0 = boundary(a, i);
    const p1 = boundary(a, i + 1);
    const angs = arcAngles(p0, p1);
    const inner = angs.map((q) => at(centre, innerR, q));
    const outer = angs.map((q) => at(centre, outerR, q));
    winders.push({
      polygon: ensureCounterClockwise([...inner, ...[...outer].reverse()]),
      y: lowerY + (i + 1) * rise,
      riser: [inner[0]!, outer[0]!],
      pivot: [centre[0], centre[1]],
      walkingGoing: walkR * delta,
      narrowEnd: 2 * innerR * Math.sin(Math.min(Math.PI, delta) / 2),
      inner: [inner[0]!, inner[inner.length - 1]!],
      outer,
      innerArc: inner,
    });
  }
  // Footprint.
  const margin = RADIAL_SAMPLE_STEP;
  let footprint: Vec2[];
  if (a.total >= 2 * Math.PI - 1e-9) {
    footprint = [];
    for (let i = 0; i < 48; i++) footprint.push(at(centre, outerR, (i * RADIAL_SAMPLE_STEP)));
  } else {
    const angs = arcAngles(a.start - a.dir * margin, boundary(a, a.n) + a.dir * margin);
    const outerArc = angs.map((q) => at(centre, outerR, q));
    footprint = a.kind === 'SPIRAL' ? [[centre[0], centre[1]], ...outerArc] : [...angs.map((q) => at(centre, innerR, q)), ...[...outerArc].reverse()];
    footprint = ensureCounterClockwise(footprint);
  }
  const arrowAngs = arcAngles(a.start, boundary(a, a.n));
  const arrow = arrowAngs.map((q) => at(centre, walkR, q));
  const topPhi = boundary(a, a.n);
  return {
    flights: [],
    landings: [],
    footprint,
    arrow,
    topEdge: [at(centre, innerR, topPhi), at(centre, outerR, topPhi)],
    rises: Array<number>(a.n).fill(rise),
    winders,
    radial: { kind: a.kind, centre: [centre[0], centre[1]], innerR, outerR, startAngle: a.start, dir: a.dir, baseY: lowerY, walkR },
  };
}

/** Radial warnings (R3, R4, R1, R11); `RISE_INVALID` is handled by the caller. */
export function radialWarnings(p: StairInput, lowerY: number, upperY: number): StairWarning[] {
  const a = radialInputs(p);
  if (!a) return [];
  const out: StairWarning[] = [];
  const rise = (upperY - lowerY) / a.n;
  if (rise > 0.2 + EPS) out.push({ code: 'RISER_HIGH', value: rise });
  if (rise < 0.13 - EPS) out.push({ code: 'RISER_LOW', value: rise });
  const d = radialDerived(p.radial!, a.n);
  if (d.walkway < SPIRAL_WIDTH_MIN - EPS) out.push({ code: 'SPIRAL_WIDTH', value: d.walkway });
  if (d.going < SPIRAL_GOING_MIN - EPS) out.push({ code: 'SPIRAL_GOING', value: d.going });
  if (a.kind === 'HELICAL') {
    const narrow = 2 * a.innerR * Math.sin(Math.min(Math.PI, a.total / a.n) / 2);
    if (narrow < SPIRAL_NARROW_MIN - EPS) out.push({ code: 'SPIRAL_NARROW', value: narrow });
  }
  if (2 * a.outerR < SPIRAL_DIAMETER_MIN - EPS) out.push({ code: 'SPIRAL_DIAMETER', value: 2 * a.outerR });
  const hr = radialHeadroom(p, lowerY, upperY);
  if (hr !== null && hr < SPIRAL_HEADROOM_MIN - EPS) out.push({ code: 'SPIRAL_HEADROOM', value: hr });
  return out;
}

/** R1: tread to tread one turn up, `H * 360 / total - treadThickness`; only above 360 degrees (else null: no turn overlaps). */
export function radialHeadroom(p: StairInput, lowerY: number, upperY: number): number | null {
  if (!p.radial || !finite(p.radial.totalAngle) || p.radial.totalAngle <= 360 + EPS) return null;
  return ((upperY - lowerY) * 360) / p.radial.totalAngle - SPIRAL_TREAD_THICKNESS;
}

// ---- mesh ----------------------------------------------------------------------------------------------------------

const TREAD_THICKNESS = SPIRAL_TREAD_THICKNESS;
/** Height of a helical stringer band below the walking surface, m. */
const STRINGER_DEPTH = 0.25;

/**
 * Wedge treads (a slab of 0.04 m when `open`, else top face only), the riser in front of every wedge including the first
 * (omitted when `open`), the SPIRAL pole (radius innerR, floor to arrival), and for HELICAL the inner and outer helical
 * stringer bands (both faces). The arrival wedge (the last) is the upper floor: only its riser is built.
 */
export function radialMesh(layout: StairLayout, open: boolean): MeshData {
  const m = new MeshBuilder();
  const rd = layout.radial;
  if (!rd) return m.build();
  const { centre, baseY, innerR } = rd;
  const v = (p: Vec2, y: number): V3 => [p[0], y, p[1]];
  const n = layout.winders.length;
  const top = n > 0 ? layout.winders[n - 1]!.y : baseY;
  layout.winders.forEach((wd, i) => {
    const rise = i === 0 ? wd.y - baseY : wd.y - layout.winders[i - 1]!.y;
    // The wedge's arcs, from the stored boundary: `outer` is the sampled outer arc; the inner arc has the same angles.
    const outerPts = wd.outer;
    const innerPts = wd.innerArc ?? [wd.inner[0], wd.inner[1]];
    const phi0 = Math.atan2(-(outerPts[0]![1] - centre[1]), outerPts[0]![0] - centre[0]); // inverse of rotateY([1, 0], phi) = [cos, -sin]
    const last = i === n - 1;
    if (!last) {
      for (let k = 0; k + 1 < outerPts.length; k++) {
        const a = innerPts[k]!, b = outerPts[k]!, c = outerPts[k + 1]!, d = innerPts[k + 1]!;
        m.quad(v(a, wd.y), v(b, wd.y), v(c, wd.y), v(d, wd.y), [0, 1, 0]);
        if (open) {
          const yb = wd.y - TREAD_THICKNESS;
          m.quad(v(a, yb), v(b, yb), v(c, yb), v(d, yb), [0, -1, 0]);
          m.quad(v(b, wd.y), v(c, wd.y), v(c, yb), v(b, yb), [c[0] - centre[0], 0, c[1] - centre[1]]); // outer edge
          m.quad(v(a, wd.y), v(d, wd.y), v(d, yb), v(a, yb), [centre[0] - d[0], 0, centre[1] - d[1]]); // inner edge
        }
      }
      if (open) {
        const [i0, o0] = [innerPts[0]!, outerPts[0]!];
        const [i1, o1] = [innerPts[innerPts.length - 1]!, outerPts[outerPts.length - 1]!];
        const yb = wd.y - TREAD_THICKNESS;
        const ctr: V3 = [(i0[0] + o0[0] + i1[0] + o1[0]) / 4, 0, (i0[1] + o0[1] + i1[1] + o1[1]) / 4];
        const mid = (p: Vec2, q: Vec2): V3 => [(p[0] + q[0]) / 2 - ctr[0], 0, (p[1] + q[1]) / 2 - ctr[2]];
        m.quad(v(i0, wd.y), v(o0, wd.y), v(o0, yb), v(i0, yb), mid(i0, o0));
        m.quad(v(i1, wd.y), v(o1, wd.y), v(o1, yb), v(i1, yb), mid(i1, o1));
      }
    }
    if (!open) {
      // Riser in front of the wedge (its first radial line), facing back toward the wedge below.
      const [ri, ro] = wd.riser;
      const phi = phi0;
      // d/dphi of [cos, -sin] = [-sin, -cos]; the walking sense is dir * that, the riser faces against it.
      const tangent: Vec2 = [rd.dir * -Math.sin(phi), rd.dir * -Math.cos(phi)];
      m.quad(v(ri, wd.y - rise), v(ro, wd.y - rise), v(ro, wd.y), v(ri, wd.y), [-tangent[0], 0, -tangent[1]]);
    }
    if (rd.kind === 'HELICAL' && !last) {
      for (let k = 0; k + 1 < outerPts.length; k++) {
        const yT = wd.y;
        const yB = wd.y - STRINGER_DEPTH;
        const oa = outerPts[k]!, ob = outerPts[k + 1]!;
        const ia = innerPts[k]!, ib = innerPts[k + 1]!;
        const outN = (p: Vec2): V3 => [p[0] - centre[0], 0, p[1] - centre[1]];
        m.quad(v(oa, yB), v(ob, yB), v(ob, yT), v(oa, yT), outN([(oa[0] + ob[0]) / 2, (oa[1] + ob[1]) / 2]));
        m.quad(v(oa, yB), v(ob, yB), v(ob, yT), v(oa, yT), [-(oa[0] + ob[0]) / 2 + 2 * centre[0], 0, -(oa[1] + ob[1]) / 2 + 2 * centre[1]]);
        m.quad(v(ia, yB), v(ib, yB), v(ib, yT), v(ia, yT), outN([(ia[0] + ib[0]) / 2, (ia[1] + ib[1]) / 2]));
        m.quad(v(ia, yB), v(ib, yB), v(ib, yT), v(ia, yT), [-(ia[0] + ib[0]) / 2 + 2 * centre[0], 0, -(ia[1] + ib[1]) / 2 + 2 * centre[1]]);
      }
    }
  });
  if (rd.kind === 'SPIRAL') {
    const k = 24;
    for (let s = 0; s < k; s++) {
      const a0 = (s * 2 * Math.PI) / k;
      const a1 = ((s + 1) * 2 * Math.PI) / k;
      const p0 = at(centre, innerR, a0);
      const p1 = at(centre, innerR, a1);
      const mid = at(centre, innerR, (a0 + a1) / 2);
      m.quad(v(p0, baseY), v(p1, baseY), v(p1, top), v(p0, top), [mid[0] - centre[0], 0, mid[1] - centre[1]]);
    }
  }
  return m.build();
}
