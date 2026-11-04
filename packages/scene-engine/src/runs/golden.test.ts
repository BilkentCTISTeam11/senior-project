/**
 * CV3-03 §11 golden runs: derived poses (0.1 mm, rotation in 0.01°) and every run-related issue of a few reference
 * kitchens. A change here changes where stored kitchens stand: review it as a geometry change (`vitest -u` only then).
 */
import { describe, expect, it } from 'vitest';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { validateScene } from '../validation';
import { applyRunPoses } from './layout';
import { cornerRoom, dims, faced, member, rectRoom, run, sceneOf, templates } from './runs.testkit';

const T = templates();
const u = (m: number) => Math.round(m * 10000) + 0; // 0.1 mm units, never −0

function golden(room: RoomDocument, scene: SceneDocument): string {
  const stored = faced(room, scene);
  const out = applyRunPoses(room, stored, dims, T);
  const poses = out.items.map((i) =>
    `${i.id} @${u(i.position.x)},${u(i.position.y)},${u(i.position.z)} r${Math.round((i.rotationY * 18000) / Math.PI) + 0} ` +
    `w${i.wallIndex ?? '-'}`,
  );
  const issues = validateScene(room, stored, dims, { skipWalkway: true, templates: T })
    .issues.filter((i) => /^(RUN_|CORNER_|BLIND_|WALL_UNIT_|ITEM_OVERLAP|ROOM_BOUNDARY|OPENING_FRAME|DOOR_SWING)/.test(i.code))
    .map((i) => `${i.code} ${i.severity} [${i.itemIds.join(',')}] ${JSON.stringify(i.details ?? {})}`);
  return [...poses, '--', ...issues, ''].join('\n');
}

const door = { id: 'd', wallIndex: 0, type: 'DOOR' as const, width: 0.8, height: 2, sillHeight: 0, offset: 2.0, swing: 'INWARD_LEFT' as const };

const cases: Record<string, () => string> = {
  'straight-door': () =>
    golden(rectRoom(4, 3, { openings: [door] }), sceneOf(
      [member('a', 'r0', 0), member('b', 'r0', 0.6), member('c', 'r0', 1.2, 'sink', { size: { width: 0.9 } }), member('u1', 'w', 0, 'wall'), member('u2', 'w', 0.6, 'wall'), member('u3', 'w', 2.0, 'wall')],
      [run('r0', 'w0'), run('w', 'w0', { kind: 'WALL' })],
    )),
  'l-90': () =>
    golden(cornerRoom(90), sceneOf(
      [member('l', 'q', 0, 'cornerL'), member('q2', 'q', 0.9), member('p1', 'p', 0.9), member('p2', 'p', 1.5)],
      [run('p', 'w0', { fixedEnd: 'END', corners: { end: 'q' } }), run('q', 'w1', { corners: { start: 'p' } })],
    )),
  'l-87': () =>
    golden(cornerRoom(87), sceneOf(
      [member('l', 'q', 0.048, 'cornerL'), member('p1', 'p', 0.934)],
      [run('p', 'w0', { fixedEnd: 'END', corners: { end: 'q' } }), run('q', 'w1', { corners: { start: 'p' } })],
    )),
  'u-blind': () =>
    golden(rectRoom(4, 3), sceneOf(
      [
        member('a1', 'a', 0.9), member('a2', 'a', 1.5),
        member('b0', 'b', 0, 'cornerL'), member('b1', 'b', 0.9), member('b2', 'b', 2.945, 'blind', { options: { blindSide: 'R' }, size: { width: 1.0 } }),
        member('c1', 'c', 0.6), member('c2', 'c', 1.2),
      ],
      [
        run('a', 'w3', { fixedEnd: 'END', corners: { end: 'b' } }),
        run('b', 'w0', { corners: { start: 'a', end: 'c' } }),
        run('c', 'w1', { fixedEnd: 'START', corners: { start: 'b' } }),
      ],
    )),
  'shrink-overflow': () =>
    golden(rectRoom(2, 3), sceneOf([member('a', 'r0', 0.8), member('b', 'r0', 1.6, 'tall')], [run('r0', 'w0')])),
  detached: () =>
    golden(rectRoom(4, 3), sceneOf([member('a', 'r0', 0, 'base', { position: { x: 1, y: 0, z: 1 } })], [run('r0', 'retired')])),
  'butt-80': () =>
    golden(cornerRoom(80), sceneOf(
      [member('q1', 'q', 0.106), member('p1', 'p', 0.715)],
      [run('p', 'w0', { fixedEnd: 'END', corners: { end: 'q' } }), run('q', 'w1', { corners: { start: 'p' } })],
    )),
};

describe('CV3-03 golden runs', () => {
  it.each(Object.keys(cases))('%s', async (name) => {
    await expect(cases[name]!()).toMatchFileSnapshot(`__golden__/${name}.txt`);
  });
});
