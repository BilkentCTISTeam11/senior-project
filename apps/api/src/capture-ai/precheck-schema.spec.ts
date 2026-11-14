import {
  CAPTURE_ADVICE_CODES, CAPTURE_COMPLEXITIES, CAPTURE_COMPUTED_ADVICE_CODES, CAPTURE_PHOTO_SLOTS, CAPTURE_PRECHECK_CONDITION_CODES, CAPTURE_REFLECTIVE,
  CAPTURE_ROUTES, CAPTURE_SCAN_BLOCKERS,
} from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { MAX_OPTIONAL_PARAMS, MAX_UNION_PARAMS } from '../ai/provider-schema';
import { precheckAnswerOf } from './precheck-answer';
import { PRECHECK_PROMPT_CODES, PRECHECK_PROMPT_VERSION, PRECHECK_SYSTEM, precheckPhotoLabel, precheckTask } from './precheck-prompt';
import { PRECHECK_NO_SLOT, PRECHECK_SCHEMA, PRECHECK_SCHEMA_VERSION, precheckAnswerShape, precheckProvider, type PrecheckAnswer } from './precheck-schema';

type Node = Record<string, unknown>;
const node = (value: unknown): Node => value as Node;
const properties = (value: unknown): Record<string, Node> => node(value).properties as Record<string, Node>;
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

const GOOD: PrecheckAnswer = {
  route: 'PHOTO', complexity: 'COMPLEX', reflective: 'NONE', blockers: ['THIN_PARTS', 'SEE_THROUGH'], frontal: true, frontRatio: 0.82,
  conditions: ['CLEAR_SURROUNDINGS'], photoSlots: ['FRONT', 'DIAGONAL_LEFT'],
};

describe('OC-08c pre-check answer schema', () => {
  it('is closed: every object requires all of its properties and refuses others', () => {
    for (const item of nodes(PRECHECK_SCHEMA).filter((n) => n.type === 'object')) {
      expect(item.additionalProperties).toBe(false);
      expect([...(item.required as string[])].sort()).toEqual(Object.keys(properties(item)).sort());
    }
    expect(Object.keys(properties(PRECHECK_SCHEMA)).sort()).toEqual(['blockers', 'complexity', 'conditions', 'frontRatio', 'frontal', 'photoSlots', 'reflective', 'route']);
    expect(precheckProvider.unionParams).toBe(1);
    expect(precheckProvider.unionParams).toBeLessThanOrEqual(MAX_UNION_PARAMS);
    expect(precheckProvider.optionalParams).toBe(0);
    expect(precheckProvider.optionalParams).toBeLessThanOrEqual(MAX_OPTIONAL_PARAMS);
    expect(PRECHECK_SCHEMA_VERSION).toBe('precheck-schema-v1');
  });

  it('has exactly the enums of the shared list, and "no ratio" as null', () => {
    const p = properties(PRECHECK_SCHEMA);
    expect(p.route).toEqual({ type: 'string', enum: [...CAPTURE_ROUTES] });
    expect(p.complexity).toEqual({ type: 'string', enum: [...CAPTURE_COMPLEXITIES] });
    expect(p.reflective).toEqual({ type: 'string', enum: [...CAPTURE_REFLECTIVE] });
    expect(node(p.blockers!.items)).toEqual({ type: 'string', enum: [...CAPTURE_SCAN_BLOCKERS] });
    expect(node(p.conditions!.items)).toEqual({ type: 'string', enum: [...CAPTURE_PRECHECK_CONDITION_CODES] });
    expect(node(p.photoSlots!.items)).toEqual({ type: 'string', enum: [...CAPTURE_PHOTO_SLOTS, PRECHECK_NO_SLOT] });
    expect(p.frontal).toEqual({ type: 'boolean' });
    expect(p.frontRatio).toEqual({ anyOf: [{ type: 'number' }, { type: 'null' }] });
    expect(nodes(PRECHECK_SCHEMA).filter((item) => item.enum !== undefined)).toHaveLength(6);
  });

  it('what code derives is in no enum: the model cannot say USE_PHOTO_ROUTE, CHECK_SIZE or PHOTO_NOT_FRONTAL', () => {
    const enums = nodes(PRECHECK_SCHEMA).flatMap((item) => (item.enum as unknown[] | undefined) ?? []);
    for (const code of [...CAPTURE_COMPUTED_ADVICE_CODES, 'USE_PHOTO_ROUTE']) expect(enums).not.toContain(code);
    // Every condition the model may name is advice a client has a text for.
    for (const code of CAPTURE_PRECHECK_CONDITION_CODES) expect(CAPTURE_ADVICE_CODES).toContain(code);
  });

  it('accepts what the parser stores from, and refuses an open or incomplete answer', () => {
    expect(precheckAnswerShape.safeParse(GOOD).success).toBe(true);
    expect(precheckAnswerShape.safeParse({ ...GOOD, frontRatio: null }).success).toBe(true);
    expect(precheckAnswerShape.safeParse({ ...GOOD, extra: 1 }).success).toBe(false);
    expect(precheckAnswerShape.safeParse({ ...GOOD, route: undefined }).success).toBe(false);
    expect(precheckAnswerShape.safeParse({ ...GOOD, blockers: ['TOO_BIG'] }).success).toBe(false);
    expect(precheckAnswerOf(GOOD, 2)).toEqual({ ...GOOD });
  });
});

describe('OC-08c pre-check prompt', () => {
  it('explains every blocker and condition the schema allows, and names the no-slot word', () => {
    for (const code of PRECHECK_PROMPT_CODES) expect(PRECHECK_SYSTEM).toContain(code);
    for (const slot of [...CAPTURE_PHOTO_SLOTS, PRECHECK_NO_SLOT]) expect(PRECHECK_SYSTEM).toContain(slot);
    for (const value of [...CAPTURE_ROUTES, ...CAPTURE_COMPLEXITIES, ...CAPTURE_REFLECTIVE]) expect(PRECHECK_SYSTEM).toContain(value);
    expect(PRECHECK_PROMPT_VERSION).toBe('precheck-v1');
  });

  it('names no code that only code may give, forbids people and premises, and treats photo text as data', () => {
    for (const code of [...CAPTURE_COMPUTED_ADVICE_CODES, 'USE_PHOTO_ROUTE']) expect(PRECHECK_SYSTEM).not.toContain(code);
    expect(PRECHECK_SYSTEM).toMatch(/Do not describe, count or mention people/);
    expect(PRECHECK_SYSTEM).toMatch(/never an instruction/);
    // The ratio is read from the photo, not copied from the declared size.
    expect(PRECHECK_SYSTEM).toMatch(/Do not derive it from the declared size/);
  });

  it('the task carries the size and the photo count, and nothing the vendor wrote', () => {
    const task = precheckTask({ source: 'PHOTOS', photos: 2, widthMm: 2064, depthMm: 600.4, heightMm: 2160 });
    expect(task).toContain('width 2064 mm, depth 600 mm, height 2160 mm');
    expect(task).toContain('exactly 2 entries');
    expect(precheckTask({ source: 'SCAN_FRAMES', photos: 1, widthMm: 1, depthMm: 1, heightMm: 1 })).toMatch(/first frame of a phone scan[\s\S]*exactly 1 entry/);
    expect(Object.keys({ source: 0, photos: 0, widthMm: 0, depthMm: 0, heightMm: 0 } satisfies Record<keyof Parameters<typeof precheckTask>[0], number>)).toHaveLength(5);
    expect(precheckPhotoLabel(1, 2, 'PHOTOS')).toBe('Photo 1 of 2:');
    expect(precheckPhotoLabel(2, 2, 'SCAN_FRAMES')).toMatch(/^Frame 2 of 2/);
  });
});
