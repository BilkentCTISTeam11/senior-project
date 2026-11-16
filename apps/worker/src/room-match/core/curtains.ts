/**
 * Curtain runs (port of plan.py `curtain_runs`): boxes on one wall line whose edges are close are the panels of one window, merged into one run.
 * A cluster wider than RUN_MAX_WIDTH is split back into single boxes. A box whose yaw is off by pi (RoomPlan's facing ambiguity) does not merge.
 */
export const RUN_MAX_GAP = 0.8;
export const RUN_MAX_OFFSET = 0.25;
export const RUN_MAX_YAW = 0.2;
export const RUN_MAX_WIDTH = 2.8;

export interface RunBox { id: string; x: number; z: number; rotationY: number; w: number; h: number; d: number }

const yawDiff = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

function panels(a: RunBox, b: RunBox): boolean {
  if (yawDiff(a.rotationY, b.rotationY) > RUN_MAX_YAW) return false;
  const t = [Math.cos(a.rotationY), -Math.sin(a.rotationY)] as const;
  const n = [Math.sin(a.rotationY), Math.cos(a.rotationY)] as const;
  if (Math.abs((b.x - a.x) * n[0] + (b.z - a.z) * n[1]) > RUN_MAX_OFFSET) return false;
  const along = (b.x - a.x) * t[0] + (b.z - a.z) * t[1];
  return Math.abs(along) - (a.w + b.w) / 2 <= RUN_MAX_GAP;
}

function runSpan(run: readonly RunBox[], t: readonly [number, number], ref: RunBox): [number, number] {
  const along = run.map((o) => [(o.x - ref.x) * t[0] + (o.z - ref.z) * t[1], o.w] as const);
  return [Math.min(...along.map(([a, w]) => a - w / 2)), Math.max(...along.map(([a, w]) => a + w / 2))];
}

export function curtainRuns<T extends RunBox>(members: readonly T[]): T[][] {
  const parent = members.map((_, i) => i);
  const root = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]!]!; i = parent[i]!; } return i; };
  for (let i = 0; i < members.length; i++) for (let j = i + 1; j < members.length; j++) if (panels(members[i]!, members[j]!)) parent[root(j)] = root(i);
  const clusters = new Map<number, T[]>();
  members.forEach((m, i) => { const r = root(i); (clusters.get(r) ?? clusters.set(r, []).get(r)!).push(m); });
  const runs: T[][] = [];
  for (const cl of clusters.values()) {
    const ref = cl[0]!;
    const t = [Math.cos(ref.rotationY), -Math.sin(ref.rotationY)] as const;
    cl.sort((a, b) => (a.x - ref.x) * t[0] + (a.z - ref.z) * t[1] - ((b.x - ref.x) * t[0] + (b.z - ref.z) * t[1]));
    const [lo, hi] = runSpan(cl, t, ref);
    if (cl.length > 1 && hi - lo > RUN_MAX_WIDTH) for (const o of cl) runs.push([o]);
    else runs.push(cl);
  }
  return runs;
}

export function runPlace(run: readonly RunBox[]): { x: number; z: number; width: number } {
  const ref = run[0]!;
  const t = [Math.cos(ref.rotationY), -Math.sin(ref.rotationY)] as const;
  const [lo, hi] = runSpan(run, t, ref);
  const mid = (lo + hi) / 2;
  const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
  return { x: r4(ref.x + t[0] * mid), z: r4(ref.z + t[1] * mid), width: r4(hi - lo) };
}
