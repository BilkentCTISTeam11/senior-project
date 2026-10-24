/** OPS-01 pure operations. Never logs rows, identifiers or validation issue contents. */
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const MAIN_WORKTREE =
  process.env.MAIN_WORKTREE ?? '/Users/ulasctmac/projects/keyif-ops-main';
const revision = execFileSync('git', ['-C', MAIN_WORKTREE, 'rev-parse', 'HEAD'], {
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'ignore'],
}).trim();
if (revision !== 'e1190a9fed86f106e1cef473878ada9d5be94017')
  throw new Error('MainRevisionMismatch');
const { RoomDocumentSchema, SceneDocumentSchema } = await import(
  pathToFileURL(resolve(MAIN_WORKTREE, 'packages/scene-schema/src/index.ts')).href
);

export type Row = Record<string, any>;
export interface Bundle {
  user: Row;
  consents: Row[];
  rooms: Row[];
  designs: Row[];
  products: { id: string; slug: string }[];
  variants: { id: string; product_slug: string; name: string }[];
  openings?: Row[];
}
export interface CatalogSnapshot {
  products: {
    id: string;
    slug: string;
    assetVersion: number;
    variants: { id: string; name: string }[];
  }[];
  plan: {
    id: string;
    code: string;
    source: 'default' | 'explicit';
    room_quota: number | null;
    design_quota: number | null;
    ai_allowance: number;
  };
}
export const COLUMNS = {
  users: [
    'id',
    'email',
    'password_hash',
    'role',
    'name',
    'email_verified',
    'onboarding_seen',
    'onboarding_seen_mobile',
    'locale',
    'status',
    'suspended_until',
    'status_reason',
    'status_changed_at',
    'created_at',
    'updated_at',
    'deleted_at',
  ],
  user_consents: ['id', 'user_id', 'type', 'granted_at', 'withdrawn_at'],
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
    'schema_version',
    'created_at',
    'updated_at',
    'deleted_at',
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
    'deleted_at',
  ],
} as const;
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
const owner = (row: Row, id: string) => {
  if (row.user_id !== id) throw new Error('SourceOwnershipMismatch');
};
const parseJson = (input: unknown) => (typeof input === 'string' ? JSON.parse(input) : input);

export function transform(input: Bundle): { bundle: Bundle; report: Record<string, number> } {
  const user = pick(input.user, COLUMNS.users);
  if (
    typeof user.id !== 'string' ||
    !user.id ||
    user.role !== 'END_USER' ||
    user.deleted_at != null ||
    typeof user.email !== 'string'
  )
    throw new Error('InvalidOwner');
  user.email = user.email.toLowerCase();
  const report = {
    rooms_input: input.rooms.length,
    rooms_kept: 0,
    rooms_skipped_invalid: 0,
    rooms_skipped_deleted: 0,
    designs_input: input.designs.length,
    designs_kept: 0,
    designs_skipped_invalid: 0,
    designs_skipped_missing_room: 0,
    designs_skipped_room_mismatch: 0,
    designs_skipped_deleted: 0,
    textures_cleared: 0,
    openings: 0,
    consents: input.consents.length,
  };
  const rooms: Row[] = [],
    designs: Row[] = [],
    openings: Row[] = [];
  unique(input.rooms);
  unique(input.designs);
  unique(input.consents);
  for (const source of input.rooms) {
    owner(source, user.id);
    if (source.deleted_at != null) {
      report.rooms_skipped_deleted++;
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
    for (const captured of document.capturedObjects)
      if (captured.textureUrl !== undefined) {
        delete captured.textureUrl;
        report.textures_cleared++;
      }
    const room = {
      ...pick(source, COLUMNS.rooms),
      floor_polygon: document.floorPolygon,
      ceiling_height: document.ceilingHeight,
      document,
      schema_version: document.schemaVersion,
    };
    if (room.is_template || room.template_key != null) throw new Error('OwnerTemplateUnexpected');
    rooms.push(room);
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
    owner(source, user.id);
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
    designs.push({
      ...pick(source, COLUMNS.designs),
      scene: parsed.data,
      item_count: parsed.data.items.length,
      schema_version: parsed.data.schemaVersion,
      thumbnail_url: null,
    });
  }
  const consents = input.consents.map((row) => {
    owner(row, user.id);
    if (!['PRIVACY', 'CAPTURE', 'CAMERA', 'MARKETING'].includes(row.type))
      throw new Error('InvalidConsentType');
    return pick(row, COLUMNS.user_consents);
  });
  Object.assign(report, {
    rooms_kept: rooms.length,
    designs_kept: designs.length,
    openings: openings.length,
  });
  return {
    bundle: {
      user,
      consents,
      rooms,
      designs,
      openings,
      products: structuredClone(input.products),
      variants: structuredClone(input.variants),
    },
    report,
  };
}

export function mapCatalog(
  input: Bundle,
  snapshot: CatalogSnapshot,
): { bundle: Bundle; report: Record<string, number> } {
  const bundle = structuredClone(input);
  unique(bundle.products);
  unique(bundle.variants);
  unique(snapshot.products);
  unique(snapshot.products, 'slug');
  for (const product of snapshot.products) {
    if (!Number.isInteger(product.assetVersion) || product.assetVersion < 1)
      throw new Error('InvalidCatalogAssetVersion');
    unique(product.variants);
    unique(product.variants, 'name');
  }
  const sourceProducts = new Map(bundle.products.map((p) => [p.id, p.slug]));
  const sourceVariants = new Map(bundle.variants.map((v) => [v.id, v]));
  const targets = new Map(snapshot.products.map((p) => [p.slug, p]));
  const report = {
    items_input: 0,
    items_kept: 0,
    items_removed_unmapped: 0,
    items_removed_missing_source: 0,
    items_removed_missing_target: 0,
    items_removed_surface: 0,
    variants_mapped: 0,
    variants_cleared: 0,
    lighting_references_removed: 0,
  };
  for (const design of bundle.designs) {
    const scene = SceneDocumentSchema.parse(design.scene);
    report.items_input += scene.items.length;
    const removed = new Set<string>();
    for (const item of scene.items) {
      const slug = sourceProducts.get(item.productId),
        target = slug ? targets.get(slug) : undefined;
      if (!target) {
        removed.add(item.id);
        report.items_removed_unmapped++;
        if (!slug) report.items_removed_missing_source++;
        else report.items_removed_missing_target++;
      }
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
            !scene.items.some((parent) => parent.id === item.parentItemId))
        ) {
          removed.add(item.id);
          report.items_removed_surface++;
          changed = true;
        }
    }
    scene.items = scene.items
      .filter((item) => !removed.has(item.id))
      .map((item) => {
        const slug = sourceProducts.get(item.productId)!;
        const target = targets.get(slug)!;
        let variantId = null;
        if (item.variantId) {
          const prior = sourceVariants.get(item.variantId);
          if (prior?.product_slug === slug)
            variantId = target.variants.find((v) => v.name === prior.name)?.id ?? null;
          if (variantId) report.variants_mapped++;
          else report.variants_cleared++;
        }
        return { ...item, productId: target.id, variantId, assetVersion: target.assetVersion };
      });
    const survivors = new Set(scene.items.map((item) => item.id));
    if (scene.lighting.fixtureItemId && !survivors.has(scene.lighting.fixtureItemId)) {
      scene.lighting.fixtureItemId = null;
      report.lighting_references_removed++;
    }
    if (scene.lighting.fixtures)
      scene.lighting.fixtures = scene.lighting.fixtures.filter((fixture) => {
        if (survivors.has(fixture.itemId)) return true;
        report.lighting_references_removed++;
        return false;
      });
    design.scene = SceneDocumentSchema.parse(scene);
    design.item_count = scene.items.length;
    design.thumbnail_url = null;
    report.items_kept += scene.items.length;
  }
  return { bundle, report };
}

function literal(value: unknown): string {
  if (value === null) return 'NULL';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('InvalidSqlValue');
    return String(value);
  }
  if (typeof value !== 'string' || value.includes('\0')) throw new Error('InvalidSqlValue');
  return `E'${value.replaceAll('\\', '\\\\').replaceAll("'", "''")}'`;
}
const jsonColumns = new Set(['floor_polygon', 'document', 'scene']);
function insert(table: keyof typeof COLUMNS, rows: Row[]): string {
  return rows
    .map((row) => {
      const columns = COLUMNS[table].filter((column) => Object.hasOwn(row, column));
      if (
        !columns.includes('id') ||
        (['users', 'rooms', 'designs'].includes(table) && !columns.includes('updated_at' as never))
      )
        throw new Error('MissingRequiredSqlColumn');
      const values = columns.map((column) =>
        jsonColumns.has(column)
          ? literal(JSON.stringify(row[column])) + '::jsonb'
          : literal(row[column]),
      );
      return `INSERT INTO "${table}" (${columns.map((c) => `"${c}"`).join(', ')}) VALUES (${values.join(', ')});`;
    })
    .join('\n');
}

export function generateSql(bundle: Bundle, snapshot: CatalogSnapshot): string {
  if (!bundle.openings) throw new Error('TransformRequired');
  const transformed = transform(bundle).bundle;
  if (
    JSON.stringify(transformed.user) !== JSON.stringify(bundle.user) ||
    JSON.stringify(transformed.consents) !== JSON.stringify(bundle.consents) ||
    JSON.stringify(transformed.rooms) !== JSON.stringify(bundle.rooms) ||
    JSON.stringify(transformed.designs) !== JSON.stringify(bundle.designs) ||
    JSON.stringify(transformed.openings) !== JSON.stringify(bundle.openings)
  )
    throw new Error('CanonicalBundleRequired');
  const id = literal(bundle.user.id),
    email = literal(bundle.user.email.toLowerCase()),
    planId = literal(snapshot.plan.id),
    planCode = literal(snapshot.plan.code);
  const counts = {
    users: 1,
    user_consents: bundle.consents.length,
    rooms: bundle.rooms.length,
    room_openings: bundle.openings.length,
    designs: bundle.designs.length,
    user_subscriptions: 1,
  };
  let body = `DECLARE v_plan_id text; v_allowance integer;\nBEGIN\n`;
  body += `IF current_database() <> 'keyif_ops_import' THEN RAISE EXCEPTION 'ImportDatabaseForbidden'; END IF;\n`;
  body += `IF EXISTS (SELECT 1 FROM users WHERE lower(email) = ${email}) THEN RAISE EXCEPTION 'ImportEmailExists'; END IF;\n`;
  if (snapshot.plan.source === 'explicit') {
    body += `SELECT id, ai_allowance INTO STRICT v_plan_id, v_allowance FROM plan_definitions WHERE id = ${planId} AND code = ${planCode} AND audience = 'END_USER';\n`;
  } else {
    body += `IF (SELECT count(*) FROM plan_definitions WHERE audience = 'END_USER' AND is_default) <> 1 THEN RAISE EXCEPTION 'ImportDefaultPlanAmbiguous'; END IF;\n`;
    body += `SELECT id, ai_allowance INTO STRICT v_plan_id, v_allowance FROM plan_definitions WHERE id = ${planId} AND audience = 'END_USER' AND is_default;\n`;
  }
  body +=
    insert('users', [bundle.user]) +
    '\n' +
    insert('user_consents', bundle.consents) +
    '\n' +
    insert('rooms', bundle.rooms) +
    '\n' +
    insert('room_openings', bundle.openings) +
    '\n' +
    insert('designs', bundle.designs) +
    '\n';
  body += `INSERT INTO user_subscriptions (id, user_id, plan_id, status, started_at, expires_at, ai_allowance_remaining) VALUES (gen_random_uuid(), ${id}, v_plan_id, 'ACTIVE', CURRENT_TIMESTAMP, NULL, v_allowance);\n`;
  const where = {
    users: `id = ${id}`,
    user_consents: `user_id = ${id}`,
    rooms: `user_id = ${id}`,
    room_openings: `room_id IN (SELECT id FROM rooms WHERE user_id = ${id})`,
    designs: `user_id = ${id}`,
    user_subscriptions: `user_id = ${id}`,
  };
  for (const table of Object.keys(counts) as (keyof typeof counts)[])
    body += `IF (SELECT count(*) FROM "${table}" WHERE ${where[table]}) <> ${counts[table]} THEN RAISE EXCEPTION 'ImportCountMismatch'; END IF;\n`;
  body += 'END;';
  let suffix = 0,
    delimiter = '$ops_import$';
  while (body.includes(delimiter)) delimiter = `$ops_import_${++suffix}$`;
  return `-- OPS-01: apply only with psql -v ON_ERROR_STOP=1 --single-transaction.\nSET LOCAL standard_conforming_strings = on;\nDO ${delimiter}\n${body}\n${delimiter};\n`;
}

export function parsePlanCode(value?: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^[a-z0-9_]{1,64}$/.test(value)) {
    throw new Error('ImportPlanCodeInvalid');
  }
  return value;
}

export interface QuotaReport {
  stage: 'quota';
  plan_code: string;
  rooms: number;
  room_quota: number | null;
  rooms_over_quota: number;
  designs: number;
  design_quota: number | null;
  designs_over_quota: number;
}

export function computeQuota(
  bundle: Pick<Bundle, 'rooms' | 'designs'>,
  planOrSnapshot: CatalogSnapshot['plan'] | CatalogSnapshot,
): QuotaReport {
  const plan = 'plan' in planOrSnapshot ? planOrSnapshot.plan : planOrSnapshot;
  const rooms = bundle.rooms.length;
  const designs = bundle.designs.length;
  return {
    stage: 'quota',
    plan_code: plan.code,
    rooms,
    room_quota: plan.room_quota,
    rooms_over_quota:
      plan.room_quota === null ? 0 : Math.max(0, rooms - plan.room_quota),
    designs,
    design_quota: plan.design_quota,
    designs_over_quota:
      plan.design_quota === null ? 0 : Math.max(0, designs - plan.design_quota),
  };
}
