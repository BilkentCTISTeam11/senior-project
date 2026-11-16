import { z } from 'zod';

/**
 * M9-4 P3 / M9-1f B1: the capture-time "detection summary" of the surface lane (docs/tasks/mobile/M9-4-P3-surface-lights-spec.md section 2).
 * Keys, counts, item sizes and, for an item resting on a RoomPlan carrier, the carrier plus a carrier-local offset. No photo, no absolute or
 * session-frame coordinate. The phone sends `carrierIndex` (an index into the payload's capturedObjects); the API resolves it to `carrierId`
 * before storing. Shared by the API, the matcher worker and a mobile parity test.
 */
export const LANE_CLASS_LIMITS: Readonly<Record<string, number>> = Object.freeze({
  decoration: 6, cushion: 6, table_lamp: 4, small_appliance: 3, microwave: 1, hob: 1,
  trash_can: 2, box: 3, security_camera: 2, smoke_detector: 2,
});
/** The capture key of each lane class (mirrors `DETECTOR_CLASSES` of the mobile app; a parity test compares them). */
export const LANE_CLASS_KEYS: Readonly<Record<string, string>> = Object.freeze({
  decoration: 'decor', cushion: 'textiles.cushion', table_lamp: 'lighting.table_lamp', small_appliance: 'appliances.small',
  microwave: 'appliances.microwave', hob: 'appliances.hob', trash_can: 'decor', box: 'decor',
  security_camera: 'electronics', smoke_detector: 'electronics',
});
/** RoomPlan categories (`rawCategory`) a lane item may rest on, per class. Classes not listed here never get a carrier. */
export const LANE_CARRIER_CATEGORIES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  cushion: ['bed', 'sofa', 'chair'],
  decoration: ['table', 'storage'], table_lamp: ['table', 'storage'], small_appliance: ['table', 'storage'], microwave: ['table', 'storage'],
});
/** Classes the matcher proposes candidates for (the others are Q4-b placeholders or built in). */
export const LANE_CANDIDATE_CLASSES: readonly string[] = Object.freeze(['cushion', 'table_lamp', 'decoration', 'small_appliance', 'microwave']);
export const DETECTION_SUMMARY_MAX_ROWS = 12;
export const DETECTION_SUMMARY_MAX_ITEMS = 30;
export const DETECTION_SUMMARY_MAX_BYTES = 16_384;

const size = z.number().finite().positive().max(10);
const local = z.number().finite().min(-5).max(5);
const baseItem = { id: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i), size: z.tuple([size, size]), local: z.tuple([local, local]).optional() };
const rowBase = { cls: z.string().regex(/^[a-z_]{1,32}$/), key: z.string().min(1).max(64) };
const rowCount = z.number().int().min(0).max(99);
/** The phone sends `count` and `approx`; the API does not store them (nothing reads them: review S3), so the stored form has them optional (rows stored earlier keep validating). */
const inputRow = { ...rowBase, count: rowCount, approx: z.boolean() };
const storedRow = { ...rowBase, count: rowCount.optional(), approx: z.boolean().optional() };

/** `Object.hasOwn` (review N1): `cls` is client text, and `constructor` or `__proto__` must not resolve to an inherited member of the tables. */
const has = (table: object, cls: string): boolean => Object.hasOwn(table, cls);

type RowLike = { cls: string; key: string; items: { id: string }[] };

function rows<T extends z.ZodTypeAny, S extends z.ZodRawShape>(item: T, shape: S) {
  return z.object({ ...shape, items: z.array(item).max(6) }).strict().superRefine((raw, ctx) => {
    const r = raw as unknown as RowLike;
    const limit = has(LANE_CLASS_LIMITS, r.cls) ? LANE_CLASS_LIMITS[r.cls] : undefined;
    if (limit === undefined || !has(LANE_CLASS_KEYS, r.cls) || LANE_CLASS_KEYS[r.cls] !== r.key) ctx.addIssue({ code: 'custom', message: 'unknown lane class or key' });
    else if (r.items.length > limit) ctx.addIssue({ code: 'custom', message: 'too many items for the class' });
  });
}
function summary<T extends z.ZodTypeAny, S extends z.ZodRawShape>(item: T, shape: S) {
  return z.object({ version: z.literal(1), lane: z.array(rows(item, shape)).max(DETECTION_SUMMARY_MAX_ROWS) }).strict().superRefine((raw, ctx) => {
    const s = raw as unknown as { lane: RowLike[] };
    if (s.lane.reduce((n, r) => n + r.items.length, 0) > DETECTION_SUMMARY_MAX_ITEMS) ctx.addIssue({ code: 'custom', message: 'too many items' });
    if (new Set(s.lane.map((r) => r.cls)).size !== s.lane.length) ctx.addIssue({ code: 'custom', message: 'duplicate class' });
    // Item ids are cluster UUIDs and become the editor's `s-<id>` decision keys: two items with one id would share one answer.
    const ids = s.lane.flatMap((r) => r.items.map((i) => i.id.toLowerCase()));
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', message: 'duplicate item id' });
    if (JSON.stringify(s).length > DETECTION_SUMMARY_MAX_BYTES) ctx.addIssue({ code: 'custom', message: 'too large' });
  });
}
/** As sent by the phone (`carrierIndex` into the payload's capturedObjects). */
export const DetectionSummaryInputSchema = summary(z.object({ ...baseItem, carrierIndex: z.number().int().min(0).max(149).optional() }).strict(), inputRow);
export type DetectionSummaryInput = z.infer<typeof DetectionSummaryInputSchema>;
/** As stored in `rooms.detection_summary` (`carrierId` resolved by the API). */
export const DetectionSummarySchema = summary(z.object({ ...baseItem, carrierId: z.string().min(1).max(64).optional() }).strict(), storedRow);
export type DetectionSummary = z.infer<typeof DetectionSummarySchema>;
