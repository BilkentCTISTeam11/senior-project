import { describe, expect, it } from 'vitest';
import { STAIR_BALUSTER_NOMINAL_WIDTH, stairCompliance, type StairComplianceItem } from './stairCompliance';
import type { StairInput } from './stairs';

const base: StairInput = { version: 2, type: 'STRAIGHT', origin: [0, 0], direction: 0, width: 1.1, riserCount: 17, treadDepth: 0.28 };
const get = (items: StairComplianceItem[], code: string) => items.find((i) => i.code === code)!;

describe('stairCompliance', () => {
  it('lists every item once, each with measuredAt and ref', () => {
    const items = stairCompliance(base, 0, 2.72);
    expect(items.map((i) => i.code)).toEqual([
      'RISER_MAX', 'GOING_MIN', 'BLONDEL', 'WIDTH_MIN', 'NOSING', 'WINDER_NARROW', 'WINDER_WALKLINE',
      'EDGE_RAILING', 'FLIGHT_RAILING', 'BALUSTER_GAP', 'WALL_HANDRAIL',
    ]);
    for (const i of items) {
      expect(i.measuredAt.length).toBeGreaterThan(0);
      expect(i.ref).toMatch(/^PAİY Md\. \d+$/);
    }
  });

  it('passes a compliant straight stair (16 x 0.16, going 0.28)', () => {
    const items = stairCompliance({ ...base, riserCount: 17 }, 0, 2.72);
    expect(get(items, 'RISER_MAX')).toMatchObject({ status: 'OK' });
    expect(get(items, 'RISER_MAX').value).toBeCloseTo(0.16, 9);
    expect(get(items, 'GOING_MIN')).toMatchObject({ status: 'OK', value: expect.closeTo(0.28, 9) });
    expect(get(items, 'BLONDEL')).toMatchObject({ status: 'OK' }); // 2*0.16+0.28 = 0.60
    expect(get(items, 'WIDTH_MIN').status).toBe('OK');
    expect(get(items, 'NOSING').status).toBe('OK');
    expect(get(items, 'EDGE_RAILING')).toMatchObject({ status: 'OK', value: 1.1 }); // default edge height, guard on
  });

  it("fails the owner's 22 cm risers, also with a lift", () => {
    const p: StairInput = { ...base, riserCount: 13 };
    const items = stairCompliance(p, 0, 2.86);
    expect(get(items, 'RISER_MAX')).toMatchObject({ status: 'FAIL', limit: 0.16 });
    expect(get(items, 'RISER_MAX').value).toBeCloseTo(0.22, 9);
    const lift = stairCompliance(p, 0, 2.86, { hasLift: true });
    expect(get(lift, 'RISER_MAX')).toMatchObject({ status: 'FAIL', limit: 0.18 });
    expect(stairCompliance({ ...base, riserCount: 16 }, 0, 2.7, { hasLift: true }).find((i) => i.code === 'RISER_MAX')!.status).toBe('OK');
  });

  it('takes the worst rise in steps mode and ignores flats for the going', () => {
    const steps = [
      { rise: 0.15, going: 0.28 },
      { rise: 0.195, going: 0.3, flatAfter: 0.9 },
      { rise: 0.15, going: 0.27 },
      { rise: 0.15 },
    ];
    const items = stairCompliance({ ...base, steps }, 0, 0.645);
    expect(get(items, 'RISER_MAX').value).toBeCloseTo(0.195, 9);
    expect(get(items, 'RISER_MAX').status).toBe('FAIL');
    expect(get(items, 'GOING_MIN')).toMatchObject({ status: 'OK' });
    expect(get(items, 'GOING_MIN').value).toBeCloseTo(0.27, 9);
  });

  it('fails a short going and a Blondel outside 0.60-0.64', () => {
    const items = stairCompliance({ ...base, treadDepth: 0.25 }, 0, 2.72);
    expect(get(items, 'GOING_MIN')).toMatchObject({ status: 'FAIL' });
    expect(get(items, 'BLONDEL').status).toBe('FAIL'); // 0.32 + 0.25 = 0.57
    expect(get(items, 'BLONDEL').value).toBeCloseTo(0.57, 9);
  });

  it('checks the width: 0.90 fails, common stair needs 1.20', () => {
    expect(get(stairCompliance({ ...base, width: 0.9 }, 0, 2.72), 'WIDTH_MIN')).toMatchObject({ status: 'FAIL', value: 0.9, limit: 1 });
    expect(get(stairCompliance({ ...base, width: 1.1 }, 0, 2.72, { dwelling: false }), 'WIDTH_MIN')).toMatchObject({ status: 'FAIL', limit: 1.2 });
    expect(get(stairCompliance({ ...base, width: 1.2 }, 0, 2.72, { dwelling: false }), 'WIDTH_MIN').status).toBe('OK');
  });

  it('fails any nosing', () => {
    expect(get(stairCompliance({ ...base, nosing: 0.03 }, 0, 2.72), 'NOSING')).toMatchObject({ status: 'FAIL', value: 0.03 });
  });

  it('edge railing: default and raised heights are OK; guard off is UNKNOWN', () => {
    expect(get(stairCompliance({ ...base, railings: { edgeHeight: 1.2 } }, 0, 2.72), 'EDGE_RAILING')).toMatchObject({ status: 'OK', value: 1.2 });
    expect(get(stairCompliance({ ...base, railings: { stairwellGuard: false } }, 0, 2.72), 'EDGE_RAILING').status).toBe('UNKNOWN');
  });

  it('baluster gap = spacing - nominal width; other kinds are UNKNOWN', () => {
    expect(STAIR_BALUSTER_NOMINAL_WIDTH).toBe(0.04);
    const ok = stairCompliance({ ...base, railings: { inner: { kind: 'BALUSTER', spacing: 0.14 } } }, 0, 2.72);
    expect(get(ok, 'BALUSTER_GAP')).toMatchObject({ status: 'OK' });
    expect(get(ok, 'BALUSTER_GAP').value).toBeCloseTo(0.1, 9);
    const bad = stairCompliance({ ...base, railings: { outer: { kind: 'BALUSTER', spacing: 0.15 } } }, 0, 2.72);
    expect(get(bad, 'BALUSTER_GAP').status).toBe('FAIL');
    expect(get(bad, 'BALUSTER_GAP').value).toBeCloseTo(0.11, 9);
    const glass = stairCompliance({ ...base, railings: { inner: { kind: 'GLASS' }, outer: { kind: 'BAR' } } }, 0, 2.72);
    expect(get(glass, 'BALUSTER_GAP').status).toBe('UNKNOWN');
    expect(get(stairCompliance(base, 0, 2.72), 'BALUSTER_GAP').status).toBe('UNKNOWN');
  });

  it('keeps the unconfirmed rules UNKNOWN with a verify note', () => {
    const items = stairCompliance(
      { ...base, type: 'L', turn: 'LEFT', flightSplit: 8, railings: { inner: { kind: 'BALUSTER', height: 1 }, wallHandrail: 'LEFT' } },
      0,
      2.72,
    );
    for (const code of ['WINDER_NARROW', 'WINDER_WALKLINE', 'FLIGHT_RAILING', 'WALL_HANDRAIL']) {
      const i = get(items, code);
      expect(i.status).toBe('UNKNOWN');
      expect(i.measuredAt.length).toBeGreaterThan(0);
      expect(i.note).toContain('metinden doğrula');
    }
    expect(get(items, 'FLIGHT_RAILING').value).toBe(1);
    expect(get(items, 'WINDER_NARROW').value).toBeUndefined();
    expect(get(items, 'WALL_HANDRAIL').ref).toBe('PAİY Md. 30');
  });

  it('reports measured winder values (still UNKNOWN) when the layout has winders', async () => {
    const stairs = await import('./stairs');
    const real = stairs.stairLayout;
    const { vi } = await import('vitest');
    const spy = vi.spyOn(stairs, 'stairLayout').mockImplementation((...a) => ({
      ...real(...a),
      winders: [{ narrowEnd: 0.08, walkingGoing: 0.25 }, { narrowEnd: 0.12, walkingGoing: 0.3 }],
    }) as ReturnType<typeof real>);
    try {
      const items = stairCompliance(base, 0, 2.72);
      expect(get(items, 'WINDER_NARROW')).toMatchObject({ status: 'UNKNOWN', value: 0.08 });
      expect(get(items, 'WINDER_WALKLINE')).toMatchObject({ status: 'UNKNOWN', value: 0.25 });
    } finally {
      spy.mockRestore();
    }
  });

  it('gives UNKNOWN for rise/going when the level difference is invalid', () => {
    const items = stairCompliance(base, 0, 0.05);
    expect(get(items, 'RISER_MAX').status).toBe('UNKNOWN');
    expect(get(items, 'GOING_MIN').status).toBe('UNKNOWN');
  });
});
