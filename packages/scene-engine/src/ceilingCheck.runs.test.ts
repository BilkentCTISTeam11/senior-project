/**
 * Merge of main c2d8d123 (CV3 kitchen runs) into task 61-H: the room-save ceiling check and the load steps it models
 * treat run members and their slot guests as their run places them (`deriveRuns`), never re-placing them on their own.
 */
import { describe, expect, it } from 'vitest';
import { liftUnderCeiling } from './ceilingFit';
import { ceilingOverflows, newCeilingOffenders, resupportGuests, settleFloorItems } from './ceilingCheck';
import { applyRunPoses } from './runs/layout';
import { validateScene } from './validation';
import { dims, faced, member, rectRoom, run, sceneOf, templates } from './runs/runs.testkit';

const T = templates();
const room = (ceilingHeight: number, extra = {}) => rectRoom(4, 3, { ceilingHeight, ...extra });
const kitchen = (ceilingHeight: number, items: Parameters<typeof sceneOf>[0], kind: 'BASE' | 'WALL' = 'BASE') =>
  applyRunPoses(room(ceilingHeight), faced(room(ceilingHeight), sceneOf(items, [run('r0', 'w0', { kind })])), dims, T);

describe('61-H ceiling check with CV3 kitchen runs', () => {
  it('a tall run module above the new ceiling blocks the room save', () => {
    const stored = kitchen(2.7, [member('t', 'r0', 0, 'tall'), member('a', 'r0', 0.6)]);
    expect([...ceilingOverflows(room(2.7), stored, dims, undefined, T).keys()]).toEqual([]);
    expect(newCeilingOffenders(room(2.7), room(2.0), stored, dims, undefined, T).items).toEqual(['t']);
    // Lowered but still above the tall unit: nothing.
    expect(newCeilingOffenders(room(2.7), room(2.2), stored, dims, undefined, T).items).toEqual([]);
  });

  it('a wall run is topped under a lower ceiling by its own rule, and a wall unit taller than the room is reported', () => {
    const wallRun = kitchen(2.7, [member('u', 'r0', 0, 'wall')], 'WALL');
    // 0.72 m units: CV3 tops them under the 2.1 m ceiling, so they fit.
    expect(newCeilingOffenders(room(2.7), room(2.1), wallRun, dims, undefined, T).items).toEqual([]);
    const huge = kitchen(2.7, [member('u', 'r0', 0, 'wall', { size: { height: 2.2 } })], 'WALL');
    expect(newCeilingOffenders(room(2.7), room(2.0), huge, dims, undefined, T).items).toEqual(['u']);
  });

  it('the load steps leave run members where their run put them', () => {
    const raised = room(2.7, { raisedAreas: [{ id: 'r', x: 0, z: 0, width: 4, depth: 3, elevation: 0.1 }] });
    const base = kitchen(2.7, [member('a', 'r0', 0)]);
    expect(settleFloorItems(raised, base)).toBe(base);
    const wallRun = kitchen(2.7, [member('u', 'r0', 0, 'wall', { size: { height: 2.2 } })], 'WALL');
    const fit = Object.fromEntries([...dims].map(([id, d]) => [id, { ...d, fixtureType: d.fixtureType ?? '' }]));
    expect(liftUnderCeiling(room(2.0), wallRun, fit)).toBe(wallRun);
    expect(resupportGuests(room(2.7), base, dims)).toBe(base);
  });

  it('CV3-04 (main c9ffaa9e merge): a wall run cornice under a lower ceiling is clipped by its run, never blocked', () => {
    const cornice = { height: 0.06, finish: 'white-matt' };
    const stored = applyRunPoses(
      room(2.7),
      faced(room(2.7), sceneOf([member('u', 'r0', 0, 'wall')], [run('r0', 'w0', { kind: 'WALL', cornice })])),
      dims,
      T,
    );
    const u = stored.items.find((i) => i.id === 'u')!;
    // Just above the unit's top: the unit fits, only the cornice would reach past the new ceiling.
    const ceiling = Math.round((u.position.y + u.config!.height + 0.02) * 1000) / 1000;
    expect(newCeilingOffenders(room(2.7), room(ceiling), stored, dims, undefined, T).items).toEqual([]);
    // The synthetic catalogue has no revisions or finishes (CONFIG_* / RUN_PART_INVALID); no vertical code blocks.
    const vertical = validateScene(room(ceiling), stored, dims, { templates: T, skipWalkway: true }).issues.filter(
      (i) => i.code === 'VERTICAL_BOUNDARY' || i.code === 'TOO_TALL_FOR_ROOM',
    );
    expect(vertical).toEqual([]);
  });
});
