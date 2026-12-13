import { spaceToHome, type Vec2 } from '@keyif/scene-schema';
import { footprintCorners } from './geometry';
import type { PlanEntity, PlanLayer, PlanPoint } from './planDrawing';

/**
 * PRO-V1-3 (docs/tasks/pro/PRO-V1-3-furniture-plan.md): the placed products of a home design on the plan. Pure.
 *
 * Input items are in the ROOM frame (metres), as `GET /home-designs/:id/furniture` sends them: `x z` the footprint centre, `y` the
 * bottom, `w d h` the product size (unclamped), `r` the yaw (`placedItemRotationY`, three.js `rotation.y`; the model's front is +Z).
 */

export interface PlanFurnitureItem {
  spaceId: string;
  itemId: string;
  productId: string;
  variantId: string | null;
  name: string;
  /** null: no variant, or a variant no longer in the catalogue. */
  variantName: string | null;
  /** null: no vendor of its own (a configurable template) or none known; written "-". */
  vendorName: string | null;
  x: number;
  y: number;
  z: number;
  w: number;
  d: number;
  h: number;
  r: number;
}

export interface PlanFurnitureInput {
  items: readonly PlanFurnitureItem[];
  /** Items the server could not draw because their product is no longer in the catalogue; named in a note. */
  unknownProducts?: number;
}

/** One drawn item: plan frame, millimetres, y down. */
export interface PlanDrawingFurniture {
  itemId: string;
  spaceId: string;
  levelId: string;
  number: number;
  /** Closed outline (four corners). */
  polygon: PlanPoint[];
  /** From the midpoint of the front edge into the item. */
  front: [PlanPoint, PlanPoint];
  centre: PlanPoint;
  /** Above the cut (bottom at `PLAN_FURNITURE_HIGH_Y` or higher): drawn dashed. */
  dashed: boolean;
}

export interface PlanFurnitureLegendRow {
  number: number;
  /** Name, and ` · variant` when there is one. */
  name: string;
  vendor: string;
  /** `W×D×H` in centimetres. */
  size: string;
  /** Items of this row on the drawing. */
  count: number;
}

/** ISO 13567-2 names like the rest of the plan: agent I (interior), element FURN, E element / T text. */
export const PLAN_FURNITURE_LAYER = {
  outline: 'I-FURN--E-',
  text: 'I-FURN--T-',
} as const;
export const PLAN_FURNITURE_LAYERS: readonly PlanLayer[] = [
  { name: PLAN_FURNITURE_LAYER.outline, color: 30, lineweight: 25 },
  { name: PLAN_FURNITURE_LAYER.text, color: 7, lineweight: 13 },
];

/** An item whose bottom is this high (m) or higher is above the plan's cut: wall cabinets, shelves. */
export const PLAN_FURNITURE_HIGH_Y = 1;
/** Standard legend text height in mm (matches PLAN_TEXT_HEIGHT at 1/50: 2.5 mm plotted). */
export const PLAN_FURNITURE_LEGEND_TEXT_HEIGHT = 125;
/** @deprecated Use legendColumnMaxChars() for width-based clipping. */
export const PLAN_FURNITURE_NAME_MAX = 40;
/** @deprecated Use legendColumnMaxChars() for width-based clipping. */
export const PLAN_FURNITURE_VENDOR_MAX = 28;
/** Longest front tick, mm (a quarter of the depth when that is shorter). */
const FRONT_TICK = 150;

const clip = (s: string, max: number): string => {
  const chars = [...s.trim()];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('');
};

/** Clip text to fit a legend column width at the given text height. */
const clipToColumn = (s: string, columnIndex: 1 | 2, textHeight: number): string =>
  clip(s, legendColumnMaxChars(columnIndex, textHeight));
const cm = (m: number): number => Math.round(m * 100);
const finite = (...v: number[]) => v.every(Number.isFinite);

/** The legend key: product + variant + size (cm). */
const keyOf = (it: PlanFurnitureItem): string => `${it.productId}|${it.variantId ?? ''}|${cm(it.w)}x${cm(it.d)}x${cm(it.h)}`;
/** Name and ` · variant`, clipped to fit the Ürün column at the given text height. */
const rowName = (it: PlanFurnitureItem, textHeight: number): string => {
  const name = it.name.trim() || '-';
  const full = it.variantName?.trim() ? `${name} · ${it.variantName.trim()}` : name;
  return clipToColumn(full, 1, textHeight);
};

/**
 * One number per product + variant + size over ALL the given items (every level), so a number means the same product on every sheet:
 * ordered by name (Turkish collation), then variant name, size, product id and variant id.
 * @param textHeight Legend text height in mm; defaults to PLAN_FURNITURE_LEGEND_TEXT_HEIGHT (125 mm at 1/50).
 */
export function furnitureNumbers(
  items: readonly PlanFurnitureItem[],
  textHeight: number = PLAN_FURNITURE_LEGEND_TEXT_HEIGHT,
): Map<string, { number: number; row: Omit<PlanFurnitureLegendRow, 'count' | 'number'> }> {
  const firstOf = new Map<string, PlanFurnitureItem>();
  for (const it of items) if (!firstOf.has(keyOf(it))) firstOf.set(keyOf(it), it);
  const byId = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  const sorted = [...firstOf.entries()].sort(([, a], [, b]) =>
    a.name.localeCompare(b.name, 'tr') || (a.variantName ?? '').localeCompare(b.variantName ?? '', 'tr')
    || cm(a.w) - cm(b.w) || cm(a.d) - cm(b.d) || cm(a.h) - cm(b.h) || byId(a.productId, b.productId) || byId(a.variantId ?? '', b.variantId ?? ''));
  return new Map(sorted.map(([key, it], i) => [key, {
    number: i + 1,
    row: {
      name: rowName(it, textHeight),
      vendor: it.vendorName?.trim() ? clipToColumn(it.vendorName, 2, textHeight) : '-',
      size: `${cm(it.w)}×${cm(it.d)}×${cm(it.h)}`,
    },
  }]));
}

export const furnitureKey = keyOf;

/**
 * The outline, front tick and centre of one item in the plan frame. `space` is the item's room; `P` maps home-frame metres to the plan.
 * Returns null for a non-finite or empty item.
 */
export function furnitureShape(
  it: PlanFurnitureItem,
  space: Parameters<typeof spaceToHome>[0],
  P: (v: Vec2) => PlanPoint,
): Pick<PlanDrawingFurniture, 'polygon' | 'front' | 'centre' | 'dashed'> | null {
  if (!finite(it.x, it.y, it.z, it.w, it.d, it.r) || !(it.w > 0) || !(it.d > 0)) return null;
  const toPlan = (p: Vec2): PlanPoint => { const h = spaceToHome(space, 0, p); return P([h.x, h.z]); };
  const polygon = footprintCorners({ cx: it.x, cz: it.z, width: it.w, depth: it.d, rotationY: it.r }).map(toPlan);
  // Corners 2 and 3 are the +Z (front) edge of `footprintCorners`.
  const a = polygon[2]!, b = polygon[3]!;
  const mid: PlanPoint = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const centre = toPlan([it.x, it.z]);
  const back: Vec2 = [centre[0] - mid[0], centre[1] - mid[1]];
  const l = Math.hypot(back[0], back[1]) || 1;
  const tick = Math.min(FRONT_TICK, (it.d * 1000) / 4);
  return { polygon, front: [mid, [mid[0] + (back[0] / l) * tick, mid[1] + (back[1] / l) * tick]], centre, dashed: it.y >= PLAN_FURNITURE_HIGH_Y };
}

/** Outline, front tick and number of a drawn item. */
export function furnitureEntities(f: PlanDrawingFurniture, textHeight: number): PlanEntity[] {
  return [
    { kind: 'polyline', layer: PLAN_FURNITURE_LAYER.outline, points: f.polygon, closed: true, dashed: f.dashed },
    { kind: 'line', layer: PLAN_FURNITURE_LAYER.outline, a: f.front[0], b: f.front[1], dashed: f.dashed },
    { kind: 'text', layer: PLAN_FURNITURE_LAYER.text, at: f.centre, height: textHeight, text: String(f.number), align: 'center' },
  ];
}

/** Column x offsets of the legend, mm from its left edge. */
export const LEGEND_COLUMNS = [0, 500, 3700, 6100, 7900] as const;
export const PLAN_FURNITURE_LEGEND_HEADER = ['No', 'Ürün', 'Satıcı', 'Ölçü G×D×Y (cm)', 'Adet'] as const;

/**
 * Max characters that fit in a column, accounting for DXF text width.
 * Uses 0.72 × textHeight as average char width (conservative for wide chars like W, M, Ş).
 */
export function legendColumnMaxChars(columnIndex: 1 | 2, textHeight: number): number {
  const width = LEGEND_COLUMNS[columnIndex + 1]! - LEGEND_COLUMNS[columnIndex]!;
  const charWidth = textHeight * 0.72;
  return Math.max(1, Math.floor(width / charWidth) - 1); // -1 for ellipsis margin
}

/** The legend as text rows, top-left at `at` (y grows down the page). */
export function furnitureLegendEntities(rows: readonly PlanFurnitureLegendRow[], at: PlanPoint, textHeight: number, titleHeight: number): PlanEntity[] {
  const L = PLAN_FURNITURE_LAYER.text;
  const out: PlanEntity[] = [{ kind: 'text', layer: L, at: [at[0], at[1] + titleHeight], height: titleHeight, text: 'MOBİLYA LEJANDI' }];
  const pitch = textHeight * 2;
  const line = (cells: readonly string[], k: number) => {
    const y = at[1] + titleHeight + pitch * (k + 1);
    cells.forEach((text, c) => out.push({ kind: 'text', layer: L, at: [at[0] + LEGEND_COLUMNS[c]!, y], height: textHeight, text }));
  };
  line(PLAN_FURNITURE_LEGEND_HEADER, 0);
  rows.forEach((r, k) => line([String(r.number), r.name, r.vendor, r.size, String(r.count)], k + 1));
  return out;
}
