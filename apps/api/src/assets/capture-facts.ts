import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';

/**
 * OC-07 07e: what the phone shot, sent with a vendor's scan upload as one multipart text field `captureFacts` (a JSON
 * string). A closed shape: four numbers and a boolean, no personal data, no image data. Absent (an app before 07e) is
 * stored as NULL and read as unknown, never as "complete".
 *
 * `userCompletedScanPass`: at least one scan pass of the capture was completed. `scanPasses`: passes begun.
 *
 * OC-11 rule 34(a) device spike (docs/tasks/capture/OC-11-poses-spike.md): `schemaVersion: 2` is v1 plus the camera pose
 * of each kept evidence frame (`framePoses`, keyed by the evidence slot). Geometry only: numbers, never image content.
 * Sent only by a phone build made with EXPO_PUBLIC_OBJECT_CAPTURE_POSES=1. Stored in the same JSON column.
 */
const v1Fields = {
  userCompletedScanPass: z.boolean(),
  shotsTaken: z.number().int().min(0).max(10_000),
  scanPasses: z.number().int().min(1).max(100),
  completedScanPasses: z.number().int().min(0).max(100),
};
const consistent = (facts: { completedScanPasses: number; scanPasses: number; userCompletedScanPass: boolean }) =>
  facts.completedScanPasses <= facts.scanPasses && (facts.completedScanPasses > 0) === facts.userCompletedScanPass;

export const captureFactsV1Schema = z.object({ schemaVersion: z.literal(1), ...v1Fields }).strict().refine(consistent);

/** The scan's evidence slots that can carry a pose (`Evidence/00.jpg`…`09.jpg`; close-ups 10 and 11 never do). */
export const FRAME_POSES_MAX = 10;
const edge = z.number().int().min(1).max(20_000);
const finite = (limit: number) => z.number().finite().min(-limit).max(limit);
const matrix = z.array(finite(10_000)).length(16);

export const framePoseSchema = z.object({
  frame: z.number().int().min(0).max(FRAME_POSES_MAX - 1),
  /** The capture image as stored (before its EXIF orientation) and that orientation. */
  image: z.object({ width: edge, height: edge, orientation: z.number().int().min(1).max(8) }).strict().optional(),
  /** The evidence JPEG as sent: upright and downscaled. */
  evidenceFrame: z.object({ width: edge, height: edge }).strict().optional(),
  /** The reconstruction's estimated camera pose: translation, rotation as a quaternion [x, y, z, w]. */
  pose: z.object({ translation: z.array(finite(1_000)).length(3), rotation: z.array(finite(1.001)).length(4) }).strict().optional(),
  /** [fx, fy, cx, cy] in the stored image's pixels. */
  intrinsics: z.array(z.number().finite().positive().max(100_000)).length(4).optional(),
  intrinsicsSource: z.enum(['pose', 'capture']).optional(),
  /** ARKit's camera transform the capture stored in the image, column-major. */
  captureTransform: matrix.optional(),
  /** The capture's bounding box transform, column-major. */
  captureBoundingBox: matrix.optional(),
}).strict().refine((pose) => (pose.intrinsics === undefined) === (pose.intrinsicsSource === undefined));
export type FramePose = z.infer<typeof framePoseSchema>;

export const captureFactsV2Schema = z.object({
  schemaVersion: z.literal(2),
  ...v1Fields,
  /** OK: the reconstruction returned poses; FAILED: its poses request failed; MISSING: it ended without them. */
  framePosesStatus: z.enum(['OK', 'FAILED', 'MISSING']),
  framePoses: z.array(framePoseSchema).max(FRAME_POSES_MAX),
}).strict().refine(consistent)
  .refine((facts) => new Set(facts.framePoses.map((pose) => pose.frame)).size === facts.framePoses.length);

export const captureFactsSchema = z.union([captureFactsV1Schema, captureFactsV2Schema]);
export type CaptureFacts = z.infer<typeof captureFactsSchema>;

/** v1 is about 120 characters; a full v2 set of ten frames about 7,000. Anything longer is not the shape above. */
export const CAPTURE_FACTS_MAX_CHARS = 16_384;

/**
 * The upload's field: undefined when it is absent; the facts when they parse; otherwise a 400 `CAPTURE_FACTS_INVALID`
 * (the phone checks the same shape before sending, so a malformed field is a bug, not a vendor's mistake).
 */
export function parseCaptureFacts(raw: unknown): CaptureFacts | undefined {
  if (raw === undefined) return undefined;
  const invalid = () => new BadRequestException({ code: 'CAPTURE_FACTS_INVALID', message: 'The capture facts sent with the model are not valid.' });
  if (typeof raw !== 'string' || raw.length > CAPTURE_FACTS_MAX_CHARS) throw invalid();
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw invalid(); }
  const parsed = captureFactsSchema.safeParse(value);
  if (!parsed.success) throw invalid();
  return parsed.data;
}
