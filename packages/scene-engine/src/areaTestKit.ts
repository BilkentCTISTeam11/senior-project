import { type CeilingArea, type RaisedArea, type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { addStep, type AddStepInput, type StepKind, type StepRoom } from './areaSteps';
import { type AreaCaps } from './areaLimits';

/** LV-8a test kit: rooms and lines. The 5 x 4 m rectangle used by the F1-F4 cases. */
export const RECT_5X4: Vec2[] = [
  [0, 0],
  [5, 0],
  [5, 4],
  [0, 4],
];
/** An L-shaped room (6 x 4 with a 3 x 2 notch cut from the top-right corner). */
export const L_ROOM: Vec2[] = [
  [0, 0],
  [6, 0],
  [6, 2],
  [3, 2],
  [3, 4],
  [0, 4],
];

export function room(
  floorPolygon: Vec2[] = RECT_5X4,
  extra: Partial<Pick<StepRoom, 'raisedAreas' | 'ceilingAreas' | 'ceilingFrame' | 'ceilingHeight'>> = {},
): StepRoom {
  return { floorPolygon, ceilingHeight: 2.7, raisedAreas: [], ceilingAreas: [], ceilingFrame: undefined, ...extra };
}

/** A vertical line x = `x`; `side` -1 covers x > `x`, +1 covers x < `x`. */
export const vLine = (x: number, side: 1 | -1, z0 = 0, z1 = 4) => ({ a: [x, z0] as Vec2, b: [x, z1] as Vec2, side });
/** A horizontal line z = `z`; `side` +1 covers z > `z`... (cross((1,0), p - a) = p.z - a.z). */
export const hLine = (z: number, side: 1 | -1, x0 = 0, x1 = 5) => ({ a: [x0, z] as Vec2, b: [x1, z] as Vec2, side });

export const rectArea = (id: string, x: number, z: number, width: number, depth: number, elevation: number): RaisedArea => ({
  id,
  x,
  z,
  width,
  depth,
  elevation,
});

export const asRoomDocument = (r: StepRoom): RoomDocument =>
  ({ schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', ...r, openings: [], structures: [] }) as unknown as RoomDocument;

export const codesOf = (issues: { code: string }[]) => issues.map((i) => i.code);
export type { CeilingArea, RaisedArea };

/** The target caps (and free polygons) the tests inject; the shipped caps are 1/1. */
export const MANY_CAPS: AreaCaps = { raisedMax: 64, ceilingMax: 64, allowFreePolygons: true };
/** `addStep` under the target caps. */
export const addStepMany = (r: StepRoom, kind: StepKind, input: AddStepInput) => addStep(r, kind, input, undefined, MANY_CAPS);

/**
 * LV-8b: a wide rectangular room with `raised` raised rectangles and `ceiling` overlapping dropped-ceiling rectangles (the 32 + 64
 * of the performance budget). Raised rectangles sit on a 2.4 m grid with gaps (no shared edges); ceiling rectangles overlap freely.
 */
export function areaPerfRoom(raised = 32, ceiling = 64): StepRoom {
  const cols = 8;
  const rows = Math.max(Math.ceil(raised / cols), Math.ceil(ceiling / 16));
  const width = cols * 2.4 + 0.6;
  const depth = rows * 2.4 + 0.6;
  const floor: Vec2[] = [[0, 0], [width, 0], [width, depth], [0, depth]];
  const raisedAreas: RaisedArea[] = [];
  for (let i = 0; i < raised; i++) {
    raisedAreas.push(rectArea(`r${i}`, 0.5 + (i % cols) * 2.4, 0.5 + Math.floor(i / cols) * 2.4, 1.5, 1.5, 0.1 + 0.02 * (i % 3)));
  }
  const ceilingAreas: CeilingArea[] = [];
  for (let i = 0; i < ceiling; i++) {
    ceilingAreas.push({ id: `c${i}`, x: 0.3 + (i % 16) * 1.2, z: 0.3 + Math.floor(i / 16) * 2.4, width: 1.5, depth: 1.2, elevation: 0.15 + 0.05 * (i % 2) });
  }
  return { floorPolygon: floor, ceilingHeight: 2.7, raisedAreas, ceilingAreas, ceilingFrame: undefined };
}
