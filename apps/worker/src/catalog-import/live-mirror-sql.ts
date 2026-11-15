/**
 * M9-1b live mirror: table descriptors and the SQL they generate (pure strings, no connection). One descriptor list drives the
 * upsert, the dry-run diff and the tests, so the three cannot drift.
 *
 * Idempotency (spec section 4): every upsert is `ON CONFLICT (key) DO UPDATE SET ... WHERE (cols) IS DISTINCT FROM (EXCLUDED cols)`,
 * because `products_content_touch_trg` and `product_images_content_touch_trg` bump `content_version` on ANY update, so a no-op
 * rewrite must not happen. Columns marked `immutable` (`kind`, `vendor_id`, and the parent ids) are written on INSERT only and are
 * never in the SET list or the WHERE comparison (`products_kind_immutable_trg`, `products_vendor_immutable_trg`).
 */
export interface Col {
  name: string;
  /** SQL type used for the bound parameter, e.g. `text`, `float8`, `"AnchorType"`, `text[]`. */
  cast: string;
  /** Written on INSERT only (identity / parent link); compared by the dry-run, never updated. */
  immutable?: true;
  /** Filled by `(now() AT TIME ZONE 'UTC')` on insert and on a real update (timestamp without time zone columns). */
  now?: true;
  /** Expression used when the dry-run reads the column back (defaults to the quoted name). */
  sel?: string;
  /** numeric(.., scale): compared after rounding to this scale. */
  scale?: number;
}
export interface TableSpec {
  table: string;
  /** Single-column conflict target. */
  key: string;
  cols: Col[];
  /** `update` = upsert with the IS DISTINCT FROM guard; `nothing` = `ON CONFLICT (key) DO NOTHING` (batch, vendors, categories; a clash on any other unique column raises). */
  onConflict: 'update' | 'nothing';
}
const q = (name: string) => `"${name.replace(/"/g, '""')}"`;
const c = (name: string, cast: string, extra: Partial<Col> = {}): Col => ({ name, cast, ...extra });
const NOW_SQL = "(now() AT TIME ZONE 'UTC')";
const text = (name: string) => c(name, 'text');
const int = (name: string) => c(name, 'int4');
const float = (name: string) => c(name, 'float8');
const bool = (name: string) => c(name, 'bool');
const json = (name: string) => c(name, 'jsonb');
const updatedAt = c('updated_at', 'timestamp', { now: true });
const enumCol = (name: string, type: string) => c(name, `"${type}"`, { sel: `${q(name)}::text` });

export const SPECS = {
  catalog_import_batches: {
    table: 'catalog_import_batches',
    key: 'id',
    onConflict: 'nothing',
    cols: [
      text('id'),
      text('kind'),
      text('status'),
      text('profile'),
      text('tool_commit'),
      text('plan_sha256'),
      text('upload_plan_sha256'),
      text('manifests_sha256'),
      text('registry_sha256'),
      text('report_sha256'),
      text('selection_sha256'),
      text('metadata_sha256'),
      json('counts'),
    ],
  },
  users: {
    table: 'users',
    key: 'id',
    onConflict: 'nothing',
    cols: [
      text('id'),
      text('email'),
      text('password_hash'),
      enumCol('role', 'Role'),
      text('name'),
      bool('email_verified'),
      updatedAt,
    ],
  },
  vendor_profiles: {
    table: 'vendor_profiles',
    key: 'id',
    onConflict: 'nothing',
    cols: [
      text('id'),
      text('user_id'),
      text('company_name'),
      text('slug'),
      text('tax_id'),
      text('description'),
      enumCol('status', 'VendorStatus'),
      text('plan_id'),
      json('contact_prefs'),
      updatedAt,
    ],
  },
  catalog_import_vendors: {
    table: 'catalog_import_vendors',
    key: 'id',
    onConflict: 'nothing',
    cols: [text('id'), text('batch_id'), text('slug'), text('user_id'), text('vendor_profile_id')],
  },
  categories: {
    table: 'categories',
    key: 'id',
    onConflict: 'nothing',
    cols: [
      text('id'),
      text('parent_id'),
      text('name'),
      text('name_en'),
      c('room_types', '"RoomType"[]', { sel: 'room_types::text[]' }),
      text('slug'),
      int('depth'),
      int('sort_order'),
      enumCol('status', 'CategoryStatus'),
    ],
  },
  products: {
    table: 'products',
    key: 'id',
    onConflict: 'update',
    cols: [
      text('id'),
      c('kind', '"ProductKind"', { immutable: true, sel: '"kind"::text' }),
      c('vendor_id', 'text', { immutable: true }),
      text('category_id'),
      text('name'),
      text('slug'),
      text('description'),
      c('price', 'numeric', { scale: 2, sel: 'price::float8' }),
      text('currency'),
      float('width'),
      float('depth'),
      float('height'),
      enumCol('anchor_type', 'AnchorType'),
      enumCol('fixture_type', 'FixtureType'),
      c('materials', 'text[]'),
      c('colours', 'text[]'),
      c('style_tags', 'text[]'),
      text('external_url'),
      c('average_score', 'numeric', { scale: 2, sel: 'average_score::float8' }),
      int('review_count'),
      enumCol('status', 'ProductStatus'),
      bool('is_bundle'),
      updatedAt,
    ],
  },
  product_images: {
    table: 'product_images',
    key: 'id',
    onConflict: 'update',
    cols: [
      text('id'),
      c('product_id', 'text', { immutable: true }),
      text('url'),
      text('object_key'),
      int('width'),
      int('height'),
      int('sort_order'),
    ],
  },
  assets_3d: {
    table: 'assets_3d',
    key: 'id',
    onConflict: 'update',
    cols: [
      text('id'),
      c('product_id', 'text', { immutable: true }),
      enumCol('tier', 'AssetTier'),
      enumCol('source_format', 'AssetSourceFormat'),
      text('glb_object_key'),
      text('glb_url'),
      text('mobile_glb_url'),
      text('usdz_url'),
      text('thumbnail_url'),
      int('triangle_count'),
      float('bounds_width'),
      float('bounds_depth'),
      float('bounds_height'),
      json('height_map'),
      float('recess_depth'),
      text('recess_shape'),
      // CV2-24 4c: the drape metadata and the folded model (nullable; the DB CHECKs keep each group all-or-none).
      c('drape_version', 'int2'),
      float('drape_side'),
      float('drape_foot'),
      float('drape_down'),
      float('drape_ref_w'),
      float('drape_ref_l'),
      text('fold_glb_url'),
      text('fold_mobile_glb_url'),
      float('fold_bounds_width'),
      float('fold_bounds_depth'),
      float('fold_bounds_height'),
      int('fold_triangle_count'),
      int('fold_file_size'),
      int('version'),
      enumCol('status', 'AssetStatus'),
      bool('is_current'),
      updatedAt,
    ],
  },
  product_variants: {
    table: 'product_variants',
    key: 'id',
    onConflict: 'update',
    cols: [
      text('id'),
      c('product_id', 'text', { immutable: true }),
      text('name'),
      enumCol('type', 'VariantType'),
      text('value'),
      c('price_delta', 'numeric', { scale: 2, sel: 'price_delta::float8' }),
      bool('available'),
      int('sort_order'),
      text('sku'),
      int('stock'),
      int('min_stock'),
      int('lead_time_days'),
    ],
  },
  product_surface_specs: {
    table: 'product_surface_specs',
    key: 'product_id',
    onConflict: 'update',
    cols: [
      text('product_id'),
      c('targets', '"SurfaceTarget"[]', { sel: 'targets::text[]' }),
      enumCol('price_unit', 'SurfacePriceUnit'),
      float('repeat_width'),
      float('repeat_height'),
      text('color_map_url'),
      text('normal_map_url'),
      text('roughness_map_url'),
      text('paint_hex'),
      text('paint_code'),
      float('coverage_m2_per_litre'),
      int('coats'),
      float('waste_pct'),
      float('pack_m2'),
    ],
  },
  product_opening_specs: {
    table: 'product_opening_specs',
    key: 'product_id',
    onConflict: 'update',
    cols: [
      text('product_id'),
      enumCol('opening_type', 'OpeningProductType'),
      enumCol('operation', 'OpeningOperation'),
      float('clear_width'),
      float('clear_height'),
      float('sill_height'),
      float('slide_depth'),
      text('stack_hint'),
    ],
  },
  product_families: {
    table: 'product_families',
    key: 'id',
    onConflict: 'update',
    cols: [text('id'), c('vendor_id', 'text', { immutable: true })],
  },
  product_family_members: {
    table: 'product_family_members',
    key: 'product_id',
    onConflict: 'update',
    cols: [
      text('product_id'),
      text('family_id'),
      text('label'),
      enumCol('axis', 'FamilyAxis'),
      text('colour_hex'),
      bool('is_default'),
      int('sort_order'),
    ],
  },
  catalog_source_products: {
    table: 'catalog_source_products',
    key: 'id',
    onConflict: 'update',
    cols: [
      text('id'),
      text('batch_id'),
      text('source'),
      text('product_key'),
      c('product_id', 'text', { immutable: true }),
      text('record_sha256'),
    ],
  },
  catalog_source_models: {
    table: 'catalog_source_models',
    key: 'id',
    onConflict: 'update',
    cols: [
      text('id'),
      text('batch_id'),
      c('source_product_id', 'text', { immutable: true }),
      c('product_id', 'text', { immutable: true }),
      text('model_key'),
      text('upstream_item_id'),
      c('asset_id', 'text', { immutable: true }),
      text('category_slug'),
      text('mount'),
      text('record_sha256'),
      text('private_name'),
      json('licence'),
      text('attribution'),
      text('licence_id'),
      text('licence_url'),
      text('author'),
      text('changes'),
      json('photo_provenance'),
      text('scale_evidence'),
      json('derivation'),
    ],
  },
  catalog_source_images: {
    table: 'catalog_source_images',
    key: 'id',
    onConflict: 'update',
    cols: [
      text('id'),
      c('source_model_id', 'text', { immutable: true }),
      text('sha256'),
      text('role'),
      c('product_image_id', 'text', { immutable: true }),
      json('licence'),
      text('author'),
      text('source_url'),
      text('changes'),
    ],
  },
  catalog_source_textures: {
    table: 'catalog_source_textures',
    key: 'id',
    onConflict: 'update',
    cols: [
      text('id'),
      text('batch_id'),
      c('source_product_id', 'text', { immutable: true }),
      text('slot'),
      text('variant_key'),
      bool('shared'),
      text('sha256'),
      text('object_key'),
      text('product_image_id'),
      text('source'),
      text('asset_id'),
      text('licence_id'),
      text('licence_url'),
      text('author'),
      text('source_url'),
      text('changes'),
    ],
  },
} satisfies Record<string, TableSpec>;
export type TableName = keyof typeof SPECS;

/** The value bound for a column: jsonb is serialised, everything else is passed as is (pg turns JS arrays into array literals). */
export const paramValue = (col: Col, value: unknown): unknown => {
  if (value === undefined || value === null) return null;
  return col.cast === 'jsonb' ? JSON.stringify(value) : value;
};
/** Bound parameters per statement stay far below the protocol limit of 65535. */
export const MAX_PARAMS = 20_000;
export const rowsPerStatement = (spec: TableSpec) =>
  Math.max(1, Math.floor(MAX_PARAMS / spec.cols.filter((x) => !x.now).length));

export function buildUpsert(spec: TableSpec, rows: Record<string, unknown>[]) {
  if (!rows.length) throw new Error('live_mirror_empty_statement');
  const bound = spec.cols.filter((x) => !x.now);
  if (rows.length * bound.length > 65_000) throw new Error('live_mirror_statement_too_large');
  const values: unknown[] = [];
  const tuples = rows.map((row) => {
    const slots = spec.cols.map((col) => {
      if (col.now) return NOW_SQL;
      if (!(col.name in row))
        throw new Error(`live_mirror_missing_column:${spec.table}.${col.name}`);
      values.push(paramValue(col, row[col.name]));
      return `$${values.length}::${col.cast}`;
    });
    return `(${slots.join(',')})`;
  });
  const head = `INSERT INTO ${q(spec.table)} (${spec.cols.map((x) => q(x.name)).join(',')}) VALUES ${tuples.join(',')}`;
  if (spec.onConflict === 'nothing')
    return { text: `${head} ON CONFLICT (${q(spec.key)}) DO NOTHING`, values };
  const compared = spec.cols.filter((x) => x.name !== spec.key && !x.immutable && !x.now);
  const assignments = [
    ...compared.map((x) => `${q(x.name)}=EXCLUDED.${q(x.name)}`),
    ...spec.cols.filter((x) => x.now).map((x) => `${q(x.name)}=${NOW_SQL}`),
  ];
  // Nothing to compare (only the key and immutable columns): DO NOTHING returns exactly the inserted rows.
  if (!compared.length)
    return {
      text: `${head} ON CONFLICT (${q(spec.key)}) DO NOTHING RETURNING ${q(spec.key)} AS key, true AS inserted`,
      values,
    };
  const left = compared.map((x) => `${q(spec.table)}.${q(x.name)}`).join(',');
  const right = compared.map((x) => `EXCLUDED.${q(x.name)}`).join(',');
  return {
    text:
      `${head} ON CONFLICT (${q(spec.key)}) DO UPDATE SET ${assignments.join(',')} ` +
      `WHERE (${left}) IS DISTINCT FROM (${right}) RETURNING ${q(spec.key)} AS key, (xmax = 0) AS inserted`,
    values,
  };
}

/** Dry-run read of the existing rows for a set of keys, with every column in a comparable shape. */
export function buildSelectExisting(spec: TableSpec, keys: string[]) {
  const select = spec.cols
    .filter((x) => !x.now)
    .map((x) => `${x.sel ?? q(x.name)} AS ${q(x.name)}`)
    .join(',');
  return {
    text: `SELECT ${select} FROM ${q(spec.table)} WHERE ${q(spec.key)} = ANY($1::text[])`,
    values: [keys],
  };
}
const canonical = (value: unknown): string => {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object')
    return `{${Object.keys(value as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(value);
};
/** Order-independent, type-tolerant representation of one cell, for the dry-run comparison only. */
export const normalise = (col: Col, value: unknown): string => {
  if (value === null || value === undefined) return 'null';
  if (col.scale !== undefined) return Number(value).toFixed(col.scale);
  return canonical(value);
};
/** Columns that differ between a planned row and the stored row (immutables included, so the caller can flag them). */
export function differingColumns(
  spec: TableSpec,
  planned: Record<string, unknown>,
  stored: Record<string, unknown>,
): { changed: string[]; immutableMismatch: string[] } {
  const changed: string[] = [];
  const immutableMismatch: string[] = [];
  for (const col of spec.cols) {
    if (col.now || col.name === spec.key) continue;
    const same = normalise(col, planned[col.name]) === normalise(col, stored[col.name]);
    if (same) continue;
    if (col.immutable) immutableMismatch.push(col.name);
    else changed.push(col.name);
  }
  return { changed, immutableMismatch };
}
export { canonical };
