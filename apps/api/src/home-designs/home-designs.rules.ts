import { createHash } from 'node:crypto';
import type { ConfiguredCostLine, CostSummary, ExternalCostLine, RunCostLine, VendorSubtotal } from '@keyif/scene-engine';

/** P3-7 Rev 4 (docs/tasks/mobile/P3-7-home-wide-design.md): at most this many live sets per home. */
export const HOME_DESIGN_LIMITS = { setsPerHome: 5 } as const;

/**
 * Bumped whenever the skip rules, the cap or the wire shape of `GET /home-designs/:id/contents` change. Its own constant: the ETag of
 * `GET /homes/:id/contents` (`CONTENTS_ETAG_VERSION`, v1) is a different recipe and stays as it is.
 */
export const HOME_DESIGN_CONTENTS_ETAG_VERSION = 'hd2';

/** One placed, live space of the level with the versions the set's contents ETag needs (timestamps as Postgres text: full precision). */
export interface SetContentsSpaceRow {
  spaceId: string;
  roomId: string;
  roomUpdatedAt: string;
  /** The set's live member design of the room, null when the room has none (it then shows the raw scan, not another design). */
  memberId: string | null;
  memberVersion: number | null;
  memberUpdatedAt: string | null;
}

/**
 * Recipe: sha256 over the version constant, set id, level id and one line per space (sorted by space id):
 * `spaceId|roomId|rooms.updated_at|memberId|member.version|member.updated_at` (blank without a member), then the newest `products.updated_at` of the
 * products the members' items use (`productsStamp`, blank without items: a vendor changing a product's size or data moves the tag). Only THIS set's members count, so a save
 * of another set's design or of a standalone design of the room never moves it; a member save, an ensure-member and a room change do.
 */
export function homeDesignContentsEtag(setId: string, levelId: string, spaces: readonly SetContentsSpaceRow[], productsStamp: string | null = null): string {
  const hash = createHash('sha256');
  hash.update(`${HOME_DESIGN_CONTENTS_ETAG_VERSION}\nset:${setId}\nlevel:${levelId}\n`);
  for (const s of [...spaces].sort((a, b) => (a.spaceId < b.spaceId ? -1 : a.spaceId > b.spaceId ? 1 : 0))) {
    hash.update(`${s.spaceId}|${s.roomId}|${s.roomUpdatedAt}|${s.memberId ?? ''}|${s.memberVersion ?? ''}|${s.memberUpdatedAt ?? ''}\n`);
  }
  hash.update(`products:${productsStamp ?? ''}\n`);
  return `"${hash.digest('hex').slice(0, 32)}"`;
}

/** Pure: how many of the standalone designs a create would adopt, newest per room (rows already ordered newest first). */
export function newestPerRoom<T extends { roomId: string }>(rowsNewestFirst: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const r of rowsNewestFirst) {
    if (seen.has(r.roomId)) continue;
    seen.add(r.roomId);
    out.push(r);
  }
  return out;
}

// ───────────────────────── cost (S4) ─────────────────────────

const round2 = (v: number): number => Math.round(v * 100) / 100 + 0;

/** One room of the set's cost: the member design's own `CostSummary` (what `GET /designs/:id` answers as `cost`) with the room it belongs to. */
export interface RoomCostInput {
  roomId: string;
  spaceId: string;
  designId: string;
  cost: CostSummary;
}

/** The product lines of all rooms, merged by product and variant (the rooms' item and fitted door/window lines). */
export interface HomeCostLine {
  productId: string;
  name: string;
  variantName: string | null;
  vendorId: string;
  unitPrice: number;
  quantity: number;
  subtotal: number;
  roomIds: string[];
}

/** Finish lines of all rooms, merged by product, variant and target (per-room wall indexes and ids are in the room's own `cost`). */
export interface HomeSurfaceCostLine {
  target: 'FLOOR' | 'WALL' | 'CEILING';
  productId: string;
  name: string;
  variantName: string | null;
  vendorId: string;
  unit: 'M2' | 'LITRE';
  unitPrice: number;
  area: number;
  quantity: number;
  total: number;
  roomIds: string[];
}

export interface HomeCostMerged {
  currency: string;
  total: number;
  itemCount: number;
  vendors: VendorSubtotal[];
  lines: HomeCostLine[];
  surfaceLines: HomeSurfaceCostLine[];
  configuredLines: (ConfiguredCostLine & { roomId: string })[];
  runLines: (RunCostLine & { roomId: string })[];
  unpriced: string[];
  /** PRO-V1-8: off-platform products merged by product; only when a room has some. Never in the figures above. */
  external?: { lines: (ExternalCostLine & { roomIds: string[] })[]; subtotal: number; unpricedCount: number };
}

/**
 * Pure: the home-wide view of the rooms' costs. The total is the sum of the rooms' own totals (each is what the member's `GET /designs/:id`
 * shows, so the two always agree to the cent); vendors, product lines and finish lines are merged across rooms; configured and run lines (never
 * priced) are listed with their room. Nothing is re-priced here.
 */
export function mergeCosts(rooms: readonly RoomCostInput[]): HomeCostMerged {
  const vendors = new Map<string, VendorSubtotal>();
  const lines = new Map<string, HomeCostLine>();
  const surfaces = new Map<string, HomeSurfaceCostLine>();
  const configuredLines: HomeCostMerged['configuredLines'] = [];
  const runLines: HomeCostMerged['runLines'] = [];
  const unpriced: string[] = [];
  const outside = new Map<string, ExternalCostLine & { roomIds: string[] }>();
  let total = 0;
  let itemCount = 0;
  let currency: string | undefined;
  for (const { roomId, cost } of rooms) {
    total += cost.total;
    itemCount += cost.itemCount;
    if (cost.vendors.length > 0 || cost.lines.length > 0 || cost.surfaceLines.length > 0) currency ??= cost.currency;
    for (const v of cost.vendors) {
      const m = vendors.get(v.vendorId) ?? { vendorId: v.vendorId, vendorSlug: v.vendorSlug, companyName: v.companyName, itemCount: 0, subtotal: 0 };
      m.itemCount += v.itemCount;
      m.subtotal = round2(m.subtotal + v.subtotal);
      vendors.set(v.vendorId, m);
    }
    for (const l of cost.lines) {
      const key = `${l.productId}|${l.variantName ?? ''}`;
      const m = lines.get(key) ?? { productId: l.productId, name: l.name, variantName: l.variantName, vendorId: l.vendorId, unitPrice: l.unitPrice, quantity: 0, subtotal: 0, roomIds: [] };
      m.quantity += 1;
      m.subtotal = round2(m.subtotal + l.unitPrice);
      if (!m.roomIds.includes(roomId)) m.roomIds.push(roomId);
      lines.set(key, m);
    }
    for (const l of cost.surfaceLines) {
      const key = `${l.productId}|${l.variantName ?? ''}|${l.target}|${l.unit}`;
      const m = surfaces.get(key) ?? {
        target: l.target, productId: l.productId, name: l.name, variantName: l.variantName, vendorId: l.vendorId, unit: l.unit, unitPrice: l.unitPrice,
        area: 0, quantity: 0, total: 0, roomIds: [],
      };
      m.area = round2(m.area + l.area);
      m.quantity = round2(m.quantity + l.quantity);
      m.total = round2(m.total + l.total);
      if (!m.roomIds.includes(roomId)) m.roomIds.push(roomId);
      surfaces.set(key, m);
    }
    for (const l of cost.configuredLines) configuredLines.push({ ...l, roomId });
    for (const l of cost.runLines ?? []) runLines.push({ ...l, roomId });
    unpriced.push(...cost.unpriced);
    for (const l of cost.external?.lines ?? []) {
      const m = outside.get(l.productId) ?? { ...l, quantity: 0, total: l.unitPrice === null ? null : 0, roomIds: [] };
      m.quantity += l.quantity;
      if (l.total !== null) m.total = round2((m.total ?? 0) + l.total);
      if (!m.roomIds.includes(roomId)) m.roomIds.push(roomId);
      outside.set(l.productId, m);
    }
  }
  const externalLines = [...outside.values()];
  return {
    currency: currency ?? rooms[0]?.cost.currency ?? 'TRY',
    total: round2(total),
    itemCount,
    vendors: [...vendors.values()].sort((a, b) => b.subtotal - a.subtotal),
    lines: [...lines.values()],
    surfaceLines: [...surfaces.values()],
    configuredLines,
    runLines,
    unpriced,
    ...(externalLines.length
      ? {
          external: {
            lines: externalLines,
            subtotal: round2(externalLines.reduce((s, l) => s + (l.total ?? 0), 0)),
            unpricedCount: externalLines.reduce((n, l) => n + (l.total === null ? l.quantity : 0), 0),
          },
        }
      : {}),
  };
}

// ───────────────────────── apply (S6) ─────────────────────────

/** P3-7 S6: at most this many rooms in one bulk finish (a home holds 30 rooms; the cap bounds a crafted `roomIds` list). */
export const APPLY_MAX_ROOMS = 64;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export class ApplyBodyError extends Error {
  constructor(message: string) {
    super(message);
  }
}

export type ApplyTarget = { levelId: string } | { roomIds: string[] };

/** `{levelId}` xor `{roomIds}` (1..64 distinct room uuids). */
export function parseApplyTarget(raw: unknown): ApplyTarget {
  if (!isRecord(raw)) throw new ApplyBodyError('`target` must be {levelId} or {roomIds}.');
  const keys = Object.keys(raw);
  if (keys.length !== 1) throw new ApplyBodyError('`target` must be exactly one of {levelId} or {roomIds}.');
  if (keys[0] === 'levelId') {
    if (typeof raw.levelId !== 'string' || !UUID_RE.test(raw.levelId)) throw new ApplyBodyError('`target.levelId` must be a level id.');
    return { levelId: raw.levelId };
  }
  if (keys[0] === 'roomIds') {
    const ids = raw.roomIds;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > APPLY_MAX_ROOMS || ids.some((id) => typeof id !== 'string' || !UUID_RE.test(id)))
      throw new ApplyBodyError(`\`target.roomIds\` must be 1 to ${APPLY_MAX_ROOMS} room ids.`);
    return { roomIds: [...new Set(ids as string[])] };
  }
  throw new ApplyBodyError('`target` must be exactly one of {levelId} or {roomIds}.');
}

/** `{designId: version}`: uuid keys, integer versions >= 1, at most 64 entries. */
export function parseBaseVersions(raw: unknown): Map<string, number> {
  if (!isRecord(raw)) throw new ApplyBodyError('`baseVersions` must map design ids to versions.');
  const entries = Object.entries(raw);
  if (entries.length > APPLY_MAX_ROOMS) throw new ApplyBodyError(`\`baseVersions\` holds at most ${APPLY_MAX_ROOMS} designs.`);
  const out = new Map<string, number>();
  for (const [id, v] of entries) {
    if (!UUID_RE.test(id) || typeof v !== 'number' || !Number.isInteger(v) || v < 1) throw new ApplyBodyError('`baseVersions` must map design ids to versions.');
    out.set(id, v);
  }
  return out;
}

/** `{roomId: previous value | null}` of a restore: uuid keys, at most 64. The values are validated by the engine per room. */
export function parseRestore(raw: unknown): Map<string, unknown> {
  if (!isRecord(raw)) throw new ApplyBodyError('`restore` must map room ids to the previous values.');
  const entries = Object.entries(raw);
  if (entries.length < 1 || entries.length > APPLY_MAX_ROOMS || entries.some(([id]) => !UUID_RE.test(id)))
    throw new ApplyBodyError('`restore` must map room ids to the previous values.');
  return new Map(entries);
}
