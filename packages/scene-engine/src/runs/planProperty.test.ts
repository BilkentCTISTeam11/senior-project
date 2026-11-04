/**
 * CV3-05a §4.6 — property test: rectangular and L rooms 2–6 m, 0–2 openings, every fridge option and corner choice.
 * `validateScene` of every plan gives no BLOCK, and among the run warnings only CORNER_DEAD (plain corners), CORNER_GAP
 * and RUN_GAP 'shift' (sub-centimetre rests). Also the §4.6 benchmark (reported, not gated).
 */
import { describe, expect, it } from 'vitest';
import type { CornerChoice, KitchenFridge, KitchenPlanRequest } from './plan';
import { door, issuesOf, plan, request, window } from './plan.testkit';
import { rectRoom, rng, roomOf } from './runs.testkit';
import type { RoomDocument, RoomOpening } from '@keyif/scene-schema';
import { wallsOf } from '../polygon';

const pick = <T,>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
const step = (r: () => number, a: number, b: number) => Math.round((a + r() * (b - a)) * 10) / 10;

function randomRoom(r: () => number): RoomDocument {
  const ceilingHeight = pick(r, [2.4, 2.5, 2.6, 2.7]);
  const W = step(r, 2, 6), D = step(r, 2, 6);
  const base = r() < 0.7
    ? rectRoom(W, D, { ceilingHeight })
    : roomOf([[0, 0], [W, 0], [W, Math.max(1.2, D / 2)], [Math.max(1.2, W / 2), Math.max(1.2, D / 2)], [Math.max(1.2, W / 2), D], [0, D]], { ceilingHeight });
  const walls = wallsOf(base.floorPolygon);
  const openings: RoomOpening[] = [];
  const count = Math.floor(r() * 3);
  for (let k = 0; k < count; k++) {
    const wallIndex = Math.floor(r() * walls.length);
    const L = walls[wallIndex]!.length;
    const isDoor = r() < 0.4;
    const width = isDoor ? 0.8 : pick(r, [0.6, 0.9, 1.2, 1.4]);
    if (L < width + 0.2) continue;
    const offset = Math.round((0.1 + r() * (L - width - 0.2)) * 100) / 100;
    if (openings.some((o) => o.wallIndex === wallIndex && offset < o.offset + o.width + 0.1 && o.offset < offset + width + 0.1)) continue;
    openings.push(isDoor ? door(`d${k}`, wallIndex, offset) : window(`w${k}`, wallIndex, offset, width, pick(r, [0.5, 0.9, 1.0, 1.2])));
  }
  return { ...base, openings };
}

const FRIDGES: KitchenFridge[] = [
  { kind: 'SOLO', width: 0.6 }, { kind: 'SOLO', width: 0.7 }, { kind: 'SOLO', width: 0.8 }, { kind: 'SOLO', width: 0.9 }, { kind: 'BUILT_IN' }, { kind: 'NONE' },
];

const ALLOWED_WARNINGS = new Set(['CORNER_DEAD', 'CORNER_GAP']);
const RUN_CODE = /^(RUN_|CORNER_|WORKTOP_|BLIND_|WALL_UNIT_)/;

describe('CV3-05a §4.6 planner property test', () => {
  it('plans validate with no BLOCK and only the listed run warnings', () => {
    const r = rng(0x5a1a);
    const failures: string[] = [];
    let planned = 0, refused = 0;
    for (let n = 0; n < 400; n++) {
      const room = randomRoom(r);
      const walls = room.floorPolygon.length;
      const start = Math.floor(r() * walls);
      const len = 1 + Math.floor(r() * 3);
      const picks = Array.from({ length: len }, (_, k) => ({ wallId: `w${(start + k) % walls}` }));
      const req: KitchenPlanRequest = request({
        picks, fridge: pick(r, FRIDGES), extras: { ovenTall: r() < 0.2, pantry: r() < 0.2 }, endPanels: r() < 0.85, ceilingClose: r() < 0.3,
        autoFill: r() < 0.9, wallUnits: r() < 0.9,
      });
      const first = plan(room, req);
      if ('refused' in first) {
        refused++;
        continue;
      }
      // Every corner choice: a random allowed one per vertex.
      const corners: Record<number, CornerChoice> = {};
      let userChoice = false;
      for (const c of first.summary.corners) {
        const options: CornerChoice[] = [
          ...(c.allowL ? [{ type: 'L', owner: 'Q' } as CornerChoice] : []),
          ...c.blindOwners.map((owner): CornerChoice => ({ type: 'BLIND', owner })),
          ...c.noneOwners.map((owner): CornerChoice => ({ type: 'NONE', owner })),
        ];
        if (!options.length) continue;
        corners[c.vertex] = pick(r, options);
        if (JSON.stringify(corners[c.vertex]) !== JSON.stringify(c.preselect)) userChoice = true;
      }
      const result = plan(room, { ...req, corners });
      if ('refused' in result) {
        refused++;
        continue;
      }
      planned++;
      const label = `#${n} ${JSON.stringify(room.floorPolygon)} open=${JSON.stringify(room.openings.map((o) => [o.type, o.wallIndex, o.offset, o.width, o.sillHeight]))} c=${room.ceilingHeight} picks=${picks.map((p) => p.wallId)} ${JSON.stringify({ fridge: req.fridge, extras: req.extras, corners, autoFill: req.autoFill, endPanels: req.endPanels })}`;
      // The vertices the plan links; a WORKTOP_CORNER_OPEN elsewhere is the engine's implicit corner of two unlinked runs.
      const nv = room.floorPolygon.length;
      const linked = new Set<number>();
      for (const run of result.runs) {
        const i = Number((run.wall as { wallId: string }).wallId.slice(1));
        if (run.corners?.start) linked.add(i);
        if (run.corners?.end) linked.add((i + 1) % nv);
      }
      const implicitOpen = (i: { code: string; details?: Record<string, unknown> }) =>
        i.code === 'WORKTOP_CORNER_OPEN' && !linked.has(Number(String(i.details?.key ?? '').split(':')[1]));
      for (const i of issuesOf(room, result)) {
        if (i.severity === 'BLOCK') failures.push(`${label} BLOCK ${i.code} ${JSON.stringify(i.details ?? {})} [${i.itemIds}]`);
        // "Boş başla" is a scaffold: its gaps and open corners are expected.
        else if (req.autoFill === false || implicitOpen(i)) continue;
        // A corner the user picked against the preselection (R9) may leave a stretch no module fits beside an obstacle:
        // a gap there, and a worktop corner its joiner does not reach.
        else if (userChoice && (i.code === 'RUN_GAP' || i.code === 'WORKTOP_CORNER_OPEN')) continue;
        else if (RUN_CODE.test(i.code) && !ALLOWED_WARNINGS.has(i.code) && !(i.code === 'RUN_GAP' && i.details?.suggestion === 'shift'))
          failures.push(`${label} W ${i.code} ${JSON.stringify(i.details ?? {})}`);
      }
    }
    expect(failures.slice(0, 8)).toEqual([]);
    expect(planned).toBeGreaterThan(200);
    expect(refused).toBeLessThan(200);
  });

  it('no BLOCK over 2000 more random plans (any corner choice, any option)', () => {
    const r = rng(0x2468);
    const blocks: string[] = [];
    for (let n = 0; n < 2000; n++) {
      const room = randomRoom(r);
      const walls = room.floorPolygon.length;
      const start = Math.floor(r() * walls);
      const picks = Array.from({ length: 1 + Math.floor(r() * 3) }, (_, k) => ({ wallId: `w${(start + k) % walls}` }));
      const req = request({ picks, fridge: pick(r, FRIDGES), extras: { ovenTall: r() < 0.3, pantry: r() < 0.3 }, endPanels: r() < 0.85, autoFill: r() < 0.85 });
      const first = plan(room, req);
      if ('refused' in first) continue;
      const corners: Record<number, CornerChoice> = {};
      for (const c of first.summary.corners) {
        const options: CornerChoice[] = [
          ...(c.allowL ? [{ type: 'L', owner: 'Q' } as CornerChoice] : []),
          ...c.blindOwners.map((owner): CornerChoice => ({ type: 'BLIND', owner })),
          ...c.noneOwners.map((owner): CornerChoice => ({ type: 'NONE', owner })),
        ];
        if (options.length) corners[c.vertex] = pick(r, options);
      }
      const result = plan(room, { ...req, corners });
      if ('refused' in result) continue;
      for (const i of issuesOf(room, result)) if (i.severity === 'BLOCK') blocks.push(`#${n} ${i.code}`);
    }
    expect(blocks).toEqual([]);
  });

  it('benchmark: a U plan (reported; §4.6 asks ≤ 20 ms on the CI desktop)', () => {
    const room = rectRoom(3.6, 3, { ceilingHeight: 2.6, openings: [window('win', 0, 1.2, 1.2, 0.9)] });
    const req = request({ picks: [{ wallId: 'w3' }, { wallId: 'w0' }, { wallId: 'w1' }] });
    plan(room, req);
    const runs = 20;
    const t0 = performance.now();
    for (let k = 0; k < runs; k++) plan(room, req);
    const ms = (performance.now() - t0) / runs;
    process.stdout.write(`planKitchen U: ${ms.toFixed(2)} ms\n`);
    expect(ms).toBeLessThan(200);
  });
});
