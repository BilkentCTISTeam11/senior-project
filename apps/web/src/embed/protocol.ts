/**
 * Message protocol between the web editor and a native host (M0-05 spike).
 * The mobile app keeps a copy of this file (apps/mobile/src/editor/protocol.ts); keep the two in step.
 * Invalid messages parse to null and are ignored by both sides.
 */
import { z } from 'zod';

/** Host → web. `auth/token` with `accessToken: null` means the host could not refresh (signed out). */
export const HostToWebSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('auth/token'), accessToken: z.string().min(1).nullable() }),
  z.object({ type: z.literal('host/back') }),
  z.object({ type: z.literal('locale'), lng: z.enum(['tr', 'en']) }),
  z.object({ type: z.literal('error'), message: z.string() }),
  // M9-1f part 2: the one-shot hand-off of products the user picked in the capture review. At most 8 ids and short ids: far under the raw
  // message cap (MAX_HOST_MESSAGE_CHARS, checked in parseHostToWeb). The page handles it only for its own `designId` and once per handoffId.
  z.object({
    type: z.literal('placePending'),
    designId: z.string().min(1).max(64),
    handoffId: z.string().min(1).max(64),
    productIds: z.array(z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)).min(1).max(8),
    source: z.enum(['capture', 'home', 'b1']).optional(),
  }),
]);
export type HostToWeb = z.infer<typeof HostToWebSchema>;

const FpsSchema = z.object({
  p50: z.number().nonnegative(),
  p10: z.number().nonnegative(),
  avg: z.number().nonnegative(),
});

/** Web → host. */
export const WebToHostSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready') }),
  z.object({ type: z.literal('share/image'), filename: z.string().min(1), mimeType: z.literal('image/png'), dataBase64: z.string().min(1).regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/) }),
  z.object({ type: z.literal('auth/refresh'), requestId: z.string().min(1) }),
  z.object({
    type: z.literal('nav'),
    path: z.string().startsWith('/').refine((p) => !p.startsWith('//'), 'relative path only'),
    state: z.unknown().optional(),
  }),
  z.object({
    type: z.literal('editor/state'),
    dirty: z.boolean(),
    saving: z.boolean(),
    version: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal('perf'),
    fps: FpsSchema,
    windowSec: z.number().positive(),
    sample: z.number().int().nonnegative(),
  }),
  z.object({ type: z.literal('error'), message: z.string() }),
  /** M9-1f part 2: the page handled (or had already handled) this `placePending`; the app drops its pending entry. */
  z.object({ type: z.literal('placePendingAck'), handoffId: z.string().min(1).max(64) }),
]);
export type WebToHost = z.infer<typeof WebToHostSchema>;

/** Raw host → web messages longer than this are ignored before JSON.parse (the largest real one, `placePending`, is about 0.5 KB). */
export const MAX_HOST_MESSAGE_CHARS = 32 * 1024;

/** Accepts an object or its JSON string (react-native-webview delivers strings). */
function decode(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

export function parseHostToWeb(raw: unknown): HostToWeb | null {
  if (typeof raw === 'string' && raw.length > MAX_HOST_MESSAGE_CHARS) return null;
  const result = HostToWebSchema.safeParse(decode(raw));
  return result.success ? result.data : null;
}

export function parseWebToHost(raw: unknown): WebToHost | null {
  const result = WebToHostSchema.safeParse(decode(raw));
  return result.success ? result.data : null;
}
