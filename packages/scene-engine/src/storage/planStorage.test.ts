/**
 * CV3-09d §4.11 — `planStorage`: the auto-fill plan of storage runs, on the kitchen planner's chain, obstacle and span helpers.
 * Every plan is checked with `validateScene` (no BLOCK).
 */
import { describe, expect, it } from 'vitest';
import { ConfigRevisionPayloadV2Schema } from '@keyif/scene-schema';
import { door, window } from '../runs/plan.testkit';
import { cornerRoom, rectRoom, roomOf, run as runOf } from '../runs/runs.testkit';
import { planStorage } from './plan';
import { planIssues, planOf, okPlan, requestOf, sceneFor } from './planStorage.testkit';
import { STORAGE_CATALOG, storageDims, storageMember } from './storageRuns.testkit';

const w0 = [{ wallId: 'w0' }];
const blocks = (issues: { code: string; severity: string }[]) => issues.filter((i) => i.severity === 'BLOCK').map((i) => i.code);
const widths = (plan: ReturnType<typeof okPlan>, role = 'main') => plan.members.filter((m) => m.role === role).map((m) => m.config.width);

describe('planStorage: a straight wall', () => {
  it('HINGED: n = ceil(span / template max) equal modules, two bays above 0.60 m, no worktop, validates clean', () => {
    const room = rectRoom(4.4, 3);
    const plan = okPlan(planOf(room, requestOf('HINGED', w0)));
    expect(plan.runs).toHaveLength(1);
    expect(plan.runs[0]).toMatchObject({ kind: 'BASE', fixedEnd: 'START', inset: 0 });
    expect(plan.runs[0]).not.toHaveProperty('worktop');
    expect(plan.runs[0]).not.toHaveProperty('cornice');
    expect(widths(plan)).toEqual([1.1, 1.1, 1.1, 1.1]);
    expect(plan.members.map((m) => m.runOffset)).toEqual([0, 1.1, 2.2, 3.3]);
    expect(plan.members.every((m) => m.config.interior?.bays.length === 2)).toBe(true);
    expect(blocks(planIssues(room, plan))).toEqual([]);
  });

  it('a narrow module (up to 0.60 m) has one bay', () => {
    const room = rectRoom(1.0, 3);
    const plan = okPlan(planOf(room, requestOf('HINGED', w0)));
    expect(widths(plan)).toEqual([1.0]);
    const narrow = okPlan(planOf(rectRoom(0.5, 3), requestOf('HINGED', w0)));
    expect(narrow.members[0]!.config.interior?.bays).toHaveLength(1);
  });

  it('a remainder inside 0.03-0.15 m becomes a STORAGE_FILLER at the wall end; a smaller one is spread over the module widths', () => {
    // Widths on a 0.10 m step: 2.45 m = 3 x 0.80 + 0.05 m filler.
    const stepped = new Map(STORAGE_CATALOG);
    const entry = STORAGE_CATALOG.get('wardrobe')!;
    const payload = entry.revisions.get(1)!;
    stepped.set('wardrobe', { ...entry, revisions: new Map([[1, ConfigRevisionPayloadV2Schema.parse({ ...payload, params: { ...payload.params, width: { min: 0.4, max: 1.2, step: 0.1 } } })]]) });
    const room = rectRoom(2.45, 3);
    const plan = okPlan(planStorage(room, sceneFor(room), stepped, requestOf('HINGED', w0), { dims: storageDims }));
    expect(widths(plan)).toEqual([0.8, 0.8, 0.8]);
    expect(plan.members.filter((m) => m.role === 'filler').map((m) => [m.runOffset, m.config.width])).toEqual([[2.4, 0.05]]);
    // 2.4 m is 3 x 0.80 exactly; 2.5 m spreads the 0.1 m remainder into one wider module.
    const even = okPlan(planStorage(rectRoom(2.5, 3), sceneFor(rectRoom(2.5, 3)), stepped, requestOf('HINGED', w0), { dims: storageDims }));
    expect(widths(even).reduce((a, b) => a + b, 0)).toBeCloseTo(2.5, 6);
    expect(even.members.some((m) => m.role === 'filler')).toBe(false);
  });

  it('SLIDING: one module up to 3.6 m with panels = clamp(round(W / 0.9), 2, 4); a longer span gets two equal modules', () => {
    const one = okPlan(planOf(rectRoom(3.0, 3), requestOf('SLIDING', w0)));
    expect(one.members.map((m) => [m.config.width, m.config.options.panels])).toEqual([[3, 3]]);
    const two = okPlan(planOf(rectRoom(5.0, 3), requestOf('SLIDING', w0)));
    expect(widths(two)).toEqual([2.5, 2.5]);
    expect(two.members.map((m) => m.config.options.panels)).toEqual([3, 3]);
    expect(okPlan(planOf(rectRoom(1.3, 3), requestOf('SLIDING', w0))).members[0]!.config.options.panels).toBe(2);
    expect(blocks(planIssues(rectRoom(5.0, 3), two))).toEqual([]);
  });

  it('TV: one low module centred on the span, at most 2.4 m', () => {
    const room = rectRoom(5.0, 3);
    const plan = okPlan(planOf(room, requestOf('TV', w0)));
    expect(plan.members).toHaveLength(1);
    expect(plan.members[0]!.config.width).toBe(2.4);
    // Centred: 1.3 m from the wall start, so the run is inset by it.
    expect(plan.runs[0]!.inset).toBeCloseTo(1.3, 4);
    expect(plan.members[0]!.runOffset).toBe(0);
    expect(blocks(planIssues(room, plan))).toEqual([]);
    expect(widths(okPlan(planOf(rectRoom(1.5, 3), requestOf('TV', w0))))).toEqual([1.5]);
  });

  it('is deterministic and gives each run and member a fresh id', () => {
    const room = rectRoom(4.4, 3);
    const a = okPlan(planOf(room, requestOf('HINGED', w0)));
    const b = okPlan(planOf(room, requestOf('HINGED', w0)));
    expect(a).toEqual(b);
    expect(new Set([...a.runs.map((r) => r.id), ...a.members.map((m) => m.id)]).size).toBe(1 + a.members.length);
  });
});

describe('planStorage: openings and obstacles', () => {
  it('a door splits the wall into two runs (a run never crosses a door), and no module stands in the door', () => {
    const room = rectRoom(4.4, 3, { openings: [door('d', 0, 2.0, 0.8)] });
    const plan = okPlan(planOf(room, requestOf('HINGED', w0)));
    expect(plan.runs.length).toBe(2);
    expect(blocks(planIssues(room, plan))).toEqual([]);
    // Each run lies on one side of the door: validation reports no RUN_OPENING_CONFLICT (a run that crossed the door would).
    expect(planIssues(room, plan).map((x) => x.code)).not.toContain('RUN_OPENING_CONFLICT');
  });

  it('a window: tall modules stay away from it, a low TV unit stands under it', () => {
    const room = rectRoom(4.4, 3, { openings: [window('w', 0, 1.5, 1.4, 0.9)] });
    const tall = okPlan(planOf(room, requestOf('HINGED', w0)));
    expect(blocks(planIssues(room, tall))).toEqual([]);
    expect(tall.members.length).toBeGreaterThan(0);
    const tv = okPlan(planOf(room, requestOf('TV', w0)));
    expect(blocks(planIssues(room, tv))).toEqual([]);
    expect(tv.members[0]!.config.width).toBe(2.4);
  });

  it('a column against the wall is built around', () => {
    const column = { id: 'col', kind: 'COLUMN' as const, shape: 'RECT' as const, x: 2.0, z: 0.3, width: 0.3, depth: 0.3, rotationY: 0 };
    const room = rectRoom(4.4, 3, { structures: [column] });
    const plan = okPlan(planOf(room, requestOf('HINGED', w0)));
    expect(blocks(planIssues(room, plan))).toEqual([]);
  });

  it('an existing run on the wall is respected: the plan fills the free stretch beside it, and the whole scene validates', () => {
    const room = rectRoom(4.4, 3);
    const scene = { ...sceneFor(room, [storageMember('a', 'old', 0, 'wardrobe', { width: 1.2 })]), kitchenRuns: [runOf('old', 'w0')] };
    const plan = okPlan(planOf(room, requestOf('HINGED', w0), scene));
    expect(plan.runs).toHaveLength(1);
    const u0s = plan.members.map((m) => (plan.runs[0]!.fixedEnd === 'START' ? plan.runs[0]!.inset + m.runOffset : 4.4 - plan.runs[0]!.inset - m.runOffset - m.config.width));
    expect(Math.min(...u0s)).toBeGreaterThanOrEqual(1.2 - 1e-6);
    expect(blocks(planIssues(room, plan, scene))).toEqual([]);
  });
});

describe('planStorage: corners', () => {
  it('L: a STORAGE_CORNER at the owner wall start, the joiner wall stops one corner depth short; no BLOCK, no corner gap', () => {
    const room = rectRoom(4.0, 3);
    const plan = okPlan(planOf(room, requestOf('HINGED', [{ wallId: 'w0' }, { wallId: 'w1' }])));
    expect(plan.members.filter((m) => m.role === 'corner')).toHaveLength(1);
    const links = plan.runs.flatMap((r) => Object.entries(r.corners ?? {}));
    expect(links.sort()).toEqual([['end', expect.any(String)], ['start', expect.any(String)]]);
    const issues = planIssues(room, plan);
    expect(blocks(issues)).toEqual([]);
    expect(issues.map((i) => i.code)).not.toContain('CORNER_GAP');
  });

  it('U: two corner modules, one per linked vertex', () => {
    const room = rectRoom(4.0, 3);
    const plan = okPlan(planOf(room, requestOf('HINGED', [{ wallId: 'w3' }, { wallId: 'w0' }, { wallId: 'w1' }])));
    expect(plan.members.filter((m) => m.role === 'corner')).toHaveLength(2);
    expect(blocks(planIssues(room, plan))).toEqual([]);
  });

  it('without a corner template, or at an angle beyond the tolerance, the corner is a plain butt joint', () => {
    const room = rectRoom(4.0, 3);
    const noCorner = okPlan(planOf(room, requestOf('HINGED', [{ wallId: 'w0' }, { wallId: 'w1' }], { templates: { main: 'wardrobe', filler: 'filler' } })));
    expect(noCorner.members.some((m) => m.role === 'corner')).toBe(false);
    expect(blocks(planIssues(room, noCorner))).toEqual([]);
    const skewed = cornerRoom(80);
    const plan = okPlan(planOf(skewed, requestOf('HINGED', [{ wallId: 'w0' }, { wallId: 'w1' }])));
    expect(plan.members.some((m) => m.role === 'corner')).toBe(false);
    expect(blocks(planIssues(skewed, plan))).toEqual([]);
  });

  it('an L corner whose leg is blocked by a door falls back to a plain corner', () => {
    const room = rectRoom(4.0, 3, { openings: [door('d', 1, 0.2, 0.8)] });
    const plan = okPlan(planOf(room, requestOf('HINGED', [{ wallId: 'w0' }, { wallId: 'w1' }])));
    expect(plan.members.some((m) => m.role === 'corner')).toBe(false);
    expect(blocks(planIssues(room, plan))).toEqual([]);
  });
});

describe('planStorage: height and ceiling', () => {
  it('a numeric target height, clamped to the template range and the ceiling, with the top box where a door set needs it', () => {
    const room = rectRoom(4.4, 3, { ceilingHeight: 2.8 });
    expect(okPlan(planOf(room, requestOf('HINGED', w0, { height: 2.2 }))).members.every((m) => m.config.height === 2.2)).toBe(true);
    const topped = okPlan(planOf(room, requestOf('HINGED', w0, { height: 2.6 })));
    expect(topped.members.every((m) => m.config.height === 2.6 && m.config.options.topBox === 300)).toBe(true);
    expect(blocks(planIssues(room, topped))).toEqual([]);
    // Above the ceiling: held under it with the 4 mm gap.
    const low = rectRoom(4.4, 3, { ceilingHeight: 2.3 });
    expect(okPlan(planOf(low, requestOf('HINGED', w0, { height: 2.6 }))).members.every((m) => m.config.height === 2.29)).toBe(true);
  });

  it("'ceiling' fits each module under its own lowest ceiling (a dropped area lowers only the modules under it)", () => {
    const room = rectRoom(4.4, 3, { ceilingHeight: 2.6, ceilingAreas: [{ id: 'c', x: 0, z: 0, width: 1.0, depth: 3, elevation: 0.3 }] });
    const plan = okPlan(planOf(room, requestOf('HINGED', w0, { height: 'ceiling' })));
    expect(plan.members.map((m) => m.config.height)).toEqual([2.29, 2.59, 2.59, 2.59]);
    expect(blocks(planIssues(room, plan))).toEqual([]);
  });

  it('a ceiling below the template range plans nothing', () => {
    expect(planOf(rectRoom(4.4, 3, { ceilingHeight: 1.9 }), requestOf('HINGED', w0))).toEqual({ refused: 'nothing' });
  });
});

describe('planStorage: refusals', () => {
  it('unavailable without a storage main template, or a preset the template does not match', () => {
    const room = rectRoom(4.4, 3);
    expect(planOf(room, requestOf('HINGED', w0, { templates: { main: 'nope' } }))).toEqual({ refused: 'unavailable' });
    expect(planOf(room, requestOf('SLIDING', w0, { templates: { main: 'wardrobe' } }))).toEqual({ refused: 'unavailable' });
    expect(planOf(room, requestOf('HINGED', w0, { templates: { main: 'corner' } }))).toEqual({ refused: 'unavailable' });
  });

  it('the kitchen chain refusals apply (unknown wall, not adjacent) and the run and module limits', () => {
    const room = roomOf([[0, 0], [6, 0], [6, 4], [0, 4]]);
    expect(planOf(room, requestOf('HINGED', [{ wallId: 'zz' }]))).toEqual({ refused: 'unknownWall' });
    expect(planOf(room, requestOf('HINGED', [{ wallId: 'w0' }, { wallId: 'w2' }]))).toEqual({ refused: 'notAdjacent' });
    expect(planOf(room, requestOf('HINGED', w0), sceneFor(room), { maxRuns: 0 })).toEqual({ refused: 'limit.runs' });
    expect(planOf(room, requestOf('HINGED', w0), sceneFor(room), { maxMembers: 2 })).toEqual({ refused: 'limit.modules' });
  });
});
