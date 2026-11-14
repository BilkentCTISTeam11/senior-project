import {
  DETECTION_SUMMARY_MAX_BYTES,
  DetectionSummaryInputSchema,
  DetectionSummarySchema,
  LANE_CANDIDATE_CLASSES,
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
/** `Object.hasOwn` (review N1): `cls` is client text; an inherited name (`constructor`, `__proto__`) must never resolve in a lookup table. */
const own = <T>(table: Readonly<Record<string, T>>, cls: string): T | undefined => (Object.hasOwn(table, cls) ? table[cls] : undefined);
/** Sizes and offsets are stored in whole millimetres (shorter jsonb text, no float noise). */
const mm = (n: number): number => Math.round(n * 1000) / 1000 + 0; // + 0: no negative zero
/** The DB CHECK measures `octet_length(detection_summary::text)`: jsonb's text form adds a space after every `:` and `,`. Margin under the 16 384 limit. */
const STORED_TEXT_MAX_BYTES = DETECTION_SUMMARY_MAX_BYTES - 384;

/** `no_items`: nothing the matcher can use is left after minimisation (no row of a candidate class holds an item). */
export type SummaryDropReason = 'malformed' | 'index_mismatch' | 'too_large' | 'no_items';
/** `unlinked`: items that named a carrier which failed a check; `droppedItems`: items whose size rounds to 0 mm (only that item goes, never the whole summary). */
export type ResolvedSummary = { summary: DetectionSummary; json: string; linked: number; unlinked: number; droppedItems: number } | { reason: SummaryDropReason };

type CarrierObject = Pick<CapturedObject, 'id' | 'visible' | 'rawCategory' | 'width' | 'depth'>;

/** The size of jsonb's text form of `json` (compact JSON plus the spaces after `:` and `,`; the strings here hold neither). */
export const jsonbTextBytes = (json: string): number => Buffer.byteLength(json) + (json.match(/[:,]/g)?.length ?? 0);

export function resolveDetectionSummary(
  input: unknown,
  /** The created room's captured objects, in payload order. */
  objects: readonly CarrierObject[],
  /** How many captured objects the payload carried (the carrier indexes refer to that list). */
  payloadLength: number,
  /** The stored-text byte limit; a parameter so a test can reach the `too_large` guard (the real maximum is about 6 KB). */
  maxStoredBytes: number = STORED_TEXT_MAX_BYTES,
): ResolvedSummary {
  const parsed = DetectionSummaryInputSchema.safeParse(input);
  if (!parsed.success) return { reason: 'malformed' };
  const created = objects;
  if (created.length !== payloadLength) return { reason: 'index_mismatch' };
  let linked = 0;
  let unlinked = 0;
  let droppedItems = 0;
  // Review S3 (minimisation): only the classes the matcher proposes for, only rows that hold items, and neither `count` nor `approx` (nothing reads them).
  // Hob, trash can, box, security camera and smoke detector rows, and count-only rows, are not stored.
  const lane = parsed.data.lane.filter((row) => LANE_CANDIDATE_CLASSES.includes(row.cls)).map((row) => ({
    cls: row.cls,
    key: row.key,
    // An item whose size rounds to 0 mm cannot be stored (the stored form needs a positive size): it goes alone, the rest of the summary stays.
    items: row.items.filter((item) => {
      const keep = mm(item.size[0]) > 0 && mm(item.size[1]) > 0;
      if (!keep) droppedItems++;
      return keep;
    }).map(({ carrierIndex, ...item }) => {
      // Review N2: the item id becomes the editor's `s-<id>` key, which the web builds from lowercase ids.
      const base = { id: item.id.toLowerCase(), size: [mm(item.size[0]), mm(item.size[1])] as [number, number] };
      const carrier = carrierIndex === undefined ? undefined : created[carrierIndex];
      const kinds = own(LANE_CARRIER_CATEGORIES, row.cls);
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
  })).filter((row) => row.items.length > 0);
  if (lane.length === 0) return { reason: 'no_items' };
  // Re-validated in its stored form (rounding cannot have produced a zero size any more); the stored shape must stay within the byte limit.
  const stored = DetectionSummarySchema.safeParse({ version: 1, lane });
  if (!stored.success) return { reason: 'malformed' };
  const json = JSON.stringify(stored.data);
  if (jsonbTextBytes(json) > maxStoredBytes) return { reason: 'too_large' };
  return { summary: stored.data, json, linked, unlinked, droppedItems };
}
