import { CAPTURE_ADVICE_PARTS } from '@keyif/scene-schema';
import { z } from 'zod';
import { providerSchema } from '../ai/provider-schema';

/**
 * OC-08d: the shape the leave check answers in, as a structured output. Closed like the pre-check's (`precheck-schema.ts`):
 * every object refuses unknown properties and requires all of its own, every choice is an enum. The provider takes no numeric
 * limits, so "at most 2 close-ups" is said in the prompt and enforced by the lenient parser (`leave-check-rules.ts`).
 *
 * The model states what it sees in the frames. The advice a vendor gets is code's (`leaveCheckAdvice`); no advice code is an
 * enum here except the three conditions, which are the vendor's sentences as they stand.
 */
export const LEAVE_CHECK_SCHEMA_VERSION = 'leave-schema-v1';

/** The sides of a product, relative to its own front, that a shoot should show. */
export const LEAVE_CHECK_SIDES = ['FRONT', 'BACK', 'LEFT', 'RIGHT'] as const;
export type LeaveCheckSide = (typeof LEAVE_CHECK_SIDES)[number];

/** How many of the frames are too blurred to read the surfaces. */
export const LEAVE_CHECK_BLUR = ['NONE', 'SOME', 'MOST'] as const;
export type LeaveCheckBlur = (typeof LEAVE_CHECK_BLUR)[number];

/**
 * The pre-check conditions whose approved sentences are true of a shoot's frames (OC-08 §3a). `LEFT_SIDE_DARK` and
 * `RIGHT_SIDE_DARK` say "in the image", which means nothing over frames taken from all round; `AGAINST_WALL_USE_FIXED_MODE` is
 * advice for before a shoot.
 */
export const LEAVE_CHECK_CONDITIONS = ['MORE_LIGHT', 'CLEAR_SURROUNDINGS', 'REMOVE_ITEMS_ON_PRODUCT'] as const;
export type LeaveCheckCondition = (typeof LEAVE_CHECK_CONDITIONS)[number];

/** At most this many close-ups are asked for: the phone keeps two frame slots for them (`10.jpg`, `11.jpg`, OC-06c-1). */
export const LEAVE_CHECK_MAX_CLOSEUPS = 2;

export const leaveCheckAnswerShape = z.strictObject({
  productSeen: z.boolean(),
  sidesMissing: z.array(z.enum(LEAVE_CHECK_SIDES)),
  blur: z.enum(LEAVE_CHECK_BLUR),
  closeups: z.array(z.enum(CAPTURE_ADVICE_PARTS)),
  conditions: z.array(z.enum(LEAVE_CHECK_CONDITIONS)),
  againstWall: z.boolean(),
});

export type LeaveCheckAnswer = z.infer<typeof leaveCheckAnswerShape>;

export const leaveCheckProvider = providerSchema(leaveCheckAnswerShape);

/** The JSON schema to pass as `schema` to `AiClient.generate` (feature `capture-precheck`). Deep-frozen. */
export const LEAVE_CHECK_SCHEMA = leaveCheckProvider.schema as Readonly<Record<string, unknown>>;
