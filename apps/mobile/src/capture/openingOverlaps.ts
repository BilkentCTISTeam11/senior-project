import { openingsOverlap } from '@keyif/scene-engine';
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
const CONFIDENCE_RANK = { low: 0, medium: 1, high: 2 } as const;
type OpeningConfidence = keyof typeof CONFIDENCE_RANK;
/** Only when both parts have one: a manual opening without a RoomPlan confidence keeps its own meta. */
function lowerConfidence(a?: OpeningConfidence, b?: OpeningConfidence): OpeningConfidence | undefined {
  return a && b ? (CONFIDENCE_RANK[a] <= CONFIDENCE_RANK[b] ? a : b) : undefined;
}
/** The DTO maximum width and height (`room.dto.ts`): a same-type merge wider than this is trimmed instead. */
const MAX_SIZE = 6;

/**
 * P3-2f §3.0: resolves same-wall overlaps (> `OPENING_OVERLAP_EPSILON`), so the room saves. Each wall is swept in
 * offset order and the sweep repeats until a full pass changes nothing (a merge can reach the next span).
 * - The winner is the wider one (ties: the earlier offset); a manual glass door always wins over a scanned one.
 * - Same type: merged into one span with the winner's meta (a manual one's, against a scanned one), unless it would
 *   exceed 6 m. When both parts have a confidence, the merged one keeps the lower (more cautious) one (P3-2f2).
 * - Otherwise the loser keeps its longer part outside the winner, with touching edges; under 0.30 m it is dropped.
 */
export function resolveOpeningOverlaps<P extends OpeningPair>(
  pairs: readonly P[], walls: readonly { index: number }[],
): ResolvedOpenings<P> {
  const kept = pairs.map((pair) => ({ ...pair, opening: { ...pair.opening }, meta: { ...pair.meta } }));
  const removed = new Set<P>();
  const dropped: { pair: P; byType: OpeningType }[] = [];
  const affected = new Set<P>();
  for (const wall of walls) {
    for (let changed = true; changed;) {
      changed = false;
      const spans = kept.filter((pair) => !removed.has(pair) && pair.opening.wallIndex === wall.index)
        .sort((a, b) => a.opening.offset - b.opening.offset);
      for (let i = 0; i + 1 < spans.length && !changed; i++) {
        const a = spans[i]!, b = spans[i + 1]!;
        if (!openingsOverlap(a.opening, b.opening)) continue;
        changed = true;
        // One manual, one scanned: the manual one wins (a merge keeps its meta). Two manual ones follow the normal rules.
        const mixed = !!a.meta.manual !== !!b.meta.manual;
        const [winner, loser] = mixed ? (a.meta.manual ? [a, b] : [b, a])
          : b.opening.width > a.opening.width ? [b, a] : [a, b];
        const start = Math.min(a.opening.offset, b.opening.offset);
        const end = Math.max(a.opening.offset + a.opening.width, b.opening.offset + b.opening.width);
        if (a.opening.type === b.opening.type && end - start <= MAX_SIZE) {
          const sill = Math.min(a.opening.sillHeight ?? 0, b.opening.sillHeight ?? 0);
          const top = Math.max((a.opening.sillHeight ?? 0) + a.opening.height, (b.opening.sillHeight ?? 0) + b.opening.height);
          winner.opening = { ...winner.opening, offset: start, width: end - start, sillHeight: sill, height: Math.min(MAX_SIZE, top - sill) };
          // The merged opening keeps the more cautious (lower) RoomPlan confidence of the two.
          const confidence = lowerConfidence(a.meta.confidence, b.meta.confidence);
          if (confidence) winner.meta = { ...winner.meta, confidence };
          removed.add(loser);
          affected.add(loser);
          continue;
        }
        const winnerEnd = winner.opening.offset + winner.opening.width;
        const before = winner.opening.offset - loser.opening.offset;
        const after = loser.opening.offset + loser.opening.width - winnerEnd;
        if (Math.max(before, after) < MIN_WIDTH) {
          removed.add(loser);
          dropped.push({ pair: loser, byType: winner.opening.type });
        } else {
          // Edges are set exactly equal to the winner's (touching), never left within the tolerance.
          loser.opening = before >= after ? { ...loser.opening, width: before } : { ...loser.opening, offset: winnerEnd, width: after };
          affected.add(loser);
        }
      }
    }
  }
  // A loser trimmed by two winners counts once; one trimmed and then dropped counts only as dropped. A scanned loser
  // covered harmlessly (P3-2f7d) counts as merged ("merged or shortened"), never as not imported.
  const droppedPairs = new Set(dropped.map((entry) => entry.pair));
  const harmless = dropped.filter((entry) => !entry.pair.meta.manual && isHarmlessCover(entry.pair.opening.type, entry.byType)).length;
  const merged = [...affected].filter((pair) => !droppedPairs.has(pair)).length + harmless;
  return { pairs: kept.filter((pair) => !removed.has(pair)), merged, dropped };
}
