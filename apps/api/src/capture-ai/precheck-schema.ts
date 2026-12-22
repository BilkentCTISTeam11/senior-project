import {
  CAPTURE_COMPLEXITIES, CAPTURE_PRECHECK_PHOTO_SLOTS, CAPTURE_PRECHECK_CONDITION_CODES, CAPTURE_REFLECTIVE, CAPTURE_ROUTES, CAPTURE_SCAN_BLOCKERS,
} from '@keyif/scene-schema';
import { z } from 'zod';
import { providerSchema } from '../ai/provider-schema';

/**
 * OC-08c: the shape the pre-check answers in, as a structured output. Closed like the judge's (`judge-schema.ts`): every
 * object refuses unknown properties and requires all of its own, every choice is an enum of `@keyif/scene-schema`
 * (`captureAdvice.ts`), and "not readable" is null through an `anyOf`. The provider takes no numeric limits, so the range of
 * the ratio and the length of the lists are said in the prompt and enforced by the lenient parser (`precheck-answer.ts`).
 *
 * The model states what it sees. The route proposal a vendor gets, `USE_PHOTO_ROUTE`, `PHOTO_NOT_FRONTAL` and `CHECK_SIZE`
 * are code's (`precheck-rules.ts`) and are in no enum here.
 */
export const PRECHECK_SCHEMA_VERSION = 'precheck-schema-v1';

/** A photo that fits none of the photo slots (a detail of the room, a blurred frame, something else). */
export const PRECHECK_NO_SLOT = 'OTHER';

export const precheckAnswerShape = z.strictObject({
  route: z.enum(CAPTURE_ROUTES),
  complexity: z.enum(CAPTURE_COMPLEXITIES),
  reflective: z.enum(CAPTURE_REFLECTIVE),
  blockers: z.array(z.enum(CAPTURE_SCAN_BLOCKERS)),
  frontal: z.boolean(),
  frontRatio: z.number().nullable(),
  conditions: z.array(z.enum(CAPTURE_PRECHECK_CONDITION_CODES)),
  photoSlots: z.array(z.enum([...CAPTURE_PRECHECK_PHOTO_SLOTS, PRECHECK_NO_SLOT])),
});

/** What the model is asked to write. What is stored is `StoredPrecheck` (`precheck-answer.ts`). */
export type PrecheckAnswer = z.infer<typeof precheckAnswerShape>;

export const precheckProvider = providerSchema(precheckAnswerShape);

/** The JSON schema to pass as `schema` to `AiClient.generate` (feature `capture-precheck`). Deep-frozen. */
export const PRECHECK_SCHEMA = precheckProvider.schema as Readonly<Record<string, unknown>>;
