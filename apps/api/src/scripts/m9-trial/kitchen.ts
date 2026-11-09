import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import {
  SEED_KEYS,
  kitchenFromScan,
  productDimsOf,
  templateCatalogOf,
  type KitchenFromScanInput,
  type KitchenFromScanResult,
  type ProductDims,
  type ProductDimsSource,
  type SeedKey,
  type TemplateCatalog,
} from '@keyif/scene-engine';
import type { TrialPlan, TrialRow } from './trial-scene';

/**
 * M9-1e-A wired into the trial (`--kitchen`): the scanned kitchen boxes become CV3 kitchen runs of the Renoda standard line.
 * The catalogue is built from the API (live template revisions), never from `loadRenodaLine` (test only): the server rejects a
 * stale `templateRev` (CONFIG_REVISION_STALE) and unknown or hidden finishes (CONFIG_INVALID).
 */

export const DEFAULT_LINE_SLUG = 'renoda-standart';

/** The minimal client the loaders need (the CLI's real one, or a fake in the tests). */
export interface ApiLike {
  call<T>(
    method: string,
    path: string,
    opts?: { body?: unknown; anonymous?: boolean; capabilities?: boolean },
  ): Promise<T>;
}

interface PaletteTemplate {
  productId: string;
  slug: string;
  moduleType: string;
  currentRev: number;
  payloadVersion: number;
  payload: unknown;
}

interface Palette {
  id: string;
  status: string;
  options: unknown;
  carcassDefaults: unknown;
  templates: PaletteTemplate[];
}

type BatchProduct = ProductDimsSource & {
  asset?: { version?: number } | null;
  available?: boolean;
  configTemplate?: {
    lineId: string;
    lineStatus: 'DRAFT' | 'ACTIVE' | 'HIDDEN';
    moduleType: never;
    currentRev: number;
  } | null;
};

export interface KitchenCatalog {
  catalog: KitchenFromScanInput['catalog'];
  templates: TemplateCatalog;
  dims: ReadonlyMap<string, ProductDims>;
}

/** `GET /config-lines/:slug` (the ACTIVE palette) + `GET /products/batch` of its template products. */
export async function loadKitchenCatalog(
  api: ApiLike,
  slug = DEFAULT_LINE_SLUG,
): Promise<KitchenCatalog> {
  const line = await api.call<Palette>('GET', `/config-lines/${encodeURIComponent(slug)}`);
  if (line.status !== 'ACTIVE')
    throw new Error(`config line ${slug} is ${line.status}, not ACTIVE`);
  const ids = line.templates.map((t) => t.productId);
  const products = await api.call<BatchProduct[]>(
    'GET',
    `/products/batch?ids=${encodeURIComponent(ids.join(','))}`,
    { anonymous: true },
  );
  const templates = templateCatalogOf({
    products: products.map((p) => ({
      id: p.id,
      available: p.available !== false,
      configTemplate: p.configTemplate ?? null,
    })),
    revisions: line.templates.map((t) => ({
      productId: t.productId,
      rev: t.currentRev,
      payloadVersion: t.payloadVersion,
      payload: t.payload,
    })),
    lines: [{ id: line.id, options: line.options, carcassDefaults: line.carcassDefaults }],
  });
  const bySlug = new Map(line.templates.map((t) => [t.slug, t] as const));
  const byId = new Map(products.map((p) => [p.id, p] as const));
  const bySeedKey = {} as Record<
    SeedKey,
    { productId: string; templateRev: number; assetVersion: number }
  >;
  for (const key of SEED_KEYS) {
    const t = bySlug.get(key);
    const p = t ? byId.get(t.productId) : undefined;
    if (!t || !p)
      throw new Error(`config line ${slug} has no template ${key} (is the line fully seeded?)`);
    bySeedKey[key] = {
      productId: t.productId,
      templateRev: t.currentRev,
      assetVersion: p.asset?.version ?? 1,
    };
  }
  const dims = new Map(products.map((p) => [p.id, productDimsOf(p)] as const));
  return { catalog: { templates, bySeedKey, products: dims }, templates, dims };
}

/**
 * Owner labels from the plan (`owner_labels`, keyed by the 8-character object id) as the adapter's `labels`:
 * a `kitchen.*` category stays that category (the adapter then decides base / wall / island by geometry), anything else
 * the owner named (console, TV unit) is NOT_KITCHEN so it is never joined to a run.
 */
export function kitchenLabels(plan: TrialPlan): Map<string, string> {
  const out = new Map<string, string>();
  const fullId = new Map(plan.objects.map((o) => [o.object, o.object_id] as const));
  for (const [short, raw] of Object.entries(plan.owner_labels ?? {})) {
    if (short.startsWith('_')) continue;
    const id = fullId.get(short);
    const label = raw as { category?: string } | null;
    if (!id || !label?.category) continue;
    out.set(id, label.category.startsWith('kitchen.') ? label.category : 'NOT_KITCHEN');
  }
  return out;
}

export interface KitchenApplied {
  scene: SceneDocument;
  result: KitchenFromScanResult;
}

/**
 * Pure: the scene after the B replacements + the adapter's runs, items and `hidden` edits. The adapter gets the B scene as
 * `existing`, so it never repeats an id and never overrides a `replacedByItemId`. Throws when the adapter reports `ok: false`.
 */
export function applyKitchen(
  scene: SceneDocument,
  room: RoomDocument,
  labels: ReadonlyMap<string, string>,
  kitchen: KitchenCatalog,
  placed: ReadonlyMap<string, ProductDimsSource> = new Map(),
): KitchenApplied {
  // The adapter validates the whole scene it is given, so the products of the B replacements must be known to it as well.
  const products = new Map(kitchen.catalog.products);
  for (const item of scene.items) {
    const p = placed.get(item.productId);
    if (p && !products.has(p.id)) products.set(p.id, productDimsOf(p));
  }
  const result = kitchenFromScan({
    room,
    catalog: { ...kitchen.catalog, products },
    labels,
    existing: {
      items: scene.items,
      kitchenRuns: scene.kitchenRuns ?? [],
      capturedEdits: scene.capturedEdits ?? [],
      curtainRails: scene.curtainRails ?? [],
    },
  });
  if (!result.ok) {
    throw new Error(
      `kitchenFromScan refused (${result.reason ?? 'CV3 BLOCKs remain'}): ${result.validation.cv3Blocks
        .slice(0, 3)
        .map((b) => `${b.code} ${b.message}`)
        .join('; ')}`,
    );
  }
  const next: SceneDocument = {
    ...scene,
    items: [...scene.items, ...result.items],
    ...(result.kitchenRuns.length || scene.kitchenRuns
      ? { kitchenRuns: [...(scene.kitchenRuns ?? []), ...result.kitchenRuns] }
      : {}),
    ...(result.capturedEdits.length ? { capturedEdits: result.capturedEdits } : {}),
  };
  return { scene: next, result };
}

/** Marks the rows of boxes the adapter handled (status, reasons, module count) so the table shows what happened to them. */
export function annotateKitchen(rows: TrialRow[], result: KitchenFromScanResult): void {
  const byId = new Map(result.report.boxes.map((b) => [b.objectId, b] as const));
  for (const row of rows) {
    const box = byId.get(row.objectId);
    if (!box) continue;
    row.kitchen = `${box.status}${box.moduleIds.length ? ` ${box.moduleIds.length} module(s)` : ''}${
      box.reasons.length ? ` [${box.reasons.join(',')}]` : ''
    }${box.hidden ? ' hidden' : ''}`;
  }
}
