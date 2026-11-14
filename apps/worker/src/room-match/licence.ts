/**
 * The licence decision for the catalogue vector backfill (owner, 2026-11-14, recorded in spec section 6): which catalogue SOURCES may have their photos
 * embedded, and under which per-image licences. Code, not a database setting: a source or a licence not listed here is NO (new and unknown sources
 * default to no). The decision per source is stored with each vector (`product_image_vectors.source`), so one source's vectors can be deleted if it
 * changes: `DELETE FROM product_image_vectors WHERE source = '<key>'`. The matcher reads only the sources listed here, so narrowing this list takes
 * effect without a delete.
 */
export const VENDOR_SOURCE = 'vendor';

/** Group key of a product with no `catalog_source_products` row: a vendor upload. */
export const EMBEDDING_SOURCES: readonly string[] = [
  'abo', // Amazon Berkeley Objects, CC-BY-4.0
  'renoda-fixture', 'renoda-blender', 'renoda-sam3d', // our own renders, CC0
  'renoda-paint', 'ambientcg', 'polyhaven', // textures and paint (SURFACE products: the backfill below embeds OBJECT products only, see `pendingImages`)
  VENDOR_SOURCE,
];

/** SPDX ids (or the repository's LicenseRef) an imported image may carry. Vendor uploads have no provenance row and are covered by their group key. */
export const EMBEDDING_LICENCES: readonly string[] = ['CC-BY-4.0', 'CC0-1.0', 'LicenseRef-Renoda'];

export const isEmbeddingSource = (source: string): boolean => EMBEDDING_SOURCES.includes(source);

/**
 * Joins and expressions shared by the backfill queries. `src` is the source key; `licence` is the image's licence id from its provenance row
 * (object images: `catalog_source_images.licence` {spdx | id}; texture images: `catalog_source_textures.licence_id`); `allowed` is the decision:
 * a vendor upload (no source product row) is allowed, an imported image only with a listed source AND a listed licence (a missing licence row is NO).
 * Parameters: the allowed sources and licences are passed by the caller at the positions it names.
 */
export const SOURCE_JOINS = `
  LEFT JOIN catalog_source_products csp ON csp.product_id = p.id
  LEFT JOIN catalog_source_images csi ON csi.product_image_id = pi.id
  LEFT JOIN catalog_source_textures cst ON cst.product_image_id = pi.id`;
export const SOURCE_EXPR = `COALESCE(csp.source, '${VENDOR_SOURCE}')`;
export const LICENCE_EXPR = `COALESCE(csi.licence->>'spdx', csi.licence->>'id', cst.licence_id)`;
export const allowedExpr = (sourcesParam: string, licencesParam: string): string =>
  `(csp.product_id IS NULL OR (csp.source = ANY(${sourcesParam}::text[]) AND ${LICENCE_EXPR} = ANY(${licencesParam}::text[])))`;
