import { z } from 'zod';

/**
 * The ONE converter from a zod schema to the JSON schema sent as `output_config.format.schema` (AI-04 and AI-05).
 *
 * Provider limits measured live against claude-haiku-5-5 on 2026-10-29 (AI-04 spec, "Structured-output schema rules" and
 * "Second measurement"):
 *  - `oneOf`, `minimum`/`maximum` (number and integer) and `maxItems` are rejected with a 400;
 *  - more than 16 union-typed parameters (`anyOf` / type arrays) in one schema is rejected (16 passes);
 *  - optional (non-required) properties do not count toward the union limit, but more than 10 of them fail on their own
 *    ("Schema is too complex"; 10 is the largest measured passing value).
 *
 * The walk is an ALLOWLIST: a keyword that is not listed here (and was therefore never measured) throws instead of being
 * forwarded. Everything the provider cannot take is stripped; zod still enforces it when the output is parsed.
 */
export const MAX_UNION_PARAMS = 16;
export const MAX_OPTIONAL_PARAMS = 10;

export class ProviderSchemaError extends Error {
  constructor(readonly keyword: string, readonly pointer: string, reason: string) {
    super(`providerSchema: ${reason} (${keyword} at ${pointer || '/'})`);
    this.name = 'ProviderSchemaError';
  }
}

export interface ProviderSchema {
  /** Deep-frozen, key-order stable JSON schema. */
  schema: Readonly<Record<string, unknown>>;
  /** Number of `anyOf` nodes (union-typed parameters) after the rewrite. At most {@link MAX_UNION_PARAMS}. */
  unionParams: number;
  /** Number of object properties that are not `required`. At most {@link MAX_OPTIONAL_PARAMS}. */
  optionalParams: number;
}

/** Dropped without complaint: zod enforces them after parsing, so the bound is not lost. */
const STRIPPED = new Set([
  '$schema', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'minItems', 'maxItems',
  'minLength', 'pattern', 'format', 'default', 'description', 'title', 'examples',
]);
const SCALAR_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'null', 'object', 'array']);

type Node = Record<string, unknown>;
const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && !Array.isArray(v);

/** `oneOf` is rewritten to `anyOf` only when the branches cannot both match. */
function disjoint(branches: Node[]): boolean {
  if (branches.length < 2) return true;
  const types = branches.map((b) => b.type);
  if (types.every((t) => typeof t === 'string') && new Set(types).size === types.length) return true;
  if (!branches.every((b) => b.type === 'object' && isNode(b.properties))) return false;
  const discriminator = Object.keys(branches[0]!.properties as Node).find((key) =>
    branches.every((b) => {
      const prop = (b.properties as Node)[key];
      return isNode(prop) && (prop.const !== undefined || (Array.isArray(prop.enum) && prop.enum.length === 1));
    }));
  if (!discriminator) return false;
  const values = branches.map((b) => {
    const prop = (b.properties as Node)[discriminator] as Node;
    return JSON.stringify(prop.const ?? (prop.enum as unknown[])[0]);
  });
  return new Set(values).size === values.length;
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

/**
 * `maxOptionalParams`: the optional-property ceiling. The measured limit (10) is the strict-mode grammar's; a tool sent WITHOUT strict mode
 * (`LOOSE_TOOLS` in chat/design-tools.ts, validated by zod in `execute`) compiles no grammar and may pass a higher one.
 */
export function providerSchema(zod: z.ZodType, options: { maxOptionalParams?: number } = {}): ProviderSchema {
  const maxOptional = options.maxOptionalParams ?? MAX_OPTIONAL_PARAMS;
  const raw = z.toJSONSchema(zod, {
    target: 'draft-2020-12', io: 'output', reused: 'inline', cycles: 'throw', unrepresentable: 'throw',
  }) as Node;
  const counts = { unions: 0, optional: 0 };

  const walk = (input: unknown, pointer: string): Node => {
    if (!isNode(input)) throw new ProviderSchemaError('schema', pointer, 'a schema node must be an object');
    const node: Node = { ...input };
    for (const key of Object.keys(node)) if (STRIPPED.has(key)) delete node[key];

    // type arrays -> anyOf (one canonical form)
    if (Array.isArray(node.type)) {
      const types = node.type as unknown[];
      const nonNull = types.filter((t) => t !== 'null');
      if (types.length !== 2 || nonNull.length !== 1 || typeof nonNull[0] !== 'string' || !SCALAR_TYPES.has(nonNull[0])) {
        throw new ProviderSchemaError('type', pointer, 'only [T, "null"] type arrays are supported');
      }
      const { type: _type, ...rest } = node;
      return walk({ anyOf: [{ ...rest, type: nonNull[0] }, { type: 'null' }] }, pointer);
    }
    if (node.oneOf !== undefined) {
      if (node.anyOf !== undefined || !Array.isArray(node.oneOf) || !node.oneOf.every(isNode) || !disjoint(node.oneOf as Node[])) {
        throw new ProviderSchemaError('oneOf', pointer, 'oneOf is rejected by the provider and the branches are not provably disjoint');
      }
      node.anyOf = node.oneOf;
      delete node.oneOf;
    }

    const out: Node = {};
    for (const key of Object.keys(node)) {
      if (!['type', 'enum', 'const', 'properties', 'required', 'additionalProperties', 'items', 'anyOf', 'maxLength'].includes(key)) {
        throw new ProviderSchemaError(key, pointer, 'keyword is not on the measured allowlist');
      }
    }
    if (node.type !== undefined) {
      if (typeof node.type !== 'string' || !SCALAR_TYPES.has(node.type)) throw new ProviderSchemaError('type', pointer, 'unsupported type');
      out.type = node.type;
    }
    if (node.enum !== undefined) {
      if (!Array.isArray(node.enum)) throw new ProviderSchemaError('enum', pointer, 'enum must be an array');
      out.enum = node.enum;
    }
    if (node.const !== undefined) out.const = node.const;
    if (node.maxLength !== undefined) {
      if (node.type !== 'string' || typeof node.maxLength !== 'number') throw new ProviderSchemaError('maxLength', pointer, 'maxLength is only allowed on strings');
      out.maxLength = node.maxLength;
    }
    if (node.anyOf !== undefined) {
      if (!Array.isArray(node.anyOf) || node.anyOf.length < 2) throw new ProviderSchemaError('anyOf', pointer, 'anyOf needs at least two branches');
      counts.unions += 1;
      out.anyOf = node.anyOf.map((branch, i) => walk(branch, `${pointer}/anyOf/${i}`));
    }
    if (node.items !== undefined) {
      if (Array.isArray(node.items)) throw new ProviderSchemaError('items', pointer, 'tuple items are not supported');
      out.items = walk(node.items, `${pointer}/items`);
    }
    const isObject = node.type === 'object' || node.properties !== undefined;
    if (isObject) {
      if (node.additionalProperties !== undefined && node.additionalProperties !== false) {
        throw new ProviderSchemaError('additionalProperties', pointer, 'open objects (records) are not supported');
      }
      const properties = isNode(node.properties) ? node.properties : {};
      const required = Array.isArray(node.required) ? (node.required as string[]) : [];
      out.type = 'object';
      out.properties = Object.fromEntries(Object.entries(properties).map(([k, v]) => [k, walk(v, `${pointer}/properties/${k}`)]));
      out.required = required;
      out.additionalProperties = false;
      counts.optional += Object.keys(properties).filter((k) => !required.includes(k)).length;
    } else if (node.properties !== undefined || node.required !== undefined || node.additionalProperties !== undefined) {
      throw new ProviderSchemaError('properties', pointer, 'object keywords on a non-object node');
    }
    return out;
  };

  const schema = walk(raw, '');
  if (counts.unions > MAX_UNION_PARAMS) {
    throw new ProviderSchemaError('anyOf', '', `${counts.unions} union-typed parameters exceed the measured limit of ${MAX_UNION_PARAMS}`);
  }
  if (counts.optional > maxOptional) {
    throw new ProviderSchemaError('required', '', `${counts.optional} optional properties exceed the measured limit of ${maxOptional}`);
  }
  return { schema: deepFreeze(schema), unionParams: counts.unions, optionalParams: counts.optional };
}
