import { MATERIAL_LOOKS, MATERIAL_PRESETS } from '@keyif/scene-engine/blueprint';
import { describe, expect, it } from 'vitest';
import {
  FIT_BOUND_SHARE,
  boundSaturated,
  median,
  FIT_DEFAULT_MAX_EVALUATIONS,
  FIT_FOLLOW_POINTS_FACTOR,
  FIT_SIDES,
  FIT_SIZE_WEIGHT,
  FIT_TEMPLATES,
  armchairThicknesses,
  boxSignedDistance,
  fit,
  dominantSide,
  fitHuber,
  fitVec3,
  geometryBounds,
  materialFor,
  outwardNormal,
  partsBounds,
  signedDistance,
  tubeSignedDistance,
  tiltedSlab,
  type FitTemplateOptions,
  type FitGeometry,
  type FitParams,
  type FitPart,
  type FitReport,
  type FitSide,
  type FitSize,
  type FitTemplateId,
  type FitVec3,
} from './index.js';

/** mulberry32: a small seeded PRNG, for the synthetic points only. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Sample {
  point: FitVec3;
  normal: FitVec3;
}

const NOISE = 0.003;

/** A slab as an axis-aligned box in its own frame, and back. */
const slabAsLocalBox = (g: Extract<FitGeometry, { kind: 'slab' }>): FitGeometry => ({
  kind: 'box',
  box: { min: fitVec3(-g.slab.half[0], -g.slab.half[1], -g.slab.half[2]), max: fitVec3(g.slab.half[0], g.slab.half[1], g.slab.half[2]) },
});
const slabToWorld = (g: Extract<FitGeometry, { kind: 'slab' }>, q: FitVec3, origin: boolean): FitVec3 => {
  const [a, b, c] = g.slab.axes;
  const o = origin ? g.slab.centre : fitVec3(0, 0, 0);
  return fitVec3(o.x + q.x * a.x + q.y * b.x + q.z * c.x, o.y + q.x * a.y + q.y * b.y + q.z * c.y, o.z + q.x * a.z + q.y * b.z + q.z * c.z);
};

function area(g: FitGeometry): number {
  if (g.kind === 'slab') return area(slabAsLocalBox(g));
  if (g.kind === 'box') {
    const { min, max } = g.box;
    const dx = max.x - min.x;
    const dy = max.y - min.y;
    const dz = max.z - min.z;
    return 2 * (dx * dy + dy * dz + dx * dz);
  }
  let len = 0;
  for (let i = 0; i + 1 < g.tube.path.length; i++) {
    const a = g.tube.path[i] as FitVec3;
    const b = g.tube.path[i + 1] as FitVec3;
    len += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
  }
  return 2 * Math.PI * g.tube.radius * len;
}

function sampleSurface(g: FitGeometry, rand: () => number): Sample {
  if (g.kind === 'slab') {
    const local = sampleSurface(slabAsLocalBox(g), rand);
    return { point: slabToWorld(g, local.point, true), normal: slabToWorld(g, local.normal, false) };
  }
  if (g.kind === 'box') {
    const { min, max } = g.box;
    const d = { x: max.x - min.x, y: max.y - min.y, z: max.z - min.z };
    const faces: { axis: 'x' | 'y' | 'z'; sign: number; area: number }[] = [];
    for (const axis of ['x', 'y', 'z'] as const) {
      const others = (['x', 'y', 'z'] as const).filter((a) => a !== axis);
      const a = d[others[0] as 'x'] * d[others[1] as 'x'];
      faces.push({ axis, sign: -1, area: a }, { axis, sign: 1, area: a });
    }
    const total = faces.reduce((s, f) => s + f.area, 0);
    let pick = rand() * total;
    let face = faces[faces.length - 1] as (typeof faces)[number];
    for (const f of faces) {
      if (pick < f.area) {
        face = f;
        break;
      }
      pick -= f.area;
    }
    const point = { x: min.x + rand() * d.x, y: min.y + rand() * d.y, z: min.z + rand() * d.z };
    point[face.axis] = face.sign < 0 ? min[face.axis] : max[face.axis];
    const normal = fitVec3(0, 0, 0);
    normal[face.axis] = face.sign;
    return { point, normal };
  }
  const path = g.tube.path;
  const lens: number[] = [];
  for (let i = 0; i + 1 < path.length; i++) {
    const a = path[i] as FitVec3;
    const b = path[i + 1] as FitVec3;
    lens.push(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z));
  }
  let pick = rand() * lens.reduce((s, l) => s + l, 0);
  let seg = lens.length - 1;
  for (let i = 0; i < lens.length; i++) {
    if (pick < (lens[i] as number)) {
      seg = i;
      break;
    }
    pick -= lens[i] as number;
  }
  const a = path[seg] as FitVec3;
  const b = path[seg + 1] as FitVec3;
  const l = lens[seg] as number;
  const u = { x: (b.x - a.x) / l, y: (b.y - a.y) / l, z: (b.z - a.z) / l };
  const helper = Math.abs(u.y) < 0.9 ? fitVec3(0, 1, 0) : fitVec3(1, 0, 0);
  const cross = (p: FitVec3, q: FitVec3) => fitVec3(p.y * q.z - p.z * q.y, p.z * q.x - p.x * q.z, p.x * q.y - p.y * q.x);
  const e1raw = cross(u, helper);
  const e1l = Math.hypot(e1raw.x, e1raw.y, e1raw.z);
  const e1 = fitVec3(e1raw.x / e1l, e1raw.y / e1l, e1raw.z / e1l);
  const e2 = cross(u, e1);
  const t = rand() * l;
  const ang = rand() * 2 * Math.PI;
  const normal = fitVec3(Math.cos(ang) * e1.x + Math.sin(ang) * e2.x, Math.cos(ang) * e1.y + Math.sin(ang) * e2.y, Math.cos(ang) * e1.z + Math.sin(ang) * e2.z);
  const r = g.tube.radius;
  return { point: fitVec3(a.x + u.x * t + r * normal.x, a.y + u.y * t + r * normal.y, a.z + u.z * t + r * normal.z), normal };
}

/**
 * Points on the parts' surfaces, by area (at least 120 per part), without the bits hidden inside or against another
 * part (another part's signed distance below 0.5 mm), with uniform noise of ±3 mm on every coordinate.
 */
function samplePoints(parts: readonly FitPart[], count: number, seed: number): Sample[] {
  const rand = prng(seed);
  const areas = parts.map((p) => area(p.geometry));
  const total = areas.reduce((s, a) => s + a, 0);
  const out: Sample[] = [];
  parts.forEach((part, i) => {
    const want = Math.max(120, Math.round((count * (areas[i] as number)) / total));
    let made = 0;
    let tries = 0;
    while (made < want && tries < want * 20) {
      tries += 1;
      const s = sampleSurface(part.geometry, rand);
      if (parts.some((other, j) => j !== i && signedDistance(other.geometry, s.point) < 0.0005)) continue;
      const noisy = fitVec3(
        s.point.x + (rand() * 2 - 1) * NOISE,
        s.point.y + (rand() * 2 - 1) * NOISE,
        s.point.z + (rand() * 2 - 1) * NOISE,
      );
      out.push({ point: noisy, normal: s.normal });
      made += 1;
    }
  });
  return out;
}

/**
 * The 90° front-left arc (cameras from straight in front round to straight on the left, above the seat): a point is
 * kept when its true outward normal mostly faces front (+z), left (−x) or up (+y). Back-, right- and down-facing
 * surface is removed.
 */
const frontLeftArc = (samples: readonly Sample[]) =>
  samples.filter((s) => ['front', 'left', 'top'].includes(dominantSide(s.normal)));

const sizeOf = (parts: readonly FitPart[]): FitSize => {
  const b = partsBounds(parts);
  return { width: b.max.x - b.min.x, depth: b.max.z - b.min.z, height: b.max.y - b.min.y };
};

const TRUTH: Record<FitTemplateId, FitParams> = {
  cantilever_chair: { width: 0.48, depth: 0.56, height: 0.82, seatHeight: 0.47, tubeRadius: 0.0095, seatThickness: 0.045, backThickness: 0.035 },
  // Not the template's starting numbers: every one differs, so the fit must find them.
  cantilever_chair_v2: {
    width: 0.56, depth: 0.62, height: 0.84, seatHeight: 0.45, seatThickness: 0.07, seatWidth: 0.46, seatDepth: 0.5, tubeRadius: 0.011,
    runnerMidInset: 0.025, runnerRearInset: 0.015, rearBow: 0.04,
    footSetback: 0.09, uprightTopSetback: 0.12, backWidth: 0.44, backThickness: 0.05, backTilt: 0.25, backBottom: 0.42, backRearGap: 0.03,
    armHeight: 0.62, armFrontSetback: 0.08, armLength: 0.3, armInset: 0.02, armRadius: 0.013,
  },
  four_leg_chair: { width: 0.44, depth: 0.5, height: 0.86, seatHeight: 0.46, legRadius: 0.014, seatThickness: 0.04, backThickness: 0.03, backLean: 0 },
  box_cabinet: { width: 0.8, depth: 0.4, height: 0.9, plinthHeight: 0.08 },
  // OC-12 §20.4: a bergère; not the template's starting numbers. Its arms reach back into the back (hidden rear ends).
  armchair: {
    width: 0.74, depth: 0.78, height: 0.96, legHeight: 0.14, legRadius: 0.02, seatHeight: 0.45, baseTop: 0.33,
    backThickness: 0.17, backTilt: 0.2, armHeight: 0.66, armWidth: 0.14, armDepth: 0.7,
  },
};
const RADIUS: Partial<Record<FitTemplateId, string>> = { cantilever_chair: 'tubeRadius', cantilever_chair_v2: 'tubeRadius', four_leg_chair: 'legRadius', armchair: 'legRadius' };

interface Measured {
  case: string;
  template: FitTemplateId;
  sizeError: Record<keyof FitSize, number>;
  radiusError: number | null;
  rms: number | null;
  median: number | null;
  boundSaturated: string[];
  evaluations: number;
  ms: number;
  unseen: FitSide[];
  declaredDisagrees: boolean;
}
const measured: Measured[] = [];

function run(templateId: FitTemplateId, caseName: string, declared: FitSize, points: readonly FitVec3[] | undefined, truthSize: FitSize) {
  const t0 = performance.now();
  const report = fit(templateId, { declared, ...(points ? { points } : {}) });
  const ms = performance.now() - t0;
  const radiusName = RADIUS[templateId];
  const m: Measured = {
    case: caseName,
    template: templateId,
    sizeError: {
      width: report.size.width.fitted - truthSize.width,
      depth: report.size.depth.fitted - truthSize.depth,
      height: report.size.height.fitted - truthSize.height,
    },
    radiusError: radiusName ? (report.params[radiusName] as number) - (TRUTH[templateId][radiusName] as number) : null,
    rms: report.residualRms,
    median: report.residualMedian,
    boundSaturated: report.boundSaturated,
    evaluations: report.evaluations,
    ms: Math.round(ms),
    unseen: report.unseen,
    declaredDisagrees: report.declaredDisagrees,
  };
  measured.push(m);
  return { report, m };
}

function expectSizeWithin(report: FitReport, truth: FitSize, limit: number) {
  expect(Math.abs(report.size.width.fitted - truth.width)).toBeLessThan(limit);
  expect(Math.abs(report.size.depth.fitted - truth.depth)).toBeLessThan(limit);
  expect(Math.abs(report.size.height.fitted - truth.height)).toBeLessThan(limit);
}

describe('primitives', () => {
  const box: FitGeometry = { kind: 'box', box: { min: fitVec3(-1, 0, -0.5), max: fitVec3(1, 2, 0.5) } };
  it('measures a box exactly inside, on and outside', () => {
    if (box.kind !== 'box') throw new Error('box');
    expect(boxSignedDistance(box.box, fitVec3(0, 1, 0))).toBeCloseTo(-0.5, 12);
    expect(boxSignedDistance(box.box, fitVec3(1, 1, 0))).toBeCloseTo(0, 12);
    expect(boxSignedDistance(box.box, fitVec3(3, 1, 0))).toBeCloseTo(2, 12);
    expect(boxSignedDistance(box.box, fitVec3(4, 6, 0))).toBeCloseTo(5, 12);
    expect(boxSignedDistance(box.box, fitVec3(2, 3, 1.5))).toBeCloseTo(Math.sqrt(3), 12);
    expect(outwardNormal(box, fitVec3(0, 1.9, 0))).toEqual(fitVec3(0, 1, 0));
    expect(outwardNormal(box, fitVec3(0, 1, -0.6))).toEqual(fitVec3(0, 0, -1));
  });

  it('measures a tube along a polyline, with round end caps', () => {
    const tube: FitGeometry = { kind: 'tube', tube: { radius: 0.01, path: [fitVec3(0, 0, 0), fitVec3(1, 0, 0), fitVec3(1, 1, 0)] } };
    if (tube.kind !== 'tube') throw new Error('tube');
    expect(tubeSignedDistance(tube.tube, fitVec3(0.5, 0.01, 0))).toBeCloseTo(0, 12);
    expect(tubeSignedDistance(tube.tube, fitVec3(0.5, 0, 0))).toBeCloseTo(-0.01, 12);
    expect(tubeSignedDistance(tube.tube, fitVec3(0.5, 0, 0.11))).toBeCloseTo(0.1, 12);
    expect(tubeSignedDistance(tube.tube, fitVec3(1.2, 0.5, 0))).toBeCloseTo(0.19, 12);
    expect(tubeSignedDistance(tube.tube, fitVec3(-0.03, 0, 0.04))).toBeCloseTo(0.04, 12);
    expect(tubeSignedDistance(tube.tube, fitVec3(1, 1.05, 0))).toBeCloseTo(0.04, 12);
    const n = outwardNormal(tube, fitVec3(0.5, 0, -0.3));
    expect(n.z).toBeCloseTo(-1, 12);
    expect(geometryBounds(tube)).toEqual({ min: fitVec3(-0.01, -0.01, -0.01), max: fitVec3(1.01, 1.01, 0.01) });
  });

  it('weighs residuals with Huber at 1 cm and sizes so 1 % costs as much as 1 cm', () => {
    expect(fitHuber(0.005)).toBeCloseTo(0.5 * 0.005 ** 2, 15);
    expect(fitHuber(0.03)).toBeCloseTo(0.01 * (0.03 - 0.005), 15);
    expect(FIT_SIZE_WEIGHT * 0.01 ** 2).toBeCloseTo(fitHuber(0.01), 15);
    expect(FIT_FOLLOW_POINTS_FACTOR).toBeLessThan(1e-2);
  });
});

describe('cantilever_chair_v2 (OC-12 S5c)', () => {
  it('a turned slab: exact distance, outward normal and bounds', () => {
    const slab = tiltedSlab(fitVec3(0, 0.4, -0.2), 0.5, 0.45, 0.05, 0.3);
    const g: FitGeometry = { kind: 'slab', slab };
    const [, up, n] = slab.axes;
    // 1 cm in front of the middle of its front face, and 2 cm inside it.
    const front = fitVec3(slab.centre.x + n.x * 0.035, slab.centre.y + n.y * 0.035, slab.centre.z + n.z * 0.035);
    expect(signedDistance(g, front)).toBeCloseTo(0.01, 12);
    expect(signedDistance(g, slab.centre)).toBeCloseTo(-0.025, 12);
    const normal = outwardNormal(g, front);
    expect(normal.y).toBeCloseTo(Math.sin(0.3), 12);
    expect(normal.z).toBeCloseTo(Math.cos(0.3), 12);
    // Above the top: the distance along the leaning axis.
    const top = fitVec3(0, slab.centre.y + up.y * 0.245, slab.centre.z + up.z * 0.245);
    expect(signedDistance(g, top)).toBeCloseTo(0.02, 12);
    // Bounds: its eight corners.
    const corners: FitVec3[] = [];
    for (const a of [-1, 1]) for (const b of [-1, 1]) for (const c of [-1, 1]) {
      const q = [a * slab.half[0], b * slab.half[1], c * slab.half[2]] as const;
      corners.push(fitVec3(
        slab.centre.x + q[0] * slab.axes[0].x + q[1] * up.x + q[2] * n.x,
        slab.centre.y + q[0] * slab.axes[0].y + q[1] * up.y + q[2] * n.y,
        slab.centre.z + q[0] * slab.axes[0].z + q[1] * up.z + q[2] * n.z,
      ));
    }
    const b = geometryBounds(g);
    expect(b.min.y).toBeCloseTo(Math.min(...corners.map((p) => p.y)), 12);
    expect(b.max.y).toBeCloseTo(Math.max(...corners.map((p) => p.y)), 12);
    expect(b.min.z).toBeCloseTo(Math.min(...corners.map((p) => p.z)), 12);
    expect(b.max.z).toBeCloseTo(Math.max(...corners.map((p) => p.z)), 12);
    // Its lower rear edge is where it was put.
    expect(b.min.y).toBeCloseTo(0.4, 12);
  });

  it('recovers its numbers from its starting values (full view, ±3 mm noise), within the stated limits', () => {
    const t = FIT_TEMPLATES.cantilever_chair_v2;
    const truth = TRUTH.cantilever_chair_v2;
    const truthParts = t.parts(truth);
    const report = fit('cantilever_chair_v2', { declared: sizeOf(truthParts), points: samplePoints(truthParts, 3000, 31).map((s) => s.point) });
    const err = (n: string) => Math.abs((report.params[n] as number) - (truth[n] as number));
    console.log(`[fit-v2] recovery: ${t.params.map((s) => `${s.name}=${(1000 * ((report.params[s.name] as number) - (truth[s.name] as number))).toFixed(1)}`).join(' ')} (mm or mrad)` +
      ` evals=${report.evaluations}/${report.maxEvaluations} exhausted=${report.budgetExhausted}`);
    for (const n of ['seatHeight', 'armHeight']) expect(err(n)).toBeLessThan(0.005);
    // The back's lower edge is inside the seat in this truth, so no point sees it: anywhere inside the seat fits as well,
    // and a little below it too (the cost measures points to the model, not the model to the points: a part may reach
    // where no point is). So only "about inside the seat" is asserted.
    const seatUnder = (report.params.seatHeight as number) - (report.params.seatThickness as number);
    expect(report.params.backBottom as number).toBeGreaterThanOrEqual(seatUnder - 0.01);
    expect(report.params.backBottom as number).toBeLessThanOrEqual((report.params.seatHeight as number) + 0.005);
    for (const n of ['seatWidth', 'seatDepth', 'backWidth', 'footSetback', 'uprightTopSetback', 'armFrontSetback', 'armLength', 'backRearGap']) expect(err(n)).toBeLessThan(0.01);
    for (const n of ['tubeRadius', 'armRadius']) expect(err(n)).toBeLessThan(0.001);
    for (const n of ['seatThickness', 'backThickness', 'runnerMidInset', 'runnerRearInset', 'rearBow', 'armInset']) expect(err(n)).toBeLessThan(0.005);
    expect(err('backTilt')).toBeLessThan(0.02);
    expect(report.boundSaturated).toEqual([]);
    expect(report.budgetExhausted).toBe(false);
  });

  it('options: no arms, and the cross bar across the feet', () => {
    const t = FIT_TEMPLATES.cantilever_chair_v2;
    const start = t.initial({ width: 0.56, depth: 0.62, height: 0.84 });
    const ids = (o: FitTemplateOptions) => t.parts(start, o).map((p) => p.id);
    expect(ids({})).toContain('arm_left');
    expect(ids({})).toContain('rear_bar');
    expect(ids({ arms: false })).not.toContain('arm_left');
    expect(ids({ crossBar: 'front' })).toContain('front_bend');
    expect(ids({ crossBar: 'front' })).not.toContain('rear_bar');
    for (const o of [{ arms: false }, { crossBar: 'front' as const }]) {
      const truthParts = t.parts(TRUTH.cantilever_chair_v2, o);
      const truth = sizeOf(truthParts);
      const report = fit('cantilever_chair_v2', { declared: truth, points: samplePoints(truthParts, 2000, 32).map((s) => s.point), opts: { template: o } });
      expectSizeWithin(report, truth, 0.01);
      expect(report.residualRms as number).toBeLessThan(0.004);
    }
  });
});

describe('armchair (OC-12 §20.4)', () => {
  /** A front half-circle (front, left, right, top) with the back unseen, as a capture against a wall. */
  const frontHalf = (samples: readonly Sample[]) => samples.filter((s) => ['front', 'left', 'right', 'top'].includes(dominantSide(s.normal)));

  it('a synthetic bergère, front half seen at ±3 mm: size and every visible number within 1 cm, nothing saturated', () => {
    const truth = TRUTH.armchair;
    const truthParts = FIT_TEMPLATES.armchair.parts(truth);
    expect(truthParts.map((p) => p.role)).toEqual(['leg', 'leg', 'leg', 'leg', 'seat', 'cushion', 'back', 'arm', 'arm']);
    const size = sizeOf(truthParts);
    expect(size.width).toBeCloseTo(truth.width as number, 9);
    expect(size.depth).toBeCloseTo(truth.depth as number, 9);
    expect(size.height).toBeCloseTo(truth.height as number, 9);
    const points = frontHalf(samplePoints(truthParts, 2500, 41)).map((s) => s.point);
    const report = fit('armchair', { declared: size, points });
    const err = (n: string) => Math.abs((report.params[n] as number) - (truth[n] as number));
    console.log(`[fit-armchair] front half: ${FIT_TEMPLATES.armchair.params.map((p) => `${p.name}=${(1000 * ((report.params[p.name] as number) - (truth[p.name] as number))).toFixed(1)}`).join(' ')}` +
      ` (mm or mrad) rms=${(1000 * (report.residualRms as number)).toFixed(2)} evals=${report.evaluations}/${report.maxEvaluations}`);
    expectSizeWithin(report, size, 0.01);
    // armDepth is not asserted: the arms' rear ends are inside the back, so no point sees them.
    for (const n of ['legHeight', 'seatHeight', 'baseTop', 'backThickness', 'armHeight', 'armWidth']) expect(err(n), n).toBeLessThan(0.01);
    // §20.4's seat (base) and cushion thicknesses, from those.
    const [fitted, true_] = [armchairThicknesses(report.params), armchairThicknesses(truth)];
    expect(Math.abs(fitted.base - true_.base)).toBeLessThan(0.01);
    expect(Math.abs(fitted.cushion - true_.cushion)).toBeLessThan(0.01);
    expect(err('legRadius')).toBeLessThan(0.002);
    expect(err('backTilt')).toBeLessThan(0.03);
    expect(report.boundSaturated).toEqual([]);
    expect(report.budgetExhausted).toBe(false);
    expect(report.unseen).toContain('back');
    expect(report.residualRms as number).toBeLessThan(0.004);
  });

  it.each([
    ['far from the starting numbers (low legs, thick back leaning 22°, high wide arms)', {
      width: 1.0, depth: 0.95, height: 0.85, legHeight: 0.07, legRadius: 0.012, seatHeight: 0.4, baseTop: 0.24,
      backThickness: 0.26, backTilt: 0.38, armHeight: 0.72, armWidth: 0.22, armDepth: 0.9,
    }],
    ['an upright club chair (back tilt 0)', {
      width: 0.82, depth: 0.86, height: 0.78, legHeight: 0.1, legRadius: 0.025, seatHeight: 0.42, baseTop: 0.29,
      backThickness: 0.2, backTilt: 0, armHeight: 0.62, armWidth: 0.17, armDepth: 0.8,
    }],
  ])('%s: front half seen, within 1 cm, nothing saturated', (_name, truth: FitParams) => {
    const truthParts = FIT_TEMPLATES.armchair.parts(truth);
    expect(FIT_TEMPLATES.armchair.clamped(truth)).toEqual([]);
    const size = sizeOf(truthParts);
    for (const axis of ['width', 'depth', 'height'] as const) expect(size[axis]).toBeCloseTo(truth[axis] as number, 9);
    const report = fit('armchair', { declared: size, points: frontHalf(samplePoints(truthParts, 2500, 43)).map((s) => s.point) });
    const err = (n: string) => Math.abs((report.params[n] as number) - (truth[n] as number));
    console.log(`[fit-armchair] ${_name}: ${FIT_TEMPLATES.armchair.params.map((p) => `${p.name}=${(1000 * ((report.params[p.name] as number) - (truth[p.name] as number))).toFixed(1)}`).join(' ')}` +
      ` rms=${(1000 * (report.residualRms as number)).toFixed(2)} evals=${report.evaluations}`);
    expectSizeWithin(report, size, 0.01);
    for (const n of ['legHeight', 'seatHeight', 'baseTop', 'backThickness', 'armHeight', 'armWidth']) expect(err(n), n).toBeLessThan(0.01);
    // §20.4's seat (base) and cushion thicknesses, from those.
    const [fitted, true_] = [armchairThicknesses(report.params), armchairThicknesses(truth)];
    expect(Math.abs(fitted.base - true_.base)).toBeLessThan(0.01);
    expect(Math.abs(fitted.cushion - true_.cushion)).toBeLessThan(0.01);
    expect(err('backTilt')).toBeLessThan(0.03);
    expect(report.boundSaturated).toEqual([]);
    expect(report.budgetExhausted).toBe(false);
  });

  it('a back leaning slightly forward: its lower rear edge is the rear, its top rear edge the height', () => {
    const parts = FIT_TEMPLATES.armchair.parts({ ...TRUTH.armchair, backTilt: -0.08 });
    const size = sizeOf(parts);
    expect(size.depth).toBeCloseTo(TRUTH.armchair.depth as number, 9);
    expect(size.height).toBeCloseTo(TRUTH.armchair.height as number, 9);
  });

  it('a four-leg chair fitted as an armchair saturates (template mismatch, §12.4)', () => {
    const chair = { width: 0.5, depth: 0.52, height: 0.86, seatHeight: 0.46, legRadius: 0.015, seatThickness: 0.04, backThickness: 0.03, backLean: 0 };
    const parts = FIT_TEMPLATES.four_leg_chair.parts(chair);
    const report = fit('armchair', { declared: sizeOf(parts), points: samplePoints(parts, 2000, 42).map((s) => s.point) });
    console.log(`[fit-armchair] four-leg chair as armchair: boundSaturated=[${report.boundSaturated.join(',')}] rms=${(1000 * (report.residualRms as number)).toFixed(2)} mm`);
    expect(report.boundSaturated.length).toBeGreaterThan(0);
  });

  it('materials: upholstery fabric and wooden legs by default; a hint still wins', () => {
    const declared = { width: 0.74, depth: 0.78, height: 0.96 };
    const bare = fit('armchair', { declared });
    const preset = (role: string) => bare.parts.find((p) => p.role === role)!.material;
    for (const role of ['seat', 'cushion', 'back', 'arm']) expect(preset(role)).toEqual({ preset: 'fabric', source: 'default' });
    expect(preset('leg')).toEqual({ preset: 'wood_matte', source: 'default' });
    const hinted = fit('armchair', { declared, opts: { materialHints: { leg: 'black metal', cushion: 'deri' } } });
    expect(hinted.parts.find((p) => p.role === 'leg')!.material.preset).toBe('metal_painted');
    expect(hinted.parts.find((p) => p.role === 'cushion')!.material.preset).toBe('leather');
    // Other templates keep their defaults: a cantilever chair's arm is still a painted metal tube.
    expect(fit('cantilever_chair_v2', { declared: { width: 0.56, depth: 0.62, height: 0.84 } }).parts.find((p) => p.role === 'arm')!.material.preset).toBe('metal_painted');
  });
});

describe('report quality fields (OC-12 §12.4)', () => {
  it('median: odd and even counts, unsorted input, empty', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeNull();
  });

  it('boundSaturated: a parameter within 0.5 % of its bound range of a bound is listed, one just beyond is not', () => {
    const t = FIT_TEMPLATES.cantilever_chair;
    const start = t.initial({ width: 0.48, depth: 0.56, height: 0.82 });
    expect(boundSaturated(t, start)).toEqual([]);
    const spec = t.params.find((s) => s.name === 'tubeRadius')!;
    const range = spec.max - spec.min;
    expect(boundSaturated(t, { ...start, tubeRadius: spec.max })).toEqual(['tubeRadius']);
    expect(boundSaturated(t, { ...start, tubeRadius: spec.min + 0.99 * FIT_BOUND_SHARE * range })).toEqual(['tubeRadius']);
    expect(boundSaturated(t, { ...start, tubeRadius: spec.max - 1.01 * FIT_BOUND_SHARE * range })).toEqual([]);
    expect(boundSaturated(t, { ...start, tubeRadius: spec.max, backThickness: 0.01 })).toEqual(['tubeRadius', 'backThickness']);
  });

  it('boundSaturated: a value a constraint between parameters holds is listed although it is inside its own bounds', () => {
    const t = FIT_TEMPLATES.cantilever_chair;
    const start = t.initial({ width: 0.48, depth: 0.56, height: 0.6 });
    // seatHeight 0.58 is inside [0.25, 0.7] but above height − 5 cm: the template uses 0.55.
    expect(t.clamped({ ...start, seatHeight: 0.58 })).toEqual(['seatHeight']);
    expect(boundSaturated(t, { ...start, seatHeight: 0.58 })).toEqual(['seatHeight']);
    const cabinet = FIT_TEMPLATES.box_cabinet;
    expect(boundSaturated(cabinet, { width: 0.8, depth: 0.4, height: 0.3, plinthHeight: 0.18 })).toEqual(['plinthHeight']);
  });

  it('the recorded case of §11 in miniature: tube radius and back thickness on their maxima are both reported', () => {
    const t = FIT_TEMPLATES.cantilever_chair;
    const params = { ...t.initial({ width: 0.6, depth: 0.75, height: 0.87 }), tubeRadius: 0.02, backThickness: 0.08 };
    const points = samplePoints(t.parts(params), 1500, 21).map((s) => s.point);
    // Points of a thicker tube and back than the template allows: the fit runs into both maxima.
    const fat = t.parts({ ...params, tubeRadius: 0.03 }).filter((p) => p.geometry.kind === 'tube');
    const extra = samplePoints(fat, 600, 22).map((s) => s.point);
    const report = fit('cantilever_chair', { declared: { width: 0.6, depth: 0.75, height: 0.87 }, points: [...points, ...extra] });
    expect(report.boundSaturated).toContain('tubeRadius');
  });
});

describe('templates', () => {
  for (const id of Object.keys(FIT_TEMPLATES) as FitTemplateId[]) {
    it(`${id}: its parts stay within the declared size and fill it`, () => {
      const template = FIT_TEMPLATES[id];
      // OC-12 §20.4: an armchair is not 35 cm wide (its bounds start at 45 cm), so it has sizes of its own.
      for (const declared of id === 'armchair' ? [
        { width: 0.74, depth: 0.78, height: 0.96 },
        { width: 0.5, depth: 0.55, height: 0.7 },
        { width: 1.1, depth: 1.0, height: 1.2 },
      ] : [
        { width: 0.48, depth: 0.56, height: 0.82 },
        { width: 0.35, depth: 0.32, height: 0.55 },
        { width: 0.95, depth: 0.9, height: 1.2 },
      ]) {
        for (const options of id === 'box_cabinet' ? [{}, { doors: 2 }] : [{}]) {
          const parts = template.parts(template.initial(declared), options);
          const b = partsBounds(parts);
          const eps = 1e-9;
          for (const part of parts) {
            const pb = geometryBounds(part.geometry);
            expect(pb.min.x).toBeGreaterThanOrEqual(-declared.width / 2 - eps);
            expect(pb.max.x).toBeLessThanOrEqual(declared.width / 2 + eps);
            expect(pb.min.y).toBeGreaterThanOrEqual(-eps);
            expect(pb.max.y).toBeLessThanOrEqual(declared.height + eps);
            expect(pb.min.z).toBeGreaterThanOrEqual(-declared.depth / 2 - eps);
            expect(pb.max.z).toBeLessThanOrEqual(declared.depth / 2 + eps);
          }
          expect(b.max.x - b.min.x).toBeCloseTo(declared.width, 9);
          expect(b.max.y - b.min.y).toBeCloseTo(declared.height, 9);
          expect(b.max.z - b.min.z).toBeCloseTo(declared.depth, 9);
          expect(b.min.y).toBeCloseTo(0, 9);
        }
      }
    });
  }
});

describe('fit (OC-12 S1 acceptance, synthetic)', () => {
  for (const id of Object.keys(FIT_TEMPLATES) as FitTemplateId[]) {
    it(`${id} (a) full view, ±3 mm noise: size within 1 cm, radius within 2 mm, RMS under 4 mm`, () => {
      const truthParts = FIT_TEMPLATES[id].parts(TRUTH[id]);
      const truth = sizeOf(truthParts);
      const points = samplePoints(truthParts, 2000, 11).map((s) => s.point);
      const { report, m } = run(id, 'a full view', truth, points, truth);
      expectSizeWithin(report, truth, 0.01);
      if (m.radiusError !== null) expect(Math.abs(m.radiusError)).toBeLessThan(0.002);
      expect(report.residualRms).not.toBeNull();
      expect(report.residualRms as number).toBeLessThan(0.004);
      expect(report.residualMedian as number).toBeGreaterThan(0);
      expect(report.residualMedian as number).toBeLessThanOrEqual(report.residualRms as number);
      // Mean ≤ RMS always; both from the same distances.
      expect(report.residualMean as number).toBeGreaterThan(0);
      expect(report.residualMean as number).toBeLessThanOrEqual(report.residualRms as number);
      expect(report.boundSaturated).toEqual([]);
      expect(report.evaluations).toBeLessThanOrEqual(FIT_DEFAULT_MAX_EVALUATIONS);
      expect(report.declaredDisagrees).toBe(false);
    });
  }

  for (const id of Object.keys(FIT_TEMPLATES) as FitTemplateId[]) {
    it(`${id} (b) only a 90° front-left arc seen: size within 1 cm with the declared size; back and right unseen`, () => {
      const truthParts = FIT_TEMPLATES[id].parts(TRUTH[id]);
      const truth = sizeOf(truthParts);
      const points = frontLeftArc(samplePoints(truthParts, 2000, 12)).map((s) => s.point);
      const { report, m } = run(id, 'b front-left arc', truth, points, truth);
      expectSizeWithin(report, truth, 0.01);
      if (m.radiusError !== null) expect(Math.abs(m.radiusError)).toBeLessThan(0.002);
      expect(report.unseen).toContain('back');
      expect(report.unseen).toContain('right');
      expect(report.unseen).not.toContain('front');
      expect(report.unseen).not.toContain('left');
      expect(report.declaredDisagrees).toBe(false);
      const right = report.parts.find((p) => p.sides.includes('right'));
      expect(right?.unseenSides).toContain('right');
    });
  }

  it('cantilever_chair (c) no points: the template at the declared size, every face unseen', () => {
    const declared = { width: 0.5, depth: 0.55, height: 0.8 };
    const { report } = run('cantilever_chair', 'c no points', declared, undefined, declared);
    expect(report.size.width.fitted).toBeCloseTo(0.5, 9);
    expect(report.size.depth.fitted).toBeCloseTo(0.55, 9);
    expect(report.size.height.fitted).toBeCloseTo(0.8, 9);
    expect(report.params).toEqual(FIT_TEMPLATES.cantilever_chair.initial(declared));
    expect([...report.unseen].sort()).toEqual([...FIT_SIDES].sort());
    expect(report.residualRms).toBeNull();
    expect(report.residualMedian).toBeNull();
    expect(report.residualMean).toBeNull();
    expect(report.boundSaturated).toEqual([]);
    expect(report.pointCount).toBe(0);
    expect(report.declaredDisagrees).toBe(false);
    expect(report.evaluations).toBe(1);
  });

  // Harder than (a)/(b), where the declared size is the truth: every axis declared 2 % too large (below the 3 % flag), only
  // the front-left arc seen. S1b (2026-11-26): the seen edges span every axis here (a front face shows the whole width, a
  // side the whole depth), and the points agree with the listing within 3 %, so every axis follows the points: within
  // 1 cm of the truth. The faces nobody saw are still listed unseen and labelled.
  for (const id of ['cantilever_chair', 'four_leg_chair', 'box_cabinet'] as FitTemplateId[]) {
    it(`${id} (e) declared 2 % too large on every axis, front-left arc only: within 1 cm, unseen faces labelled`, () => {
      const truthParts = FIT_TEMPLATES[id].parts(TRUTH[id]);
      const truth = sizeOf(truthParts);
      const declared = { width: truth.width * 1.02, depth: truth.depth * 1.02, height: truth.height * 1.02 };
      const points = frontLeftArc(samplePoints(truthParts, 2000, 14)).map((s) => s.point);
      const { report, m } = run(id, 'e declared +2 %, arc only', declared, points, truth);
      expectSizeWithin(report, truth, 0.01);
      for (const axis of ['width', 'depth', 'height'] as const) expect(report.size[axis].source).toBe('points');
      if (m.radiusError !== null) expect(Math.abs(m.radiusError)).toBeLessThan(0.002);
      expect(report.unseen).toContain('right');
      expect(report.unseen).not.toContain('front');
      expect(report.unseen).not.toContain('left');
      expect(m.evaluations).toBeLessThanOrEqual(FIT_DEFAULT_MAX_EVALUATIONS);
    });
  }

  // A partial scan whose back part was never seen: the points stop 30 % short of the declared depth and no point lies on
  // the back. The depth is not measured there: it keeps the declared size and reports its unseen back end.
  it('cantilever_chair (f) the back part never seen: the depth stays declared, its back end reported unseen', () => {
    const truthParts = FIT_TEMPLATES.cantilever_chair.parts(TRUTH.cantilever_chair);
    const truth = sizeOf(truthParts);
    const cut = truth.depth / 2 - 0.3 * truth.depth;
    const points = samplePoints(truthParts, 2000, 15).map((s) => s.point).filter((p) => p.z > cut);
    const { report } = run('cantilever_chair', 'f back part unseen', truth, points, truth);
    expect(report.size.depth.source).toBe('declared');
    expect(report.size.depth.unseenEnds).toEqual(['back']);
    expect(Math.abs(report.size.depth.fitted - truth.depth)).toBeLessThan(0.001);
    expect(report.unseen).toContain('back');
  });

  for (const id of ['cantilever_chair', 'four_leg_chair', 'box_cabinet'] as FitTemplateId[]) {
    it(`${id} (d) declared 20 % too deep, full points: the depth follows the points and the declared size is flagged`, () => {
      const truthParts = FIT_TEMPLATES[id].parts(TRUTH[id]);
      const truth = sizeOf(truthParts);
      const declared = { ...truth, depth: truth.depth * 1.2 };
      const points = samplePoints(truthParts, 2000, 13).map((s) => s.point);
      const { report } = run(id, 'd declared depth +20 %', declared, points, truth);
      expectSizeWithin(report, truth, 0.01);
      expect(report.declaredDisagrees).toBe(true);
      expect(report.size.depth.followsPoints).toBe(true);
      expect(Math.abs(report.size.width.relative)).toBeLessThan(0.01);
      expect(report.size.depth.pointsRelative as number).toBeLessThan(-0.03);
      expect(report.residualRms as number).toBeLessThan(0.004);
      expect(report.evaluations).toBeLessThanOrEqual(FIT_DEFAULT_MAX_EVALUATIONS);
    });
  }

  it('prints the measured numbers', () => {
    for (const m of measured) {
      const mm = (v: number) => (v * 1000).toFixed(2);
      console.log(
        `[fit] ${m.template} ${m.case}: size err mm w=${mm(m.sizeError.width)} d=${mm(m.sizeError.depth)} h=${mm(m.sizeError.height)}` +
          ` radius err mm=${m.radiusError === null ? '-' : mm(m.radiusError)} rms mm=${m.rms === null ? '-' : mm(m.rms)}` +
          ` median mm=${m.median === null ? '-' : mm(m.median)} boundSaturated=[${m.boundSaturated.join(',')}]` +
          ` evals=${m.evaluations} ms=${m.ms} unseen=[${m.unseen.join(',')}] disagrees=${m.declaredDisagrees}`,
      );
    }
    expect(measured.length).toBeGreaterThan(0);
  });
});

describe('materials', () => {
  it('chooses a preset from the material list by the hint, never a texture', () => {
    expect(materialFor('runner', 'chrome')).toEqual({ preset: 'metal_chrome', source: 'hint', hint: 'chrome' });
    expect(materialFor('seat', 'grey fabric').preset).toBe('fabric');
    expect(materialFor('back', 'oak veneer').preset).toBe('wood_matte');
    expect(materialFor('seat', 'black leather').preset).toBe('leather');
    expect(materialFor('body', 'high gloss white lacquer').preset).toBe('lacquer_gloss');
    expect(materialFor('door', 'smoked glass').preset).toBe('glass_smoked');
    expect(materialFor('leg', 'painted metal').preset).toBe('metal_painted');
    expect(materialFor('seat', 'washed').preset).toBe('lacquer_matte');
    expect(materialFor('seat', 'something odd')).toEqual({ preset: 'lacquer_matte', source: 'default', hint: 'something odd' });
    expect(materialFor('runner')).toEqual({ preset: 'metal_painted', source: 'default' });
  });

  it('every preset it can return is in MATERIAL_LOOKS', () => {
    const hints = ['mirror', 'smoked', 'glass', 'chrome', 'brass', 'brushed', 'metal', 'leather', 'fabric', 'marble', 'melamine', 'gloss', 'lacquer', 'satin', 'wood', 'plastic', '', 'unknown'];
    for (const role of ['runner', 'seat'] as const) {
      for (const hint of hints) {
        const { preset } = materialFor(role, hint);
        expect(MATERIAL_PRESETS).toContain(preset);
        expect(MATERIAL_LOOKS[preset]).toBeDefined();
      }
    }
  });

  it('puts a material per part in the report, by part id or by role', () => {
    const declared = { width: 0.5, depth: 0.55, height: 0.8 };
    const report = fit('cantilever_chair', { declared, opts: { materialHints: { runner: 'chrome', bend: 'chrome', upright: 'chrome', seat: 'black leather', back: 'oak' } } });
    const byId = Object.fromEntries(report.parts.map((p) => [p.id, p.material]));
    expect(byId.runner_left).toEqual({ preset: 'metal_chrome', source: 'hint', hint: 'chrome' });
    expect(byId.seat?.preset).toBe('leather');
    expect(byId.back?.preset).toBe('wood_matte');
    const bare = fit('box_cabinet', { declared: { width: 0.8, depth: 0.4, height: 0.9 } });
    expect(bare.parts.every((p) => p.material.source === 'default')).toBe(true);
  });
});

describe('OC-12 §22.10 fix 3: the four-leg chair\'s backrest lean and leg bound', () => {
  // A dining chair (not t4/t5): 46 × 56 × 98 cm, the backrest top set back 9 cm, 4.5 cm turned legs (radius 2.25 cm).
  const leaning = { width: 0.46, depth: 0.56, height: 0.98, seatHeight: 0.46, legRadius: 0.0225, seatThickness: 0.04, backThickness: 0.035, backLean: 0.09 };

  it('the leaning back keeps the size: its rear top edge is the depth\'s rear, its front top corner the height', () => {
    const parts = FIT_TEMPLATES.four_leg_chair.parts(leaning);
    const size = sizeOf(parts);
    expect(size.width).toBeCloseTo(0.46, 9);
    expect(size.depth).toBeCloseTo(0.56, 9);
    expect(size.height).toBeCloseTo(0.98, 9);
    const upright = sizeOf(FIT_TEMPLATES.four_leg_chair.parts({ ...leaning, backLean: 0 }));
    for (const axis of ['width', 'depth', 'height'] as const) expect(upright[axis]).toBeCloseTo(size[axis], 9);
    // A small forward lean is modelled (not clamped): the optimum of an upright back is inside the bounds.
    expect(sizeOf(FIT_TEMPLATES.four_leg_chair.parts({ ...leaning, backLean: -0.015 })).depth).toBeCloseTo(0.56, 9);
  });

  it('a chair whose backrest leans back 9 cm, with 4.5 cm legs, fits with templateMatch (no bound saturated)', () => {
    const parts = FIT_TEMPLATES.four_leg_chair.parts(leaning);
    const report = fit('four_leg_chair', { declared: sizeOf(parts), points: samplePoints(parts, 3000, 51).map((s) => s.point) });
    console.log(`[fit-lean] backLean ${report.params.backLean?.toFixed(4)} legRadius ${report.params.legRadius?.toFixed(4)} saturated [${report.boundSaturated.join(',')}] rms ${(1000 * (report.residualRms as number)).toFixed(2)} mm`);
    expect(report.boundSaturated).toEqual([]);
    expect(Math.abs(report.params.backLean! - 0.09)).toBeLessThan(0.015);
    expect(Math.abs(report.params.legRadius! - 0.0225)).toBeLessThan(0.004);
    expect(Math.abs(report.size.depth.fitted - 0.56)).toBeLessThan(0.01);
    expect(Math.abs(report.size.height.fitted - 0.98)).toBeLessThan(0.01);
  });

  it('an upright chair (lean 0) still fits with no bound saturated: 0 is inside the lean range', () => {
    const parts = FIT_TEMPLATES.four_leg_chair.parts(TRUTH.four_leg_chair);
    const report = fit('four_leg_chair', { declared: sizeOf(parts), points: samplePoints(parts, 2000, 52).map((s) => s.point) });
    console.log(`[fit-lean] upright: backLean ${report.params.backLean?.toFixed(4)} saturated [${report.boundSaturated.join(',')}]`);
    expect(report.boundSaturated).toEqual([]);
    expect(Math.abs(report.params.backLean!)).toBeLessThan(0.01);
  });
});
