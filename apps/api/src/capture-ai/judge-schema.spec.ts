import * as shared from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { MAX_OPTIONAL_PARAMS, MAX_UNION_PARAMS, providerSchema } from '../ai/provider-schema';
import { JUDGE_ADVICE_CODES, JUDGE_ADVICE_PARTS, JUDGE_FLAW_CODES, JUDGE_SEVERITIES, JUDGE_VIEWS } from './codes';
import { judgeAnswerOf } from './judge-answer';
import { JUDGE_SCHEMA, judgeAnswerShape, judgeProvider, type JudgeAnswer } from './judge-schema';

type Node = Record<string, unknown>;
const node = (value: unknown): Node => value as Node;
const properties = (value: unknown): Record<string, Node> => node(value).properties as Record<string, Node>;

/** Every schema node, depth first. */
function nodes(value: unknown, out: Node[] = []): Node[] {
  if (Array.isArray(value)) value.forEach((item) => nodes(item, out));
  else if (typeof value === 'object' && value !== null) {
    out.push(node(value));
    for (const child of Object.values(properties(value) ?? {})) nodes(child, out);
    nodes(node(value).items, out);
    nodes(node(value).anyOf, out);
  }
  return out;
}

const GOOD: JudgeAnswer = {
  score: 74, layout: 80, detail: 62, materials: 70,
  flaws: [{ code: 'MELTED_SURFACE', view: 'top', severity: 'major' }],
  advice: [{ code: 'ADD_CLOSEUP', part: 'HANDLE' }, { code: 'RESHOOT_SLOWER', part: null }],
  noteTr: 'Ön yüz ve yanlar ürüne benziyor. Üst yüzey erimiş görünüyor.',
};

describe('OC-08 judge answer schema', () => {
  it('passes the converter every structured output of the API goes through, without a union or an optional property to spare', () => {
    // The same call `judge-schema.ts` makes: it throws on any keyword the provider was not measured to take.
    const converted = providerSchema(judgeAnswerShape);
    expect(converted.schema).toEqual(JUDGE_SCHEMA);
    expect(judgeProvider.optionalParams).toBe(0);
    // The only union is the nullable `part`.
    expect(judgeProvider.unionParams).toBe(1);
    expect(judgeProvider.unionParams).toBeLessThanOrEqual(MAX_UNION_PARAMS);
    expect(judgeProvider.optionalParams).toBeLessThanOrEqual(MAX_OPTIONAL_PARAMS);
    expect(Object.isFrozen(JUDGE_SCHEMA)).toBe(true);
    // `AiClient` takes the schema as plain JSON.
    expect(JSON.parse(JSON.stringify(JUDGE_SCHEMA))).toEqual(JUDGE_SCHEMA);
  });

  it('is closed: every object refuses unknown properties and requires all of its own', () => {
    const objects = nodes(JUDGE_SCHEMA).filter((item) => item.type === 'object');
    expect(objects).toHaveLength(3);
    for (const object of objects) {
      expect(object.additionalProperties).toBe(false);
      expect(object.required).toEqual(Object.keys(properties(object)));
    }
    expect(JUDGE_SCHEMA.required).toEqual(['score', 'layout', 'detail', 'materials', 'flaws', 'advice', 'noteTr']);
  });

  it('carries nothing the provider rejects: no numeric, length or count limit, no description', () => {
    const json = JSON.stringify(JUDGE_SCHEMA);
    for (const key of ['$schema', 'minimum', 'maximum', 'minItems', 'maxItems', 'minLength', 'maxLength', 'pattern', 'oneOf', 'description', 'default']) {
      expect(json).not.toContain(`"${key}"`);
    }
    for (const name of ['score', 'layout', 'detail', 'materials']) expect(properties(JUDGE_SCHEMA)[name]).toEqual({ type: 'integer' });
    expect(properties(JUDGE_SCHEMA).noteTr).toEqual({ type: 'string' });
  });

  it('has exactly the enums of codes.ts, with "no part" as null through anyOf', () => {
    const flaw = properties(properties(JUDGE_SCHEMA).flaws!.items);
    expect(flaw.code).toEqual({ type: 'string', enum: [...JUDGE_FLAW_CODES] });
    expect(flaw.view).toEqual({ type: 'string', enum: [...JUDGE_VIEWS] });
    expect(flaw.severity).toEqual({ type: 'string', enum: [...JUDGE_SEVERITIES] });
    const advice = properties(properties(JUDGE_SCHEMA).advice!.items);
    expect(advice.code).toEqual({ type: 'string', enum: [...JUDGE_ADVICE_CODES] });
    expect(advice.part).toEqual({ anyOf: [{ type: 'string', enum: [...JUDGE_ADVICE_PARTS] }, { type: 'null' }] });
    // No enum anywhere else, so no code can exist outside codes.ts.
    expect(nodes(JUDGE_SCHEMA).filter((item) => item.enum !== undefined)).toHaveLength(5);
  });

  it('lists the codes OC-08 rev 2 names, each once', () => {
    expect(JUDGE_FLAW_CODES).toEqual(['HOLE', 'MELTED_SURFACE', 'LEFTOVER_PIECE', 'SURROUNDINGS_FUSED', 'BLURRY_TEXTURE', 'BAKED_HIGHLIGHT', 'BAKED_SHADOW', 'COLOUR_CAST', 'DARK_SIDE', 'MISSING_PART', 'WRONG_PROPORTION', 'OPEN_BACK_VISIBLE']);
    expect(JUDGE_ADVICE_CODES).toEqual(['RESHOOT_MORE_LIGHT', 'RESHOOT_SOFTER_LIGHT', 'RESHOOT_SIDE_PASS', 'RESHOOT_SLOWER', 'RESHOOT_CLEAR_SURROUNDINGS', 'REMOVE_ITEMS_ON_PRODUCT', 'ADD_CLOSEUP', 'USE_PHOTO_ROUTE']);
    expect(JUDGE_ADVICE_PARTS).toEqual(['HANDLE', 'LEG', 'EDGE', 'SURFACE', 'BACK', 'TOP', 'FRONT']);
    expect(JUDGE_VIEWS).toEqual(['front', 'back', 'left', 'right', 'top', 'bottom']);
    for (const list of [JUDGE_FLAW_CODES, JUDGE_ADVICE_CODES, JUDGE_ADVICE_PARTS, JUDGE_VIEWS, JUDGE_SEVERITIES]) expect(new Set<string>(list).size).toBe(list.length);
    // The size check is code's, not the model's.
    expect(JUDGE_ADVICE_CODES).not.toContain('CHECK_SIZE');
  });

  it('08b-2: the lists are the shared package\'s, and what code computes is in no enum of the model\'s answer', () => {
    expect(JUDGE_FLAW_CODES).toBe(shared.CAPTURE_FLAW_CODES);
    expect(JUDGE_ADVICE_CODES).toBe(shared.CAPTURE_JUDGE_ADVICE_CODES);
    expect(JUDGE_ADVICE_PARTS).toBe(shared.CAPTURE_ADVICE_PARTS);
    expect(JUDGE_VIEWS).toBe(shared.CAPTURE_REVIEW_VIEWS);
    expect(JUDGE_SEVERITIES).toBe(shared.CAPTURE_FLAW_SEVERITIES);
    // Every code the judge may store is one a client must translate.
    for (const code of JUDGE_ADVICE_CODES) expect(shared.CAPTURE_ADVICE_CODES).toContain(code);
    const enums = nodes(JUDGE_SCHEMA).flatMap((item) => (item.enum as unknown[] | undefined) ?? []);
    for (const code of shared.CAPTURE_COMPUTED_ADVICE_CODES) expect(enums).not.toContain(code);
    // OC-07 07e: the closed-side flag's code is the worker's record's, never the judge's.
    for (const code of shared.CAPTURE_CLOSED_SIDE_ADVICE_CODES) expect(enums).not.toContain(code);
    for (const band of shared.CAPTURE_REVIEW_BANDS) expect(enums).not.toContain(band);
    // What the parser stores is what a client's reader keeps, entry for entry.
    const stored = judgeAnswerOf(GOOD)!.advice;
    expect(shared.captureAdviceListOf(JSON.parse(JSON.stringify(stored)))).toEqual(stored);
  });

  it('accepts what the parser stores from, and refuses an open or incomplete answer', () => {
    expect(judgeAnswerShape.safeParse(GOOD).success).toBe(true);
    expect(judgeAnswerShape.safeParse({ ...GOOD, extra: 1 }).success).toBe(false);
    expect(judgeAnswerShape.safeParse({ ...GOOD, noteTr: undefined }).success).toBe(false);
    expect(judgeAnswerShape.safeParse({ ...GOOD, flaws: [{ code: 'DUSTY', view: 'top', severity: 'major' }] }).success).toBe(false);
    expect(judgeAnswerShape.safeParse({ ...GOOD, advice: [{ code: 'ADD_CLOSEUP' }] }).success).toBe(false);
    // A schema-valid answer comes out of the lenient parser with nothing lost.
    expect(judgeAnswerOf(GOOD)).toEqual({
      score: 74, layout: 80, detail: 62, materials: 70,
      flaws: GOOD.flaws,
      advice: [{ code: 'ADD_CLOSEUP', params: { part: 'HANDLE' } }, { code: 'RESHOOT_SLOWER', params: {} }],
      noteTr: GOOD.noteTr,
    });
  });
});
