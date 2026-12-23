/**
 * Message protocol between the web editor and a native host (M0-05 spike).
 * The mobile app keeps a copy of this file (apps/mobile/src/editor/protocol.ts); keep the two in step.
 * Invalid messages parse to null and are ignored by both sides.
 */
import { z } from 'zod';

/** GENEL-09: the largest picture the page hands to the app, and the size of one part (a multiple of 3 bytes, so the base64 parts simply join up). */
export const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
export const IMAGE_CHUNK_BYTES = 21 * 1024;
export const IMAGE_CHUNK_CHARS = (IMAGE_CHUNK_BYTES / 3) * 4;
const ImageTransferIdSchema = z.string().regex(/^[A-Za-z0-9-]{1,64}$/);

/** Host → web. `auth/token` with `accessToken: null` means the host could not refresh (signed out). */
export const HostToWebSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('auth/token'), accessToken: z.string().min(1).nullable() }),
  z.object({ type: z.literal('host/back') }),
  // M4: the answer to the page's `auth/stepUp` (same requestId). `ok: true` follows a fresh `auth/token`; `false` = cancelled or failed.
  z.object({ type: z.literal('auth/stepUpResult'), requestId: z.string().min(1).max(128), ok: z.boolean() }),
  z.object({ type: z.literal('locale'), lng: z.enum(['tr', 'en']) }),
  z.object({ type: z.literal('error'), message: z.string() }),
  // P3-6g: the stair editor's live draft for the 3D preview. `params` is validated by the receiver (StairParamsSchema).
  z.object({
    type: z.literal('homeStair/draft'),
    rev: z.number().int().nonnegative(),
    connectionId: z.string().min(1).max(64).nullable(),
    params: z.unknown(),
    spaceAId: z.string().min(1).max(64),
    spaceBId: z.string().min(1).max(64),
    // The host's current `home.updatedAt`: when it differs from the page's cached home (e.g. after "Align to floor") the page refetches the home.
    homeUpdatedAt: z.string().min(1).max(64).optional(),
  }),
  // P3-6h: which level and room(s) the stair editor's 3D preview shows. The host sends it after every `ready` (the page
  // keeps no view across a reload) and whenever the user changes the level chips or picks a room; the page ignores a
  // `levelId` that is not a level of its home. Before any `view` the page shows the stair's lower level, `only`, focus `lower`.
  // `levelId: null` means that default level.
  z.object({
    type: z.literal('homeStair/view'),
    levelId: z.string().min(1).max(64).nullable(),
    mode: z.enum(['upTo', 'only']),
    focus: z.enum(['pair', 'lower', 'upper']),
  }),
  // P3-6q: the host closed its room sheet/panel for the open room: the page clears its room selection (the walls close again). Nothing selected: no-op.
  z.object({ type: z.literal('homeRoom/deselect') }),
  // M9-1f part 2: the one-shot hand-off of products the user picked in the capture review. At most 8 ids and short ids: far under the raw
  // message cap (MAX_HOST_MESSAGE_CHARS, checked in parseHostToWeb). The page handles it only for its own `designId` and once per handoffId.
  z.object({
    type: z.literal('placePending'),
    designId: z.string().min(1).max(64),
    handoffId: z.string().min(1).max(64),
    productIds: z.array(z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)).min(1).max(8),
    // M9-1f B1: per-item chips; a keyed one is a lane item resting on a scanned carrier (`s-<cluster uuid>`). An older page drops `items` and places one chip per product.
    items: z.array(z.object({ productId: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i), key: z.string().regex(/^s-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/).optional() })).min(1).max(8).optional(),
    source: z.enum(['capture', 'home', 'b1']).optional(),
  }).refine((m) => !m.items || m.items.every((item) => m.productIds.some((id) => id.toLowerCase() === item.productId.toLowerCase())), 'items must use the listed productIds'),
  // GENEL-09: the app's answers to `image/begin` and `image/chunk`: `ready` = send the parts, `received` = the whole picture arrived and
  // waits for `image/end`, `failed` = the transfer is over, `busy` = the last picture is still being shared; the page says so.
  z.object({ type: z.literal('image/state'), transferId: ImageTransferIdSchema, state: z.enum(['ready', 'received', 'failed', 'busy']) }),
]);
export type HostToWeb = z.infer<typeof HostToWebSchema>;

const FpsSchema = z.object({
  p50: z.number().nonnegative(),
  p10: z.number().nonnegative(),
  avg: z.number().nonnegative(),
});

/** Page → host messages larger than this (raw, before any JSON parse) are ignored. */
export const MAX_WEB_MESSAGE_CHARS = 32 * 1024;

/** Web → host. */
export const WebToHostSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready') }),
  z.object({ type: z.literal('auth/refresh'), requestId: z.string().min(1).max(128) }),
  /**
   * M4: the API answered 403 STEP_UP_REQUIRED. The host asks for the code (or the password, as `method` from the answer says) in
   * its own native prompt, so the code never enters the page; it answers with `auth/stepUpResult`.
   */
  z.object({ type: z.literal('auth/stepUp'), requestId: z.string().min(1).max(128), method: z.enum(['totp', 'password']) }),
  z.object({
    type: z.literal('nav'),
    path: z.string().max(2048).startsWith('/').refine((p) => !p.startsWith('//'), 'relative path only'),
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
  /** P3-3e: `design` = the Tasarla button (open the room in the editor), `menu` = the room's other actions; missing = `menu` (older pages). */
  z.object({ type: z.literal('homeRoom/selected'), spaceId: z.string().min(1).max(64), action: z.enum(['design', 'menu']).optional() }),
  /** P3-6q: the page's open room was cleared (second tap, level change or the host's `homeRoom/deselect`); sent once per clearing, never when nothing was open. */
  z.object({ type: z.literal('homeRoom/cleared') }),
  z.object({ type: z.literal('homeStair/draftApplied'), rev: z.number().int().nonnegative() }),
  /** The 3B camera's azimuth (radians, camera-to-target direction on the XZ plane, `atan2(dx, dz)`); the arrows follow the screen. */
  z.object({ type: z.literal('homeStair/camera'), azimuth: z.number().finite() }),
  /**
   * P3-6h: the draft stair is dragged in 3B (editor mode). `point` is the pointer's ray on the horizontal plane at the stair's
   * lower floor, home metres `[x, z]` (raw pointer; the host keeps the grab offset like it does for the plan drag). `start` on press,
   * `move` at most once per animation frame, `end` on release, `cancel` when the gesture is aborted (the stair keeps its place).
   */
  z.object({ type: z.literal('homeStair/drag'), phase: z.enum(['start', 'move', 'end', 'cancel']), point: z.tuple([z.number().finite(), z.number().finite()]) }),
  /**
   * P3-8a R3-8: "Evi aç" on a unit's card in the read-only building view (`/embed/building/:id`): the host opens that home's screen. The plain
   * `nav` message cannot do it (it closes the panel for any path outside its scope). One message per tap; the id is the safe-id shape the
   * host's routes accept, so a malformed one never parses.
   */
  z.object({ type: z.literal('buildingUnit/open'), homeId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) }),
  z.object({ type: z.literal('error'), message: z.string().max(2000) }),
  /** M9-1f part 2: the page handled (or had already handled) this `placePending`; the app drops its pending entry. */
  z.object({ type: z.literal('placePendingAck'), handoffId: z.string().min(1).max(64) }),
  /** The vendor panel asks the app to start the iPhone 3D scan for this product (the app ignores it where scanning is unavailable). */
  z.object({ type: z.literal('scan'), productId: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i) }),
  /** OC-37: the model preview page (`…/photo-model/preview`): its model stands on screen, or it cannot be shown (the app keeps the render). */
  z.object({ type: z.literal('photoModelPreview'), state: z.enum(['shown', 'failed']) }),
  /**
   * GENEL-09: a rendered PNG for the app's share sheet. `image/begin`, then after the app's `image/state` `ready` the bytes in order as `image/chunk`
   * (index 0, 1, ...): every part is exactly IMAGE_CHUNK_BYTES, only the last may be shorter. The page ends with `image/end`: `share` after `received`, or
   * `cancel` when it has given up. So the app never opens its share sheet after the page has said that it failed, also when the parts arrive late. Only to an app that set `shareImage` in `__KEYIF_HOST__`.
   */
  z.object({ type: z.literal('image/begin'), transferId: ImageTransferIdSchema, filename: z.string().regex(/^[a-z0-9-]{1,100}\.png$/), mimeType: z.literal('image/png'), totalBytes: z.number().int().min(1).max(MAX_IMAGE_BYTES) }),
  z.object({ type: z.literal('image/chunk'), transferId: ImageTransferIdSchema, index: z.number().int().nonnegative(), data: z.string().max(IMAGE_CHUNK_CHARS).regex(/^[A-Za-z0-9+/]+={0,2}$/) }),
  z.object({ type: z.literal('image/end'), transferId: ImageTransferIdSchema, action: z.enum(['share', 'cancel']) }),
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

/** Host messages larger than this (raw, before any JSON parse) are ignored. */
export const MAX_HOST_MESSAGE_CHARS = 32 * 1024;

/** Size of a raw message in characters (a string as it is; an object as its JSON). Unserialisable objects are infinitely large. */
function rawChars(raw: unknown): number {
  if (typeof raw === 'string') return raw.length;
  try {
    return (JSON.stringify(raw) ?? '').length;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function tooLarge(raw: unknown): boolean {
  return rawChars(raw) > MAX_HOST_MESSAGE_CHARS;
}

export function parseHostToWeb(raw: unknown): HostToWeb | null {
  if (tooLarge(raw)) return null;
  const result = HostToWebSchema.safeParse(decode(raw));
  return result.success ? result.data : null;
}

export function parseWebToHost(raw: unknown): WebToHost | null {
  if (rawChars(raw) > MAX_WEB_MESSAGE_CHARS) return null;
  const result = WebToHostSchema.safeParse(decode(raw));
  return result.success ? result.data : null;
}
