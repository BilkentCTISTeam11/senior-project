import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as shared from '@keyif/catalog-manifest/surface-spec';
import { Prisma } from '../generated/prisma/client';
import * as apiReadiness from './surface-readiness';
import * as apiSpec from './surface-spec';

/**
 * CV2-16b1a §3: the API re-exports the shared surface rules of `@keyif/catalog-manifest/surface-spec` (one rule set for the API and the
 * importer) and keeps only its Nest/Prisma parts. The category SQL keeps its three slots (id, id, root slug), all bound parameters.
 */
describe('CV2-16b1a shared surface rules', () => {
  it('the API exports are the very shared objects', () => {
    expect(apiSpec.surfaceSpecSchema).toBe(shared.surfaceSpecSchema);
    expect(apiSpec.surfaceSpecProblem).toBe(shared.surfaceSpecProblem);
    expect(apiReadiness.surfaceReadiness).toBe(shared.surfaceReadiness);
    expect(apiReadiness.SURFACE_ROOT_SLUG).toBe(shared.SURFACE_ROOT_SLUG);
    expect(apiReadiness.SURFACE_CATEGORY_ELIGIBLE_SQL_PARTS).toBe(
      shared.SURFACE_CATEGORY_ELIGIBLE_SQL_PARTS,
    );
  });

  it('one zod instance: a shared schema is a ZodType of the API zod and parses into its results', () => {
    expect(shared.surfaceSpecSchema).toBeInstanceOf(z.ZodType);
    const parsed = shared.surfaceSpecSchema.safeParse({
      targets: ['WALL'],
      priceUnit: 'LITRE',
      repeatWidth: 1,
      repeatHeight: 1,
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error).toBeInstanceOf(z.ZodError);
    const fromManifest = createRequire(require.resolve('@keyif/catalog-manifest/surface-spec'));
    expect(realpathSync(fromManifest.resolve('zod'))).toBe(realpathSync(require.resolve('zod')));
    expect(z.string().parse('x')).toBe('x');
  });

  it('the category SQL has three bound slots: category id, category id, root slug', () => {
    expect(shared.SURFACE_CATEGORY_ELIGIBLE_SQL_PARTS).toHaveLength(4);
    const sql = apiReadiness.surfaceCategoryEligibleSql(Prisma.sql`${'cat-1'}`);
    expect(sql.values).toEqual(['cat-1', 'cat-1', 'yuzey-malzemeleri']);
    expect(sql.sql).not.toContain('yuzey-malzemeleri');
    expect(shared.surfaceCategoryEligiblePgSql()).toBe(
      shared.SURFACE_CATEGORY_ELIGIBLE_SQL_PARTS[0] +
        '$1' +
        shared.SURFACE_CATEGORY_ELIGIBLE_SQL_PARTS[1] +
        '$1' +
        shared.SURFACE_CATEGORY_ELIGIBLE_SQL_PARTS[2] +
        '$2' +
        shared.SURFACE_CATEGORY_ELIGIBLE_SQL_PARTS[3],
    );
    // Same text as the API statement, with the worker's placeholders.
    expect(sql.text.replace('$2', '$1').replace('$3', '$2')).toBe(
      shared.surfaceCategoryEligiblePgSql(),
    );
  });
});
