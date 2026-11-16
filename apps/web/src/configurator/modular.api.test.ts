import { describe, expect, it } from 'vitest';
// The generated schema of the API client, read as text (the web does not import @keyif/api-client).
import schema from '../../../../packages/api-client/src/schema.d.ts?raw';
import type * as Api from './modular.api';

const keys = <T>(shape: Record<keyof T, true>): string[] => Object.keys(shape).sort();

const BODIES: [string, string[]][] = [
  ['ModularPublicSystemResponse', keys<Api.ModularPublicSystem>({ id: true, slug: true, name: true, kind: true, currentRev: true })],
  ['ModularPublicProductResponse', keys<Api.ModularPublicProduct>({ id: true, name: true, price: true, width: true, depth: true, height: true, thumbnail: true, glb: true, mobileGlb: true })],
  ['ModularPublicVariantResponse', keys<Api.ModularPublicVariant>({ id: true, name: true, priceDelta: true, available: true })],
  ['ModularPublicMappingResponse', keys<Api.ModularPublicMapping>({ moduleKey: true, finishKey: true, product: true, variant: true })],
  ['ModularPublicViewResponse', keys<Api.ModularPublicView>({ system: true, payload: true, mapping: true })],
];

function schemaKeys(name: string): string[] | null {
  const start = schema.indexOf(`\n        ${name}: {\n`);
  if (start < 0) return null;
  const body = schema.slice(start + 1).split('\n        };')[0]!;
  return [...body.matchAll(/^ {12}([A-Za-z0-9_]+)\??:/gm)].map((m) => m[1]!).sort();
}

describe('hand-written public modular interfaces match the generated schema', () => {
  it.each(BODIES)('%s', (name, expected) => {
    expect(schemaKeys(name), `${name} is missing from schema.d.ts (regenerate the client)`).toEqual(expected);
  });

  it('the public routes are in the schema', () => {
    for (const path of ['/api/v1/modular-systems/{slug}', '/api/v1/modular-systems/by-product/{productId}', '/api/v1/modular-systems/by-id/{id}']) expect(schema).toContain(`"${path}": {`);
  });
});
