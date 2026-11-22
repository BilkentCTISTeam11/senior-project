/**
 * CV3-09 §7.4 — the open/close transition of a storage item, as pure arithmetic (no three, no store, no React): one tracker per
 * motion group, stepped with an explicit clock so the tests drive it frame by frame. Progress lives here (the mesh keeps the
 * animator in a ref), never in React state or the view store.
 *
 * Units: `HINGE` and `PULL` values are 0..1 (fraction of `maxAngle` / `travel`); `SLIDE` values are the X offset in 0.1 mm
 * units (the pose of `slidingPose`), because the target depends on which bay is exposed.
 */
import { slidingPose, type MotionGroup, type MotionKind } from '@keyif/scene-engine';
import { type StorageOpenEntry } from '../storageView.store';

export const TRANSITION_MS: Readonly<Record<MotionKind, number>> = { HINGE: 350, SLIDE: 400, PULL: 300 };
export const STAGGER_MS = 40;
export const STAGGER_TOTAL_MS = 600;

export const easeInOutCubic = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/** `prefers-reduced-motion: reduce`, read at the start of every transition (live, never cached). */
export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** The value every group should reach for an entry (undefined = closed). */
export function targetsOf(groups: readonly MotionGroup[], entry: StorageOpenEntry | undefined): Record<string, number> {
  const pose = slidingPose(groups, entry?.exposedBay ?? null);
  return Object.fromEntries(groups.map((g) => [g.key, g.kind === 'SLIDE' ? (pose[g.key] ?? 0) : entry?.groups[g.key] ? 1 : 0]));
}

interface Tracker {
  group: MotionGroup;
  value: number;
  from: number;
  to: number;
  start: number;
  duration: number;
}

export class StorageAnimator {
  private readonly trackers: Tracker[];
  /** Reused by every `step` (a frame loop must not allocate): the same object each time, read before the next step. */
  private readonly values: Record<string, number> = {};

  /** Starts at `initial` (no animation): a remounted or rebuilt open item is simply open. */
  constructor(groups: readonly MotionGroup[], initial: Record<string, number> = {}) {
    this.trackers = groups.map((group) => {
      const v = initial[group.key] ?? 0;
      return { group, value: v, from: v, to: v, start: 0, duration: 0 };
    });
  }

  /**
   * New targets from `now`. A group already heading there is left alone; a group mid-flight restarts from where it is
   * (interruptible); the groups that change are staggered 40 ms left to right, the last starting at most so that all end within
   * 600 ms. Reduced motion: no duration, no stagger (the state still changes).
   */
  setTargets(targets: Record<string, number>, now: number, reduced: boolean): void {
    this.step(now);
    let n = 0;
    for (const t of this.trackers) {
      const to = targets[t.group.key] ?? 0;
      if (to === t.to) continue;
      const duration = reduced ? 0 : TRANSITION_MS[t.group.kind];
      const delay = reduced ? 0 : Math.max(0, Math.min(n * STAGGER_MS, STAGGER_TOTAL_MS - duration));
      n++;
      Object.assign(t, { from: t.value, to, start: now + delay, duration });
    }
    this.step(now);
  }

  /** Advances to `now` and returns the current value of every group (one shared object, overwritten by the next step). */
  step(now: number): Record<string, number> {
    const out = this.values;
    for (const t of this.trackers) {
      if (t.value !== t.to) {
        const p = t.duration <= 0 ? 1 : Math.min(1, Math.max(0, (now - t.start) / t.duration));
        t.value = p >= 1 ? t.to : t.from + (t.to - t.from) * easeInOutCubic(p);
      }
      out[t.group.key] = t.value;
    }
    return out;
  }

  value(key: string): number {
    return this.trackers.find((t) => t.group.key === key)?.value ?? 0;
  }

  /** Every group is at its target: the frame loop returns at once. */
  get idle(): boolean {
    return this.trackers.every((t) => t.value === t.to);
  }

  /** Every group is at rest in the closed pose (the open representation may be swapped back for the closed one). */
  get closed(): boolean {
    return this.trackers.every((t) => t.value === 0 && t.to === 0);
  }
}
