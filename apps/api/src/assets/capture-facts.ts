import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';

/**
 * OC-07 07e: what the phone shot, sent with a vendor's scan upload as one multipart text field `captureFacts` (a JSON
 * string). A closed shape: four numbers and a boolean, no personal data, no image data. Absent (an app before 07e) is
 * stored as NULL and read as unknown, never as "complete".
 *
 * `userCompletedScanPass`: at least one scan pass of the capture was completed. `scanPasses`: passes begun.
 */
export const captureFactsSchema = z.object({
  schemaVersion: z.literal(1),
  userCompletedScanPass: z.boolean(),
  shotsTaken: z.number().int().min(0).max(10_000),
  scanPasses: z.number().int().min(1).max(100),
  completedScanPasses: z.number().int().min(0).max(100),
}).strict().refine((facts) => facts.completedScanPasses <= facts.scanPasses
  && (facts.completedScanPasses > 0) === facts.userCompletedScanPass);
export type CaptureFacts = z.infer<typeof captureFactsSchema>;

/** The field is short; anything longer is not the shape above. */
export const CAPTURE_FACTS_MAX_CHARS = 512;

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
