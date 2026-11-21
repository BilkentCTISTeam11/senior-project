import { rotateY, type Vec2 } from '@keyif/scene-schema';
import type { BuildingFacadeBody, BuildingFacadeOpening, BuildingFacadeRoom, BuildingFacadeUnit } from './buildingExterior';

/**
 * P3-8e S1: a deterministic building WITH ROOMS AND OPENINGS for tests and the perf gate (no API, no database): `syntheticBuilding` of
 * `buildingMassing.ts` emits outlines only. Free of fixture-only imports so the dev perf page can use it.
 *
 * Plan: `unitsPerLevel` units side by side along +x (0.20 m party gaps), `levels` levels 3.00 m apart (level 0 GROUND); every unit a grid of
 * `roomsPerUnit` rooms of 3.5 x 3.0 m (the last row may be short), each unit on its own home level at elevation 0 with `by` = the building level
 * elevation, so the placement has work to do. Every room wall on the unit's outside gets a window (1.4 m at most, jittered by the seed), the first
 * room of the back row a 0.9 x 2.1 m balcony door instead; walls facing the neighbouring unit get windows too, which the facade must drop. `rotation`
 * turns the whole block about the origin (every unit's `bRotationY`). Same arguments, same output; ids are unique across the body.
 */
export interface SyntheticBuildingRoomsOptions {
  levels?: number;
  unitsPerLevel?: number;
  roomsPerUnit?: number;
  seed?: number;
  /** Radians: the whole block turned about the origin (default 0). */
  rotation?: number;
  /** Every other unit stands one room depth (3 m, `CELL_D`) further back in z: notches in the facade and in the roof (default false: a straight row). */
  stagger?: boolean;
  /** The LAST unit of a level exists only on the lowest `wingLevels` levels: a low wing beside a taller block, a stepped top (default: on every level). */
  wingLevels?: number;
  /** Realistic scan noise (all default 0 = the exact, axis-aligned fixture; every noise draws from its OWN generator, so the exact output never changes): */
  noise?: SyntheticBuildingNoise;
}

/**
 * What a real block of separately scanned flats looks like: rooms are inner faces, so the partition walls between rooms are gaps, no room is exactly
 * axis aligned, and every flat of every storey is its own scan with its own placement error.
 */
export interface SyntheticBuildingNoise {
  /** Partition wall thickness (m): the gap between neighbouring rooms of a unit (default 0: rooms touch). */
  partition?: number;
  /** Per-room rotation about its own origin, uniform in +-this many degrees. */
  roomRotationDeg?: number;
  /** Per-corner jitter of a room's floor polygon, uniform in +-this many metres. */
  cornerJitter?: number;
  /** Per-unit placement error (m, uniform +- in x and z), independent for every unit of every level. */
  unitShift?: number;
  /** Per-unit rotation error (degrees, uniform +-), independent for every unit of every level. */
  unitRotationDeg?: number;
}

/** The noise settings used by the perf gate: the reviewer's "rooms +-0.3 deg" and "heavy" cases of a 24-flat block. */
export const SYNTHETIC_NOISE_ROOMS: SyntheticBuildingNoise = { partition: 0.12, unitShift: 0.02, unitRotationDeg: 0.1, roomRotationDeg: 0.3 };
export const SYNTHETIC_NOISE_HEAVY: SyntheticBuildingNoise = { partition: 0.12, unitShift: 0.04, unitRotationDeg: 0.2, roomRotationDeg: 0.5, cornerJitter: 0.01 };

const CELL_W = 3.5;
const CELL_D = 3;
const GAP = 0.2;
const STOREY = 3;

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}

export function syntheticBuildingRooms(opts: SyntheticBuildingRoomsOptions = {}): BuildingFacadeBody {
  const levelCount = Math.max(1, Math.floor(opts.levels ?? 3));
  const perLevel = Math.max(1, Math.floor(opts.unitsPerLevel ?? 2));
  const roomCount = Math.max(1, Math.floor(opts.roomsPerUnit ?? 4));
  const rot = opts.rotation ?? 0;
  const rnd = lcg((opts.seed ?? 1) * 2654435761 + 12345);
  const nx = Math.ceil(Math.sqrt(roomCount * 1.2));
  const noise = opts.noise ?? {};
  const part = Math.max(0, noise.partition ?? 0);
  const nrnd = lcg((opts.seed ?? 1) * 40503 + 977);
  const sym = (amp: number | undefined) => (amp ? (2 * nrnd() - 1) * amp : 0);
  const DEG = Math.PI / 180;
  const W = nx * (CELL_W + part);
  const levels = Array.from({ length: levelCount }, (_, l) => ({ id: `B${l}`, kind: l === 0 ? 'GROUND' : 'NORMAL', sortOrder: l, elevation: l * STOREY }));
  const cells = Array.from({ length: roomCount }, (_, i) => ({ cx: i % nx, cz: Math.floor(i / nx) }));
  const has = (cx: number, cz: number) => cells.some((c) => c.cx === cx && c.cz === cz);
  const backDoor = cells.find((c) => !has(c.cx, c.cz + 1));

  const units: BuildingFacadeUnit[] = [];
  for (let l = 0; l < levelCount; l++) {
    for (let u = 0; u < perLevel; u++) {
      if (opts.wingLevels !== undefined && u === perLevel - 1 && perLevel > 1 && l >= opts.wingLevels) continue;
      const homeId = `H${l}-${u}`;
      const homeLevelId = `${homeId}:L`;
      const rooms: BuildingFacadeRoom[] = cells.map((c, i) => {
        const id = `${homeId}/r${i}`;
        const walls: [number, boolean][] = [
          [0, !has(c.cx, c.cz - 1)],
          [1, !has(c.cx + 1, c.cz)],
          [2, !has(c.cx, c.cz + 1)],
          [3, !has(c.cx - 1, c.cz)],
        ];
        const openings: BuildingFacadeOpening[] = [];
        for (const [wall, outside] of walls) {
          if (!outside) continue;
          const len = wall % 2 === 0 ? CELL_W : CELL_D;
          if (wall === 2 && backDoor && c.cx === backDoor.cx && c.cz === backDoor.cz) {
            openings.push({ id: `${id}/d`, wallIndex: wall, type: 'DOOR', kind: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: (len - 0.9) / 2 });
            continue;
          }
          const width = Math.min(1.4, 0.5 * len) * (0.85 + 0.15 * rnd());
          openings.push({ id: `${id}/w${wall}`, wallIndex: wall, type: 'WINDOW', kind: 'WINDOW', width, height: 1.3, sillHeight: 0.9, offset: (len - width) * (0.35 + 0.3 * rnd()) });
        }
        return {
          id,
          homeLevelId,
          kind: 'ROOM',
          roomType: null,
          x: c.cx * (CELL_W + part),
          z: c.cz * (CELL_D + part),
          rotationY: sym(noise.roomRotationDeg) * DEG,
          elevation: 0,
          ceilingHeight: 2.6 + Math.round(rnd() * 15) / 100,
          floorPolygon: ([[0, 0], [CELL_W, 0], [CELL_W, CELL_D], [0, CELL_D]] as Vec2[]).map((q) => (noise.cornerJitter ? ([q[0] + sym(noise.cornerJitter), q[1] + sym(noise.cornerJitter)] as Vec2) : q)),
          openings,
        };
      });
      const [bx0, bz0] = rotateY([u * (W + GAP), opts.stagger && u % 2 === 1 ? CELL_D : 0], rot);
      const bx = bx0 + sym(noise.unitShift);
      const bz = bz0 + sym(noise.unitShift);
      units.push({
        homeId,
        kind: 'FLAT',
        placement: { bx, bz, bRotationY: rot + sym(noise.unitRotationDeg) * DEG },
        by: l * STOREY,
        homeLevels: [{ id: homeLevelId, elevation: 0, buildingLevelId: `B${l}` }],
        rooms,
      });
    }
  }
  return { levels, units };
}
