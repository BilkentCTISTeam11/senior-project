import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import type { ExternalCostGroup } from '@keyif/scene-engine';
import { z } from 'zod';

/**
 * PRO-V1-5 (docs/tasks/pro/PRO-V1-5-client-presentation.md): the frozen content of a published presentation (D1, D3) and the
 * pure rules around it: building the rooms and items from a cost, checking an uploaded plan SVG (D5) and deriving an item's
 * status from the client's answers (D7). No database, no storage.
 */

export const PresentationItemSchema = z.object({
  key: z.string().min(1).max(64),
  kind: z.enum(['product', 'surface']),
  name: z.string(),
  variantName: z.string().nullable(),
  vendorName: z.string(),
  imageUrl: z.string().nullable(),
  quantity: z.number(),
  /** 'PIECE' for a product; the surface's own unit for a finish. */
  unit: z.enum(['PIECE', 'M2', 'LITRE']),
  unitPrice: z.number(),
  total: z.number(),
  /** PRO-V1-8: an off-platform product: `vendorName` is "", and `name` is "" when the product was deleted (the page writes the label). */
  external: z.literal(true).optional(),
  /** PRO-V1-8: no price was given: `unitPrice` and `total` are 0 and the page says to ask the designer. */
  priceMissing: z.literal(true).optional(),
});
export type PresentationItem = z.infer<typeof PresentationItemSchema>;

export const PresentationRoomSchema = z.object({
  roomId: z.string(),
  name: z.string(),
  total: z.number(),
  items: z.array(PresentationItemSchema),
  /** Configured modules and run lines: listed for a quote, never priced or approvable. */
  quoteOnly: z.array(z.string()),
});
export type PresentationRoom = z.infer<typeof PresentationRoomSchema>;

export const PresentationSnapshotSchema = z.object({
  v: z.literal(1),
  currency: z.string(),
  total: z.number(),
  homeName: z.string(),
  setName: z.string(),
  renders: z.array(z.object({ url: z.string(), width: z.number(), height: z.number() })),
  plans: z.array(z.object({ level: z.string(), url: z.string() })),
  rooms: z.array(PresentationRoomSchema),
  /** PRO-V1-8: pieces without a price, which `total` does not hold; only when there are some. */
  unpricedCount: z.number().optional(),
});
export type PresentationSnapshot = z.infer<typeof PresentationSnapshotSchema>;

/** The per-room part of a set's cost that the snapshot reads (a subset of `CostSummary`). */
export interface RoomCostInput {
  roomId: string;
  total: number;
  cost: {
    lines: { productId: string; name: string; variantName: string | null; unitPrice: number; vendorId: string }[];
    surfaceLines: {
      target: string;
      productId: string;
      name: string;
      variantName: string | null;
      quantity: number;
      unit: 'M2' | 'LITRE';
      unitPrice: number;
      total: number;
      vendorId: string;
    }[];
    configuredLines: { name?: string | null }[];
    runLines?: { name?: string | null; kind?: string }[];
    external?: ExternalCostGroup;
  };
}

export interface SnapshotNames {
  roomName: (roomId: string) => string;
  vendorName: (vendorId: string) => string;
  imageUrl: (productId: string) => string | null;
  /** PRO-V1-8: the version's own copy of an off-platform product's photo. */
  externalImageUrl?: (productId: string) => string | null;
  /** A run line without a name (worktop, plinth, cornice). */
  runLabel: (kind: string | undefined) => string;
}

/** A short stable key: the same (room, kind, product, variant, price/target) gives the same key within a version. */
export function itemKey(parts: readonly (string | number | null)[]): string {
  return createHash('sha256').update(parts.map((p) => String(p ?? '')).join('\u0000')).digest('base64url').slice(0, 22);
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * D3: per room, identical product lines (same product, variant and unit price) are one item with a quantity; every finish line is
 * an item; configured modules and run lines are names under `quoteOnly`. Rooms keep the cost's order; items keep first-seen order.
 */
export function buildRooms(costs: readonly RoomCostInput[], names: SnapshotNames): PresentationRoom[] {
  return costs.map((c) => {
    const items: PresentationItem[] = [];
    const byKey = new Map<string, PresentationItem>();
    for (const l of c.cost.lines) {
      const key = itemKey([c.roomId, 'p', l.productId, l.variantName, l.unitPrice]);
      const found = byKey.get(key);
      if (found) {
        found.quantity += 1;
        found.total = round2(found.total + l.unitPrice);
        continue;
      }
      const item: PresentationItem = {
        key,
        kind: 'product',
        name: l.name,
        variantName: l.variantName,
        vendorName: names.vendorName(l.vendorId),
        imageUrl: names.imageUrl(l.productId),
        quantity: 1,
        unit: 'PIECE',
        unitPrice: l.unitPrice,
        total: l.unitPrice,
      };
      byKey.set(key, item);
      items.push(item);
    }
    // PRO-V1-8: the client sees name, photo, quantity and price; never the supplier, the link or the id of the row.
    for (const l of c.cost.external?.lines ?? [])
      items.push({
        key: itemKey([c.roomId, 'e', l.productId]),
        kind: 'product',
        name: l.name ?? '',
        variantName: null,
        vendorName: '',
        imageUrl: names.externalImageUrl?.(l.productId) ?? null,
        quantity: l.quantity,
        unit: 'PIECE',
        unitPrice: l.unitPrice ?? 0,
        total: l.total ?? 0,
        external: true,
        ...(l.total === null ? { priceMissing: true as const } : {}),
      });
    for (const l of c.cost.surfaceLines) {
      let key = itemKey([c.roomId, 's', l.productId, l.variantName, l.target]);
      // Two lines of one product on one target (a zone and its base kept apart) stay two items.
      for (let n = 2; byKey.has(key); n++) key = itemKey([c.roomId, 's', l.productId, l.variantName, l.target, n]);
      const item: PresentationItem = {
        key,
        kind: 'surface',
        name: l.name,
        variantName: l.variantName,
        vendorName: names.vendorName(l.vendorId),
        imageUrl: names.imageUrl(l.productId),
        quantity: l.quantity,
        unit: l.unit,
        unitPrice: l.unitPrice,
        total: l.total,
      };
      byKey.set(key, item);
      items.push(item);
    }
    // Repeated names (six identical base modules) are one entry with a count.
    const counts = new Map<string, number>();
    for (const n of [
      ...c.cost.configuredLines.map((l) => l.name ?? ''),
      ...(c.cost.runLines ?? []).map((l) => l.name ?? names.runLabel(l.kind)),
    ])
      if (n !== '') counts.set(n, (counts.get(n) ?? 0) + 1);
    const quoteOnly = [...counts].map(([n, k]) => (k > 1 ? `${n} × ${k}` : n));
    return { roomId: c.roomId, name: names.roomName(c.roomId), total: round2(c.total + (c.cost.external?.subtotal ?? 0)), items, quoteOnly };
  });
}

// ───────────────────────── plan SVG check (D5) ─────────────────────────

export const MAX_PLAN_SVG_BYTES = 2 * 1024 * 1024;

/** XML white space only; JavaScript's `\s` also takes characters XML does not treat as space. */
const WS = '[ \\t\\r\\n]';
const NUM = '-?\\d+(?:\\.\\d+)?';
const PAINT = /^(?:none|#[0-9a-f]{3,8})$/i;
const NUMBER = new RegExp(`^${NUM}$`);

/** Every element `planSheetToSvg` writes, its attributes, and the form of each value. Extend this together with that writer. */
const PLAN_SVG: Readonly<Record<string, Readonly<Record<string, RegExp>>>> = {
  svg: {
    xmlns: /^http:\/\/www\.w3\.org\/2000\/svg$/,
    width: /^\d+(?:\.\d+)?(?:mm)?$/,
    height: /^\d+(?:\.\d+)?(?:mm)?$/,
    viewBox: new RegExp(`^${NUM}(?: ${NUM}){3}$`),
    'xml:space': /^(?:preserve|default)$/,
  },
  path: {
    d: /^[MLHVCSQTAZ\d.,+\-E \t\r\n]*$/i,
    fill: PAINT,
    stroke: PAINT,
    'stroke-width': NUMBER,
    'stroke-linecap': /^(?:butt|round|square)$/,
    'stroke-linejoin': /^(?:miter|round|bevel)$/,
    'stroke-dasharray': new RegExp(`^${NUM}(?: ${NUM})*$`),
  },
  text: {
    x: NUMBER,
    y: NUMBER,
    'font-family': /^[\w ,-]+$/,
    'font-size': NUMBER,
    'text-anchor': /^(?:start|middle|end)$/,
    fill: PAINT,
    transform: new RegExp(`^rotate\\(${NUM} ${NUM} ${NUM}\\)$`),
  },
};

/**
 * D5: an uploaded plan must be a sheet as `planSheetToSvg` writes it: one page of paths and texts, with the attributes and value forms
 * of `PLAN_SVG`. The file is read tag by tag and anything else is refused, so the stored object only draws, also when it is opened
 * directly. Returns the reason for a refusal, or null.
 */
export function svgRefusal(bytes: Buffer): string | null {
  if (bytes.length === 0) return 'empty';
  if (bytes.length > MAX_PLAN_SVG_BYTES) return 'tooLarge';
  if (!isUtf8(bytes)) return 'notUtf8';
  const text = bytes.toString('utf8').replace(/^\uFEFF/, '');

  let at = 0;
  /** Match at the current position and move past it. */
  const take = (re: RegExp): RegExpExecArray | null => {
    re.lastIndex = at;
    const m = re.exec(text);
    if (m) at = re.lastIndex;
    return m;
  };
  const space = new RegExp(`${WS}*`, 'y');
  const name = /<([A-Za-z][\w:.-]*)/y;
  const attribute = new RegExp(`${WS}+([A-Za-z][\\w:.-]*)="([^"<]*)"`, 'y');
  const end = new RegExp(`${WS}*(/?)>`, 'y');
  const words = /[^<]*/y;

  /** One opening tag: its name and whether it closes itself, or the reason for a refusal. */
  const tag = (): { name: string; closed: boolean } | string => {
    const element = take(name)?.[1];
    const allowed = element !== undefined && Object.hasOwn(PLAN_SVG, element) ? PLAN_SVG[element]! : null;
    if (!allowed) return 'element';
    const seen = new Set<string>();
    for (let a = take(attribute); a; a = take(attribute)) {
      const key = a[1]!;
      if (seen.has(key) || !Object.hasOwn(allowed, key) || !allowed[key]!.test(a[2]!)) return 'attribute';
      seen.add(key);
    }
    const close = take(end);
    if (!close) return new RegExp(WS, 'y').test(text.charAt(at)) ? 'attribute' : 'element';
    return { name: element!, closed: close[1] === '/' };
  };

  take(space);
  take(new RegExp(`<\\?xml version="1\\.0"(?: encoding="utf-8")?${WS}*\\?>${WS}*`, 'iy'));
  if (!new RegExp(`<svg(?:${WS}|>)`, 'y').test(text.slice(at, at + 5))) return 'notSvg';
  const page = tag();
  if (typeof page === 'string') return page;
  if (page.closed) return 'element';

  for (;;) {
    take(space);
    if (take(/<\/svg>/y)) break;
    const child = tag();
    if (typeof child === 'string') return child;
    if (child.name === 'svg' || child.closed !== (child.name === 'path')) return 'element';
    if (child.name === 'text') {
      const body = take(words)![0];
      if (/&(?!(?:amp|lt|gt|quot|apos);)/.test(body) || /[^\P{Cc}\t\r\n]/u.test(body)) return 'text';
      if (!take(/<\/text>/y)) return 'element';
    }
  }
  take(space);
  return at === text.length ? null : 'element';
}

// ───────────────────────── item status (D7) ─────────────────────────

export type ResponseKind = 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENT';

export interface ResponseRow {
  itemKey: string;
  kind: ResponseKind;
  body: string | null;
  authorName: string | null;
  createdAt: Date;
}

export interface ItemFeedback {
  status: 'APPROVED' | 'CHANGES_REQUESTED' | null;
  statusAt: string | null;
  /** Every answer that carries text (comments, and approvals or change requests with a note), oldest first. */
  comments: { kind: ResponseKind; body: string; authorName: string | null; createdAt: string }[];
}

/** D7: an item's status is its latest APPROVED / CHANGES_REQUESTED answer; the rows may come in any order. */
export function feedbackByItem(rows: readonly ResponseRow[]): Map<string, ItemFeedback> {
  const sorted = [...rows].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const out = new Map<string, ItemFeedback>();
  for (const r of sorted) {
    let f = out.get(r.itemKey);
    if (!f) out.set(r.itemKey, (f = { status: null, statusAt: null, comments: [] }));
    if (r.kind !== 'COMMENT') {
      f.status = r.kind;
      f.statusAt = r.createdAt.toISOString();
    }
    if (r.body) f.comments.push({ kind: r.kind, body: r.body, authorName: r.authorName, createdAt: r.createdAt.toISOString() });
  }
  return out;
}

export interface FeedbackCounts {
  approved: number;
  changesRequested: number;
  comments: number;
}

export function countFeedback(feedback: ReadonlyMap<string, ItemFeedback>): FeedbackCounts {
  let approved = 0;
  let changesRequested = 0;
  let comments = 0;
  for (const f of feedback.values()) {
    if (f.status === 'APPROVED') approved++;
    if (f.status === 'CHANGES_REQUESTED') changesRequested++;
    comments += f.comments.length;
  }
  return { approved, changesRequested, comments };
}

/** D8: at most one e-mail per version per 30 minutes. */
export const NOTIFY_INTERVAL_MS = 30 * 60 * 1000;
