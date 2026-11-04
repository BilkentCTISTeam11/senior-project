/**
 * CV2-17 §5.1: the pure planner of `refold-slugs` (importer-only subpath `@keyif/catalog-manifest/slug-refold`; it embeds the frozen
 * surface sets through `surface-import`). The worker reads the snapshot, this module decides every row, and the digest covers the rows
 * with their classes (SKIP rows included). Frozen legacy copies of the pre-CV2-17 slug functions live here and are used only here and
 * in tests: they must equal the old code byte for byte (`slug-refold.test.ts` checks them against the original sources).
 */
import { sha256, stableJson } from './identity';
import { surfaceIds, loadNamedSurfaceSet, type SurfaceSetName } from './surface-import';
import { slugBase } from './tr-fold';
import { seedSlug } from './slug';

/* ------------------------------------------------------------------ frozen legacy copies (never change) */

/** Pre-CV2-17 `seedSlug` (catalog-manifest `slug.ts` at origin/main 8af52ce0). */
export function legacySeedSlug(publicName: string, productKey: string): string {
  const base = publicName
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  return `${base || 'product'}-${sha256(productKey).slice(0, 8)}`;
}
/**
 * Pre-CV2-17 API product slug base (#4 `product-identity.ts` / #5 `vendor-products.controller.ts` `slugify`, then `|| 'urun'` of
 * `uniqueSlug`): `slice(0, 70)` WITHOUT a trailing-dash trim.
 */
export function legacyApiSlugBase(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[ıİ]/g, 'i')
      .replace(/ş/g, 's')
      .replace(/ğ/g, 'g')
      .replace(/ç/g, 'c')
      .replace(/ö/g, 'o')
      .replace(/ü/g, 'u')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 70) || 'urun'
  );
}
/** Pre-CV2-17 vendor-import slug base (#7 `vendor-imports.service.ts` `slugify`): `slice(0, 80) || 'urun'`. */
export function legacyVendorImportSlugBase(input: string): string {
  return (
    input
      .toLocaleLowerCase('tr')
      .replace(/ı/g, 'i')
      .replace(/ş/g, 's')
      .replace(/ğ/g, 'g')
      .replace(/ç/g, 'c')
      .replace(/ö/g, 'o')
      .replace(/ü/g, 'u')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'urun'
  );
}

/** A legacy minter: its base, the new base under the shared fold, and its `-N` range (`i < 50` → 2…50, `i < 100` → 2…100). */
interface Minter {
  id: 'api' | 'vendor-import';
  legacy: (name: string) => string;
  max: number;
  maxTail: number;
}
export const VENDOR_MINTERS: readonly Minter[] = Object.freeze([
  { id: 'api', legacy: legacyApiSlugBase, max: 70, maxTail: 50 },
  { id: 'vendor-import', legacy: legacyVendorImportSlugBase, max: 80, maxTail: 100 },
]);
const newBaseOf = (name: string, m: Minter) => slugBase(name, m.max) || 'urun';

/** The `-N` tail of `slug` after `base`: '' (no tail), `-N` with N in 2…maxTail (no leading zero), else null. */
export function legacyTail(slug: string, base: string, maxTail: number): string | null {
  if (!slug.startsWith(base)) return null;
  const tail = slug.slice(base.length);
  if (tail === '') return '';
  const m = /^-(\d+)$/.exec(tail);
  if (!m || String(Number(m[1])) !== m[1]) return null;
  const n = Number(m[1]);
  return n >= 2 && n <= maxTail ? tail : null;
}
/** `${base}-${Date.now().toString(36)}`: the minters' last-resort tail (base36 of a 2020…2100 epoch-ms timestamp). */
export function isFallbackTail(slug: string, base: string): boolean {
  if (!slug.startsWith(`${base}-`)) return false;
  const tail = slug.slice(base.length + 1);
  if (!/^[0-9a-z]{7,9}$/.test(tail)) return false;
  const ms = parseInt(tail, 36);
  return ms >= Date.UTC(2020, 0, 1) && ms < Date.UTC(2100, 0, 1);
}

/* ------------------------------------------------------------------ plan */

export type RefoldScope = 'importer' | 'vendor';
export type RefoldClass = 'RENAME' | 'SKIP' | 'CONFLICT';
export interface RefoldRow {
  productId: string;
  /** importer: the product key; vendor: null. */
  productKey: string | null;
  old: string;
  /** null for a SKIP that has no target (name_changed, legacy_fallback_tail, not_imported, …). */
  new: string | null;
  class: RefoldClass;
  code: string | null;
}
export interface RefoldPlan {
  scope: RefoldScope;
  only: string | null;
  rows: RefoldRow[];
  counts: { RENAME: number; SKIP: number; CONFLICT: number; skipped: Record<string, number> };
  planSha256: string;
}
/** What the worker reads (read-only) before planning. */
export interface RefoldSnapshot {
  /**
   * importer: the planned product ids that exist; vendor: every product with no `catalog_source_products` row and `deleted_at IS NULL`.
   * `boundKey` = the product key bound in `catalog_source_products` (importer), else null.
   */
  products: { id: string; name: string; slug: string; deleted: boolean; boundKey: string | null }[];
  /** Live slug → product id, for every product (any state). */
  slugHolders: Readonly<Record<string, string>>;
  /** Every redirect row. */
  redirects: { oldSlug: string; newSlug: string; productId: string }[];
}

/** importer scope: the committed sets' records whose pre-CV2-17 slug differs from today's (W1a 60 + W1b 44 = 104). */
export function importerRefoldPairs(sets: readonly SurfaceSetName[] = ['w1a', 'w1b']) {
  return sets.flatMap((name) =>
    loadNamedSurfaceSet(name)
      .set.records.map((r) => ({
        productKey: r.productKey,
        productId: surfaceIds(r).productId,
        old: legacySeedSlug(r.nameTr, r.productKey),
        new: seedSlug(r.nameTr, r.productKey),
      }))
      .filter((p) => p.old !== p.new),
  );
}

function finish(scope: RefoldScope, only: string | null, rows: RefoldRow[]): RefoldPlan {
  const sorted = [...rows].sort((a, b) =>
    a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0,
  );
  const counts = { RENAME: 0, SKIP: 0, CONFLICT: 0, skipped: {} as Record<string, number> };
  for (const r of sorted) {
    counts[r.class]++;
    if (r.class === 'SKIP') counts.skipped[r.code!] = (counts.skipped[r.code!] ?? 0) + 1;
  }
  return {
    scope,
    only,
    rows: sorted,
    counts,
    planSha256: sha256(stableJson({ scope, only, rows: sorted })),
  };
}

const redirectedTo = (s: RefoldSnapshot, productId: string, slug: string) =>
  s.redirects.some((r) => r.productId === productId && r.newSlug === slug);
/**
 * The live slug is itself a former slug (`product_slug_redirects.old_slug`): the product was refolded and its slug set back by hand
 * (own redirect), or the invariant "no former slug equals a live slug" is broken (another product's redirect). Renaming would insert a
 * second redirect row with the same key, so these are SKIP rows with a clear code, never a permanent `slug_taken`.
 */
const liveSlugIsRedirect = (s: RefoldSnapshot, productId: string, slug: string): string | null => {
  const r = s.redirects.find((x) => x.oldSlug === slug);
  if (!r) return null;
  return r.productId === productId ? 'slug_reverted_manually' : 'old_slug_held_by_redirect';
};
const isTaken = (
  s: RefoldSnapshot,
  slug: string,
  self: string,
  reserved: Set<string>,
  redirectOld: Set<string>,
) =>
  (s.slugHolders[slug] !== undefined && s.slugHolders[slug] !== self) ||
  redirectOld.has(slug) ||
  reserved.has(slug);

/** importer scope (D1). `only` = a product key or product id. */
export function planImporterRefold(
  pairs: ReturnType<typeof importerRefoldPairs>,
  snapshot: RefoldSnapshot,
  only: string | null = null,
): RefoldPlan {
  const byId = new Map(snapshot.products.map((p) => [p.id, p]));
  const redirectOld = new Set(snapshot.redirects.map((r) => r.oldSlug));
  const reserved = new Set<string>();
  const selected =
    only === null ? pairs : pairs.filter((p) => p.productKey === only || p.productId === only);
  if (only !== null && selected.length !== 1) throw new Error('refold_only_unknown');
  const rows = selected.map((p): RefoldRow => {
    const row = (
      cls: RefoldClass,
      code: string | null,
      next: string | null = p.new,
      old = p.old,
    ): RefoldRow => ({
      productId: p.productId,
      productKey: p.productKey,
      old,
      new: next,
      class: cls,
      code,
    });
    const live = byId.get(p.productId);
    if (!live) return row('SKIP', 'not_imported', null);
    if (live.boundKey !== p.productKey) return row('SKIP', 'not_bound', null, live.slug);
    if (live.deleted) return row('SKIP', 'deleted', null, live.slug);
    if (live.slug === p.new)
      return row(
        'SKIP',
        redirectedTo(snapshot, p.productId, p.new) ? 'already_refolded' : 'already_folded',
      );
    if (live.slug !== p.old) return row('SKIP', 'slug_edited', null, live.slug);
    const reverted = liveSlugIsRedirect(snapshot, p.productId, live.slug);
    if (reverted) return row('SKIP', reverted, null);
    if (isTaken(snapshot, p.new, p.productId, reserved, redirectOld))
      return row('CONFLICT', 'slug_taken');
    reserved.add(p.new);
    return row('RENAME', null);
  });
  return finish('importer', only, rows);
}

/**
 * vendor scope (D3, S2/S3). A product is in the plan only when its current name folds differently under some legacy minter (otherwise
 * the fold changes nothing for it). Then: RENAME when its live slug is that minter's legacy base plus an allowed `-N` tail; SKIP
 * `already_refolded`, `slug_reverted_manually` / `old_slug_held_by_redirect` (the live slug is a former slug), `legacy_fallback_tail` (the `Date.now()` tail) or `name_changed` (no legacy form matches: the name was edited
 * after creation); CONFLICT `slug_taken` when no free target exists in the minter's range.
 */
export function planVendorRefold(snapshot: RefoldSnapshot, only: string | null = null): RefoldPlan {
  const redirectOld = new Set(snapshot.redirects.map((r) => r.oldSlug));
  const reserved = new Set<string>();
  const products = [...snapshot.products]
    .filter((p) => !p.deleted && p.boundKey === null)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const selected = only === null ? products : products.filter((p) => p.id === only);
  if (only !== null && selected.length !== 1) throw new Error('refold_only_unknown');
  const rows: RefoldRow[] = [];
  for (const p of selected) {
    const affected = VENDOR_MINTERS.filter((m) => newBaseOf(p.name, m) !== m.legacy(p.name));
    if (affected.length === 0) continue;
    const row = (cls: RefoldClass, code: string | null, next: string | null): RefoldRow => ({
      productId: p.id,
      productKey: null,
      old: p.slug,
      new: next,
      class: cls,
      code,
    });
    if (
      redirectedTo(snapshot, p.id, p.slug) &&
      affected.some((m) => p.slug.startsWith(newBaseOf(p.name, m)))
    ) {
      rows.push(row('SKIP', 'already_refolded', p.slug));
      continue;
    }
    const reverted = liveSlugIsRedirect(snapshot, p.id, p.slug);
    if (reverted) {
      rows.push(row('SKIP', reverted, null));
      continue;
    }
    // Minted by the new code (the shared fold) and never refolded: nothing to do, listed for the record.
    if (affected.some((m) => legacyTail(p.slug, newBaseOf(p.name, m), m.maxTail) !== null)) {
      rows.push(row('SKIP', 'already_folded', p.slug));
      continue;
    }
    const match = affected
      .map((m) => ({ m, tail: legacyTail(p.slug, m.legacy(p.name), m.maxTail) }))
      .find((x) => x.tail !== null);
    if (!match) {
      const fallback = affected.some((m) => isFallbackTail(p.slug, m.legacy(p.name)));
      rows.push(row('SKIP', fallback ? 'legacy_fallback_tail' : 'name_changed', null));
      continue;
    }
    const base = newBaseOf(p.name, match.m);
    const tries = [`${base}${match.tail}`, base];
    for (let n = 2; n <= match.m.maxTail; n++) tries.push(`${base}-${n}`);
    const target = [...new Set(tries)].find(
      (t) => t !== p.slug && !isTaken(snapshot, t, p.id, reserved, redirectOld),
    );
    if (!target) {
      rows.push(row('CONFLICT', 'slug_taken', null));
      continue;
    }
    reserved.add(target);
    rows.push(row('RENAME', null, target));
  }
  return finish('vendor', only, rows);
}

/** `rows_sha256` of a run: sha256 over the applied (RENAME) rows `{productId, old, new}` in plan order. */
export const refoldRowsSha256 = (rows: readonly RefoldRow[]) =>
  sha256(
    stableJson(
      rows
        .filter((r) => r.class === 'RENAME')
        .map((r) => ({ productId: r.productId, old: r.old, new: r.new })),
    ),
  );
