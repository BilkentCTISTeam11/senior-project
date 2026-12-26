import type { Vec2 } from '@keyif/scene-schema';
import { PART_LENGTH_AXIS, PART_UNITS_PER_METRE, PART_WIDTH_AXIS, type Part, type PartAxis } from './carcass/partFormat';
import type { Shape } from './unfoldingCover';
import { hull, TENTHS, type Local, type Span } from './unfoldingFrame';

/** PRO-V2-13 D2, D8: the parts of a module and the strips of a run as rectangles with a depth in the frame of a wall. Pure. */

/** The box of a part in the frame of its module (origin at the bottom, in the middle), metres. */
export function partBox(p: Part): Record<PartAxis, Span> {
  const size: Record<PartAxis, number> = { x: 0, y: 0, z: 0 };
  size[PART_LENGTH_AXIS[p.thicknessAxis]] = p.sizeMm[0];
  size[PART_WIDTH_AXIS[p.thicknessAxis]] = p.sizeMm[1];
  size[p.thicknessAxis] = p.sizeMm[2];
  const of = (axis: PartAxis, i: 0 | 1 | 2): Span => [(p.positionMm[i] - size[axis] / 2) / PART_UNITS_PER_METRE, (p.positionMm[i] + size[axis] / 2) / PART_UNITS_PER_METRE];
  return { x: of('x', 0), y: of('y', 1), z: of('z', 2) };
}

/** D8: a strip of worktop, plinth or cornice. Strips of one height that touch are one, whoever they belong to. */
export type Band = { u: Span; y: Span; d: Span };
export function joinBands(role: string, bands: readonly Band[]): Shape[] {
  const rows = new Map<string, Band[]>();
  for (const b of [...bands].sort((p, q) => p.u[0] - q.u[0])) {
    const key = b.y.map((v) => Math.round(v * TENTHS)).join(':'), row = rows.get(key) ?? [], last = row[row.length - 1];
    if (last && b.u[0] <= last.u[1] + 1e-3) { last.u[1] = Math.max(last.u[1], b.u[1]); last.d = [Math.min(last.d[0], b.d[0]), Math.min(last.d[1], b.d[1])]; } else row.push({ u: [...b.u], y: b.y, d: [...b.d] });
    rows.set(key, row);
  }
  return [...rows].flatMap(([key, row]) => row.map((b, i): Shape => ({ id: `run:${role}:${key}:${i}`, layer: 'MODULE', covers: true, ...b })));
}

/** A module whose bottom stands at `position`, turned by `yaw`, in the frame `at` of a wall: a point of its own plan, and one of its parts. */
export function moduleIn(at: (p: Vec2) => Local, position: { x: number; y: number; z: number }, yaw: number): { inFrame: (x: number, z: number) => Local; bandOf: (p: Part) => Band } {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const inFrame = (x: number, z: number): Local => at([position.x + x * c + z * s, position.z - x * s + z * c]);
  const bandOf = (p: Part): Band => {
    const b = partBox(p), corners = b.x.flatMap((x) => b.z.map((z) => inFrame(x, z)));
    return { u: hull(corners.map((q) => q[0])), y: [position.y + b.y[0], position.y + b.y[1]], d: hull(corners.map((q) => q[1])) };
  };
  return { inFrame, bandOf };
}
