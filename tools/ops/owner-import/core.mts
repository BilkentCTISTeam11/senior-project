/**
 * OPS-01b pure operations (owner import, schema of main f63e42f and later). No IO, no logging of rows,
 * names, e-mail addresses or validation issue contents. The scene schema is main's own, imported from this checkout.
 */
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const { RoomDocumentSchema, SceneDocumentSchema } = await import(
  pathToFileURL(resolve(REPO_ROOT, 'packages/scene-schema/src/index.ts')).href
);
// The semantic validators RoomsService runs on create/update (needs the workspace packages built: pnpm -r build).
const {
  validatePolygon,
  validateRaisedAreas,
  validateCeilingAreas,
  validateStructures,
  validateStructureOpenings,
  wallsOf,
  openingsOverlap,
} = await import(pathToFileURL(resolve(REPO_ROOT, 'packages/scene-engine/src/index.ts')).href);

/** Issue codes (never messages or values) the room validators of RoomsService report for a parsed document. */
export function semanticIssues(document: any): string[] {
  const codes: string[] = [];
  const polygon = validatePolygon(document.floorPolygon);
  for (const i of polygon) codes.push(`POLYGON:${i.code ?? 'ISSUE'}`);
  if (polygon.length === 0) {
    const walls = wallsOf(document.floorPolygon);
    document.openings.forEach((o: any, i: number) => {
      const wall = walls[o.wallIndex];
      if (!wall) codes.push('OPENING_WALL');
      else if (o.offset + o.width > wall.length + 1e-6) codes.push('OPENING_TOO_WIDE');
      for (const b of document.openings.slice(i + 1))
        if (b.wallIndex === o.wallIndex && openingsOverlap(o, b)) codes.push('OPENING_OVERLAP');
    });
  }
  for (const [name, fn] of [
    ['RAISED_AREA', validateRaisedAreas],
    ['CEILING_AREA', validateCeilingAreas],
    ['STRUCTURE', validateStructures],
    ['STRUCTURE_OPENING', validateStructureOpenings],
  ] as const)
    for (const i of fn(document)) codes.push(`${name}:${i.code ?? 'ISSUE'}`);
  return codes;
}

export type Row = Record<string, any>;

/** What `export` reads from the source database. The owner's password hash and e-mail are never part of it. */
export interface Bundle {
  /** Id of the owner's row in the SOURCE database, used only for ownership checks. */
  sourceUserId: string;
  rooms: Row[];
  designs: Row[];
  openings?: Row[];
  products: { id: string; slug: string }[];
  variants: { id: string; product_slug: string; name: string }[];
}

export interface SnapshotProduct {
  id: string;
  slug: string;
  kind: 'OBJECT' | 'SURFACE';
  visible: boolean;
  assetVersion: number | null;
  hasSurface: boolean;
  hasOpening: boolean;
  variants: { id: string; name: string }[];
}
export interface SnapshotPlan {
  id: string;
  code: string;
  room_quota: number | null;
  design_quota: number | null;
  capture_enabled: boolean;
  ai_allowance: number;
}
export interface CatalogSnapshot {
  database: string;
  migrations: string[];
  plans: SnapshotPlan[];
  products: SnapshotProduct[];
}

export const COLUMNS = {
  rooms: [
    'id',
    'user_id',
    'name',
    'source',
    'origin_class',
    'is_template',
    'template_key',
    'floor_polygon',
    'ceiling_height',
    'document',
    'capture_status',
    'capture_report',
    'schema_version',
    'created_at',
    'updated_at',
  ],
  room_openings: [
    'id',
    'room_id',
    'wall_index',
    'type',
    'width',
    'height',
    'sill_height',
    'offset',
    'swing',
  ],
  designs: [
    'id',
    'user_id',
    'room_id',
    'name',
    'scene',
    'schema_version',
    'version',
    'item_count',
    'thumbnail_url',
    'created_at',
    'updated_at',
  ],
} as const;
/** Timestamp columns are exported as text so no time zone conversion ever touches them. */
export const TIMESTAMP_COLUMNS = new Set(['created_at', 'updated_at']);

export const CAPTURE_STATUSES = ['PENDING', 'VALIDATED', 'NEEDS_USER', 'REJECTED'] as const;
export type CaptureMode = 'keep' | 'pending';
export type RoomFilter = 'all' | 'capture';

const pick = (row: Row, columns: readonly string[]) =>
  Object.fromEntries(columns.filter((k) => Object.hasOwn(row, k)).map((k) => [k, row[k]]));
const unique = (rows: Row[], field = 'id') => {
  const values = rows.map((row) => row[field]);
  if (
    values.some((value) => typeof value !== 'string' || !value) ||
    new Set(values).size !== values.length
  )
    throw new Error('DuplicateOrInvalidIdentifier');
};
const parseJson = (input: unknown) => (typeof input === 'string' ? JSON.parse(input) : input);

export interface TransformOptions {
  rooms?: RoomFilter;
  captureMode?: CaptureMode;
}

const URL_LIKE = /^(?:[a-z][a-z0-9+.-]*:\/\/|\/\/|data:)/i;
/** JSON paths (never values) of strings that look like a URL or a storage reference. */
export function scanStorageRefs(value: unknown, path = '$', out: string[] = []): string[] {
  if (typeof value === 'string') {
    if (URL_LIKE.test(value)) out.push(path);
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => scanStorageRefs(v, `${path}[${i}]`, out));
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) scanStorageRefs(v, `${path}.${k}`, out);
  }
  return out;
}
/** Object key of a local-bucket URL (`http://host/bucket/key` -> `key`); null if it is not a URL. */
function keyOfUrl(url: string): string | null {
  try {
    const parts = new URL(url).pathname.split('/').filter(Boolean);
    return parts.length > 1 ? parts.slice(1).join('/') : null;
  } catch {
    return null;
  }
}

export interface TransformReport extends Record<string, number> {}

export function transform(
  input: Bundle,
  options: TransformOptions = {},
): {
  bundle: Bundle;
  report: TransformReport;
  cleared: { textureKeys: string[] };
  semantic: { roomId: string; codes: string[] }[];
} {
  const filter = options.rooms ?? 'all';
  const mode = options.captureMode ?? 'keep';
  if (typeof input.sourceUserId !== 'string' || !input.sourceUserId)
    throw new Error('InvalidOwner');
  const report: TransformReport = {
    rooms_input: input.rooms.length,
    rooms_kept: 0,
    rooms_skipped_invalid: 0,
    rooms_skipped_deleted: 0,
    rooms_skipped_filter: 0,
    designs_input: input.designs.length,
    designs_kept: 0,
    designs_skipped_invalid: 0,
    designs_skipped_missing_room: 0,
    designs_skipped_room_mismatch: 0,
    designs_skipped_deleted: 0,
    textures_cleared: 0,
    thumbnails_cleared: 0,
    rooms_semantic_issues: 0,
    capture_rooms: 0,
    captured_objects: 0,
    captured_edits: 0,
    structures: 0,
    ceiling_areas: 0,
    openings: 0,
  };
  const rooms: Row[] = [],
    designs: Row[] = [],
    openings: Row[] = [];
  const textureKeys: string[] = [];
  const semantic: { roomId: string; codes: string[] }[] = [];
  unique(input.rooms);
  unique(input.designs);
  for (const source of input.rooms) {
    if (source.user_id !== input.sourceUserId) throw new Error('SourceOwnershipMismatch');
    if (source.deleted_at != null) {
      report.rooms_skipped_deleted++;
      continue;
    }
    if (filter === 'capture' && source.source !== 'CAPTURE') {
      report.rooms_skipped_filter++;
      continue;
    }
    let parsed;
    try {
      parsed = RoomDocumentSchema.safeParse(parseJson(source.document));
    } catch {
      report.rooms_skipped_invalid++;
      continue;
    }
    if (!parsed.success) {
      report.rooms_skipped_invalid++;
      continue;
    }
    const document = parsed.data;
    const codes = semanticIssues(document);
    if (codes.length) semantic.push({ roomId: source.id, codes });
    for (const captured of document.capturedObjects)
      if (captured.textureUrl !== undefined) {
        const key = keyOfUrl(captured.textureUrl);
        if (key) textureKeys.push(key);
        delete captured.textureUrl;
        report.textures_cleared++;
      }
    if (source.is_template || source.template_key != null)
      throw new Error('OwnerTemplateUnexpected');
    if (source.capture_status != null && !CAPTURE_STATUSES.includes(source.capture_status))
      throw new Error('InvalidCaptureStatus');
    let captureStatus = source.capture_status ?? null;
    let captureReport = source.capture_report == null ? null : parseJson(source.capture_report);
    if (
      captureReport !== null &&
      (typeof captureReport !== 'object' || Array.isArray(captureReport))
    )
      throw new Error('InvalidCaptureReport');
    if (mode === 'pending' && source.source === 'CAPTURE' && captureStatus !== null) {
      // Let the live worker validate the room under the live rules; the stale report is not carried.
      captureStatus = 'PENDING';
      captureReport = null;
    }
    const room: Row = {
      ...pick(source, COLUMNS.rooms),
      floor_polygon: document.floorPolygon,
      ceiling_height: document.ceilingHeight,
      document,
      capture_status: captureStatus,
      capture_report: captureReport,
      schema_version: document.schemaVersion,
    };
    delete (room as Row).user_id; // the live user id is resolved inside the SQL
    rooms.push(room);
    if (room.source === 'CAPTURE') report.capture_rooms++;
    report.captured_objects += document.capturedObjects.length;
    report.structures += document.structures?.length ?? 0;
    report.ceiling_areas += document.ceilingAreas?.length ?? 0;
    for (const o of document.openings)
      openings.push({
        id: o.id,
        room_id: room.id,
        wall_index: o.wallIndex,
        type: o.type,
        width: o.width,
        height: o.height,
        sill_height: o.sillHeight,
        offset: o.offset,
        swing: o.swing,
      });
  }
  unique(openings);
  const roomIds = new Set(rooms.map((room) => room.id));
  for (const source of input.designs) {
    if (source.user_id !== input.sourceUserId) throw new Error('SourceOwnershipMismatch');
    if (source.deleted_at != null) {
      report.designs_skipped_deleted++;
      continue;
    }
    if (!roomIds.has(source.room_id)) {
      report.designs_skipped_missing_room++;
      continue;
    }
    let parsed;
    try {
      parsed = SceneDocumentSchema.safeParse(parseJson(source.scene));
    } catch {
      report.designs_skipped_invalid++;
      continue;
    }
    if (!parsed.success) {
      report.designs_skipped_invalid++;
      continue;
    }
    if (parsed.data.roomId !== source.room_id) {
      report.designs_skipped_room_mismatch++;
      continue;
    }
    unique(parsed.data.items);
    if (source.thumbnail_url != null) report.thumbnails_cleared++;
    report.captured_edits += parsed.data.capturedEdits?.length ?? 0;
    const design = {
      ...pick(source, COLUMNS.designs),
      scene: parsed.data,
      item_count: parsed.data.items.length,
      schema_version: parsed.data.schemaVersion,
      thumbnail_url: null,
    };
    delete (design as Row).user_id;
    designs.push(design);
  }
  report.rooms_semantic_issues = semantic.length;
  Object.assign(report, {
    rooms_kept: rooms.length,
    designs_kept: designs.length,
    openings: openings.length,
  });
  return {
    bundle: {
      sourceUserId: input.sourceUserId,
      rooms,
      designs,
      openings,
      products: structuredClone(input.products),
      variants: structuredClone(input.variants),
    },
    report,
    cleared: { textureKeys },
    semantic,
  };
}

export interface MapReport extends Record<string, number> {}
export interface UnmappedProduct {
  slug: string | null;
  where: 'item' | 'material' | 'opening';
  reason: 'missing_source' | 'missing_target' | 'not_usable';
  count: number;
}

export function mapCatalog(
  input: Bundle,
  snapshot: CatalogSnapshot,
  slugMap: Record<string, string> = {},
): { bundle: Bundle; report: MapReport; unmapped: UnmappedProduct[] } {
  const bundle = structuredClone(input);
  unique(bundle.products);
  unique(bundle.variants);
  unique(snapshot.products);
  unique(snapshot.products, 'slug');
  for (const product of snapshot.products) {
    unique(product.variants);
    unique(product.variants, 'name');
  }
  const sourceProducts = new Map(bundle.products.map((p) => [p.id, p.slug]));
  const sourceVariants = new Map(bundle.variants.map((v) => [v.id, v]));
  const targets = new Map(snapshot.products.map((p) => [p.slug, p]));
  const report: MapReport = {
    items_input: 0,
    items_kept: 0,
    items_removed_missing_source: 0,
    items_removed_missing_target: 0,
    items_removed_not_usable: 0,
    items_removed_surface_cascade: 0,
    material_refs_input: 0,
    material_refs_kept: 0,
    material_refs_dropped: 0,
    opening_refs_input: 0,
    opening_refs_kept: 0,
    opening_refs_dropped: 0,
    variants_mapped: 0,
    variants_cleared: 0,
    lighting_references_removed: 0,
    captured_edits_dropped: 0,
    designs_with_removed_items: 0,
  };
  const unmappedCounts = new Map<string, UnmappedProduct>();
  const note = (
    slug: string | null,
    where: UnmappedProduct['where'],
    reason: UnmappedProduct['reason'],
  ) => {
    const key = `${slug}|${where}|${reason}`;
    const entry = unmappedCounts.get(key) ?? { slug, where, reason, count: 0 };
    entry.count++;
    unmappedCounts.set(key, entry);
  };

  type Need = 'OBJECT' | 'SURFACE' | 'OPENING';
  const usable = (target: SnapshotProduct, need: Need) =>
    target.visible &&
    (need === 'SURFACE'
      ? target.kind === 'SURFACE' && target.hasSurface
      : target.kind === 'OBJECT' &&
        target.assetVersion !== null &&
        (need !== 'OPENING' || target.hasOpening));
  const resolve = (
    productId: string,
    variantId: string | null | undefined,
    need: Need,
  ):
    | { ok: true; target: SnapshotProduct; variantId: string | null }
    | { ok: false; reason: UnmappedProduct['reason']; slug: string | null } => {
    const sourceSlug = sourceProducts.get(productId) ?? null;
    if (!sourceSlug) return { ok: false, reason: 'missing_source', slug: null };
    const slug = slugMap[sourceSlug] ?? sourceSlug;
    const target = targets.get(slug);
    if (!target) return { ok: false, reason: 'missing_target', slug: sourceSlug };
    if (!usable(target, need)) return { ok: false, reason: 'not_usable', slug: sourceSlug };
    let mapped: string | null = null;
    if (variantId) {
      const prior = sourceVariants.get(variantId);
      if (prior?.product_slug === sourceSlug)
        mapped = target.variants.find((v) => v.name === prior.name)?.id ?? null;
      if (mapped) report.variants_mapped++;
      else report.variants_cleared++;
    }
    return { ok: true, target, variantId: mapped };
  };

  for (const design of bundle.designs) {
    const scene = SceneDocumentSchema.parse(design.scene);
    report.items_input += scene.items.length;
    const removed = new Set<string>();
    const resolved = new Map<string, { target: SnapshotProduct; variantId: string | null }>();
    for (const item of scene.items) {
      const r = resolve(item.productId, item.variantId, 'OBJECT');
      if (r.ok) {
        resolved.set(item.id, r);
        continue;
      }
      removed.add(item.id);
      report[`items_removed_${r.reason}`]++;
      note(r.slug, 'item', r.reason);
    }
    // Iterate to a fixed point: a surface may itself host another surface item.
    let changed = true;
    while (changed) {
      changed = false;
      for (const item of scene.items)
        if (
          !removed.has(item.id) &&
          item.anchor === 'SURFACE' &&
          (!item.parentItemId ||
            removed.has(item.parentItemId) ||
            !scene.items.some((parent: any) => parent.id === item.parentItemId))
        ) {
          removed.add(item.id);
          report.items_removed_surface_cascade++;
          changed = true;
        }
    }
    if (removed.size) report.designs_with_removed_items++;
    scene.items = scene.items
      .filter((item: any) => !removed.has(item.id))
      .map((item: any) => {
        const r = resolved.get(item.id)!;
        return {
          ...item,
          productId: r.target.id,
          variantId: r.variantId,
          assetVersion: r.target.assetVersion!,
        };
      });
    const survivors = new Set(scene.items.map((item: any) => item.id));
    if (scene.lighting.fixtureItemId && !survivors.has(scene.lighting.fixtureItemId)) {
      scene.lighting.fixtureItemId = null;
      report.lighting_references_removed++;
    }
    if (scene.lighting.fixtures)
      scene.lighting.fixtures = scene.lighting.fixtures.filter((fixture: any) => {
        if (survivors.has(fixture.itemId)) return true;
        report.lighting_references_removed++;
        return false;
      });
    // A captured object replaced by an item that no longer exists comes back as scanned: drop that stale edit.
    if (scene.capturedEdits) {
      const before = scene.capturedEdits.length;
      scene.capturedEdits = scene.capturedEdits.filter(
        (edit: any) => !edit.replacedByItemId || survivors.has(edit.replacedByItemId),
      );
      report.captured_edits_dropped += before - scene.capturedEdits.length;
    }

    // Material and opening references: an unusable product falls back to the material key / default finish.
    const materials: any[] = [
      scene.floor,
      scene.defaultWall,
      ...(scene.ceiling ? [scene.ceiling] : []),
      ...scene.walls.map((w: any) => w.material),
      ...(scene.structureFinishes ?? []).map((f: any) => f.material),
    ];
    for (const material of materials) {
      if (!material.productId) continue;
      report.material_refs_input++;
      const r = resolve(material.productId, material.variantId, 'SURFACE');
      if (r.ok) {
        material.productId = r.target.id;
        if (r.variantId) material.variantId = r.variantId;
        else delete material.variantId;
        report.material_refs_kept++;
      } else {
        delete material.productId;
        delete material.variantId;
        report.material_refs_dropped++;
        note(r.slug, 'material', r.reason);
      }
    }
    for (const finish of scene.openings) {
      if (!finish.productId) continue;
      report.opening_refs_input++;
      const r = resolve(finish.productId, finish.variantId, 'OPENING');
      if (r.ok) {
        finish.productId = r.target.id;
        if (r.variantId) finish.variantId = r.variantId;
        else delete finish.variantId;
        report.opening_refs_kept++;
      } else {
        delete finish.productId;
        delete finish.variantId;
        report.opening_refs_dropped++;
        note(r.slug, 'opening', r.reason);
      }
    }
    design.scene = SceneDocumentSchema.parse(scene);
    design.item_count = scene.items.length;
    design.thumbnail_url = null;
    report.items_kept += scene.items.length;
  }
  return {
    bundle,
    report,
    unmapped: [...unmappedCounts.values()].sort((a, b) =>
      `${a.slug}${a.where}`.localeCompare(`${b.slug}${b.where}`),
    ),
  };
}

// ───────────────────────────── SQL generation ─────────────────────────────

class Raw {
  constructor(readonly sql: string) {}
}
function literal(value: unknown): string {
  if (value instanceof Raw) return value.sql;
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('InvalidSqlValue');
    return String(value);
  }
  if (typeof value !== 'string' || value.includes('\0')) throw new Error('InvalidSqlValue');
  return `E'${value.replaceAll('\\', '\\\\').replaceAll("'", "''")}'`;
}
const jsonColumns = new Set(['floor_polygon', 'document', 'scene', 'capture_report']);
function insert(table: keyof typeof COLUMNS, rows: Row[]): string {
  return rows
    .map((row) => {
      const withOwner =
        table === 'rooms' || table === 'designs' ? { ...row, user_id: new Raw('v_user') } : row;
      const columns = COLUMNS[table].filter((column) => Object.hasOwn(withOwner, column));
      if (
        !columns.includes('id') ||
        (table !== 'room_openings' && !columns.includes('updated_at' as never))
      )
        throw new Error('MissingRequiredSqlColumn');
      const values = columns.map((column) =>
        jsonColumns.has(column) && withOwner[column] !== null
          ? literal(JSON.stringify(withOwner[column])) + '::jsonb'
          : literal(withOwner[column]),
      );
      return `INSERT INTO "${table}" (${columns.map((c) => `"${c}"`).join(', ')}) VALUES (${values.join(', ')});`;
    })
    .join('\n');
}

export const ALLOWED_DATABASES = [
  'keyif',
  'keyif_owner_rehearsal',
  'keyif_restore_rehearsal',
] as const;
/** Scratch databases of the opt-in integration test (integration.test.mts). Never matches `keyif` itself. */
export const INTEGRATION_DATABASE = /^keyif_owner_it[a-z0-9_]{0,30}$/;
export function parseExpectDb(value?: unknown): string {
  if (
    typeof value !== 'string' ||
    !((ALLOWED_DATABASES as readonly string[]).includes(value) || INTEGRATION_DATABASE.test(value))
  )
    throw new Error('ImportExpectDbInvalid');
  return value;
}
export function parsePlanCode(value?: unknown): string {
  if (value === undefined) return 'user_premium_annual';
  if (typeof value !== 'string' || !/^[a-z0-9_]{1,64}$/.test(value))
    throw new Error('ImportPlanCodeInvalid');
  return value;
}

export interface SqlOptions {
  expectDb: string;
  planCode: string;
  /** Migration names of this checkout; every one must be finished in the target, and no other. */
  migrations: string[];
}

export function generateSql(
  bundle: Bundle,
  snapshot: CatalogSnapshot,
  options: SqlOptions,
): string {
  if (!bundle.openings) throw new Error('TransformRequired');
  parseExpectDb(options.expectDb);
  const planCode = parsePlanCode(options.planCode);
  const plan = snapshot.plans.find((p) => p.code === planCode);
  if (!plan) throw new Error('ImportPlanUnknown');
  if (options.migrations.length === 0) throw new Error('ImportMigrationsMissing');
  const rooms = bundle.rooms.length;
  const openings = bundle.openings.length;
  const designs = bundle.designs.length;
  if (plan.room_quota !== null && rooms > plan.room_quota) throw new Error('ImportOverRoomQuota');
  if (plan.design_quota !== null && designs > plan.design_quota)
    throw new Error('ImportOverDesignQuota');

  // Every product and variant the mapped scenes use, re-verified inside the transaction with every condition
  // snapshot.sql applies for "usable" (ACTIVE, not taken down, vendor APPROVED, current VALIDATED asset, spec rows).
  const used = new Map<
    string,
    { slug: string; kind: string; av: number | null; surface: boolean; opening: boolean }
  >();
  const usedVariants = new Map<string, { id: string; productId: string; name: string }>();
  const byId = new Map(snapshot.products.map((p) => [p.id, p]));
  for (const design of bundle.designs) {
    const scene = SceneDocumentSchema.parse(design.scene);
    const refs: {
      productId?: string;
      variantId?: string | null;
      role: 'item' | 'surface' | 'opening';
    }[] = [
      ...scene.items.map((i: any) => ({ ...i, role: 'item' as const })),
      ...[
        scene.floor,
        scene.defaultWall,
        ...(scene.ceiling ? [scene.ceiling] : []),
        ...scene.walls.map((w: any) => w.material),
        ...(scene.structureFinishes ?? []).map((f: any) => f.material),
      ].map((m: any) => ({ ...m, role: 'surface' as const })),
      ...scene.openings.map((o: any) => ({ ...o, role: 'opening' as const })),
    ];
    for (const ref of refs) {
      if (!ref.productId) continue;
      const product = byId.get(ref.productId);
      if (!product) throw new Error('MappedProductNotInSnapshot');
      const prior = used.get(product.id);
      used.set(product.id, {
        slug: product.slug,
        kind: product.kind,
        av: product.kind === 'OBJECT' ? product.assetVersion : null,
        surface: (prior?.surface ?? false) || ref.role === 'surface',
        opening: (prior?.opening ?? false) || ref.role === 'opening',
      });
      if (ref.variantId) {
        const variant = product.variants.find((v) => v.id === ref.variantId);
        if (!variant) throw new Error('MappedVariantNotInSnapshot');
        usedVariants.set(`${variant.id}|${product.id}`, {
          id: variant.id,
          productId: product.id,
          name: variant.name,
        });
      }
    }
  }

  const ids = (rows: Row[]) => rows.map((r) => literal(r.id)).join(', ');
  const q = (s: string) => literal(s);
  let body = `DECLARE v_email text; v_user text; v_role text; v_status text; v_deleted timestamp;\n`;
  body += `  v_plan_id text; v_allowance integer; v_room_quota integer; v_design_quota integer;\n`;
  body += `  b_users bigint; b_rooms bigint; b_openings bigint; b_designs bigint; b_subs bigint;\n`;
  body += `  o_rooms bigint; o_openings bigint; o_designs bigint; o_active bigint; o_plan text; a_users bigint;\n`;
  body += `BEGIN\n`;
  body += `IF current_database() <> ${q(options.expectDb)} THEN RAISE EXCEPTION 'ImportDatabaseForbidden: connected to %, expected ${options.expectDb}', current_database(); END IF;\n`;
  body += `IF (SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL) <> ${options.migrations.length}\n`;
  body += `   OR (SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL) <> 0\n`;
  body += `   OR EXISTS (SELECT 1 FROM unnest(ARRAY[${options.migrations.map(q).join(', ')}]) AS m(name) WHERE NOT EXISTS (SELECT 1 FROM _prisma_migrations x WHERE x.migration_name = m.name AND x.finished_at IS NOT NULL AND x.rolled_back_at IS NULL))\n`;
  body += `THEN RAISE EXCEPTION 'ImportMigrationsMismatch: the target schema is not the one this tool was built for'; END IF;\n`;
  body += `v_email := current_setting('import.owner_email', true);\n`;
  body += `IF coalesce(v_email, '') = '' THEN RAISE EXCEPTION 'ImportOwnerEmailMissing: pass -v owner_email=...'; END IF;\n`;
  body += `SELECT id, role::text, status::text, deleted_at INTO v_user, v_role, v_status, v_deleted FROM users WHERE lower(email) = lower(v_email);\n`;
  body += `IF v_user IS NULL THEN RAISE EXCEPTION 'ImportOwnerAccountMissing: the owner must register first'; END IF;\n`;
  body += `IF v_role <> 'END_USER' OR v_status <> 'ACTIVE' OR v_deleted IS NOT NULL THEN RAISE EXCEPTION 'ImportOwnerAccountUnusable'; END IF;\n`;
  body += `-- Rerun guard: the account must own no room or design yet (also covers soft-deleted rows), and no id may exist.\n`;
  body += `IF EXISTS (SELECT 1 FROM rooms WHERE user_id = v_user) OR EXISTS (SELECT 1 FROM designs WHERE user_id = v_user) THEN RAISE EXCEPTION 'ImportOwnerNotEmpty: already imported, or the account has content of its own'; END IF;\n`;
  if (rooms)
    body += `IF EXISTS (SELECT 1 FROM rooms WHERE id IN (${ids(bundle.rooms)})) THEN RAISE EXCEPTION 'ImportIdCollision: rooms'; END IF;\n`;
  if (openings)
    body += `IF EXISTS (SELECT 1 FROM room_openings WHERE id IN (${ids(bundle.openings)})) THEN RAISE EXCEPTION 'ImportIdCollision: room_openings'; END IF;\n`;
  if (designs)
    body += `IF EXISTS (SELECT 1 FROM designs WHERE id IN (${ids(bundle.designs)})) THEN RAISE EXCEPTION 'ImportIdCollision: designs'; END IF;\n`;
  if (used.size) {
    const values = [...used.entries()]
      .map(
        ([id, p]) =>
          `(${q(id)}, ${q(p.slug)}, ${q(p.kind)}, ${p.av ?? 'NULL'}, ${p.surface}, ${p.opening})`,
      )
      .join(', ');
    body += `IF (SELECT count(*) FROM products p JOIN vendor_profiles vp ON vp.id = p.vendor_id JOIN (VALUES ${values}) AS v(id, slug, kind, av, needs_surface, needs_opening) ON v.id = p.id AND v.slug = p.slug AND v.kind = p.kind::text WHERE p.deleted_at IS NULL AND p.status = 'ACTIVE' AND p.taken_down_at IS NULL AND vp.status = 'APPROVED'\n`;
    body += `   AND (v.av IS NULL OR EXISTS (SELECT 1 FROM assets_3d a WHERE a.product_id = p.id AND a.is_current AND a.status = 'VALIDATED' AND a.version = v.av::int))\n`;
    body += `   AND (NOT v.needs_surface OR EXISTS (SELECT 1 FROM product_surface_specs s WHERE s.product_id = p.id))\n`;
    body += `   AND (NOT v.needs_opening OR EXISTS (SELECT 1 FROM product_opening_specs o WHERE o.product_id = p.id))) <> ${used.size}\n`;
    body += `THEN RAISE EXCEPTION 'ImportCatalogDrift: a mapped product changed since the snapshot'; END IF;\n`;
  }
  if (usedVariants.size) {
    const values = [...usedVariants.values()]
      .map((v) => `(${q(v.id)}, ${q(v.productId)}, ${q(v.name)})`)
      .join(', ');
    body += `IF (SELECT count(*) FROM product_variants pv JOIN (VALUES ${values}) AS v(id, product_id, name) ON v.id = pv.id AND v.product_id = pv.product_id AND v.name = pv.name) <> ${usedVariants.size} THEN RAISE EXCEPTION 'ImportCatalogDrift: a mapped variant changed since the snapshot'; END IF;\n`;
  }
  body += `SELECT id, ai_allowance, room_quota, design_quota INTO STRICT v_plan_id, v_allowance, v_room_quota, v_design_quota FROM plan_definitions WHERE id = ${q(plan.id)} AND code = ${q(plan.code)} AND audience = 'END_USER';\n`;
  body += `IF (v_room_quota IS NOT NULL AND ${rooms} > v_room_quota) OR (v_design_quota IS NOT NULL AND ${designs} > v_design_quota) THEN RAISE EXCEPTION 'ImportOverQuota: the plan does not allow this many rooms or designs'; END IF;\n`;
  body += `SELECT (SELECT count(*) FROM users), (SELECT count(*) FROM rooms), (SELECT count(*) FROM room_openings), (SELECT count(*) FROM designs), (SELECT count(*) FROM user_subscriptions) INTO b_users, b_rooms, b_openings, b_designs, b_subs;\n`;
  body += `RAISE NOTICE 'ImportCounts %', json_build_object('phase', 'before', 'users', b_users, 'rooms', b_rooms, 'room_openings', b_openings, 'designs', b_designs, 'user_subscriptions', b_subs, 'owner_rooms', 0, 'owner_designs', 0)::text;\n`;
  body +=
    insert('rooms', bundle.rooms) +
    '\n' +
    insert('room_openings', bundle.openings) +
    '\n' +
    insert('designs', bundle.designs) +
    '\n';
  body += `-- Same state as POST /users/me/plan (EntitlementsService.switchUserPlan): cancel the active subscriptions, create one on the plan.\n`;
  body += `UPDATE user_subscriptions SET status = 'CANCELLED' WHERE user_id = v_user AND status = 'ACTIVE';\n`;
  body += `INSERT INTO user_subscriptions (id, user_id, plan_id, status, started_at, expires_at, ai_allowance_remaining) VALUES (gen_random_uuid(), v_user, v_plan_id, 'ACTIVE', (now() AT TIME ZONE 'UTC'), NULL, v_allowance);\n`;
  body += `SELECT (SELECT count(*) FROM rooms WHERE user_id = v_user AND deleted_at IS NULL), (SELECT count(*) FROM room_openings WHERE room_id IN (SELECT id FROM rooms WHERE user_id = v_user)), (SELECT count(*) FROM designs WHERE user_id = v_user AND deleted_at IS NULL), (SELECT count(*) FROM user_subscriptions WHERE user_id = v_user AND status = 'ACTIVE'), (SELECT p.code FROM user_subscriptions s JOIN plan_definitions p ON p.id = s.plan_id WHERE s.user_id = v_user AND s.status = 'ACTIVE' ORDER BY s.started_at DESC LIMIT 1) INTO o_rooms, o_openings, o_designs, o_active, o_plan;\n`;
  body += `SELECT (SELECT count(*) FROM users) INTO a_users;\n`;
  body += `IF o_rooms <> ${rooms} OR o_openings <> ${openings} OR o_designs <> ${designs} OR o_active <> 1 OR o_plan <> ${q(plan.code)} THEN RAISE EXCEPTION 'ImportCountMismatch: owner scope'; END IF;\n`;
  body += `IF a_users <> b_users OR (SELECT count(*) FROM rooms) <> b_rooms + ${rooms} OR (SELECT count(*) FROM room_openings) <> b_openings + ${openings} OR (SELECT count(*) FROM designs) <> b_designs + ${designs} OR (SELECT count(*) FROM user_subscriptions) <> b_subs + 1 THEN RAISE EXCEPTION 'ImportCountMismatch: global scope'; END IF;\n`;
  body += `RAISE NOTICE 'ImportCounts %', json_build_object('phase', 'after', 'users', a_users, 'rooms', (SELECT count(*) FROM rooms), 'room_openings', (SELECT count(*) FROM room_openings), 'designs', (SELECT count(*) FROM designs), 'user_subscriptions', (SELECT count(*) FROM user_subscriptions), 'owner_rooms', o_rooms, 'owner_room_openings', o_openings, 'owner_designs', o_designs, 'owner_active_plan', o_plan)::text;\n`;
  body += 'END;';
  let suffix = 0,
    delimiter = '$ops_import$';
  while (body.includes(delimiter)) delimiter = `$ops_import_${++suffix}$`;
  return [
    '-- OPS-01b owner import. Self-contained: psql -X -v owner_email=... -f - < import.sql  (the file sets ON_ERROR_STOP and has its own transaction).',
    '-- The owner address is NOT in this file; it is read from the psql variable at apply time.',
    '\\set ON_ERROR_STOP on',
    'BEGIN;',
    // \\gset keeps psql from printing the result row: the address must never reach a log.
    `SELECT set_config('import.owner_email', :'owner_email', true) AS owner_email_set \\gset`,
    `DO ${delimiter}`,
    body,
    `${delimiter};`,
    'COMMIT;',
    '',
  ].join('\n');
}

/**
 * Undo script for an import that was applied and committed: removes exactly the imported rooms (their openings go with
 * them by cascade) and designs of the owner, then puts the owner back on the default end-user plan. Refuses when the
 * imported rooms now hold designs that are not part of the import (work done after the import would be lost: restore
 * the backup instead).
 */
export function generateRollbackSql(bundle: Bundle, options: { expectDb: string }): string {
  parseExpectDb(options.expectDb);
  if (!bundle.openings) throw new Error('TransformRequired');
  const q = (s: string) => literal(s);
  const roomIds = bundle.rooms.map((r) => q(r.id)).join(', ');
  const designIds = bundle.designs.map((d) => q(d.id)).join(', ');
  const rooms = bundle.rooms.length;
  const designs = bundle.designs.length;
  let body = `DECLARE v_email text; v_user text; n bigint;\nBEGIN\n`;
  body += `IF current_database() <> ${q(options.expectDb)} THEN RAISE EXCEPTION 'RollbackDatabaseForbidden: connected to %, expected ${options.expectDb}', current_database(); END IF;\n`;
  body += `v_email := current_setting('import.owner_email', true);\n`;
  body += `IF coalesce(v_email, '') = '' THEN RAISE EXCEPTION 'RollbackOwnerEmailMissing'; END IF;\n`;
  body += `SELECT id INTO v_user FROM users WHERE lower(email) = lower(v_email);\n`;
  body += `IF v_user IS NULL THEN RAISE EXCEPTION 'RollbackOwnerAccountMissing'; END IF;\n`;
  if (rooms) {
    // Every imported row must still be exactly what the import wrote: any later edit (the API bumps updated_at and
    // version) or any share/invite/message pointing at an imported design makes the rollback refuse.
    const roomSame = bundle.rooms
      .map(
        (r) =>
          `(id = ${q(r.id)} AND user_id = v_user AND deleted_at IS NULL AND name = ${literal(r.name)} AND updated_at = ${literal(r.updated_at)} AND capture_status IS NOT DISTINCT FROM ${literal(r.capture_status)} AND capture_report IS NOT DISTINCT FROM ${r.capture_report === null ? 'NULL' : literal(JSON.stringify(r.capture_report)) + '::jsonb'} AND document = ${literal(JSON.stringify(r.document))}::jsonb)`,
      )
      .join('\n   OR ');
    const designSame = bundle.designs
      .map(
        (d) =>
          `(id = ${q(d.id)} AND user_id = v_user AND room_id = ${literal(d.room_id)} AND name = ${literal(d.name)} AND version = ${d.version} AND updated_at = ${literal(d.updated_at)} AND deleted_at IS NULL AND scene = ${literal(JSON.stringify(d.scene))}::jsonb)`,
      )
      .join('\n   OR ');
    body += `SELECT count(*) INTO n FROM rooms WHERE ${roomSame};\n`;
    body += `IF n <> ${rooms} THEN RAISE EXCEPTION 'RollbackRoomsChanged: an imported room is missing or was edited since the import; restore the backup instead (found % of ${rooms})', n; END IF;\n`;
    body += `SELECT count(*) INTO n FROM designs WHERE room_id IN (${roomIds});\n`;
    body += `IF n <> ${designs} THEN RAISE EXCEPTION 'RollbackWouldDeleteNewWork: the imported rooms hold other designs now; restore the backup instead'; END IF;\n`;
    if (designs) {
      body += `SELECT count(*) INTO n FROM designs WHERE ${designSame};\n`;
      body += `IF n <> ${designs} THEN RAISE EXCEPTION 'RollbackDesignsChanged: an imported design was edited since the import; restore the backup instead (found % of ${designs})', n; END IF;\n`;
      body += `IF EXISTS (SELECT 1 FROM design_shares WHERE design_id IN (${designIds})) OR EXISTS (SELECT 1 FROM design_copy_invites WHERE design_id IN (${designIds})) OR EXISTS (SELECT 1 FROM messages WHERE attached_design_id IN (${designIds})) THEN RAISE EXCEPTION 'RollbackDesignReferenced: a share, copy invite or inquiry message points at an imported design; restore the backup instead'; END IF;\n`;
    }
    body += `RAISE NOTICE 'RollbackCounts %', json_build_object('phase', 'before', 'rooms', (SELECT count(*) FROM rooms), 'designs', (SELECT count(*) FROM designs), 'room_openings', (SELECT count(*) FROM room_openings))::text;\n`;
    if (designs) body += `DELETE FROM designs WHERE user_id = v_user AND id IN (${designIds});\n`;
    body += `DELETE FROM rooms WHERE user_id = v_user AND id IN (${roomIds});\n`;
    body += `IF EXISTS (SELECT 1 FROM room_openings WHERE room_id IN (${roomIds})) THEN RAISE EXCEPTION 'RollbackOpeningsLeft'; END IF;\n`;
  }
  body += `IF (SELECT count(*) FROM plan_definitions WHERE audience = 'END_USER' AND is_default) <> 1 THEN RAISE EXCEPTION 'RollbackDefaultPlanAmbiguous'; END IF;\n`;
  body += `UPDATE user_subscriptions SET status = 'CANCELLED' WHERE user_id = v_user AND status = 'ACTIVE';\n`;
  body += `INSERT INTO user_subscriptions (id, user_id, plan_id, status, started_at, expires_at, ai_allowance_remaining) SELECT gen_random_uuid(), v_user, id, 'ACTIVE', (now() AT TIME ZONE 'UTC'), NULL, ai_allowance FROM plan_definitions WHERE audience = 'END_USER' AND is_default;\n`;
  body += `RAISE NOTICE 'RollbackCounts %', json_build_object('phase', 'after', 'rooms', (SELECT count(*) FROM rooms), 'designs', (SELECT count(*) FROM designs), 'room_openings', (SELECT count(*) FROM room_openings), 'owner_rooms', (SELECT count(*) FROM rooms WHERE user_id = v_user), 'owner_active_subscriptions', (SELECT count(*) FROM user_subscriptions WHERE user_id = v_user AND status = 'ACTIVE'))::text;\n`;
  body += 'END;';
  let suffix = 0,
    delimiter = '$ops_rollback$';
  while (body.includes(delimiter)) delimiter = `$ops_rollback_${++suffix}$`;
  return [
    '-- OPS-01b rollback of an applied owner import. Same contract as import.sql: psql -X -v owner_email=... -f - < rollback.sql',
    '\\set ON_ERROR_STOP on',
    'BEGIN;',
    // \\gset keeps psql from printing the result row: the address must never reach a log.
    `SELECT set_config('import.owner_email', :'owner_email', true) AS owner_email_set \\gset`,
    `DO ${delimiter}`,
    body,
    `${delimiter};`,
    'COMMIT;',
    '',
  ].join('\n');
}

export interface QuotaReport {
  stage: 'quota';
  plan_code: string;
  rooms: number;
  room_quota: number | null;
  designs: number;
  design_quota: number | null;
}
export function computeQuota(
  bundle: Pick<Bundle, 'rooms' | 'designs'>,
  plan: Pick<SnapshotPlan, 'code' | 'room_quota' | 'design_quota'>,
): QuotaReport {
  return {
    stage: 'quota',
    plan_code: plan.code,
    rooms: bundle.rooms.length,
    room_quota: plan.room_quota,
    designs: bundle.designs.length,
    design_quota: plan.design_quota,
  };
}

export function validateSnapshot(input: any): CatalogSnapshot {
  if (
    !input ||
    typeof input.database !== 'string' ||
    !Array.isArray(input.migrations) ||
    !Array.isArray(input.plans) ||
    !Array.isArray(input.products)
  )
    throw new Error('SnapshotInvalid');
  for (const p of input.products)
    if (
      typeof p.id !== 'string' ||
      typeof p.slug !== 'string' ||
      !['OBJECT', 'SURFACE'].includes(p.kind) ||
      typeof p.visible !== 'boolean' ||
      !Array.isArray(p.variants) ||
      (p.assetVersion !== null && !Number.isInteger(p.assetVersion))
    )
      throw new Error('SnapshotInvalid');
  return input as CatalogSnapshot;
}
