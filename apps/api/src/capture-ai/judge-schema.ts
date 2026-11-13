import { z } from 'zod';
import { providerSchema } from '../ai/provider-schema';
import { JUDGE_ADVICE_CODES, JUDGE_ADVICE_PARTS, JUDGE_FLAW_CODES, JUDGE_SEVERITIES, JUDGE_VIEWS } from './codes';

/**
 * OC-08: the shape the capture judge answers in, as a structured output. It is closed: every object refuses unknown
 * properties and requires all of its own, every choice is an enum from `codes.ts`, and "no part" is null through an
 * `anyOf`. The provider takes no numeric or length limits (`provider-schema.ts` strips them), so the range of a score,
 * the length of the note and the number of flaws are said in the prompt and enforced by the lenient parser
 * (`judge-answer.ts`), not here.
 */
export const JUDGE_SCHEMA_VERSION = 'judge-schema-v1';

const points = z.number().int();

export const judgeAnswerShape = z.strictObject({
  score: points,
  layout: points,
  detail: points,
  materials: points,
  flaws: z.array(z.strictObject({ code: z.enum(JUDGE_FLAW_CODES), view: z.enum(JUDGE_VIEWS), severity: z.enum(JUDGE_SEVERITIES) })),
  advice: z.array(z.strictObject({ code: z.enum(JUDGE_ADVICE_CODES), part: z.enum(JUDGE_ADVICE_PARTS).nullable() })),
  noteTr: z.string(),
});

/** What the model is asked to write. What is stored is `StoredJudgement` (`judge-answer.ts`). */
export type JudgeAnswer = z.infer<typeof judgeAnswerShape>;

/** Converted by the one converter every structured output of the API goes through, so it meets the same limits. */
export const judgeProvider = providerSchema(judgeAnswerShape);

/** The JSON schema to pass as `schema` to `AiClient.generate` (feature `capture-judge`). Deep-frozen. */
export const JUDGE_SCHEMA = judgeProvider.schema as Readonly<Record<string, unknown>>;
