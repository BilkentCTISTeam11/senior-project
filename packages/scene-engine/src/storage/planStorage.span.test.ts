/**
 * CV3-09w — `planStorage` with a chosen width (`request.span`): the run covers that much of the free wall at the chosen side, never the
 * whole wall unless asked; the nearest width is named when one cannot be built; no span keeps the whole-wall plan.
 */
import { describe, expect, it } from 'vitest';
import { door } from '../runs/plan.testkit';
import { planStorage as planStoragePre09w } from './plan.pre09w.testkit';
import { rectRoom } from '../runs/runs.testkit';
import { storageFeasibleWidths, type StoragePlan, type StoragePlanRefusal, type StoragePlanRequest } from './plan';
import { planIssues, planOf, okPlan, requestOf, sceneFor } from './planStorage.testkit';
import { STORAGE_CATALOG, storageDims } from './storageRuns.testkit';

const w0 = [{ wallId: 'w0' }];
const blocks = (issues: { code: string; severity: string }[]) => issues.filter((i) => i.severity === 'BLOCK').map((i) => i.code);
const span = (width: number, align: 'left' | 'center' | 'right' = 'center'): Pick<StoragePlanRequest, 'span'> => ({ span: { width, align } });

/** The covered stretch (metres along the wall, wall start = 0) of the plan's runs: first member start to last member end. */
function covered(plan: StoragePlan, wallLength: number): [number, number] {
  const spans = plan.members.map((m) => {
    const run = plan.runs.find((r) => r.id === m.runId)!;
    const u0 = run.fixedEnd === 'START' ? run.inset + m.runOffset : wallLength - run.inset - (m.runOffset + m.config.width);
    return [u0, u0 + m.config.width] as const;
  });
  return [Math.min(...spans.map((s) => s[0])), Math.max(...spans.map((s) => s[1]))];
}
const refusal = (r: StoragePlan | StoragePlanRefusal) => {
  if (!('refused' in r)) throw new Error('expected a refusal');
  return r;
};

describe('planStorage: a chosen width', () => {
  it('covers only the chosen width, centred, with the free space on both sides; validates clean', () => {
    const room = rectRoom(4.4, 3);
    const plan = okPlan(planOf(room, requestOf('HINGED', w0, span(2.4))));
    const [a, b] = covered(plan, 4.4);
    expect(b - a).toBeCloseTo(2.4, 3);
    expect(a).toBeCloseTo(1.0, 3);
    expect(plan.members.every((m) => m.role === 'main')).toBe(true);
    expect(plan.members.reduce((s, m) => s + m.config.width, 0)).toBeCloseTo(2.4, 3);
    expect(blocks(planIssues(room, plan))).toEqual([]);
  });

  it('left and right are seen from inside the room facing the wall (wall 0 runs to the right)', () => {
    const room = rectRoom(4.4, 3);
    const [la, lb] = covered(okPlan(planOf(room, requestOf('HINGED', w0, span(2.0, 'left')))), 4.4);
    expect([la, lb].map((v) => Math.round(v * 1000) / 1000)).toEqual([0, 2]);
    const [ra, rb] = covered(okPlan(planOf(room, requestOf('HINGED', w0, span(2.0, 'right')))), 4.4);
    expect([ra, rb].map((v) => Math.round(v * 1000) / 1000)).toEqual([2.4, 4.4]);
    // The same side on the opposite wall (it runs the other way) is the room's opposite end of the wall's own coordinate.
    const far = okPlan(planOf(room, requestOf('HINGED', [{ wallId: 'w2' }], span(2.0, 'left'))));
    const [fa, fb] = covered(far, 4.4);
    expect([fa, fb].map((v) => Math.round(v * 1000) / 1000)).toEqual([0, 2]);
  });

  it('is the whole free stretch without a span', () => {
    const room = rectRoom(4.4, 3);
    const whole = okPlan(planOf(room, requestOf('HINGED', w0)));
    expect(covered(whole, 4.4)[1] - covered(whole, 4.4)[0]).toBeCloseTo(4.4, 3);
  });

  it('without a span the plan equals the pre-09w planner, apart from the new free field (frozen copy)', () => {
    const rooms = [rectRoom(4.4, 3), rectRoom(5.2, 3), rectRoom(3.1, 2.6), rectRoom(4, 3, { openings: [door('d', 0, 1.2)] })];
    const picks = [[{ wallId: 'w0' }], [{ wallId: 'w2' }], [{ wallId: 'w0' }, { wallId: 'w1' }], [{ wallId: 'w3' }, { wallId: 'w0' }, { wallId: 'w1' }]];
    const presets = ['HINGED', 'SLIDING', 'TV'] as const;
    let compared = 0;
    for (const room of rooms)
      for (const p of picks)
        for (const preset of presets)
          for (const height of [undefined, 'ceiling' as const]) {
            const req = requestOf(preset, p, height ? { height } : {});
            const now = planOf(room, req);
            const before = planStoragePre09w(room, sceneFor(room), STORAGE_CATALOG, req, { dims: storageDims });
            const { free: _free, ...rest } = now as StoragePlan & { free?: number };
            expect(rest).toEqual(before);
            compared++;
          }
    expect(compared).toBe(rooms.length * picks.length * presets.length * 2);
  });

  it('builds the width exactly, with no filler, on a single module or several', () => {
    const room = rectRoom(5, 3);
    for (const width of [0.9, 1.0, 1.85, 2.4, 3.15]) {
      const plan = okPlan(planOf(room, requestOf('HINGED', w0, span(width))));
      expect(plan.members.reduce((s, m) => s + m.config.width, 0)).toBeCloseTo(width, 3);
      expect(plan.members.some((m) => m.role === 'filler')).toBe(false);
    }
  });

  it('SLIDING and TV honour it too (the TV unit sits at the chosen side)', () => {
    const room = rectRoom(5, 3);
    const sliding = okPlan(planOf(room, requestOf('SLIDING', w0, span(2.0, 'right'))));
    expect(sliding.members.map((m) => m.config.width)).toEqual([2]);
    expect(covered(sliding, 5)[1]).toBeCloseTo(5, 3);
    const tv = okPlan(planOf(room, requestOf('TV', w0, span(1.6, 'left'))));
    expect(tv.members.map((m) => m.config.width)).toEqual([1.6]);
    expect(covered(tv, 5)[0]).toBeCloseTo(0, 3);
  });

  it('keeps clear of a door: the width sits in the free stretch that holds it at the chosen side', () => {
    const room = rectRoom(4.4, 3, { openings: [door('d', 0, 1.0, 0.8)] });
    // The door occupies about 0.6-1.4 m: the left stretch is short, the right one is 3 m.
    const plan = okPlan(planOf(room, requestOf('HINGED', w0, span(2.0, 'left'))));
    const [a, b] = covered(plan, 4.4);
    expect(b - a).toBeCloseTo(2.0, 3);
    expect(a).toBeGreaterThan(1.3);
    expect(blocks(planIssues(room, plan))).toEqual([]);
    expect(planIssues(room, plan).map((x) => x.code)).not.toContain('RUN_OPENING_CONFLICT');
  });

  it('two or three walls keep filling them (the corner modules need both legs); the span is ignored', () => {
    const room = rectRoom(4, 3);
    const walls = [{ wallId: 'w0' }, { wallId: 'w1' }];
    expect(okPlan(planOf(room, requestOf('HINGED', walls, span(1.0))))).toEqual(okPlan(planOf(room, requestOf('HINGED', walls))));
  });
});

describe('planStorage: the free width of a wall', () => {
  it('a single wall reports its longest free stretch whatever width was asked (a TV unit included); two walls report none', () => {
    const room = rectRoom(4.4, 3);
    expect(okPlan(planOf(room, requestOf('HINGED', w0))).free).toBeCloseTo(4.4, 3);
    expect(okPlan(planOf(room, requestOf('HINGED', w0, span(1.2)))).free).toBeCloseTo(4.4, 3);
    expect(okPlan(planOf(room, requestOf('TV', w0))).free).toBeCloseTo(4.4, 3);
    const doored = rectRoom(4.4, 3, { openings: [door('d', 0, 1.0, 0.8)] });
    expect(okPlan(planOf(doored, requestOf('HINGED', w0))).free).toBeLessThan(3.2);
    expect(okPlan(planOf(room, requestOf('HINGED', [{ wallId: 'w0' }, { wallId: 'w1' }]))).free).toBeUndefined();
  });
});

describe('planStorage: a width that cannot be built', () => {
  it('narrower than the template: refused with the narrowest buildable width', () => {
    const r = refusal(planOf(rectRoom(4.4, 3), requestOf('HINGED', w0, span(0.3))));
    expect(r).toEqual({ refused: 'span', nearest: 0.4 });
  });

  it('wider than the wall holds: refused with the free width of the wall', () => {
    const r = refusal(planOf(rectRoom(4.4, 3), requestOf('HINGED', w0, span(6))));
    expect(r).toMatchObject({ refused: 'span' });
    expect((r as { nearest: number }).nearest).toBeCloseTo(4.4, 2);
  });

  it('a TV unit above its 2.4 m maximum names 2.4 m; a sliding wardrobe between its module sizes names the nearest', () => {
    expect(refusal(planOf(rectRoom(5, 3), requestOf('TV', w0, span(3)))).refused).toBe('span');
    expect(refusal(planOf(rectRoom(5, 3), requestOf('TV', w0, span(3)))) as { nearest: number }).toMatchObject({ nearest: 2.4 });
    expect(refusal(planOf(rectRoom(5, 3), requestOf('SLIDING', w0, span(1.0)))) as { nearest: number }).toMatchObject({ nearest: 1.2 });
  });

  it('a wall with no free stretch keeps the plain "nothing" refusal', () => {
    const room = rectRoom(4.4, 3, { openings: [door('d', 0, 0.1, 4.2)] });
    expect(refusal(planOf(room, requestOf('HINGED', w0, span(1.0)))).refused).not.toBe('span');
  });
});

describe('storageFeasibleWidths', () => {
  it('lists every centimetre from the template minimum to the free length (hinged), capped at 2.4 m for a TV unit', () => {
    const hinged = storageFeasibleWidths(STORAGE_CATALOG, 'HINGED', 'wardrobe', 2.0);
    expect(hinged[0]).toBe(0.4);
    expect(hinged.at(-1)).toBe(2);
    expect(hinged).toHaveLength(161);
    const tv = storageFeasibleWidths(STORAGE_CATALOG, 'TV', 'tv', 5);
    expect([tv[0], tv.at(-1)]).toEqual([0.8, 2.4]);
  });

  it('a sliding wardrobe has none below its minimum and every width it can build above it', () => {
    const sliding = storageFeasibleWidths(STORAGE_CATALOG, 'SLIDING', 'sliding', 4);
    expect(sliding[0]).toBe(1.2);
    expect(sliding.at(-1)).toBe(4);
  });

  it('an unknown template gives nothing', () => {
    expect(storageFeasibleWidths(STORAGE_CATALOG, 'HINGED', 'nope', 3)).toEqual([]);
  });
});
