import {
  DETECTION_SUMMARY_MAX_BYTES,
  DetectionSummaryInputSchema,
  DetectionSummarySchema,
  LANE_CARRIER_CATEGORIES,
  type CapturedObject,
  type DetectionSummary,
} from '@keyif/scene-schema';

/**
 * M9-4 P3 (docs/tasks/mobile/M9-4-P3-surface-lights-spec.md section 2): turns the phone's `detectionSummary` (carrier as an index into the
 * payload's `capturedObjects`) into the stored form (carrier as the created object's id). Pure. A summary is best effort data: every failure
 * returns a `reason` (a short code, counted by the caller as `detection_summary_dropped`), never an exception and never a 400.
 */

/** A carrier-local offset may overhang the carrier's footprint by this much (an item resting on the edge of a box RoomPlan measured a bit small). */
export const CARRIER_OVERHANG_M = 0.15;
/** Sizes and offsets are stored in whole millimetres (shorter jsonb text, no float noise). */
const mm = (n: number): number => Math.round(n * 1000) / 1000 + 0; // + 0: no negative zero
/** The DB CHECK measures `octet_length(detection_summary::text)`: jsonb's text form adds a space after every `:` and `,`. Margin under the 16 384 limit. */
const STORED_TEXT_MAX_BYTES = DETECTION_SUMMARY_MAX_BYTES - 384;

export type SummaryDropReason = 'malformed' | 'index_mismatch' | 'too_large';
export type ResolvedSummary = { summary: DetectionSummary; json: string; linked: number; unlinked: number } | { reason: SummaryDropReason };

type CarrierObject = Pick<CapturedObject, 'id' | 'visible' | 'rawCategory' | 'width' | 'depth'>;

/** The size of jsonb's text form of `json` (compact JSON plus the spaces after `:` and `,`; the strings here hold neither). */
export const jsonbTextBytes = (json: string): number => Buffer.byteLength(json) + (json.match(/[:,]/g)?.length ?? 0);

export function resolveDetectionSummary(
  input: unknown,
  /** The created room's captured objects, in payload order. */
  objects: readonly CarrierObject[],
  /** How many captured objects the payload carried (the carrier indexes refer to that list). */
  payloadLength: number,
): ResolvedSummary {
  const parsed = DetectionSummaryInputSchema.safeParse(input);
  if (!parsed.success) return { reason: 'malformed' };
  const created = objects;
  if (created.length !== payloadLength) return { reason: 'index_mismatch' };
  let linked = 0;
  let unlinked = 0;
  const lane = parsed.data.lane.map((row) => ({
    ...row,
    items: row.items.map(({ carrierIndex, ...item }) => {
      const base = { id: item.id, size: [mm(item.size[0]), mm(item.size[1])] as [number, number] };
      const carrier = carrierIndex === undefined ? undefined : created[carrierIndex];
      const kinds = LANE_CARRIER_CATEGORIES[row.cls];
      const ok = carrier !== undefined && carrier.visible !== false && !!kinds && carrier.rawCategory !== undefined && kinds.includes(carrier.rawCategory)
        && (item.local === undefined || (Math.abs(item.local[0]) <= carrier.width / 2 + CARRIER_OVERHANG_M && Math.abs(item.local[1]) <= carrier.depth / 2 + CARRIER_OVERHANG_M));
      if (!ok) {
        // A carrier that fails any check is dropped with its offset (the offset means nothing without the carrier).
        if (carrierIndex !== undefined) unlinked++;
        return base;
      }
      linked++;
      return { ...base, carrierId: carrier.id, ...(item.local ? { local: [mm(item.local[0]), mm(item.local[1])] as [number, number] } : {}) };
    }),
  }));
  // Re-validated in its stored form: the rounding must not have produced a zero size, and the stored shape must stay within the byte limit.
  const stored = DetectionSummarySchema.safeParse({ version: 1, lane });
  if (!stored.success) return { reason: 'malformed' };
  const json = JSON.stringify(stored.data);
  if (jsonbTextBytes(json) > STORED_TEXT_MAX_BYTES) return { reason: 'too_large' };
  return { summary: stored.data, json, linked, unlinked };
}
