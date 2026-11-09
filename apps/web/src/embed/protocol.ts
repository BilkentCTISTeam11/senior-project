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
  z.object({ type: z.literal('homeRoom/selected'), spaceId: z.string().min(1).max(64) }),
  z.object({ type: z.literal('error'), message: z.string() }),
]);
export type WebToHost = z.infer<typeof WebToHostSchema>;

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
  const result = HostToWebSchema.safeParse(decode(raw));
  return result.success ? result.data : null;
}

export function parseWebToHost(raw: unknown): WebToHost | null {
  const result = WebToHostSchema.safeParse(decode(raw));
  return result.success ? result.data : null;
}
