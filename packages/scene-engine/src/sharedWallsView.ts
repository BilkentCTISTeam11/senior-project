import type { RoomOpening, Vec2 } from '@keyif/scene-schema';
import { facingQuad, mergeMeshData, type MeshData, type WallSkip } from './extrude';
import type { RoomSharedWalls, SharedOpening, SharedWallBody } from './sharedWalls';

/**
 * P3-3f: what the home views do with `sharedWalls` (kept apart from the detection so `homeDollhouse` can use it without an import
 * cycle): the skip intervals of a room's own walls, the openings as the views cut them, and a shared body's meshes.
 */
// ───────────────────────────── consumers ─────────────────────────────

const SKIP_EPS = 1e-6;

/** The intervals a room's own wall pieces skip, as `extrudeRoom`'s `skipWallIntervals`. */
export function sharedWallSkips(room: RoomSharedWalls | undefined): WallSkip[] {
  return (room?.intervals ?? []).map((i) => ({ wallIndex: i.wallIndex, u0: i.u0, u1: i.u1, y0: i.y0, y1: i.y1 }));
}

/**
 * The openings of a room as the home views cut them: its own, except those a shared body replaces (they come back as the body's
 * union openings, so both rooms cut the same holes; only the part outside the body's height range stays), plus the openings the body adds from the other room, plus the stair
 * hall's inferred ones. Synthetic ones have ids `shared:<body>:<i>` / `inferred:<connection>`. Without `room`, the input as it is.
 */
export function sharedRoomOpenings(own: readonly RoomOpening[], room: RoomSharedWalls | undefined): RoomOpening[] {
  if (!room || (room.intervals.length === 0 && room.inferred.length === 0)) return [...own];
  // An own opening a body replaces (whole in `u`, overlapping it in `y`) leaves; the part of it outside the body's height range
  // (a taller room's window above the body's top, a door below a body that starts higher) stays as an opening of its own.
  const kept: RoomOpening[] = [];
  for (const o of own) {
    let pieces = [{ u0: o.offset, u1: o.offset + o.width, y0: o.sillHeight, y1: o.sillHeight + o.height }];
    for (const i of room.intervals) {
      if (i.wallIndex !== o.wallIndex) continue;
      pieces = pieces.flatMap((p) => {
        const u0 = Math.max(p.u0, i.u0), u1 = Math.min(p.u1, i.u1);
        const y0 = Math.max(p.y0, i.y0), y1 = Math.min(p.y1, i.y1);
        if (u1 - u0 <= SKIP_EPS || y1 - y0 <= SKIP_EPS) return [p];
        return [
          { u0: p.u0, u1: u0, y0: p.y0, y1: p.y1 },
          { u0: u1, u1: p.u1, y0: p.y0, y1: p.y1 },
          { u0, u1, y0: p.y0, y1: y0 },
          { u0, u1, y0: y1, y1: p.y1 },
        ].filter((r) => r.u1 - r.u0 > SKIP_EPS && r.y1 - r.y0 > SKIP_EPS);
      });
    }
    pieces.forEach((p, n) => kept.push({ ...o, id: n === 0 ? o.id : `${o.id}:part${n}`, offset: p.u0, width: p.u1 - p.u0, sillHeight: p.y0, height: p.y1 - p.y0 }));
  }
  const synth = (id: string, wallIndex: number, o: SharedOpening): RoomOpening => ({
    id, wallIndex, type: o.sources?.[0]?.type ?? 'OPENING', kind: o.sources?.[0]?.kind, width: o.u1 - o.u0, height: o.y1 - o.y0, sillHeight: Math.max(0, o.y0), offset: Math.max(0, o.u0), swing: 'NONE',
  });
  const added = room.intervals.flatMap((i) => i.openings.map((o, n) => synth(`shared:${i.bodyId}:${n}`, i.wallIndex, o)));
  const inferred = room.inferred.map((o) => synth(`inferred:${o.connectionId}`, o.wallIndex, { u0: o.u0, u1: o.u1, y0: o.y0, y1: o.y1 }));
  return [...kept, ...added, ...inferred];
}

/**
 * A body's own meshes in the HOME frame (no transform): its top, the two end faces and the jambs, sill and lintel of every opening
 * through it. The two big faces are not here: they are the rooms' inner faces, which stay on the rooms' own walls (so each room keeps
 * its finish and its picking). Wall colour; the caller colours or materials it.
 */
export function sharedBodyMesh(body: SharedWallBody): MeshData {
  const [a0, a1, b1, b0] = body.polygon;
  const len = body.u1 - body.u0;
  const ax = Math.hypot(a1[0] - a0[0], a1[1] - a0[1]);
  if (!(len > 1e-6) || !(ax > 1e-6) || !(body.yMax > body.yMin)) return { positions: new Float32Array(0), normals: new Float32Array(0), uvs: new Float32Array(0), indices: new Uint32Array(0) };
  const dir: [number, number, number] = [(a1[0] - a0[0]) / ax, 0, (a1[1] - a0[1]) / ax];
  const lerp = (p: Vec2, q: Vec2, t: number): Vec2 => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
  const tOf = (u: number) => Math.min(1, Math.max(0, (u - body.u0) / len));
  const A = (u: number, y: number): [number, number, number] => { const p = lerp(a0, a1, tOf(u)); return [p[0], y, p[1]]; };
  const B = (u: number, y: number): [number, number, number] => { const p = lerp(b0, b1, tOf(u)); return [p[0], y, p[1]]; };
  const uv = (u: number, v: number): Vec2 => [u, v];
  const parts: MeshData[] = [];
  const cuts = body.openings
    .map((o) => ({ u0: Math.max(body.u0, o.u0), u1: Math.min(body.u1, o.u1), y0: Math.max(body.yMin, o.y0), y1: Math.min(body.yMax, o.y1) }))
    .filter((o) => o.u1 - o.u0 > 1e-3 && o.y1 - o.y0 > 1e-3)
    .sort((p, q) => p.u0 - q.u0);
  const up: [number, number, number] = [0, 1, 0];
  const top = (c0: number, c1: number) => {
    if (c1 - c0 < 1e-6) return;
    const q = [A(c0, body.yMax), A(c1, body.yMax), B(c1, body.yMax), B(c0, body.yMax)] as const;
    parts.push(facingQuad(q, up, [uv(q[0][0], q[0][2]), uv(q[1][0], q[1][2]), uv(q[2][0], q[2][2]), uv(q[3][0], q[3][2])]));
  };
  // The top, interrupted where an opening reaches it.
  let from = body.u0;
  for (const o of cuts) {
    if (o.y1 < body.yMax - 1e-3) continue;
    top(from, o.u0);
    from = Math.max(from, o.u1);
  }
  top(from, body.u1);
  // The end faces: outward along the axis.
  const end = (u: number, n: [number, number, number]) => {
    const q = [A(u, body.yMin), B(u, body.yMin), B(u, body.yMax), A(u, body.yMax)] as const;
    parts.push(facingQuad(q, n, [uv(0, body.yMin), uv(0.1, body.yMin), uv(0.1, body.yMax), uv(0, body.yMax)]));
  };
  end(body.u0, [-dir[0], 0, -dir[2]]);
  end(body.u1, dir);
  for (const o of cuts) {
    const side = (u: number, n: [number, number, number]) => {
      const q = [A(u, o.y0), B(u, o.y0), B(u, o.y1), A(u, o.y1)] as const;
      parts.push(facingQuad(q, n, [uv(0, o.y0), uv(body.thickness, o.y0), uv(body.thickness, o.y1), uv(0, o.y1)]));
    };
    side(o.u0, dir);
    side(o.u1, [-dir[0], 0, -dir[2]]);
    const level = (y: number, n: [number, number, number]) => {
      const q = [A(o.u0, y), A(o.u1, y), B(o.u1, y), B(o.u0, y)] as const;
      parts.push(facingQuad(q, n, [uv(o.u0, 0), uv(o.u1, 0), uv(o.u1, body.thickness), uv(o.u0, body.thickness)]));
    };
    if (o.y0 > body.yMin + 1e-3) level(o.y0, up);
    if (o.y1 < body.yMax - 1e-3) level(o.y1, [0, -1, 0]);
  }
  return mergeMeshData(parts);
}

/** The plan is cut this high above the floor: an opening whose span contains it is a gap in the drawn body. */
export const SHARED_PLAN_CUT = 1.2;

/**
 * The solid parts of a shared body at the plan's cut height (the body's `yMin` + `cut`): its quad (home frame, x/z) along the wall,
 * minus the openings that are open at that height (doors, openings, low windows), so the doorway is clear in the plan. One quad
 * per solid span, each [A start, A end, B end, B start] like `body.polygon`; the whole body when nothing is cut.
 */
export function sharedBodySpans(body: SharedWallBody, cut = SHARED_PLAN_CUT): [Vec2, Vec2, Vec2, Vec2][] {
  const [a0, a1, b1, b0] = body.polygon;
  const len = body.u1 - body.u0;
  if (!(len > 1e-6)) return [];
  const lerp = (p: Vec2, q: Vec2, t: number): Vec2 => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
  const at = (u: number) => (u - body.u0) / len;
  const y = body.yMin + cut;
  const gaps = body.openings
    .filter((o) => o.y0 < y - 1e-6 && o.y1 > y + 1e-6)
    .map((o): [number, number] => [Math.max(body.u0, o.u0), Math.min(body.u1, o.u1)])
    .filter(([u0, u1]) => u1 - u0 > 1e-3)
    .sort((p, q) => p[0] - q[0]);
  const spans: [number, number][] = [];
  let from = body.u0;
  for (const [u0, u1] of gaps) {
    if (u0 > from + 1e-3) spans.push([from, u0]);
    from = Math.max(from, u1);
  }
  if (body.u1 > from + 1e-3) spans.push([from, body.u1]);
  return spans.map(([u0, u1]) => [lerp(a0, a1, at(u0)), lerp(a0, a1, at(u1)), lerp(b0, b1, at(u1)), lerp(b0, b1, at(u0))]);
}
