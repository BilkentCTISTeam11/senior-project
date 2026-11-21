/**
 * The licence decision for the catalogue vector backfill (owner, final 2026-11-14, recorded in spec section 6): which catalogue SOURCES may have their
 * photos embedded, and under which per-image licences. Code, not a database setting: a source or a licence not listed here is NO (new and unknown
 * sources default to no). Excluded until separately approved: texture and paint swatch sources (ambientcg, polyhaven, renoda-paint) and vendor uploads
 * (a product with no `catalog_source_products` row: a vendor-terms rights clause must be approved first). The source key is stored with each vector
 * (`product_image_vectors.source`), so one source's vectors can be deleted if it changes: `DELETE FROM product_image_vectors WHERE source = '<key>'`.
 * The matcher reads only the sources listed here, so narrowing this list takes effect without a delete.
 */
export const EMBEDDING_SOURCES: readonly string[] = [
  'abo', // Amazon Berkeley Objects, CC-BY-4.0
  'renoda-fixture', 'renoda-blender', 'renoda-sam3d', // our own renders, CC0
];

/** SPDX ids an image's own provenance row (`catalog_source_images.licence`) must carry. An image with no such row is NO. */
export const EMBEDDING_LICENCES: readonly string[] = ['CC-BY-4.0', 'CC0-1.0'];

export const isEmbeddingSource = (source: string): boolean => EMBEDDING_SOURCES.includes(source);

/**
 * Joins and expressions shared by the backfill queries. `src` is the source key; `licence` is the image's licence id from its provenance row
 * (`catalog_source_images.licence` {spdx | id}); `allowed` is the decision: the product has a source row with a listed source AND the image a
 * provenance row with a listed licence. A vendor upload (no source product row), a swatch source and a missing licence row are all NO.
 * Parameters: the allowed sources and licences are passed by the caller at the positions it names.
 */
export const SOURCE_JOINS = `
  LEFT JOIN catalog_source_products csp ON csp.product_id = p.id
  LEFT JOIN catalog_source_images csi ON csi.product_image_id = pi.id`;
export const SOURCE_EXPR = 'csp.source';
export const LICENCE_EXPR = `COALESCE(csi.licence->>'spdx', csi.licence->>'id')`;
export const allowedExpr = (sourcesParam: string, licencesParam: string): string =>
  `(csp.source = ANY(${sourcesParam}::text[]) AND ${LICENCE_EXPR} = ANY(${licencesParam}::text[]))`;
