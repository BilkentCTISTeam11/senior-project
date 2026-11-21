/**
 * CV2-22 overlays (spec section 4.4): the CV2-22 additions to the pinned catalogue tables and the CV2-16 overlays, kept in their own files so the
 * pinned files and `cv216-overlays.ts` (with its pins and tests) never change. Merges pinned + cv216 + cv222. Only the categories controller
 * (through `catalog-gated`) and the future CV2-22 importers use this module.
 *
 * Exported ONLY through the `@keyif/catalog-manifest/cv222-overlays` subpath. It embeds the three CV2-22 files (`cv222-data.ts`) and the
 * `cv216-overlays` entry it merges onto, never the seed data of `seed-data.ts`.
 */
import { z } from 'zod';
import { CV222_CANONICAL_LEAVES_BYTES, CV222_GATED_BYTES, CV222_ROLES_BYTES } from './cv222-data';
import {
  mergedCanonicalLeaves as mergedCv216Leaves,
  mergedRoles as mergedCv216Roles,
  type Cv216RoleBase,
} from './cv216-overlays';
import { sha256, stableJson } from './identity';
import { CategoryRolesSchema, type CategoryRoles } from './schema';

/* ------------------------------------------------------------------- pins */

/** Raw-bytes sha256 of the three overlay files (`data/*-cv222.json`); a changed file fails closed. */
export const CV222_OVERLAY_PINS = Object.freeze({
  categoryRolesSha256: '6586cad04cec3d00a6a6acbe7e92eac5262b130e91ac1a6ea6299df3e615ee31',
  canonicalLeavesSha256: 'ef82f8ee20c0919250879bd736258af95c09b7e0204b1f2e343a4cf5e8731c70',
  gatedSha256: '8a816041a71484a69ae14efca680d9e319645e7418c3acde1c761e55df5f0429',
});

/** Owner 2026-11-10: the two new roots; their sector groups and leaves are the other gated slugs (frozen in `catalog-cv222-tree-v1.json`). */
export const CV222_ROOT_SLUGS = Object.freeze(['muzik', 'ticari-mekan'] as const);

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
    canonical(CV222_ROLES_BYTES, CV222_OVERLAY_PINS.categoryRolesSha256, 'cv222_roles_pin'),
  );
  const leaves = z
    .array(z.string())
    .parse(
      canonical(
        CV222_CANONICAL_LEAVES_BYTES,
        CV222_OVERLAY_PINS.canonicalLeavesSha256,
        'cv222_leaves_pin',
      ),
    );
  const gated = z
    .array(z.string())
    .parse(canonical(CV222_GATED_BYTES, CV222_OVERLAY_PINS.gatedSha256, 'cv222_gated_pin'));
  // The overlay covers exactly its own leaves; every leaf and both roots are gated; no slug is listed twice.
  need(
    JSON.stringify(Object.keys(roles).sort()) === JSON.stringify([...leaves].sort()),
    'cv222_roles_leaves_mismatch',
  );
  need(new Set(gated).size === gated.length, 'cv222_gated_duplicate');
  for (const slug of [...leaves, ...CV222_ROOT_SLUGS])
    need(gated.includes(slug), `cv222_gated_missing:${slug}`);
  cache = { roles, leaves, gated };
  return cache;
}

/* ------------------------------------------------------------------- API */

/**
 * The named base table (`category-roles.json` or `category-roles-bulk-r1.json`) plus the CV2-16 overlay rows plus the CV2-22 overlay rows. An
 * overlay slug that the merged table already defines throws `overlay_redefines_pinned`.
 */
export function mergedRoles(base: Cv216RoleBase): CategoryRoles {
  const merged = mergedCv216Roles(base);
  for (const slug of Object.keys(load().roles))
    if (Object.hasOwn(merged, slug)) throw new Error('overlay_redefines_pinned');
  return structuredClone({ ...merged, ...load().roles });
}

/** Pinned canonical leaves + CV2-16 overlay leaves + CV2-22 overlay leaves (97 + 14 + 20 = 131), sorted by byte order. */
export function mergedCanonicalLeaves(): string[] {
  const base = mergedCv216Leaves();
  const { leaves } = load();
  for (const slug of leaves) need(!base.includes(slug), 'overlay_redefines_pinned');
  return [...base, ...leaves].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** The 28 CV2-22 categories the public tree shows only from `CATALOG_MIN_VISIBLE` cards: 2 roots, 6 sector groups, 20 leaves. */
export const CV222_GATED_SLUGS: ReadonlySet<string> = new Set(load().gated);
