import { rotateY, type Vec2 } from '@keyif/scene-schema';
import type { DollhouseInput } from './homeDollhouse';
import { stepHomeWalk, type HomeWalk, type WalkPose } from './homeWalk';
import type { RigidMotion } from './__fixtures__/homeCorpus';

/** Test builders of the home-walk specs (not exported from the package index). */

const deg = (d: number) => (d * Math.PI) / 180;
export interface Frame {
  name: string;
  m: RigidMotion;
}
/** The frames every walk case runs in: a scan frame is never axis-aligned. */
export const FRAMES: Frame[] = [
  { name: 'axis-aligned', m: { theta: 0, dx: 0, dz: 0 } },
  { name: '90 degrees', m: { theta: deg(90), dx: 4.2, dz: -3.3 } },
  { name: '37 degrees', m: { theta: deg(37), dx: 13.7, dz: -8.4 } },
  { name: '-142 degrees', m: { theta: deg(-142), dx: -9.1, dz: 6.6 } },
];

/** Design frame -> home frame of the moved home. */
export const mv = (m: RigidMotion, p: readonly [number, number]): Vec2 => {
  const [x, z] = rotateY(p, m.theta);
  return [x + m.dx, z + m.dz];
};
/** Home frame of the moved home -> design frame. */
export const unmv = (m: RigidMotion, p: readonly [number, number]): Vec2 => rotateY([p[0] - m.dx, p[1] - m.dz], -m.theta) as Vec2;
export const designOf = (m: RigidMotion, pose: Pick<WalkPose, 'x' | 'z'>): Vec2 => unmv(m, [pose.x, pose.z]);

export const home = (spaces: unknown[], connections: unknown[] = [], levels: DollhouseInput['levels'] = [{ id: 'L0', sortOrder: 0, elevation: 0 }]): DollhouseInput => ({ levels, spaces, connections }) as unknown as DollhouseInput;

/** Walks from `pose` towards `target` (home frame) in steps of `stepLen`, always aiming from where the walker is; stops when there (or stuck). */
export function walkTo(walk: HomeWalk, pose: WalkPose, target: Vec2, stepLen = 0.05, maxSteps = 4000): { pose: WalkPose; trail: WalkPose[]; stuck: boolean } {
  let cur = pose;
  const trail: WalkPose[] = [pose];
  for (let i = 0; i < maxSteps; i++) {
    const dx = target[0] - cur.x;
    const dz = target[1] - cur.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.02) return { pose: cur, trail, stuck: false };
    const k = Math.min(stepLen, d) / d;
    const next = stepHomeWalk(walk, cur, [cur.x + dx * k, cur.z + dz * k]);
    if (Math.hypot(next.x - cur.x, next.z - cur.z) < 1e-9) return { pose: cur, trail, stuck: true };
    cur = next;
    trail.push(cur);
  }
  return { pose: cur, trail, stuck: true };
}

/** Follows waypoints in order; the trail of all of them. */
export function walkPath(walk: HomeWalk, pose: WalkPose, points: readonly Vec2[], stepLen = 0.05): { pose: WalkPose; trail: WalkPose[]; stuck: boolean } {
  let cur = pose;
  const trail: WalkPose[] = [pose];
  for (const p of points) {
    const r = walkTo(walk, cur, p, stepLen);
    trail.push(...r.trail.slice(1));
    cur = r.pose;
    if (r.stuck) return { pose: cur, trail, stuck: true };
  }
  return { pose: cur, trail, stuck: false };
}
