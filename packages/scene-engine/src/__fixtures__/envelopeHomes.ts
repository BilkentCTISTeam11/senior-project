import type { RoomOpening, Vec2 } from '@keyif/scene-schema';
import type { DollhouseInput, DollhouseSpace } from '../homeDollhouse';
import type { MultiPoly2 } from '../offsetRing';

/** Synthetic homes for the envelope tests (P3-9 S1): axis-aligned rooms placed by a corner, so the expected geometry is known by hand. */
export const rect = (w: number, d: number): Vec2[] => [[0, 0], [w, 0], [w, d], [0, d]];

export type OpeningSpec = Partial<RoomOpening> & { wallIndex: number; type: RoomOpening['type']; width: number; height: number; offset: number };

export const opening = (id: string, o: OpeningSpec): RoomOpening => ({ id, sillHeight: o.type === 'WINDOW' ? 0.9 : 0, swing: 'NONE', ...o } as RoomOpening);

export interface RoomSpec {
  id: string;
  levelId?: string;
  /** Home-frame corner of the rectangle (the room origin). */
  x: number;
  z: number;
  w: number;
  d: number;
  ceiling?: number;
  kind?: string;
  roomType?: string | null;
  elevation?: number;
  rotationY?: number;
  openings?: RoomOpening[];
  polygon?: Vec2[];
  placed?: boolean;
}

export function room(s: RoomSpec): DollhouseSpace {
  return {
    id: s.id,
    levelId: s.levelId ?? 'L0',
    kind: s.kind ?? 'ROOM',
    roomType: s.roomType ?? null,
    x: s.x,
    z: s.z,
    rotationY: s.rotationY ?? 0,
    elevation: s.elevation ?? 0,
    placed: s.placed ?? true,
    room: {
      id: `r-${s.id}`,
      name: s.id,
      floorPolygon: s.polygon ?? rect(s.w, s.d),
      ceilingHeight: s.ceiling ?? 2.6,
      openings: s.openings ?? [],
      structureOpenings: [],
      structures: [],
      raisedAreas: [],
      invalid: false,
    },
  };
}

/** `count` levels 2.8 m apart (L0, L1, ...). */
export function home(spaces: DollhouseSpace[], count = 2, storey = 2.8): DollhouseInput {
  return {
    levels: Array.from({ length: count }, (_, i) => ({ id: `L${i}`, sortOrder: i, elevation: i * storey })),
    spaces,
    connections: [],
  };
}

/** Rotates every space of the home about the origin by `theta` and moves it by `(dx, dz)`: a rigid motion of the whole home (the `spaceToHome` convention). */
export function movedHome(input: DollhouseInput, theta: number, dx = 0, dz = 0): DollhouseInput {
  const c = Math.cos(theta), s = Math.sin(theta);
  return {
    ...input,
    spaces: input.spaces.map((sp) => ({ ...sp, x: sp.x * c + sp.z * s + dx, z: -sp.x * s + sp.z * c + dz, rotationY: sp.rotationY + theta })),
  };
}

/** Deep freeze (the purity test: a function that mutates its input throws in strict mode). */
export function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v as object)) deepFreeze((v as Record<string, unknown>)[k]);
  }
  return v;
}

/** A 10 x 6 ground floor with a 6 x 6 upper floor flush left and a 4 x 6 third floor: a setback home (3 levels). */
export function setbackHome(): DollhouseInput {
  return home(
    [
      room({ id: 'a', levelId: 'L0', x: 0, z: 0, w: 10, d: 6 }),
      room({ id: 'b', levelId: 'L1', x: 0, z: 0, w: 6, d: 6 }),
      room({ id: 'c', levelId: 'L2', x: 0, z: 0, w: 4, d: 6 }),
    ],
    3,
  );
}

// ---- test oracles that do not share code with the implementation ----
export const inRing = (p: Vec2, ring: readonly Vec2[]): boolean => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!, b = ring[j]!;
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
};
export const inMulti = (p: Vec2, mp: MultiPoly2): boolean => mp.some((poly) => inRing(p, poly[0]!) && !poly.slice(1).some((h) => inRing(p, h)));
export const distSeg = (p: Vec2, a: Vec2, b: Vec2): number => {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const l2 = dx * dx + dz * dz;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dz));
};
export const distToBoundary = (p: Vec2, mp: MultiPoly2): number =>
  Math.min(...mp.flatMap((poly) => poly.flatMap((r) => r.map((q, i) => distSeg(p, q, r[(i + 1) % r.length]!)))));

