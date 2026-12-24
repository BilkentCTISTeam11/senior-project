import 'reflect-metadata';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Logger, ValidationPipe, type INestApplication, type Type } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { getMetadataStorage, validate } from 'class-validator';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { STRICT_VALIDATION_OPTIONS } from './common/validation-options';
import { buildOpenApiDocument, configureRouting } from './openapi';

/**
 * R-090: the OpenAPI document against the classes it is made from. Nest Swagger keys schemas by class name, so two classes
 * with one name leave one schema, and it warns only for some of them: a nested type whose name is already taken is skipped
 * silently. Built in preview mode: no database, queue or storage is needed.
 */
interface Schema {
  $ref?: string;
  allOf?: Schema[];
  type?: string | string[];
  format?: string;
  enum?: unknown[];
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  minLength?: number;
  minimum?: number;
  minItems?: number;
  example?: unknown;
}

const used = new Map<string, Set<Type>>();
const warnings: string[] = [];
const bodies: { route: string; name: string; type: Type; schema: Schema }[] = [];
let schemas: Record<string, Schema> = {};
let app: INestApplication;

beforeAll(async () => {
  vi.stubEnv('KEYIF_NO_DOTENV', '1');
  vi.stubEnv('COMMERCE_ENABLED', 'on');
  const { applyOpenApiPlaceholders } = await import('./openapi-export-env');
  applyOpenApiPlaceholders();

  vi.spyOn(Logger, 'warn').mockImplementation((message: unknown) => void warnings.push(String(message)));

  // Every class that becomes a schema passes through one of these two methods of the factory (by path: not exported).
  const swagger = dirname(createRequire(resolve(__dirname, '../package.json')).resolve('@nestjs/swagger'));
  const { SchemaObjectFactory } = (await import(pathToFileURL(resolve(swagger, 'services/schema-object-factory.js')).href)) as {
    SchemaObjectFactory: { prototype: Record<string, (...args: unknown[]) => unknown> };
  };
  const record = (type: unknown) => {
    if (typeof type !== 'function' || !type.prototype) return; // a lazy `() => Type` is resolved before it gets here again
    const name = (type as Type).name;
    used.set(name, (used.get(name) ?? new Set()).add(type as Type));
  };
  for (const [method, position] of [['exploreModelSchema', 0], ['createNotBuiltInTypeReference', 2]] as const) {
    const original = SchemaObjectFactory.prototype[method]!;
    vi.spyOn(SchemaObjectFactory.prototype, method).mockImplementation(function (this: unknown, ...args: unknown[]) {
      record(args[position]);
      return original.apply(this, args);
    });
  }

  const [{ NestFactory }, { AppModule }] = await Promise.all([import('@nestjs/core'), import('./app.module')]);
  app = await NestFactory.create(AppModule, { preview: true, logger: false });
  configureRouting(app);
  const document = buildOpenApiDocument(app);
  schemas = (document.components?.schemas ?? {}) as Record<string, Schema>;

  for (const [path, item] of Object.entries(document.paths)) {
    for (const [method, operation] of Object.entries(item as Record<string, { requestBody?: unknown }>)) {
      const body = operation.requestBody as { content?: Record<string, { schema?: Schema }> } | undefined;
      const name = body?.content?.['application/json']?.schema?.$ref?.split('/').pop();
      const type = name ? [...(used.get(name) ?? [])][0] : undefined;
      // Bodies without class-validator rules (zod, documented by hand) are outside this comparison.
      if (!name || !type || !rulesOf(type).length) continue;
      bodies.push({ route: `${method.toUpperCase()} ${path}`, name, type, schema: schemas[name]! });
    }
  }
}, 120_000);

afterAll(async () => {
  await app?.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function rulesOf(type: Type) {
  return getMetadataStorage().getTargetValidationMetadatas(type, '', false, false);
}

/** Formats the document does not carry for these properties. */
const BY_NAME: Record<string, unknown> = { email: 'a@example.com', ids: ['0a1b2c3d-0000-4000-8000-000000000001'] };

/** The smallest value the documented schema allows. */
function sample(schema: Schema, all: boolean): unknown {
  const ref = schema.$ref ?? schema.allOf?.find((part) => part.$ref)?.$ref;
  if (ref) return sample(schemas[ref.split('/').pop()!]!, all);
  if (schema.example !== undefined) return schema.example;
  if (schema.enum) return schema.enum[0];
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  if (type === 'array') return Array.from({ length: schema.minItems ?? 1 }, () => sample(schema.items!, all));
  if (type === 'number' || type === 'integer') return schema.minimum ?? 1;
  if (type === 'boolean') return true;
  if (type === 'string') {
    if (schema.format === 'email') return 'a@example.com';
    if (schema.format === 'uuid') return '0a1b2c3d-0000-4000-8000-000000000001';
    if (schema.format === 'date-time') return '2026-01-01T00:00:00.000Z';
    return 'x'.repeat(Math.max(schema.minLength ?? 1, 1));
  }
  return Object.fromEntries(
    Object.entries(schema.properties ?? {})
      .filter(([key]) => all || schema.required?.includes(key))
      .map(([key, property]) => [key, BY_NAME[key] ?? sample(property, all)]),
  );
}

describe('OpenAPI schema names (R-090)', () => {
  it('uses one class for each schema name', () => {
    const shared = [...used].filter(([, types]) => types.size > 1).map(([name]) => name);
    expect(shared).toEqual([]);
    expect(warnings.filter((w) => w.includes('Duplicate DTO'))).toEqual([]);
  });
});

/** Optional in the document and demanded only next to another value; the property description or the DTO says when. */
const CONDITIONAL: Record<string, string[]> = {
  CreateLayoutAlternativesDto: ['preset'], // unless chatRequestId
  CaptureHomeRoomDto: ['x', 'z', 'rotationY', 'elevation'], // unless placed = false
  MergeSpaceDto: ['baseUpdatedAt'], // unless dryRun
};

describe('OpenAPI request bodies against the validator (R-090)', () => {
  it('documents the properties the validator knows, and no others', () => {
    const wrong = bodies.flatMap(({ route, type, schema }) => {
      const validated = new Set(rulesOf(type).map((rule) => rule.propertyName));
      const documented = new Set(Object.keys(schema.properties ?? {}));
      const missing = [...validated].filter((key) => !documented.has(key));
      const unknown = [...documented].filter((key) => !validated.has(key));
      return missing.length || unknown.length ? [{ route, missing, unknown }] : [];
    });
    expect(bodies.length).toBeGreaterThan(100);
    expect(wrong).toEqual([]);
  });

  it('marks as required what an empty body is refused for', async () => {
    const wrong = [];
    for (const { route, name, type, schema } of bodies) {
      const errors = await validate(plainToInstance(type, {}, STRICT_VALIDATION_OPTIONS.transformOptions), {
        forbidUnknownValues: false,
      });
      const refused = errors.map((error) => error.property);
      const required = schema.required ?? [];
      const undocumented = refused.filter((key) => !required.includes(key) && !CONDITIONAL[name]?.includes(key));
      const unenforced = required.filter((key) => !refused.includes(key));
      if (undocumented.length || unenforced.length) wrong.push({ route, undocumented, unenforced });
    }
    expect(wrong).toEqual([]);
  });

  const pipe = new ValidationPipe(STRICT_VALIDATION_OPTIONS);
  it.each([
    ['POST /api/v1/vendor/team/invites', 'VendorTeamInviteDto', ['name', 'email']],
    ['POST /api/v1/admin/admins/invites', 'AdminInviteDto', ['email', 'name', 'role']],
    ['POST /api/v1/admin/vendors/{id}/notes', 'AdminVendorNoteDto', ['body']],
    ['PATCH /api/v1/vendor/inquiries/{id}/note', 'VendorInquiryNoteDto', ['note']],
    ['POST /api/v1/designs/{id}/ai/propose', 'DesignProposeDto', ['requestKey', 'baseVersion', 'brief', 'mode']],
    ['POST /api/v1/admin/match-calibration/thresholds/propose', 'MatchThresholdProposeDto', ['matcherVersion']],
    ['POST /api/v1/inquiries/{id}/messages', 'InquiryReplyDto', ['body']],
    ['POST /api/v1/vendor/reviews/{id}/reply', 'VendorReviewReplyDto', ['body']],
    ['POST /api/v1/admin/categories/reorder', 'AdminCategoryReorderDto', ['ids']],
    ['POST /api/v1/admin/home-modules/reorder', 'AdminHomeModuleReorderDto', ['ids']],
    ['PATCH /api/v1/admin/policies/versions/{versionId}', 'PolicyRuleDto', []],
  ])('%s: a body built from %s passes the pipe', async (route, schemaName, required) => {
    const body = bodies.find((entry) => entry.route === route)!;
    expect(body, route).toBeDefined();
    const schema = body.schema;
    // The policy draft body carries the renamed class one level down.
    if (schemaName === 'PolicyRuleDto') expect(schema.properties?.rules?.items?.$ref).toBe(`#/components/schemas/${schemaName}`);
    else expect(body.name).toBe(schemaName);
    expect([...(schema.required ?? [])].sort()).toEqual([...required].sort());

    const accepts = (value: unknown) => pipe.transform(value, { type: 'body', metatype: body.type });
    const minimal = sample(schema, false) as Record<string, unknown>;
    await expect(accepts(minimal)).resolves.toBeDefined();
    for (const key of required) {
      const without = Object.fromEntries(Object.entries(minimal).filter(([k]) => k !== key));
      await expect(accepts(without), `without ${key}`).rejects.toMatchObject({ status: 400 });
    }
    await expect(accepts({ ...minimal, notAField: 1 })).rejects.toMatchObject({ status: 400 });
  });
});
