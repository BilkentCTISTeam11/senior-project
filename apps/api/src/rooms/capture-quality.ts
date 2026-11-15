import { CaptureQualitySchema, type CaptureQuality } from '@keyif/scene-schema';

/**
 * M9-7b S2: the capture quality of one captured object as the server keeps it. Only a DETECTOR box that the user has not corrected on the phone keeps it (a corrected box's
 * size and type are the user's), and only a well-formed v1 value: anything else (a future version, a malformed member, a value on a RoomPlan or manual object) is
 * dropped silently. The API never answers 400 because of it. Pure.
 */
export function sanitiseCaptureQuality<T extends { source?: string; userCorrected?: boolean; captureQuality?: unknown }>(object: T): Omit<T, 'captureQuality'> & { captureQuality?: CaptureQuality } {
  const { captureQuality, ...rest } = object;
  if (captureQuality === undefined || object.source !== 'DETECTOR' || object.userCorrected === true) return rest;
  const parsed = CaptureQualitySchema.safeParse(captureQuality);
  return parsed.success ? { ...rest, captureQuality: parsed.data } : rest;
}
