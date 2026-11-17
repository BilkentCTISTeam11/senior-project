import { BadRequestException } from '@nestjs/common';
import { BUILDING_EXTERIOR_MAX_BYTES, BuildingExteriorSchema, jsonByteLength, type BuildingExterior } from '@keyif/scene-schema';
import type { ApiPropertyOptions } from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import { z } from 'zod';
import { withoutUuidPatterns } from '../homes/homes.exterior';

/**
 * P3-8e S3 (docs/tasks/mobile/P3-8e-building-exterior.md section 4.1): `buildings.exterior`, the one small settings object of the building's outside view.
 * Same pattern as `homes.exterior.ts`: the API knows no field of it, the whole body is validated by `BuildingExteriorSchema` of @keyif/scene-schema
 * (strict, versioned) and the same schema feeds the OpenAPI documents, so the generated client type follows it.
 */

/** Capability on `GET /health`: `exterior` is accepted by `PATCH /buildings/:id`, returned by `GET /buildings/:id`, and `GET /buildings/:id/facade` exists. */
export const BUILDING_EXTERIOR_CAPABILITY = 'building-exterior@1';

const mm = (n: number): number => Math.round(n * 1000) / 1000;

/**
 * `PATCH /buildings/:id` `exterior`: the schema's parse (defaults filled in), the entrance point rounded to a millimetre, or an `EXTERIOR_INVALID` 400
 * whose `details` is `{ path, reason }` of zod's first issue (`path` dotted, '' for the root; an unknown key is named in the path). The size cap is
 * enforced twice: by the schema (serialised length) and here in UTF-8 bytes, which is what the column holds. `null` (clear) never reaches this function.
 */
export function parseBuildingExteriorInput(input: unknown): BuildingExterior {
  const parsed = BuildingExteriorSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    const path = issue.code === 'unrecognized_keys' ? [...issue.path, issue.keys[0] ?? ''] : issue.path;
    throw invalid(path.map(String).join('.'), issue.message);
  }
  const data = parsed.data.entrance ? { ...parsed.data, entrance: { x: mm(parsed.data.entrance.x), z: mm(parsed.data.entrance.z) } } : parsed.data;
  if (jsonByteLength(data) > BUILDING_EXTERIOR_MAX_BYTES) throw invalid('', 'EXTERIOR_TOO_LARGE');
  return data;
}

function invalid(path: string, reason: string): BadRequestException {
  return new BadRequestException({ code: 'EXTERIOR_INVALID', message: reason, details: { path, reason } });
}

/** The stored JSON as a `BuildingExterior`; null, malformed or of a version this API does not know reads as null (derived defaults), never an error. */
export function buildingExteriorOf(stored: unknown): BuildingExterior | null {
  if (stored === null || stored === undefined) return null;
  const parsed = BuildingExteriorSchema.safeParse(stored);
  return parsed.success ? parsed.data : null;
}

const openApiSchema = (io: 'input' | 'output'): SchemaObject => {
  const { $schema: _dialect, ...schema } = z.toJSONSchema(BuildingExteriorSchema, { target: 'draft-2020-12', io, reused: 'inline', unrepresentable: 'any' }) as Record<string, unknown>;
  return withoutUuidPatterns(schema) as SchemaObject;
};
const nullableSchema = (io: 'input' | 'output', description: string): ApiPropertyOptions => ({ allOf: [openApiSchema(io)], nullable: true, description }) as ApiPropertyOptions;
/** `@ApiProperty` options of the response's `exterior` (defaults present) and of the PATCH body's (defaults optional). */
export const buildingExteriorResponseApi = (description: string): ApiPropertyOptions => nullableSchema('output', description);
export const buildingExteriorRequestApi = (description: string): ApiPropertyOptions => nullableSchema('input', description);
