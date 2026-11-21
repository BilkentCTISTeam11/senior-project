import AsyncStorage from '@react-native-async-storage/async-storage';
import { z } from 'zod';
import { queryClient } from '../api/queryClient';
import type { RoomDocument } from '@keyif/scene-schema';
import { DROP_REASONS, DROPPED_OPENING_TYPES, HOST_ISSUES, MAX_DROPPED_ITEMS } from './types';

const number = z.number().finite();
const count = z.object({ count: number });
const sections = z.enum(['livingRoom', 'bedroom', 'bathroom', 'kitchen', 'diningRoom', 'unidentified']);
const hint = z.discriminatedUnion('code', [
  z.object({ code: z.literal('LEVEL_CHANGE'), params: z.object({ heightCm: number }) }),
  z.object({ code: z.literal('STAIRS'), params: count }),
  z.object({ code: z.literal('OPEN_PLAN'), params: z.object({ labels: z.array(sections) }) }),
  z.object({ code: z.literal('WIDE_WINDOW'), params: z.object({ widthCm: number }) }),
  z.object({ code: z.literal('LOW_CONFIDENCE_OPENINGS'), params: count }),
  z.object({ code: z.literal('POSSIBLE_BULKHEAD'), params: count }),
  z.object({ code: z.literal('LOW_LIGHT') }),
  z.object({ code: z.literal('LOW_TEXTURE') }),
  z.object({ code: z.literal('MOVED_TOO_FAST') }),
]);
// P3-2f7d: what a dropped opening was and why; an unknown type or reason is rejected.
const droppedItem = z.object({
  type: z.enum(DROPPED_OPENING_TYPES), width: number.nullable(), reason: z.enum(DROP_REASONS),
  // NO_WALL / OFF_WALL diagnostics (no UI).
  edgeDistance: number.min(0).max(100).optional(), angle: number.min(0).max(90).optional(), onBoundary: z.boolean().nullable().optional(),
  // P3-2g §4.8: tolerant, so an unknown value drops only this field, never the item.
  hostIssue: z.enum(HOST_ISSUES).optional().catch(undefined),
}).strict();
const warning = z.discriminatedUnion('code', [
  z.object({ code: z.literal('MULTIPLE_FLOORS'), params: count }),
  z.object({ code: z.literal('UNEVEN_FLOOR'), params: z.object({ differenceCm: number }) }),
  z.object({ code: z.literal('CEILING_CLAMPED'), params: z.object({ min: number, max: number }) }),
  z.object({ code: z.literal('AREA_CHANGED'), params: z.object({ percent: number }) }),
  z.object({ code: z.literal('OPENINGS_DROPPED'), params: z.object({ count: number, items: z.array(droppedItem).max(MAX_DROPPED_ITEMS).optional() }) }),
  z.object({ code: z.literal('OPENINGS_MERGED'), params: count }),
  z.object({ code: z.literal('INTERIOR_OPENINGS'), params: count }),
  z.object({ code: z.literal('INTERIOR_WALLS_FOUND'), params: count }),
  z.object({ code: z.literal('INTERIOR_WALLS_REMOVED'), params: count }),
  z.object({ code: z.literal('SILLS_CLAMPED'), params: count }),
  z.object({ code: z.literal('OBJECTS_DROPPED'), params: count }),
  z.object({ code: z.literal('MARKS_DROPPED'), params: count }),
  z.object({ code: z.literal('DETECTED_DROPPED'), params: count }),
]);
const attributes = z.object({
  chairType: z.enum(['dining', 'stool', 'swivel', 'unidentified']).optional(),
  chairLegType: z.enum(['four', 'star', 'unidentified']).optional(),
  chairArmType: z.enum(['existing', 'missing']).optional(),
  chairBackType: z.enum(['existing', 'missing']).optional(),
  sofaType: z.enum(['rectangular', 'lShaped', 'lShapedExtension', 'singleSeat', 'unidentified']).optional(),
  tableType: z.enum(['coffee', 'dining', 'unidentified']).optional(),
  tableShapeType: z.enum(['rectangular', 'circularElliptic', 'lShaped', 'unidentified']).optional(),
  storageType: z.enum(['cabinet', 'shelf']).optional(),
});
// Zod strips unknown keys at every level: raw metadata/geometry never reaches disk.
const entrySchema = z.object({
  roomId: z.string(), savedAt: number, hints: z.array(hint), warnings: z.array(warning),
  objects: z.array(z.object({ category: z.string(), attributes: attributes.optional() })),
});
export type CaptureSummary = z.infer<typeof entrySchema>;
export const captureSummaryKey = (owner: string) => `keyif.capture-summary.${owner}`;
export const captureSummaryQueryKey = (owner: string | undefined) => ['capture-summary', owner] as const;

// Serialize reads and writes per account so save, prune, and consent purge cannot lose updates.
const jobs = new Map<string, Promise<unknown>>();
function serialized<T>(owner: string, work: () => Promise<T>): Promise<T> {
  const job = (jobs.get(owner) ?? Promise.resolve()).catch(() => {}).then(work);
  jobs.set(owner, job);
  const finish = () => { if (jobs.get(owner) === job) jobs.delete(owner); };
  void job.then(finish, finish);
  return job;
}
async function read(owner: string): Promise<CaptureSummary[]> {
  const json = await AsyncStorage.getItem(captureSummaryKey(owner));
  if (!json) return [];
  try {
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((value) => {
      const result = entrySchema.safeParse(value);
      return result.success ? [result.data] : [];
    }).sort((a, b) => a.savedAt - b.savedAt).slice(-50);
  } catch { return []; }
}
async function write(owner: string, entries: CaptureSummary[]) {
  if (entries.length) await AsyncStorage.setItem(captureSummaryKey(owner), JSON.stringify(entries));
  else await AsyncStorage.removeItem(captureSummaryKey(owner));
  void queryClient.invalidateQueries({ queryKey: captureSummaryQueryKey(owner) }).catch(() => {});
}
export function readCaptureSummaries(owner: string) {
  return serialized(owner, () => read(owner));
}
export function upsertCaptureSummary(owner: string, entry: CaptureSummary) {
  // Parse before enqueueing to snapshot and whitelist the data even for untyped callers.
  const parsed = entrySchema.safeParse(entry);
  if (!parsed.success) return Promise.reject(parsed.error);
  const safe = parsed.data;
  return serialized(owner, async () => {
    const entries = (await read(owner)).filter((value) => value.roomId !== safe.roomId);
    await write(owner, [...entries, safe].sort((a, b) => a.savedAt - b.savedAt).slice(-50));
  });
}
export function purgeCaptureSummaries(owner: string, beforeEpochMs?: number) {
  return serialized(owner, async () => {
    await write(owner, beforeEpochMs === undefined ? [] : (await read(owner)).filter((value) => value.savedAt >= beforeEpochMs));
  });
}
export function pruneCaptureSummaries(owner: string, roomIds: string[], dataUpdatedAt: number) {
  return serialized(owner, async () => {
    const ids = new Set(roomIds);
    const entries = await read(owner);
    // A refetch can finish without a room that was just created during that request.
    const kept = entries.filter((entry) => ids.has(entry.roomId) || entry.savedAt >= dataUpdatedAt - 60_000);
    if (kept.length !== entries.length) await write(owner, kept);
  });
}
export function removeCaptureSummary(owner: string, roomId: string) {
  return serialized(owner, async () => {
    await write(owner, (await read(owner)).filter((entry) => entry.roomId !== roomId));
  });
}
export function summaryObjectAttributes(summary: CaptureSummary | undefined, objects: RoomDocument['capturedObjects'], index: number) {
  return summary?.objects.length === objects.length && summary.objects[index]?.category === objects[index]?.category
    ? summary.objects[index]?.attributes : undefined;
}
