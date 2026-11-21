/** P3-3e pure helpers of the home overview's screen overlay: label overlap and the scale bar (no three.js, no DOM). */

export interface LabelBox {
  id: string;
  /** Centre of the label on screen, pixels. */
  x: number;
  y: number;
  /** Size on screen, pixels. */
  w: number;
  h: number;
  /** The larger weight (room area) keeps its label when two overlap. */
  weight: number;
}

const overlaps = (a: LabelBox, b: LabelBox): boolean => Math.abs(a.x - b.x) < (a.w + b.w) / 2 && Math.abs(a.y - b.y) < (a.h + b.h) / 2;

/**
 * P3-6n: rooms scanned inside each other (`pairs`, by id) sit at nearly one spot, so the smaller room's label would be dropped by the
 * overlap rule below and the larger name read for both. When the two boxes of a pair overlap, the smaller one moves just under the
 * larger one, so both stay readable. Returns new boxes (same order); a pair with a missing box is skipped.
 */
export function offsetNestedLabels(boxes: readonly LabelBox[], pairs: readonly { aId: string; bId: string }[]): LabelBox[] {
  const out = boxes.map((b) => ({ ...b }));
  const byId = new Map(out.map((b) => [b.id, b]));
  for (const { aId, bId } of pairs) {
    const a = byId.get(aId), b = byId.get(bId);
    if (!a || !b || !overlaps(a, b)) continue;
    const [big, small] = a.weight > b.weight || (a.weight === b.weight && a.id < b.id) ? [a, b] : [b, a];
    small.y = big.y + (big.h + small.h) / 2 + 2;
  }
  return out;
}

/** Ids of both rooms of every nested pair that has two boxes: their labels are pinned (Retest: the smaller room's label, e.g. Stairs inside Corridor, must stay tappable). */
export function nestedLabelIds(boxes: readonly LabelBox[], pairs: readonly { aId: string; bId: string }[]): Set<string> {
  const have = new Set(boxes.map((b) => b.id));
  const out = new Set<string>();
  for (const { aId, bId } of pairs) if (have.has(aId) && have.has(bId)) { out.add(aId); out.add(bId); }
  return out;
}

/**
 * Ids of the labels that stay: larger rooms first, a label that would overlap a kept one is dropped (ties by id).
 * `onlyId` (the room stage's focused room): that label alone stays (or none when it has no box), whatever its neighbours.
 */
export function visibleLabelIds(boxes: readonly LabelBox[], onlyId?: string | null, pinned?: ReadonlySet<string>): Set<string> {
  if (onlyId) return new Set(boxes.filter((b) => b.id === onlyId).map((b) => b.id));
  const kept: LabelBox[] = [];
  // `pinned` (the rooms of a nested pair, see `nestedLabelIds`) are placed first so a heavier neighbour's label cannot take the smaller one's spot.
  const rank = (b: LabelBox) => (pinned?.has(b.id) ? 1 : 0);
  for (const box of [...boxes].sort((a, b) => rank(b) - rank(a) || b.weight - a.weight || a.id.localeCompare(b.id))) {
    if (!kept.some((k) => overlaps(k, box))) kept.push(box);
  }
  return new Set(kept.map((k) => k.id));
}

/** The widest a label can be on screen: its CSS `max-w-[9rem]` (the overlay's labels truncate beyond it). */
export const LABEL_MAX_WIDTH = 144;

/** Estimated on-screen size of a two-line label (name and area) from its longest line, in characters, capped at the CSS maximum. */
export function labelSize(longestLine: number): { w: number; h: number } {
  return { w: Math.min(LABEL_MAX_WIDTH, Math.max(36, longestLine * 6.4 + 14)), h: 32 };
}

/** Pixels per metre at distance `distance` from a perspective camera (vertical field of view in degrees), for a plane facing the camera. */
export function pixelsPerMetre(distance: number, fovDeg: number, viewportHeight: number): number {
  const d = distance * Math.tan((fovDeg * Math.PI) / 360) * 2;
  return d > 0 && viewportHeight > 0 ? viewportHeight / d : NaN;
}

const SCALE_METRES = [0.5, 1, 2, 5, 10, 20, 50, 100];

/** The longest round length (0.5 .. 100 m) whose bar fits in `maxPx`; null when none is at least `minPx` wide or the scale is unknown. */
export function scaleBar(pxPerMetre: number, maxPx = 140, minPx = 24): { metres: number; px: number } | null {
  if (!Number.isFinite(pxPerMetre) || pxPerMetre <= 0) return null;
  let best: { metres: number; px: number } | null = null;
  for (const metres of SCALE_METRES) {
    const px = metres * pxPerMetre;
    if (px <= maxPx && px >= minPx) best = { metres, px };
  }
  return best;
}
