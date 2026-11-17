import { BadRequestException } from '@nestjs/common';
import { HOME_EXTERIOR_MAX_BYTES, HomeExteriorSchema, jsonByteLength, type HomeExterior } from '@keyif/scene-schema';
import type { ApiPropertyOptions } from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import { z } from 'zod';

/**
 * P3-9 S5 (docs/tasks/mobile/P3-9-exterior-envelope.md §2.2): `homes.exterior`, the one small settings object of the outside view.
 * The API knows NO field of it: the whole body is validated by `HomeExteriorSchema` of @keyif/scene-schema (strict, versioned), so a
 * schema extension (a new field, per-door answers by opening id, v2) needs no change here. The same schema also feeds the OpenAPI
 * documents below, so the generated client type follows the schema as well.
 */

/** Capability reported on `GET /health`: `exterior` is accepted by `PATCH /homes/:id` and returned by `GET /homes/:id`. */
export const HOME_EXTERIOR_CAPABILITY = 'home-exterior@1';

/**
 * `PATCH /homes/:id` `exterior`: the schema's parse (defaults filled in, e.g. `roof.scope: 'TOP'`), or an `EXTERIOR_INVALID` 400 whose
 * `details` is `{ path, reason }` of zod's first issue (`path` dotted, '' for the root; an unknown key is named in the path). The size
 * cap is enforced twice: by the schema (serialised length) and here in UTF-8 bytes (`jsonByteLength`), which is what the column holds.
 * `null` (clear) is the caller's business and never reaches this function.
 */
export function parseHomeExteriorInput(input: unknown): HomeExterior {
  const parsed = HomeExteriorSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    const path = issue.code === 'unrecognized_keys' ? [...issue.path, issue.keys[0] ?? ''] : issue.path;
    throw invalid(path.map(String).join('.'), issue.message);
  }
  if (jsonByteLength(parsed.data) > HOME_EXTERIOR_MAX_BYTES) throw invalid('', 'EXTERIOR_TOO_LARGE');
  return parsed.data;
}

function invalid(path: string, reason: string): BadRequestException {
  return new BadRequestException({ code: 'EXTERIOR_INVALID', message: reason, details: { path, reason } });
}

/** The stored JSON as a `HomeExterior`; null, malformed or of a version this API does not know reads as null (derived defaults), never an error. */
export function homeExteriorOf(stored: unknown): HomeExterior | null {
  if (stored === null || stored === undefined) return null;
  const parsed = HomeExteriorSchema.safeParse(stored);
  return parsed.success ? parsed.data : null;
}

/**
 * OpenAPI (3.1, JSON Schema 2020-12) shape of `HomeExterior`, derived from the zod schema so it cannot drift from it.
 * `io: 'output'` is what GET returns (defaults present: `roof.scope` is required), `io: 'input'` what PATCH accepts (defaults optional).
 */
const openApiSchema = (io: 'input' | 'output'): SchemaObject => {
  const { $schema: _dialect, ...schema } = z.toJSONSchema(HomeExteriorSchema, { target: 'draft-2020-12', io, reused: 'inline', unrepresentable: 'any' }) as Record<string, unknown>;
  return withoutUuidPatterns(schema) as SchemaObject;
};

/** zod adds a long regex next to `format: 'uuid'`; the format says it, and the generated documents stay readable. */
export function withoutUuidPatterns(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(withoutUuidPatterns);
  if (node === null || typeof node !== 'object') return node;
  const entries = Object.entries(node as Record<string, unknown>);
  const isUuid = (node as Record<string, unknown>).format === 'uuid';
  return Object.fromEntries(entries.filter(([key]) => !(isUuid && key === 'pattern')).map(([key, value]) => [key, withoutUuidPatterns(value)]));
}
// A property-level `required` array is consumed by Nest (it only feeds the parent's list), so the object is wrapped in `allOf` (as the room DTOs do).
const nullableSchema = (io: 'input' | 'output', description: string): ApiPropertyOptions => ({ allOf: [openApiSchema(io)], nullable: true, description }) as ApiPropertyOptions;
/** `@ApiProperty` options of the response's `exterior` (defaults present) and of the PATCH body's (defaults optional). */
export const homeExteriorResponseApi = (description: string): ApiPropertyOptions => nullableSchema('output', description);
export const homeExteriorRequestApi = (description: string): ApiPropertyOptions => nullableSchema('input', description);
