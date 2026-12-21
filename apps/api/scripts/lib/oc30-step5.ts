/**
 * OC-30 step 5 (`sc-5b`), offline gate: which closed question would name each defect of the batch-1 evaluation. Written after the
 * catalogue and the readings were frozen and BEFORE any answer was opened. A defect is its index in the run's list in
 * `eval-result.json` (kept outside git). An empty list: no question names it (a miss when it is in the denominator).
 */
import type { ReviewQuestionId } from '../../src/photo-model/review-questions';

/** The gate's denominator (severity major, cause reading or construction). */
export const MAJOR_LABELS: Readonly<Record<string, Readonly<Record<number, readonly ReviewQuestionId[]>>>> = {
  'M05-angel-berjer': { 2: ['seat_to_sides', 'side_thickness'] },
  'M09-camasir-makinesi': { 0: ['face_features'], 2: ['side_surface'] },
  'M09-gri-berjer': { 2: ['side_thickness', 'side_reach', 'body_profile', 'back_plan'] },
  'M18-mocha-coffee-table-set': { 0: [] },
  'M20-vena-bed': { 0: ['side_pieces'], 1: ['back_plan'], 2: [] },
  'M24-madrid-bed': { 0: ['back_columns'], 1: [] },
  'M28-serenity-coffee-table': { 0: [], 1: [] },
  'M32-side-sofa': { 1: ['side_lean', 'side_reach'] },
  'M49-oak-marble-dresser': { 3: ['under_gap'] },
  'M54-point-armchair': { 0: ['side_reach', 'side_lean'], 2: ['back_lean', 'back_plan', 'back_profile'], 3: ['seat_front', 'seat_crown', 'front_plan', 'seat_to_sides', 'seat_height'] },
};
/** Every other defect a question names, of any severity or cause: a contradiction on it is not a false finding. */
export const OTHER_LABELS: Readonly<Record<string, readonly ReviewQuestionId[]>> = {
  'M05-angel-berjer': ['seat_crown'],
  'M09-camasir-makinesi': ['front_surface', 'front_leaves'],
  'M09-gri-berjer': ['under_gap', 'leg_count', 'back_tiers', 'back_surface'],
  'M14-latte-nightstand': ['face_features', 'handle_count', 'front_leaves'],
  'M19-walnut-tv-unit': ['front_leaves', 'front_pieces'],
  'M28-serenity-coffee-table': ['side_surface'],
  'M32-side-sofa': ['back_surface', 'back_tiers', 'back_profile', 'back_lean', 'under_gap', 'front_surface', 'side_surface', 'leg_lean'],
  'M47-teak-garden-armchair': ['under_gap', 'side_height', 'seat_height'],
  'M60-konsol': ['front_surface', 'handle_count'],
};
export const CLEAN: readonly string[] = ['M35-tripod-floor-lamp', 'M26-round-coffee-table', 'M49-oak-bookcase'];
