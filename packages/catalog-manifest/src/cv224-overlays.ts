/**
 * CV2-24 overlays (spec CV2-24 rev 15, step 4j): the fitted-sheet leaf `carsaf` added to the pinned catalogue tables, the CV2-16 overlays and the CV2-22 overlays, kept in
 * their own files so every earlier overlay file, module and pin never changes. Merges pinned + cv216 + cv222 + cv224. The object importer (`object-import`) and the
 * categories controller (through `catalog-gated`) use this module: without it the importer's role / leaf gate refuses a `carsaf` record (`category_not_object_leaf`).
 *
 * Exported through the `@keyif/catalog-manifest/cv224-overlays` subpath. It embeds the three CV2-24 files (`cv224-data.ts`) and the `cv222-overlays` entry it merges onto,
 * never the seed data of `seed-data.ts`. The files are generated from `apps/api/prisma/seed/catalog-cv224-carsaf-v1.json` by `genCatalogCarsaf.ts`.
 */
import { z } from 'zod';
import { CV224_CANONICAL_LEAVES_BYTES, CV224_GATED_BYTES, CV224_ROLES_BYTES } from './cv224-data';
import {
  mergedCanonicalLeaves as mergedCv222Leaves,
  mergedRoles as mergedCv222Roles,
} from './cv222-overlays';
import type { Cv216RoleBase } from './cv216-overlays';
import { sha256, stableJson } from './identity';
import { CategoryRolesSchema, type CategoryRoles } from './schema';

/* ------------------------------------------------------------------- pins */

/** Raw-bytes sha256 of the three overlay files (`data/*-cv224.json`); a changed file fails closed. */
export const CV224_OVERLAY_PINS = Object.freeze({
  categoryRolesSha256: '90a6717d0fc408bddb568871009512d1cefdc92fb15945ff67c3cf8317ef32e8',
  canonicalLeavesSha256: 'e4648f97dc651176b12f4c614718d88c915622991b1acd7199ca007bccb1a474',
  gatedSha256: 'e4648f97dc651176b12f4c614718d88c915622991b1acd7199ca007bccb1a474',
});

/** The one CV2-24 leaf (the fitted sheet, created HIDDEN by migration `20261119120000_catalog_carsaf_leaf`). */
export const CV224_LEAF_SLUGS = Object.freeze(['carsaf'] as const);

const need = (ok: boolean, code: string) => {
  if (!ok) throw new Error(code);
};
/** The overlay files are canonical JSON (`stableJson`); a hand edit that only reformats still fails. */
const canonical = (bytes: string, expected: string, code: string) => {
  need(sha256(bytes) === expected, code);
  const value = JSON.parse(bytes) as unknown;
  need(stableJson(value) === bytes, `${code}_not_canonical`);
  return value;
};

let cache: { roles: CategoryRoles; leaves: string[]; gated: string[] } | null = null;
function load() {
  if (cache) return cache;
  const roles = CategoryRolesSchema.parse(
    canonical(CV224_ROLES_BYTES, CV224_OVERLAY_PINS.categoryRolesSha256, 'cv224_roles_pin'),
  );
  const leaves = z
    .array(z.string())
    .parse(
      canonical(
        CV224_CANONICAL_LEAVES_BYTES,
        CV224_OVERLAY_PINS.canonicalLeavesSha256,
        'cv224_leaves_pin',
      ),
    );
  const gated = z
    .array(z.string())
    .parse(canonical(CV224_GATED_BYTES, CV224_OVERLAY_PINS.gatedSha256, 'cv224_gated_pin'));
  // The overlay covers exactly its own leaf; the leaf is gated; no slug is listed twice.
  need(
    JSON.stringify(Object.keys(roles).sort()) === JSON.stringify([...leaves].sort()),
    'cv224_roles_leaves_mismatch',
  );
  need(JSON.stringify([...leaves]) === JSON.stringify(CV224_LEAF_SLUGS), 'cv224_leaves_unexpected');
  need(new Set(gated).size === gated.length, 'cv224_gated_duplicate');
  for (const slug of leaves) need(gated.includes(slug), `cv224_gated_missing:${slug}`);
  cache = { roles, leaves, gated };
  return cache;
}

/* ------------------------------------------------------------------- API */

/**
 * The named base table (`category-roles.json` or `category-roles-bulk-r1.json`) plus the CV2-16 and CV2-22 overlay rows plus the CV2-24 overlay row. An overlay slug that
 * the merged table already defines throws `overlay_redefines_pinned`.
 */
export function mergedRoles(base: Cv216RoleBase): CategoryRoles {
  const merged = mergedCv222Roles(base);
  for (const slug of Object.keys(load().roles))
    if (Object.hasOwn(merged, slug)) throw new Error('overlay_redefines_pinned');
  return structuredClone({ ...merged, ...load().roles });
}

/** Pinned canonical leaves + CV2-16 + CV2-22 + CV2-24 overlay leaves (97 + 14 + 20 + 1 = 132), sorted by byte order. */
export function mergedCanonicalLeaves(): string[] {
  const base = mergedCv222Leaves();
  const { leaves } = load();
  for (const slug of leaves) need(!base.includes(slug), 'overlay_redefines_pinned');
  return [...base, ...leaves].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** The CV2-24 category the public tree shows only from `CATALOG_MIN_VISIBLE` cards (it is created HIDDEN; the gate applies once it is ACTIVE). */
export const CV224_GATED_SLUGS: ReadonlySet<string> = new Set(load().gated);
