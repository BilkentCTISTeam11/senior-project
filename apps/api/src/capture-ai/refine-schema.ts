import { z } from 'zod';
import { providerSchema } from '../ai/provider-schema';
import { JUDGE_FLAW_CODES, JUDGE_SEVERITIES, JUDGE_VIEWS } from './codes';

/**
 * OC-11 slice 2a (R5): the refinement layer's one call, INSPECT, answers in this closed shape: it judges the current candidate
 * and locates each fault on the candidate's renders. Every object refuses unknown keys and requires all of its own; every
 * choice is an enum; there is no text field, no coordinate in 3D, no colour. The provider takes no numeric or length limits
 * (`provider-schema.ts` strips them), so the ranges (score 0..100, box fractions, at most 8 findings, 1..3 regions, 0..3 frames,
 * ids f1..f8) are said in the prompt and enforced by `refineAnswerOf`, which refuses an answer that breaks one.
 *
 * Deviations from R5.2, all to fit the provider's limits or remove what nothing reads: a region's box is four named numbers
 * (`x0`, `y0`, `x1`, `y1`) instead of a four-item array; there is no `schema` field (the version is the prompt's, stored with
 * the step). No union and no optional property: the schema has 0 of the 16 unions the provider admits.
 */
/** v2 (slice 3): every finding also names the material the cited photos show at its part (`material`). */
export const REFINE_SCHEMA_VERSION = 'refine-inspect-v2';

export const REFINE_PRODUCT_KINDS = ['CANTILEVER_CHAIR', 'FOUR_LEG_CHAIR', 'TABLE', 'OTHER'] as const;
export const REFINE_PARTS = ['FLOOR', 'WALL', 'DEBRIS', 'LEG', 'SLED_RUNNER', 'CANTILEVER_TUBE', 'STRETCHER', 'RAIL', 'ARM_TUBE', 'SEAT', 'BACK', 'ARM', 'TOP', 'PANEL', 'OTHER'] as const;
export const REFINE_SHAPES = ['ROUND_TUBE', 'SQUARE_TUBE', 'FLAT', 'SOFT', 'OTHER'] as const;
export const REFINE_ACTIONS = ['REMOVE_SURROUNDINGS', 'REMOVE_PIECE', 'CLOSE_OPENING', 'CAP_TUBE_END', 'SMOOTH', 'FLATTEN', 'REMOVE_MEMBRANE', 'REPLACE_PART', 'NONE'] as const;
export const REFINE_CONFIDENCE = ['HIGH', 'MEDIUM', 'LOW'] as const;
export const REFINE_VERDICTS = ['FIXED', 'NOT_FIXED', 'WORSE'] as const;
/**
 * Slice 3 (rules 33 b, 34 b): the material the cited photos show at a finding's part, from our list. Only CHROME decides
 * anything yet: a replaced tube then takes `metal_chrome` from the material list instead of the scan's own colour (a scanned
 * chrome texture is mottled reflections). Required on every finding (the schema has no optional property); UNKNOWN when the
 * photos do not show it.
 */
export const REFINE_MATERIALS = ['CHROME', 'BRUSHED_METAL', 'PAINTED_METAL', 'WOOD', 'PLASTIC', 'FABRIC', 'LEATHER', 'UNKNOWN'] as const;
export type RefineMaterial = (typeof REFINE_MATERIALS)[number];

export type RefinePart = (typeof REFINE_PARTS)[number];
export type RefineShape = (typeof REFINE_SHAPES)[number];
export type RefineAction = (typeof REFINE_ACTIONS)[number];
export type RefineConfidence = (typeof REFINE_CONFIDENCE)[number];
export type RefineVerdict = (typeof REFINE_VERDICTS)[number];

export const REFINE_MAX_FINDINGS = 8;
export const REFINE_MAX_REGIONS = 3;
export const REFINE_MAX_FRAMES = 3;

/** With only T1 on, the answer is slice 2a's (`refine-inspect-v1`, no material): T1-only calls are unchanged. */
export const REFINE_SCHEMA_VERSION_T1 = 'refine-inspect-v1';

const fraction = z.number();
const findingFields = {
  id: z.string(),
  code: z.enum(JUDGE_FLAW_CODES),
  severity: z.enum(JUDGE_SEVERITIES),
  part: z.enum(REFINE_PARTS),
  shape: z.enum(REFINE_SHAPES),
  regions: z.array(z.strictObject({ view: z.enum(JUDGE_VIEWS), x0: fraction, y0: fraction, x1: fraction, y1: fraction })),
  frames: z.array(z.number().int()),
  action: z.enum(REFINE_ACTIONS),
  confidence: z.enum(REFINE_CONFIDENCE),
};
/** v1 (T1 only, slice 2a). */
export const refineAnswerShapeT1 = z.strictObject({
  score: z.number().int(),
  productKind: z.enum(REFINE_PRODUCT_KINDS),
  findings: z.array(z.strictObject(findingFields)),
  previous: z.array(z.strictObject({ op: z.string(), verdict: z.enum(REFINE_VERDICTS) })),
});
/** v2 (T1 and T3): the material on every finding and on every verdict (the replaced part's, UNKNOWN for other operations). */
export const refineAnswerShape = z.strictObject({
  score: z.number().int(),
  productKind: z.enum(REFINE_PRODUCT_KINDS),
  findings: z.array(z.strictObject({ ...findingFields, material: z.enum(REFINE_MATERIALS) })),
  previous: z.array(z.strictObject({ op: z.string(), verdict: z.enum(REFINE_VERDICTS), material: z.enum(REFINE_MATERIALS) })),
});
type AnswerV2 = z.infer<typeof refineAnswerShape>;
/** A finding as stored: `material` only in v2 answers. */
export type RefineFinding = Omit<AnswerV2['findings'][number], 'material'> & { material?: RefineMaterial };
export type RefineAnswer = Omit<AnswerV2, 'findings' | 'previous'> & {
  findings: RefineFinding[];
  previous: { op: string; verdict: RefineVerdict; material?: RefineMaterial }[];
};

export const refineProvider = providerSchema(refineAnswerShape);
export const refineProviderT1 = providerSchema(refineAnswerShapeT1);
/** The JSON schema passed as `schema` to `AiClient.generate` (feature `capture-refine`). Deep-frozen. T3 on: v2. */
export const REFINE_SCHEMA = refineProvider.schema as Readonly<Record<string, unknown>>;
/** T1 only: v1, slice 2a's. */
export const REFINE_SCHEMA_T1 = refineProviderT1.schema as Readonly<Record<string, unknown>>;

const inUnit = (v: number) => Number.isFinite(v) && v >= 0 && v <= 1;

/**
 * The answer as stored and planned from: lenient, as the judge's parser (`judge-answer.ts`), so a paid answer is not lost
 * to one bad item. Undefined only when the shape does not parse or the score is outside 0..100 (the client then books the
 * call as `invalid_output`). Otherwise what breaks a range is dropped, never guessed at:
 *  - a region whose box is not inside 0..1 or not ordered; a finding left without a region; regions after the third;
 *  - a cited frame outside 1..`frameCount`, a repeated one, frames after the third;
 *  - findings after the eighth; the rest are renumbered f1, f2, ... in their order;
 *  - a verdict for an operation that was not listed (`ops`), or a second verdict for one.
 */
export function refineAnswerOf(json: unknown, context: { frameCount: number; ops: readonly string[]; t1Only?: boolean }): RefineAnswer | undefined {
  const parsed = (context.t1Only ? refineAnswerShapeT1 : refineAnswerShape).safeParse(json);
  if (!parsed.success) return undefined;
  const answer = parsed.data as RefineAnswer;
  if (answer.score < 0 || answer.score > 100) return undefined;
  const findings: RefineFinding[] = [];
  for (const finding of answer.findings) {
    if (findings.length >= REFINE_MAX_FINDINGS) break;
    const regions = finding.regions.filter((r) => [r.x0, r.y0, r.x1, r.y1].every(inUnit) && r.x0 < r.x1 && r.y0 < r.y1).slice(0, REFINE_MAX_REGIONS);
    if (regions.length === 0) continue;
    const frames = [...new Set(finding.frames.filter((f) => Number.isInteger(f) && f >= 1 && f <= context.frameCount))].slice(0, REFINE_MAX_FRAMES);
    findings.push({ ...finding, id: `f${findings.length + 1}`, regions, frames });
  }
  const previous: RefineAnswer['previous'] = [];
  for (const verdict of answer.previous) {
    if (context.ops.includes(verdict.op) && !previous.some((p) => p.op === verdict.op)) previous.push(verdict);
  }
  return { ...answer, findings, previous };
}
