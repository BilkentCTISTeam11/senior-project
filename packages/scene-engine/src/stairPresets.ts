import { isRadialStairType, type StairParams, type StairRailings, type Vec2 } from '@keyif/scene-schema';
import {
  STAIR_MAX_RISERS,
  STAIR_MIN_RISERS,
  defaultStairParams,
  withRadialDerived,
  type StairType,
} from './stairDefaults';
import { fitStairBest } from './stairFitBest';

/**
 * P3-6g G3 / R6: ready-made stair examples ("Hazır örnekler"). Pure: a preset turns the current draft into a new
 * full draft; the editor reducer (`applyPreset`) and `applyStairPreset` in stairEditor.ts wrap it with the context.
 */
export type StairPresetId = 'straight-simple' | 'l-landing-glass' | 'u-landing-balusters' | 'u-winders-lowwall' | 'spiral-pole' | 'ours-1-2' | 'ours-2-3';

export interface StairPresetInfo {
  id: StairPresetId;
  type: StairType | 'SPIRAL';
  /** False when the preset cannot be applied (shown as "soon" and ignored by the reducer). */
  enabled: boolean;
}

export const STAIR_PRESETS: readonly StairPresetInfo[] = [
  { id: 'straight-simple', type: 'STRAIGHT', enabled: true },
  { id: 'l-landing-glass', type: 'L', enabled: true },
  { id: 'u-landing-balusters', type: 'U', enabled: true },
  { id: 'u-winders-lowwall', type: 'U', enabled: true },
  { id: 'spiral-pole', type: 'SPIRAL', enabled: true },
  { id: 'ours-1-2', type: 'U', enabled: true },
  { id: 'ours-2-3', type: 'U', enabled: true },
];

export function stairPresetEnabled(id: string): id is StairPresetId {
  return STAIR_PRESETS.some((p) => p.id === id && p.enabled);
}

/** What a preset needs from the editor context: the level difference and the lower space polygon (home frame). */
export interface StairPresetGeometry {
  /** Floor-height difference of the chosen spaces; null when unknown. */
  rise: number | null;
  lowerY: number;
  upperY: number;
  lowerPolygon: readonly Vec2[] | null;
}

const MAX_RISER = 0.25;
const MIN_RISER = 0.1;

/**
 * The draft for `id` built from `current`: keeps width, tread depth, turn, wall side and the riser count while it still
 * gives a riser of 0.10–0.25 m for the rise (else the rise-derived count); drops steps and every v2 field the preset does
 * not set; keeps origin/direction, then fits into the lower space when its polygon and rise are known.
 * Null for an unknown or disabled preset.
 */
export function stairPresetDraft(id: string, current: StairParams, geom: StairPresetGeometry): StairParams | null {
  if (!stairPresetEnabled(id)) return null;
  const info = STAIR_PRESETS.find((p) => p.id === id)!;
  const type = info.type as StairType;
  const rise = geom.rise !== null && geom.rise >= 0.1 ? geom.rise : null;
  const current_n = current.steps ? current.steps.length : current.riserCount;
  const keepN = rise === null || (rise / current_n <= MAX_RISER + 1e-9 && rise / current_n >= MIN_RISER - 1e-9);
  const keep: Partial<StairParams> = {
    width: current.width,
    treadDepth: current.treadDepth,
    origin: current.origin,
    direction: current.direction,
  };
  if (current.turn) keep.turn = current.turn;
  if (current.wallSide !== undefined) keep.wallSide = current.wallSide;
  if (keepN) keep.riserCount = Math.min(STAIR_MAX_RISERS, Math.max(STAIR_MIN_RISERS, current_n));
  let p = defaultStairParams(type, rise ?? 2.8, keep);

  // P3-6h h1.10: with `wallSide` unset the presets set neither `wallSide` nor `wallHandrail`, so the auto-wall (wall contact) applies.
  const wall: { wallHandrail?: 'NONE' | 'LEFT' | 'RIGHT' | 'BOTH' } = current.wallSide !== undefined ? { wallHandrail: current.wallSide } : {};
  // The user's winder count is kept (never hard-coded); a draft that had none gets 2.
  const userWinders = current.landing?.kind === 'WINDERS' ? current.landing : null;
  const winders = { kind: 'WINDERS' as const, winderCount: userWinders?.winderCount ?? 2, ...(userWinders?.innerRadius !== undefined ? { innerRadius: userWinders.innerRadius } : {}) };
  const side = (kind: 'BALUSTER' | 'GLASS') => ({ kind, height: 0.9 }) as const;
  let railings: StairRailings | undefined;
  switch (id) {
    case 'straight-simple':
      break;
    case 'l-landing-glass':
      p = { ...p, landing: { kind: 'LANDING' } };
      railings = { inner: side('GLASS'), outer: side('GLASS'), ...wall, newel: { at: 'NONE' }, stairwellGuard: true };
      break;
    case 'u-landing-balusters':
      p = { ...p, landing: { kind: 'LANDING' } };
      railings = { inner: side('BALUSTER'), outer: side('BALUSTER'), ...wall, newel: { at: 'START_TURNS', finial: 'FLAT' }, stairwellGuard: true };
      break;
    case 'u-winders-lowwall':
      p = {
        ...p,
        flightGap: 0.3,
        landing: winders,
        well: { mode: 'INFILL', infill: { kind: 'LOW_WALL', height: 0.9, handrailOnTop: true } },
      };
      railings = { outer: side('BALUSTER'), ...wall, newel: { at: 'START_TURNS', finial: 'BALL' }, stairwellGuard: true };
      break;
    case 'ours-1-2':
      // The owner's "1-2" example: a U with winders, the well filled with a low wall carrying the handrail, no inner rail
      // (the wall is the barrier), the outer side and the wall handrail left to the auto-wall, a ball newel at the start. `landing.winderCount` is the user's.
      p = {
        ...p,
        flightGap: 0.3,
        landing: winders,
        well: { mode: 'INFILL', infill: { kind: 'LOW_WALL', height: 0.9, handrailOnTop: true } },
      };
      railings = { inner: { kind: 'NONE' }, newel: { at: 'START', finial: 'BALL' }, stairwellGuard: true, guard: { style: 'TURNED' } };
      break;
    case 'ours-2-3':
      // The owner's "2-3" example: an open well with a turned-baluster inner rail, the outer side left to the auto-wall.
      // Kept winders need a well of at least 0.20 m (schema), so the gap is at least 0.3 as in `ours-1-2` (the user's wider gap is kept).
      p = { ...p, ...(userWinders ? { flightGap: Math.max(current.flightGap ?? 0, 0.3) } : {}), landing: userWinders ? winders : { kind: 'LANDING' }, well: { mode: 'OPEN' } };
      railings = { inner: { kind: 'BALUSTER', height: 0.9, style: 'TURNED' }, newel: { at: 'START', finial: 'BALL' }, stairwellGuard: true, guard: { style: 'TURNED' } };
      break;
    case 'spiral-pole':
      p = { ...p, radial: { outerRadius: 0.8, innerRadius: 0.06, totalAngle: 360, rotation: 'CCW' } };
      railings = { outer: side('BALUSTER'), wallHandrail: 'NONE', newel: { at: 'START', finial: 'BALL' }, stairwellGuard: true };
      break;
  }
  if (railings) p = { ...p, railings };
  if (isRadialStairType(p.type)) p = withRadialDerived({ ...p, version: 3 });
  else if (p.landing !== undefined || p.well !== undefined || p.railings !== undefined) p = { ...p, version: 2 };

  if (rise !== null && geom.lowerPolygon && geom.lowerPolygon.length >= 3) {
    const f = fitStairBest(p, geom.lowerPolygon, geom.lowerY, geom.upperY);
    p = { ...p, origin: f.origin, direction: f.direction };
  }
  return p;
}
