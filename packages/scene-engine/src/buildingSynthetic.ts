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
  /** Every other unit stands one room depth (3 m) further back in z: notches in the facade and in the roof (default false: a straight row). */
  stagger?: boolean;
  /** The LAST unit of a level exists only on the lowest `wingLevels` levels: a low wing beside a taller block, a stepped top (default: on every level). */
  wingLevels?: number;
}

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
  const nz = Math.ceil(roomCount / nx);
  const W = nx * CELL_W;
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
          x: c.cx * CELL_W,
          z: c.cz * CELL_D,
          rotationY: 0,
          elevation: 0,
          ceilingHeight: 2.6 + Math.round(rnd() * 15) / 100,
          floorPolygon: [[0, 0], [CELL_W, 0], [CELL_W, CELL_D], [0, CELL_D]] as Vec2[],
          openings,
        };
      });
      const [bx, bz] = rotateY([u * (W + GAP), opts.stagger && u % 2 === 1 ? nz * CELL_D : 0], rot);
      units.push({
        homeId,
        kind: 'FLAT',
        placement: { bx, bz, bRotationY: rot },
        by: l * STOREY,
        homeLevels: [{ id: homeLevelId, elevation: 0, buildingLevelId: `B${l}` }],
        rooms,
      });
    }
  }
  return { levels, units };
}
