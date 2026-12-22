import { z } from 'zod';

/**
 * PRO-V1-6 (docs/tasks/pro/PRO-V1-6-bulk-quote-request.md): the pure part of a project quote request: splitting a design set's
 * cost into one list per vendor (D2, D3), the snapshot each vendor's message carries (D4) and the message text (D5). No
 * database, no storage.
 */

export const QuoteItemSchema = z.object({
  productId: z.string(),
  kind: z.enum(['product', 'surface']),
  name: z.string(),
  variantName: z.string().nullable(),
  quantity: z.number(),
  /** 'PIECE' for a product; the surface's own unit for a finish. */
  unit: z.enum(['PIECE', 'M2', 'LITRE']),
  unitPrice: z.number(),
  total: z.number(),
});
export type QuoteItem = z.infer<typeof QuoteItemSchema>;

export const QuoteRoomSchema = z.object({ name: z.string(), items: z.array(QuoteItemSchema) });
export type QuoteRoom = z.infer<typeof QuoteRoomSchema>;

/** D4: what the vendor's first message stores in `attachedSummary`. Only this vendor's lines; no project, client or home name. */
export const QuoteSnapshotSchema = z.object({
  kind: z.literal('projectQuote'),
  v: z.literal(1),
  /** Read by the existing thread lists (`attached_summary->>'designName'`); a fixed label, never the designer's own set name. */
  designName: z.string(),
  capturedAt: z.string(),
  currency: z.string(),
  professional: z.boolean(),
  itemCount: z.number(),
  total: z.number(),
  rooms: z.array(QuoteRoomSchema),
  note: z.string().nullable(),
});
export type QuoteSnapshot = z.infer<typeof QuoteSnapshotSchema>;

export const QUOTE_DESIGN_NAME = 'Proje teklif talebi';

/** The per-room part of a set's cost that the split reads (a subset of `CostSummary`, as in presentation.snapshot.ts). */
export interface QuoteRoomCostInput {
  roomId: string;
  cost: {
    lines: {
      productId: string;
      name: string;
      variantName: string | null;
      unitPrice: number;
      vendorId: string;
    }[];
    surfaceLines: {
      productId: string;
      name: string;
      variantName: string | null;
      quantity: number;
      unit: 'M2' | 'LITRE';
      unitPrice: number;
      total: number;
      vendorId: string;
    }[];
  };
}

export interface VendorQuote {
  vendorId: string;
  rooms: QuoteRoom[];
  /** Product pieces plus finish lines (what the designer sees as "kalem"). */
  itemCount: number;
  total: number;
  productIds: string[];
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * D2/D3: every vendor that sells something in the set gets its own rooms and items. Per room, identical product lines (same
 * product, variant and unit price) are one item with a quantity; identical finish lines (same product and variant) are summed.
 * `include` drops lines the API will not quote (display-only or no longer public products). Vendors keep first-seen order;
 * rooms keep the cost's order; a room without any of the vendor's lines is left out of that vendor's list.
 */
export function splitByVendor(
  costs: readonly QuoteRoomCostInput[],
  roomName: (roomId: string) => string,
  include: (productId: string) => boolean = () => true,
): VendorQuote[] {
  const vendors = new Map<string, { rooms: Map<string, Map<string, QuoteItem>> }>();
  const roomsOf = (vendorId: string) => {
    let v = vendors.get(vendorId);
    if (!v) vendors.set(vendorId, (v = { rooms: new Map() }));
    return v.rooms;
  };
  const itemsOf = (vendorId: string, roomId: string) => {
    const rooms = roomsOf(vendorId);
    let items = rooms.get(roomId);
    if (!items) rooms.set(roomId, (items = new Map()));
    return items;
  };
  for (const c of costs) {
    for (const l of c.cost.lines) {
      if (!include(l.productId)) continue;
      const items = itemsOf(l.vendorId, c.roomId);
      const key = ['p', l.productId, l.variantName ?? '', l.unitPrice].join('\u0000');
      const found = items.get(key);
      if (found) {
        found.quantity += 1;
        found.total = round2(found.total + l.unitPrice);
      } else
        items.set(key, {
          productId: l.productId,
          kind: 'product',
          name: l.name,
          variantName: l.variantName,
          quantity: 1,
          unit: 'PIECE',
          unitPrice: l.unitPrice,
          total: l.unitPrice,
        });
    }
    for (const l of c.cost.surfaceLines) {
      if (!include(l.productId)) continue;
      const items = itemsOf(l.vendorId, c.roomId);
      const key = ['s', l.productId, l.variantName ?? '', l.unit].join('\u0000');
      const found = items.get(key);
      if (found) {
        found.quantity = round2(found.quantity + l.quantity);
        found.total = round2(found.total + l.total);
      } else
        items.set(key, {
          productId: l.productId,
          kind: 'surface',
          name: l.name,
          variantName: l.variantName,
          quantity: round2(l.quantity),
          unit: l.unit,
          unitPrice: l.unitPrice,
          total: round2(l.total),
        });
    }
  }
  const order = costs.map((c) => c.roomId);
  return [...vendors].map(([vendorId, v]) => {
    const rooms: QuoteRoom[] = order
      .filter((id) => v.rooms.get(id)?.size)
      .map((id) => ({ name: roomName(id), items: [...v.rooms.get(id)!.values()] }));
    const items = rooms.flatMap((r) => r.items);
    return {
      vendorId,
      rooms,
      itemCount: items.reduce((n, i) => n + (i.kind === 'product' ? i.quantity : 1), 0),
      total: round2(items.reduce((s, i) => s + i.total, 0)),
      productIds: [...new Set(items.map((i) => i.productId))],
    };
  });
}

/** The longest message body the inquiry form accepts (messaging.controller.ts OpenThreadDto). */
export const MAX_BODY = 4000;

const UNIT_LABEL: Record<QuoteItem['unit'], string> = { PIECE: 'adet', M2: 'm²', LITRE: 'lt' };

const qty = (i: QuoteItem) =>
  `${i.quantity.toLocaleString('tr-TR', { maximumFractionDigits: 2 })} ${UNIT_LABEL[i.unit]}`;

/**
 * D5: the vendor's first message, in Turkish: a fixed opening, the vendor's own items per room with quantities, then the
 * designer's note. Prices are left out of the text on purpose (the vendor quotes them); the snapshot keeps the list prices.
 * A list that would pass 4000 characters is cut with a line that says how many items are only in the attached list.
 */
export function quoteBody(rooms: readonly QuoteRoom[], note: string | null): string {
  const head = 'Merhaba, bir projem için aşağıdaki ürünlere fiyat teklifi rica ediyorum.';
  const tail = note ? `\n\nNot: ${note}` : '';
  const lines: string[] = [];
  for (const r of rooms) {
    lines.push('', `${r.name || 'Oda'}:`);
    for (const i of r.items)
      lines.push(`- ${i.name}${i.variantName ? ` (${i.variantName})` : ''}: ${qty(i)}`);
  }
  const total = rooms.reduce((n, r) => n + r.items.length, 0);
  let body = `${head}\n${lines.join('\n')}${tail}`;
  if (body.length <= MAX_BODY) return body;
  // Drop item lines from the end until the text fits with a "+N kalem" line.
  const kept = [...lines];
  let shown = total;
  while (kept.length) {
    const last = kept.pop()!;
    if (last.startsWith('- ')) shown--;
    const more = `\n\n+${total - shown} kalem daha ekteki listede.`;
    body = `${head}\n${kept.join('\n')}${more}${tail}`;
    if (body.length <= MAX_BODY) return body;
  }
  return `${head}${tail}`.slice(0, MAX_BODY);
}

// ───────────────────────── designer view (D7) ─────────────────────────

export type QuoteThreadStatus = 'SENT' | 'ANSWERED';

/** D7: answered once anyone on the vendor side wrote in the thread; until then sent. */
export function quoteStatus(firstVendorMessageAt: Date | null): QuoteThreadStatus {
  return firstVendorMessageAt ? 'ANSWERED' : 'SENT';
}

export const SkippedVendorSchema = z.object({
  vendorName: z.string(),
  itemCount: z.number(),
  reason: z.enum([
    'INQUIRY_DISABLED',
    'VENDOR_UNAVAILABLE',
    'DISPLAY_ONLY',
    'NO_QUOTABLE_ITEMS',
    'RECENTLY_REQUESTED',
    'TOO_MANY_VENDORS',
  ]),
});
export type SkippedVendor = z.infer<typeof SkippedVendorSchema>;
