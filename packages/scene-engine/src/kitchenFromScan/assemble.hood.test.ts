import { describe, expect, it } from 'vitest';
import type { CapturedObject, RoomDocument } from '@keyif/scene-schema';
import { rectRoom } from '../runs/runs.testkit';
import { assembleRun, emptyState, type Ctx, type RunBuild } from './assemble';
import { chooseFinishes } from './finish';
import { buildGroups } from './group';
import { hoodGapsOf, type HoodGap } from './hoods';
import { lineInfoOf } from './lineInfo';
import { planRuns } from './plan';
import { scanBoxes } from './scan';
import { DEFAULT_KITCHEN_SCAN_OPTIONS as o } from './types';
import { boxOnWall, lineCatalog } from './kitchenFromScan.testkit';

/** The wall run assembled straight from `assembleRun`, so a retry rank (normally set by the repair pass) can be forced. */
function wallRun(room: RoomDocument, boxes: CapturedObject[], retry: Record<string, number> = {}): RunBuild {
  const info = lineInfoOf(lineCatalog());
  const scan = scanBoxes(room, boxes, new Map(), o);
  const hoodGaps = new Map<number, HoodGap[]>();
  for (const g of hoodGapsOf(scan.hoodSpans, []).gaps) hoodGaps.set(g.wall, [...(hoodGaps.get(g.wall) ?? []), g]);
  const groups = buildGroups(scan, o).groups;
  let n = 0;
  const plans = planRuns(groups, scan.walls, room.walls!.map((w) => w.id), { BASE: 0.6, WALL: 0.35 }, (w, k) => `r${w}${k}${n++}`, o);
  const ctx: Ctx = {
    o, info, finishes: chooseFinishes(info.line!.lineOptions, [], null, o).finishes, hoodAlong: new Map(), hoodGaps,
    sinkInferred: false, ceilingHeight: room.ceilingHeight,
  };
  const st = emptyState();
  for (const [id, rank] of Object.entries(retry)) st.retry.set(id, rank);
  return assembleRun(plans.find((p) => p.kind === 'WALL')!, ctx, st);
}

const room = rectRoom(6, 5);
const base = (from: number) =>
  [0, 0.6, 1.2, 1.8, 2.4].map((a, i) => boxOnWall(room, 0, { id: `b${i}`, category: 'kitchen.base_cabinet', along: from + a, width: 0.6, depth: 0.6, height: 0.86 }));
const hood = (along: number, width: number) =>
  boxOnWall(room, 0, { id: 'h1', category: 'appliances.range_hood', along, width, depth: 0.45, height: 0.7, y: 1.6 });
const wallBox = (along: number, width: number, id = 'w0') =>
  boxOnWall(room, 0, { id, category: 'kitchen.wall_cabinet', along, width, depth: 0.35, height: 0.72, y: 1.45 });

describe('assembleRun: hood gap in the wall band at a retry rank', () => {
  const boxes = [...base(0), hood(0.5, 0.5), wallBox(0, 3.0)];

  it('rank 0 and 1 build the box around the hood', () => {
    for (const rank of [0, 1]) {
      const out = wallRun(room, boxes, { w0: rank }).outcomes[0]!;
      expect(out.failed, `rank ${rank}`).toBeUndefined();
      expect(out.modules.length).toBeGreaterThan(0);
    }
  });

  it('a piece with candidates but none at this rank fails the box instead of leaving a silent hole', () => {
    const out = wallRun(room, boxes, { w0: 2 }).outcomes[0]!;
    expect(out.failed).toBe('REMOVED_BY_REPAIR');
    expect(out.modules).toEqual([]);
  });
});

describe('assembleRun: a hood gap is cut at the box end', () => {
  // Wall box 0..2.4 m, hood 2.0..2.9 m (gap 1.97..2.93): the gap overhangs the box by 0.53 m.
  const a = wallBox(0, 2.4, 'wa');
  const hoodOver = hood(2.0, 0.9);

  it('counts only the part of the gap inside the box, and the next box starts at its own edge', () => {
    const b = wallBox(2.4, 1.2, 'wb');
    const run = wallRun(room, [...base(0), hoodOver, a, b]);
    const [oa, ob] = run.outcomes as [RunBuild['outcomes'][number], RunBuild['outcomes'][number]];
    expect(oa.failed).toBeUndefined();
    // box a: modules + gap cover its 2.4 m (within the grid), not 2.4 + 0.53
    expect(Math.abs(oa.sumM + oa.gapM - 2.4)).toBeLessThan(0.025);
    expect(oa.gapM).toBeLessThanOrEqual(2.4 - 1.97 + 1e-6);
    // box b: its first module is not pushed beyond the end of the gap by an inflated cursor
    expect(ob.startT).toBeCloseTo(2.4, 3);
    const first = run.modules[ob.modules[0]!]!;
    expect(first.startT).toBeGreaterThanOrEqual(2.93 - 1e-6);
    expect(first.startT).toBeLessThan(2.93 + 0.03);
  });

  it('the same at the free end of a run that is fixed at its END (sigma = -1)', () => {
    // Kitchen against the far end of the 6 m wall: fixed END; t runs from x = 6 backwards. Wall box along 3.6..6.0
    // (t 0..2.4 from the fixed end... free end at along 3.6), hood along 3.1..4.0 (gap 3.07..4.03) overhangs the free end.
    const r = wallRun(room, [...base(3.0), hood(3.1, 0.9), wallBox(3.6, 2.4)]);
    expect(r.fixed).toBe('END');
    const out = r.outcomes[0]!;
    expect(out.failed).toBeUndefined();
    expect(Math.abs(out.sumM + out.gapM - 2.4)).toBeLessThan(0.025);
    expect(out.gapM).toBeLessThanOrEqual(0.43 + 1e-6);
  });
});
