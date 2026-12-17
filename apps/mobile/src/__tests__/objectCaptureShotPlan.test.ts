import { PRODUCT_CAPTURE_CLOSEUP_TARGETS, PRODUCT_CAPTURE_TEMPLATES, PRODUCT_CAPTURE_VIEW_TARGETS } from '../objectCapture/depthCapture';
import {
  angleDelta, closeupDistance, materialParts, shotPlan, stepDistance, VIEW_DISTANCE_MAX_M, VIEW_DISTANCE_MIN_M,
} from '../objectCapture/shotPlan';

describe('shotPlan (§12.1.4)', () => {
  it('asks a chair for front, side, front-left three-quarter, seat top, a joint, a foot and one close-up per material part', () => {
    for (const id of ['cantilever_chair', 'four_leg_chair'] as const) {
      const plan = shotPlan(id);
      expect(plan.map((s) => s.id)).toEqual(['front', 'side', 'three_quarter', 'seat_top', 'closeup_joint', 'closeup_foot',
        'closeup_detail:frame', 'closeup_detail:seat', 'closeup_detail:back']);
      expect(plan.find((s) => s.id === 'three_quarter')).toMatchObject({ azimuth: -45, role: 'view' });
      expect(plan.find((s) => s.id === 'side')).toMatchObject({ azimuth: 90 });
      expect(plan.find((s) => s.id === 'seat_top')!.elevation).toBeGreaterThanOrEqual(45);
    }
  });

  it('asks a cabinet for front, side, top and a close-up per material part (the door close-up is the door or handle)', () => {
    expect(shotPlan('box_cabinet').map((s) => s.id)).toEqual(['front', 'side', 'top', 'closeup_detail:body', 'closeup_detail:door', 'closeup_detail:plinth']);
  });

  it('is never 360°: no step looks at the back', () => {
    for (const id of PRODUCT_CAPTURE_TEMPLATES) {
      for (const step of shotPlan(id)) if (step.azimuth !== null) expect(Math.abs(step.azimuth)).toBeLessThanOrEqual(90);
    }
  });

  it('gives every step a consistent role, unique id and a part only on material close-ups', () => {
    for (const id of PRODUCT_CAPTURE_TEMPLATES) {
      const plan = shotPlan(id);
      expect(new Set(plan.map((s) => s.id)).size).toBe(plan.length);
      for (const step of plan) {
        if (step.role === 'view') {
          expect(PRODUCT_CAPTURE_VIEW_TARGETS).toContain(step.target);
          expect(step.azimuth).not.toBeNull();
          expect(step.elevation).not.toBeNull();
          expect(step.distanceFactor).toBeGreaterThan(0);
          expect(step.part).toBeNull();
        } else {
          expect(PRODUCT_CAPTURE_CLOSEUP_TARGETS).toContain(step.target);
          expect([step.azimuth, step.elevation, step.distanceFactor]).toEqual([null, null, null]);
          if (step.target === 'closeup_detail') expect(materialParts(id)).toContain(step.part);
          else expect(step.part).toBeNull();
        }
      }
    }
  });

  it('returns a fresh copy each time', () => {
    const a = shotPlan('box_cabinet');
    a[0]!.azimuth = 123;
    expect(shotPlan('box_cabinet')[0]!.azimuth).toBe(0);
  });

  it('material parts are valid manifest hint keys', () => {
    for (const id of PRODUCT_CAPTURE_TEMPLATES) for (const part of materialParts(id)) expect(part).toMatch(/^[a-z][a-z0-9_]{0,31}$/);
  });
});

describe('distances and angles', () => {
  const front = shotPlan('cantilever_chair')[0]!;
  const closeup = shotPlan('cantilever_chair')[4]!;
  it('scales a view distance with the largest side and keeps it in range', () => {
    expect(stepDistance(front, { width: 0.5, depth: 0.6, height: 0.8 })).toBeCloseTo(1.12, 6);
    expect(stepDistance(front, { width: 0.1, depth: 0.1, height: 0.2 })).toBe(VIEW_DISTANCE_MIN_M);
    expect(stepDistance(front, { width: 4, depth: 1, height: 2 })).toBe(VIEW_DISTANCE_MAX_M);
    expect(stepDistance(closeup, { width: 0.5, depth: 0.6, height: 0.8 })).toBeNull();
  });
  it('approximates a close-up distance from the surface', () => {
    expect(closeupDistance(0.6, { width: 0.5, depth: 0.6, height: 0.8 })).toBeCloseTo(0.35, 6);
    expect(closeupDistance(0.1, { width: 0.5, depth: 0.6, height: 0.8 })).toBe(0);
  });
  it.each([[10, 0, 10], [0, 10, -10], [170, -170, -20], [-170, 170, 20], [180, 0, 180], [-180, 0, 180], [360, 0, 0], [725, 0, 5]])(
    'angleDelta(%s, %s) = %s', (a, b, expected) => { expect(angleDelta(a, b)).toBe(expected); });
});
