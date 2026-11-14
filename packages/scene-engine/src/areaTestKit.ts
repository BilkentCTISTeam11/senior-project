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
