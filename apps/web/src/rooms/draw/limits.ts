import { MIN_DRAWN_WALL_MM } from '@keyif/scene-engine';

/** What the drawing page takes, in metres (PRO-V2-14 D9: the limits of the API and of the older fields, unchanged). */
export const MIN_WALL_M = MIN_DRAWN_WALL_MM / 1000;
export const MAX_WALL_M = 30;
export const ROOM_SIDE_M = { min: 1, max: 30 } as const;
export const CEILING_M = { min: 2, max: 6 } as const;
export const OPENING_WIDTH_M = { min: 0.3, max: 6 } as const;
export const MAX_OPENINGS = 20;
export const MAX_CORNERS = 40;
