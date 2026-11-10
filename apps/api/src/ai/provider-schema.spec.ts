import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { MAX_OPTIONAL_PARAMS, MAX_UNION_PARAMS, ProviderSchemaError, providerSchema } from './provider-schema';

const ALLOWED = new Set(['type', 'enum', 'const', 'properties', 'required', 'additionalProperties', 'items', 'anyOf', 'maxLength']);

function visit(node: unknown, fn: (n: Record<string, unknown>) => void): void {
  if (Array.isArray(node)) return node.forEach((n) => visit(n, fn));
  if (typeof node !== 'object' || node === null) return;
  const n = node as Record<string, unknown>;
  fn(n);
  for (const key of ['properties']) for (const v of Object.values((n[key] ?? {}) as object)) visit(v, fn);
  visit(n.items, fn);
  visit(n.anyOf, fn);
}

const nullableFields = (count: number) =>
  z.object(Object.fromEntries(Array.from({ length: count }, (_, i) => [`f${i}`, z.string().nullable()]))).strict();

describe('providerSchema', () => {
  it('strips bounds the provider rejects while zod still enforces them', () => {
    const zod = z.object({
      n: z.number().int().min(1).max(5),
      f: z.number().min(0).max(1),
      list: z.array(z.string().regex(/^a/)).min(1).max(3),
      text: z.string().min(1).max(20),
    }).strict();
    const { schema } = providerSchema(zod);
    const json = JSON.stringify(schema);
    for (const key of ['$schema', 'minimum', 'maximum', 'minItems', 'maxItems', 'pattern', 'minLength']) expect(json).not.toContain(`"${key}"`);
    expect(schema).toMatchObject({ properties: { text: { type: 'string', maxLength: 20 } } });
    expect(zod.safeParse({ n: 9, f: 0.5, list: ['a'], text: 'x' }).success).toBe(false);
    expect(zod.safeParse({ n: 3, f: 2, list: ['a'], text: 'x' }).success).toBe(false);
    expect(zod.safeParse({ n: 3, f: 0.5, list: [], text: 'x' }).success).toBe(false);
    expect(zod.safeParse({ n: 3, f: 0.5, list: ['b'], text: 'x' }).success).toBe(false);
    expect(zod.safeParse({ n: 3, f: 0.5, list: ['a'], text: 'x' }).success).toBe(true);
  });

  it('keeps bounded integers as an enum (z.literal list)', () => {
    const { schema } = providerSchema(z.object({ count: z.literal([1, 2, 3]) }).strict());
    expect(schema).toMatchObject({ properties: { count: { enum: [1, 2, 3] } } });
  });

  it('rewrites a discriminated union (oneOf) to anyOf and counts it', () => {
    const { schema, unionParams } = providerSchema(z.object({
      target: z.discriminatedUnion('type', [
        z.object({ type: z.literal('wall'), index: z.number() }).strict(),
        z.object({ type: z.literal('zone'), id: z.string() }).strict(),
      ]),
    }).strict());
    expect(JSON.stringify(schema)).not.toContain('oneOf');
    expect(unionParams).toBe(1);
    expect((schema.properties as { target: { anyOf: unknown[] } }).target.anyOf).toHaveLength(2);
  });

  it('throws on a oneOf whose branches are not provably disjoint', () => {
    const ambiguous = z.object({
      v: z.xor([z.object({ a: z.string() }).strict(), z.object({ a: z.string(), b: z.string() }).strict()]),
    }).strict();
    expect(() => providerSchema(ambiguous)).toThrow(ProviderSchemaError);
    const disjointByType = z.object({ v: z.xor([z.string(), z.number()]) }).strict();
    const { schema, unionParams } = providerSchema(disjointByType);
    expect(JSON.stringify(schema)).not.toContain('oneOf');
    expect(unionParams).toBe(1);
  });

  it('turns a type array (nullable) into anyOf', () => {
    const { schema, unionParams } = providerSchema(z.object({ x: z.number().nullable() }).strict());
    const x = (schema.properties as { x: { anyOf: { type: string }[] } }).x;
    expect(x.anyOf.map((b) => b.type)).toEqual(['number', 'null']);
    expect(unionParams).toBe(1);
  });

  it('accepts 16 union-typed parameters and rejects 17, also inside array items', () => {
    expect(providerSchema(nullableFields(MAX_UNION_PARAMS)).unionParams).toBe(16);
    expect(() => providerSchema(nullableFields(MAX_UNION_PARAMS + 1))).toThrow(ProviderSchemaError);
    const nested = z.object({ rows: z.array(nullableFields(MAX_UNION_PARAMS + 1)) }).strict();
    expect(() => providerSchema(nested)).toThrow(/union-typed/);
    expect(providerSchema(z.object({ rows: z.array(nullableFields(MAX_UNION_PARAMS)) }).strict()).unionParams).toBe(16);
  });

  it('checks optional properties separately: 10 pass, 11 fail, and they do not count as unions', () => {
    const optional = (n: number) => z.object(Object.fromEntries(Array.from({ length: n }, (_, i) => [`o${i}`, z.string().optional()]))).strict();
    const ok = providerSchema(optional(MAX_OPTIONAL_PARAMS));
    expect(ok.optionalParams).toBe(10);
    expect(ok.unionParams).toBe(0);
    expect(() => providerSchema(optional(MAX_OPTIONAL_PARAMS + 1))).toThrow(/optional/);
    const mixed = z.object({ ...nullableFields(12).shape, ...optional(10).shape }).strict();
    expect(providerSchema(mixed)).toMatchObject({ unionParams: 12, optionalParams: 10 });
  });

  it('throws on a keyword that is not on the allowlist', () => {
    expect(() => providerSchema(z.object({ a: z.string().and(z.object({ b: z.string() }).strict()) }).strict())).toThrow(ProviderSchemaError);
    const recursive: z.ZodType = z.object({ child: z.lazy(() => recursive).optional() }).strict();
    expect(() => providerSchema(recursive)).toThrow();
    expect(() => providerSchema(z.object({ r: z.record(z.string(), z.string()) }).strict())).toThrow(ProviderSchemaError);
  });

  it('only emits allowlisted keywords, forces additionalProperties false on every object, and is frozen', () => {
    const { schema } = providerSchema(z.object({
      a: z.string().min(1).max(5).describe('x'),
      b: z.array(z.object({ c: z.enum(['x', 'y']), d: z.boolean().default(false) }).strict()).min(1).max(4),
      e: z.object({ f: z.number() }),
    }));
    let objects = 0;
    visit(schema, (n) => {
      for (const key of Object.keys(n)) expect(ALLOWED.has(key)).toBe(true);
      if (n.type === 'object') { objects++; expect(n.additionalProperties).toBe(false); }
    });
    expect(objects).toBe(3);
    expect(Object.isFrozen(schema)).toBe(true);
    expect(Object.isFrozen(schema.properties)).toBe(true);
  });

  it('is key-order stable for the same schema', () => {
    const make = () => z.object({ a: z.enum(['x', 'y']), b: z.string().max(3) }).strict();
    expect(JSON.stringify(providerSchema(make()).schema)).toBe(JSON.stringify(providerSchema(make()).schema));
  });
});
