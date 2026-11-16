import { describe, expect, it } from 'vitest';
// The generated schema of the API client, read as text (the web does not import @keyif/api-client).
import schema from '../../../../packages/api-client/src/schema.d.ts?raw';
import type * as Api from './modular.api';

/** Every key of a hand-written interface, as a record the compiler checks for completeness (a new field fails typecheck). */
const keys = <T>(shape: Record<keyof T, true>): string[] => Object.keys(shape).sort();

const BODIES: [string, string[]][] = [
  ['ModularSystemResponse', keys<Api.ModularSystem>({ id: true, vendorId: true, slug: true, name: true, kind: true, categoryId: true, status: true, currentRev: true, publishedRev: true, contentVersion: true, moderatedVersion: true, createdAt: true, updatedAt: true })],
  ['ModularSystemSummaryResponse', keys<Api.ModularSystemSummary>({ id: true, vendorId: true, slug: true, name: true, kind: true, categoryId: true, status: true, currentRev: true, publishedRev: true, contentVersion: true, moderatedVersion: true, createdAt: true, updatedAt: true, mappingCount: true, vendorName: true })],
  ['ModularSystemPageResponse', keys<Api.ModularSystemPage>({ items: true, total: true, page: true, pageSize: true })],
  ['ModularRevisionResponse', keys<Api.ModularRevision>({ rev: true, payloadVersion: true, payload: true, createdAt: true, createdById: true })],
  ['ModularAdminRevisionResponse', keys<Api.ModularRevisionRead>({ rev: true, payloadVersion: true, payload: true, createdAt: true })],
  ['ModularRevisionListItemResponse', keys<Api.ModularRevisionListItem>({ rev: true, createdAt: true })],
  ['ModularMappingProductResponse', keys<Api.ModularMappingProduct>({ id: true, name: true, width: true, depth: true, height: true, status: true, deletedAt: true, takenDownAt: true, price: true, thumbnailUrl: true, glbUrl: true, mobileGlbUrl: true })],
  ['ModularMappingVariantResponse', keys<Api.ModularMappingVariant>({ id: true, name: true, available: true })],
  ['ModularMappingRowResponse', keys<Api.ModularMappingRow>({ moduleKey: true, finishKey: true, productId: true, variantId: true, product: true, variant: true })],
  ['ModularSystemDetailResponse', keys<Api.ModularSystemDetail>({ id: true, vendorId: true, slug: true, name: true, kind: true, categoryId: true, status: true, currentRev: true, publishedRev: true, contentVersion: true, moderatedVersion: true, createdAt: true, updatedAt: true, currentRevision: true, revisions: true, mapping: true })],
  ['ModularCandidateResponse', keys<Api.ModularCandidate>({ id: true, name: true, status: true, width: true, depth: true, price: true, thumbnailUrl: true, glbUrl: true, mobileGlbUrl: true, variants: true, mappedAt: true })],
  ['ModularCandidateMappedAtResponse', keys<Api.ModularCandidateMappedAt>({ moduleKey: true, finishKey: true })],
  ['ModularCandidatePageResponse', keys<Api.ModularCandidatePage>({ items: true, total: true, page: true, pageSize: true })],
  ['ModularMappingWriteResponse', keys<Api.ModularMappingWriteResult>({ id: true, vendorId: true, slug: true, name: true, kind: true, categoryId: true, status: true, currentRev: true, publishedRev: true, contentVersion: true, moderatedVersion: true, createdAt: true, updatedAt: true, changed: true })],
  ['ModularRevisionCreatedResponse', keys<Api.ModularRevisionCreated>({ systemId: true, currentRev: true, contentVersion: true })],
  ['ModularPresetModuleResponse', keys<Api.ModularPresetModule>({ itemId: true, moduleKey: true, x: true, z: true, rotationY: true, mapped: true })],
  ['ModularBoundsRectResponse', keys<Api.ModularBoundsRect>({ minX: true, minZ: true, maxX: true, maxZ: true })],
  ['ModularBoundsMemberResponse', keys<Api.ModularBoundsMember>({ itemId: true, cx: true, cz: true, width: true, depth: true, rotationY: true })],
  ['ModularBoundsResponse', keys<Api.ModularBounds>({ rect: true, members: true })],
  ['ModularPresetLayoutResponse', keys<Api.ModularPresetLayout>({ key: true, ok: true, reasons: true, modules: true, bounds: true })],
  ['ModularFootprintDeltaResponse', keys<Api.ModularFootprintDelta>({ dw: true, dd: true })],
  ['ModularCoverageCellResponse', keys<Api.ModularCoverageCell>({ moduleKey: true, finishKey: true, state: true, productId: true, variantId: true, productName: true, footprintDeltaCm: true, problems: true })],
  ['ModularRetiredRowResponse', keys<Api.ModularRetiredRow>({ moduleKey: true, finishKey: true, productId: true, variantId: true })],
  ['ModularValidateResponse', keys<Api.ModularValidateResult>({ systemId: true, status: true, currentRev: true, issues: true, presets: true, coverage: true, retired: true })],
  // Request bodies.
  ['CreateModularSystemDto', keys<Api.CreateModularSystemBody>({ vendorId: true, name: true, slug: true, categoryId: true, kind: true })],
  ['UpdateModularSystemDto', keys<Api.UpdateModularSystemBody>({ contentVersion: true, name: true, status: true })],
  ['CreateModularRevisionDto', keys<Api.CreateModularRevisionBody>({ baseRev: true, payload: true })],
  ['PutModularMappingDto', keys<Api.PutModularMappingBody>({ contentVersion: true, set: true, remove: true })],
  ['ModularMappingSetEntryDto', keys<Api.ModularMappingSetEntry>({ moduleKey: true, finishKey: true, productId: true, variantId: true })],
  ['ModularMappingRemoveEntryDto', keys<Api.ModularMappingRemoveEntry>({ moduleKey: true, finishKey: true })],
];

/** The property names of `components["schemas"]["<name>"]` in the generated schema (optional marks ignored). */
function schemaKeys(name: string): string[] | null {
  const start = schema.indexOf(`\n        ${name}: {\n`);
  if (start < 0) return null;
  const body = schema.slice(start + 1).split('\n        };')[0]!;
  return [...body.matchAll(/^ {12}([A-Za-z0-9_]+)\??:/gm)].map((m) => m[1]!).sort();
}

describe('hand-written modular API interfaces match the generated schema', () => {
  it.each(BODIES)('%s', (name, expected) => {
    expect(schemaKeys(name), `${name} is missing from schema.d.ts (regenerate the client)`).toEqual(expected);
  });

  it('the modular routes are in the schema, the candidates read included', () => {
    for (const path of ['/api/v1/admin/modular-systems', '/api/v1/admin/modular-systems/{id}', '/api/v1/admin/modular-systems/{id}/candidates', '/api/v1/admin/modular-systems/{id}/mapping', '/api/v1/admin/modular-systems/{id}/revisions', '/api/v1/admin/modular-systems/{id}/revisions/{rev}', '/api/v1/admin/modular-systems/{id}/validate']) {
      expect(schema).toContain(`"${path}": {`);
    }
  });
});
