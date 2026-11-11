import { apertureRectanglesOverlap, OPENING_OVERLAP_EPSILON } from '@keyif/scene-engine';
import type { CaptureMeta, CaptureRoomInput } from './types';

/** An opening and its review metadata, as `normalizeCapture` collects them. */
export interface OpeningPair {
  opening: CaptureRoomInput['openings'][number];
  meta: CaptureMeta['openings'][number];
}
export interface ResolvedOpenings<P extends OpeningPair> {
  /** The kept pairs (copies), in input order; a merge keeps the winner's place. */
  pairs: P[];
  /** Distinct kept openings merged or shortened, plus those absorbed by a merge (`OPENINGS_MERGED`). */
  merged: number;
  /** Pairs removed because their kept part was under the minimum width, with the type of the opening that covered them. */
  dropped: { pair: P; byType: OpeningType }[];
}
type OpeningType = CaptureRoomInput['openings'][number]['type'];

/**
 * P3-2f7d: whether a scanned opening covered by `byType` loses nothing when it is dropped. Only a walkable opening
 * (DOOR or OPENING) under a WINDOW is a real loss (the door becomes window); any other cover is counted as merged.
 */
export function isHarmlessCover(loserType: OpeningType, byType: OpeningType): boolean {
  return !((loserType === 'DOOR' || loserType === 'OPENING') && byType === 'WINDOW');
}

const MIN_WIDTH = 0.3;
/** Different types overlapping by less than 5 cm AND less than a quarter of the narrower opening are an edge touch, not a conflict. */
const EDGE_TRIM_MAX = 0.05;
const EDGE_TRIM_SHARE = 0.25;
const CONFIDENCE_RANK = { low: 0, medium: 1, high: 2 } as const;
type OpeningConfidence = keyof typeof CONFIDENCE_RANK;
/** Only when both parts have one: a manual opening without a RoomPlan confidence keeps its own meta. */
function lowerConfidence(a?: OpeningConfidence, b?: OpeningConfidence): OpeningConfidence | undefined {
  return a && b ? (CONFIDENCE_RANK[a] <= CONFIDENCE_RANK[b] ? a : b) : undefined;
}
/** The DTO maximum width and height (`room.dto.ts`): a same-type merge wider than this is trimmed instead. */
const MAX_SIZE = 6;

/**
 * E22c/E22g: reconciles overlapping observations on one wall using the real 2-D rectangles (offset and sill/height).
 * Nothing is ever enlarged beyond what was observed and nothing is dropped silently:
 * - Same type, same vertical extent: one rectangle spanning both (an exact union), unless it would exceed 6 m.
 *   When both parts have a confidence, the merged one keeps the lower (more cautious) one (P3-2f2).
 * - Same type, different vertical extent: the exact union as non-overlapping rectangle cells (the larger observation
 *   stays whole; the other keeps only the cells outside it, each tracing its own source indices). A cell under the
 *   0.30 m DTO minimum cannot be represented: both complete observations stay for the review screens.
 * - Different scanned types overlapping by under 5 cm and under 25 % of the narrower one: the narrower one's edge is trimmed
 *   (counted as merged; `meta.edgeTrimmed` holds the trimmed metres, the source indices stay).
 * - Other different types, or a manual mark: both complete rectangles stay; the overlap is a blocking review issue
 *   (`validateCapturedOpenings`), fixed by the user and never sent as is.
 * Stacked openings (same offsets, different heights) do not overlap and are left alone.
 */
export function resolveOpeningOverlaps<P extends OpeningPair>(
  pairs: readonly P[], walls: readonly { index: number }[],
): ResolvedOpenings<P> {
  const kept: P[] = pairs.map((pair, index) => ({ ...pair, opening: { ...pair.opening }, meta: { ...pair.meta, sourceIndices: pair.meta.sourceIndices ?? [index] } }));
  const removed = new Set<P>();
  const affected = new Set<P>();
  const added: P[] = [];
  const sill = (pair: P) => pair.opening.sillHeight ?? 0;
  const area = (pair: P) => pair.opening.width * pair.opening.height;
  // Pairs left in conflict (not representable): never retried.
  const stuck = new Set<string>();
  const ids = new Map<P, number>();
  const idOf = (pair: P) => ids.get(pair) ?? (ids.set(pair, ids.size), ids.size - 1);
  const live = () => [...kept, ...added].filter((pair) => !removed.has(pair));
  for (const wall of walls) {
    for (let guard = 0, changed = true; changed && guard < 500; guard++) {
      changed = false;
      const spans = live().filter((pair) => pair.opening.wallIndex === wall.index)
        .sort((a, b) => a.opening.offset - b.opening.offset);
      for (let i = 0; i < spans.length && !changed; i++) for (let j = i + 1; j < spans.length && !changed; j++) {
        const a = spans[i]!, b = spans[j]!;
        if (!apertureRectanglesOverlap(a.opening, b.opening)) continue;
        if (a.opening.type !== b.opening.type && !a.meta.manual && !b.meta.manual) {
          // Two different scanned types that only graze each other: trim the narrower one's edge (its source stays traced).
          const overlap = Math.min(a.opening.offset + a.opening.width, b.opening.offset + b.opening.width) - Math.max(a.opening.offset, b.opening.offset);
          const [winner, loser] = b.opening.width > a.opening.width ? [b, a] : [a, b];
          if (overlap < EDGE_TRIM_MAX && overlap < EDGE_TRIM_SHARE * loser.opening.width) {
            const winnerEnd = winner.opening.offset + winner.opening.width;
            const before = winner.opening.offset - loser.opening.offset;
            const after = loser.opening.offset + loser.opening.width - winnerEnd;
            if (Math.max(before, after) >= MIN_WIDTH) {
              changed = true;
              // Edges are set exactly equal to the winner's (touching), never left within the tolerance.
              loser.opening = before >= after ? { ...loser.opening, width: before } : { ...loser.opening, offset: winnerEnd, width: after };
              loser.meta = { ...loser.meta, edgeTrimmed: Math.round(overlap * 1000) / 1000 };
              affected.add(loser);
              continue;
            }
          }
        }
        if (a.opening.type !== b.opening.type || a.meta.manual || b.meta.manual) continue;
        const key = `${idOf(a)}:${idOf(b)}`;
        if (stuck.has(key)) continue;
        const sameVertical = Math.abs(sill(a) - sill(b)) <= OPENING_OVERLAP_EPSILON
          && Math.abs(a.opening.height - b.opening.height) <= OPENING_OVERLAP_EPSILON;
        const start = Math.min(a.opening.offset, b.opening.offset);
        const end = Math.max(a.opening.offset + a.opening.width, b.opening.offset + b.opening.width);
        const sources = [...new Set([...(a.meta.sourceIndices ?? []), ...(b.meta.sourceIndices ?? [])])];
        if (sameVertical) {
          if (end - start > MAX_SIZE) { stuck.add(key); continue; }
          const [winner, loser] = b.opening.width > a.opening.width ? [b, a] : [a, b];
          changed = true;
          winner.opening = { ...winner.opening, offset: start, width: end - start };
          const confidence = lowerConfidence(a.meta.confidence, b.meta.confidence);
          if (confidence) winner.meta = { ...winner.meta, confidence };
          winner.meta = { ...winner.meta, sourceIndices: sources };
          removed.add(loser);
          affected.add(loser);
          continue;
        }
        // Different vertical extents: the larger observation stays whole, the other keeps what lies outside it.
        const [big, small] = area(b) > area(a) ? [b, a] : [a, b];
        const bx0 = big.opening.offset, bx1 = bx0 + big.opening.width, by0 = sill(big), by1 = by0 + big.opening.height;
        const sx0 = small.opening.offset, sx1 = sx0 + small.opening.width, sy0 = sill(small), sy1 = sy0 + small.opening.height;
        const ix0 = Math.max(sx0, bx0), ix1 = Math.min(sx1, bx1);
        const rects = [
          { x0: sx0, x1: Math.min(sx1, bx0), y0: sy0, y1: sy1 },
          { x0: Math.max(sx0, bx1), x1: sx1, y0: sy0, y1: sy1 },
          { x0: ix0, x1: ix1, y0: sy0, y1: Math.min(sy1, by0) },
          { x0: ix0, x1: ix1, y0: Math.max(sy0, by1), y1: sy1 },
        ].filter((r) => r.x1 - r.x0 > OPENING_OVERLAP_EPSILON && r.y1 - r.y0 > OPENING_OVERLAP_EPSILON);
        if (rects.some((r) => r.x1 - r.x0 < MIN_WIDTH - 1e-9 || r.y1 - r.y0 < MIN_WIDTH - 1e-9)) { stuck.add(key); continue; }
        changed = true;
        removed.add(small);
        affected.add(small);
        const confidence = lowerConfidence(big.meta.confidence, small.meta.confidence);
        if (!rects.length) {
          // Fully inside the larger observation: the union is the larger one; both scan entries stay traced.
          if (confidence) big.meta = { ...big.meta, confidence };
          big.meta = { ...big.meta, sourceIndices: sources };
          continue;
        }
        for (const r of rects) {
          added.push({ ...small, opening: { ...small.opening, offset: r.x0, width: r.x1 - r.x0, sillHeight: r.y0, height: r.y1 - r.y0 },
            meta: { ...small.meta, sourceIndices: [...(small.meta.sourceIndices ?? [])] } });
        }
      }
    }
  }
  // Nothing is dropped any more (a conflict stays as a blocking review issue instead); `dropped` is always empty and only
  // stays so `ResolvedOpenings` keeps the shape its callers read.
  const merged = [...affected].length;
  const result = [...kept, ...added].filter((pair) => !removed.has(pair));
  return { pairs: result, merged, dropped: [] };
}
