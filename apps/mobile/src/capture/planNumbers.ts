import type { CaptureMeta, CaptureRoomInput } from './types';

/**
 * One numbering for every detection of the review plan and its lists: doors/windows, interior-wall openings, suggestions, then
 * the other objects (the order of the lists on screen). A number is given once and follows its item: removing one leaves a gap,
 * an added or split-off opening gets the next free number.
 *
 * What the plan shows, so two equal numbers are never on it together:
 * - by default these numbers, in dark round marks; wall badges carry a letter ("W3"), so they are never read as item 3;
 * - while a "Masa/raf üstü" row is focused, only that row's numbered dots (its own 1…n, as its lines read);
 * - while a wall is being picked for a new opening, no item marks.
 */
export interface PlanNumbers {
  /** Aligned with `input.openings`, `input.structureOpenings` and `input.capturedObjects`. */
  openings: readonly number[];
  interior: readonly number[];
  objects: readonly number[];
  next: number;
}
export const NO_PLAN_NUMBERS: PlanNumbers = { openings: [], interior: [], objects: [], next: 1 };

export function firstPlanNumbers(input: CaptureRoomInput, meta: CaptureMeta | null | undefined): PlanNumbers {
  let next = 1;
  const openings = input.openings.map(() => next++);
  const interior = (input.structureOpenings ?? []).map(() => next++);
  const objects: number[] = [];
  for (const suggested of [true, false]) {
    input.capturedObjects.forEach((_, i) => { if (!!meta?.objects[i]?.suggested === suggested) objects[i] = next++; });
  }
  return { openings, interior, objects, next };
}
export const withoutNumber = (numbers: PlanNumbers, list: 'openings' | 'interior' | 'objects', index: number): PlanNumbers =>
  ({ ...numbers, [list]: numbers[list].filter((_, i) => i !== index) });
/** Opening `index` became `parts` openings: the first keeps its number. */
export function withOpeningParts(numbers: PlanNumbers, index: number, parts: number): PlanNumbers {
  const extra = Array.from({ length: parts - 1 }, (_, i) => numbers.next + i);
  return { ...numbers, openings: numbers.openings.flatMap((n, i) => i === index ? [n, ...extra] : [n]), next: numbers.next + extra.length };
}
export const withAddedOpening = (numbers: PlanNumbers, count: number): PlanNumbers =>
  ({ ...numbers, openings: [...numbers.openings.slice(0, count), numbers.next], next: numbers.next + 1 });
