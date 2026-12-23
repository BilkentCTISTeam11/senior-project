/**
 * FR-DSN-15/16 — running cost summary: per item (incl. variant delta), subtotal per vendor,
 * grand total. Captured objects are never priced (FR-SCAN-10). Pure function; the server
 * computes the authoritative figures from the catalog at save/inquiry time.
 */
import { type ParamPriceUnit, type RateCardV1, type StorageRateCardV1, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { openingProductRefs, roomOpenings } from './openingProducts';
import { designOf, effectiveRoom } from './effectiveRoom';
import { lightLinePrice, resolveStairLights, stairLightPrice, type LightStair } from './lightLines';
import { wallPriceOf, wallTreatmentPrice } from './wallTreatments';
import { ceilingArea, floorArea, structureArea, surfaceReferences, wallArea, wallZoneCoverage, zoneCoverage } from './surfaces';
import type { TemplateCatalog } from './templateCatalog';
import type { ProductDims } from './validation';
import { isExternalItem, type PricedExternalProduct } from './externalItems';
import { effectiveWastePct, wasteSource, type PricedSurface } from './surfaceWaste';
import { runCostLines, type RunCostLine } from './runs/runCost';
import { referencePrice, type ReferencePrice } from './runs/referencePrice';

export type { RunCostLine } from './runs/runCost';

export interface PricedProduct {
  surface?: PricedSurface;
  /** Set for an active door/window product (task 50-A); only those can fill an opening. */
  opening?: { openingType: 'DOOR' | 'WINDOW' };
  productId: string;
  name: string;
  price: number;
  currency: string;
  vendor: { id: string; slug: string; companyName: string };
  variants: { id: string; name: string; priceDelta: number }[];
  /** CV3-01b: set when the product is a configurable template; it is never priced by its list price or vendor. */
  configTemplate?: { lineId: string };
  /**
   * CV2-16e0b: the pricing slice of the product's `product_param_specs` row. Plumbing only: `summarizeCost` does not read it
   * until 16e0c (a params item is priced as a piece exactly as before).
   */
  paramSpec?: PricedParamSpec;
}

/** The pricing facts of a param spec (spec 4.1). */
export interface PricedParamSpec {
  priceUnit: ParamPriceUnit;
  basePrice: number;
  minBillable: number;
  revision: number;
}

export interface CostLine {
  /** The placed item's id, or `opening:<openingId>` for a door/window product fitted into an opening. */
  itemId: string;
  productId: string;
  name: string;
  variantName: string | null;
  unitPrice: number;
  vendorId: string;
}

export interface VendorSubtotal {
  vendorId: string;
  vendorSlug: string;
  companyName: string;
  itemCount: number;
  subtotal: number;
}

export interface SurfaceCostLine {
  target: 'FLOOR' | 'WALL' | 'CEILING';
  wallIndexes: number[];
  /** 51-B: columns and interior walls in this line (target WALL); absent when there are none. */
  structureIds?: string[];
  /** LV-8e: the design zones whose area is in this line (a zone and a base finish of the same product merge into one line); absent when there are none. */
  zoneIds?: string[];
  productId: string;
  name: string;
  variantName: string | null;
  area: number;
  quantity: number;
  unit: 'M2' | 'LITRE';
  unitPrice: number;
  total: number;
  vendorId: string;
  /** CV2-18: effective waste percent applied to `area` (0 for paint). `summarizeCost` always sets it; optional because stored legacy snapshots (inquiry, share) lack it, so readers use `?? 0`. */
  wastePct?: number;
  /** CV2-18: where the percent comes from (tooltip); only on M2 lines with waste. */
  wasteSource?: 'vendor' | 'category';
  /** CV2-18: whole packs billed and the pack size (m²); only when pack rounding applied. */
  packs?: number;
  packM2?: number;
}
/**
 * CV3-01b §7: a configured module, listed for a quote ("Ölçüye özel (fiyat teklifle)"): built from the catalogue snapshot
 * only, with no price and no vendor, so it never reaches totals, vendor subtotals, inquiry flags or inquiry snapshots.
 */
export interface ConfiguredCostLine {
  itemId: string;
  productId: string;
  name: string;
  lineId: string;
  moduleType: string;
  width: number;
  height: number;
  depth: number;
  templateRev: number;
  runId?: string;
}

/** PRO-V1-8: one off-platform product of the scene. `name` and prices are null once the product is deleted; prices also when none was typed. */
export interface ExternalCostLine {
  productId: string;
  name: string | null;
  quantity: number;
  unitPrice: number | null;
  total: number | null;
}

/** PRO-V1-8: what the design holds from outside Renoda. Never part of `total`, `vendors`, `lines`, `itemCount`, `unpriced` or an inquiry. */
export interface ExternalCostGroup {
  lines: ExternalCostLine[];
  subtotal: number;
  /** Pieces without a price; they are not in `subtotal`. */
  unpricedCount: number;
}

export interface CostSummary {
  surfaceLines: SurfaceCostLine[];
  currency: string;
  lines: CostLine[];
  /** CV3-01b §7: configured modules of the snapshot (no price, no vendor). */
  configuredLines: ConfiguredCostLine[];
  /**
   * CV3-04 §7: the runs' worktop, plinth and cornice quantities (no price, no vendor). Only with `room` and `templates`
   * (so an inquiry, which passes no templates, never has them); cutouts need `dims`. `summarizeCost` always sets it; the
   * type is optional (04b review mn-7) because an older API and a stored share cost lack it: read `runLines ?? []`.
   */
  runLines?: RunCostLine[];
  /**
   * CV3-05a5 §5.3: the indicative reference price ("tahmini") of the configured modules and run lines. Present only when
   * the caller passed `options.estimate`; never inferred from `templates`, never part of `total`, `vendors` or an inquiry.
   */
  estimate?: ReferencePrice;
  vendors: VendorSubtotal[];
  total: number;
  itemCount: number;
  /** Items whose product is missing from the catalog snapshot (deleted listing), and template products placed without
   *  a `config` (CV3-01b §6.2: refused on save, never priced if a stored scene holds one), and configured items whose
   *  product is not a template of the snapshot (CV3-01b §7). */
  unpriced: string[];
  /** PRO-V1-8: only when the caller passed the owner's rows (`options.external`) and the scene has such items. */
  external?: ExternalCostGroup;
}


/**
 * CV2-16d0c (spec §2.6): the price of one door/window product fitted into an opening, in one place. A door or window is a fixed-size
 * product, sold by the piece: its list price plus the variant's price difference. 16d3 and 16e0 add per-metre and per-m² units here
 * (curtains by width) without touching the caller. Same arithmetic as before the extraction.
 */
export function openingLinePrice(
  product: Pick<PricedProduct, 'price'>,
  variant?: { priceDelta: number } | null,
): { unitPrice: number; unit: 'PIECE' } {
  return { unitPrice: round2(product.price + (variant?.priceDelta ?? 0)), unit: 'PIECE' };
}

/**
 * `templates` (CV3-01b §6.1) names the template products of the snapshot; without it no configured line and no run line
 * is listed (an inquiry snapshot never needs them). `dims` (CV3-04 §7) lets the run lines list the recess cutouts.
 */
export function summarizeCost(
  scene: SceneDocument,
  products: ReadonlyMap<string, PricedProduct>,
  roomInput?: RoomDocument,
  templates?: TemplateCatalog,
  dims?: ReadonlyMap<string, ProductDims>,
  /**
   * 04b review: `runLines` precomputed by the caller (`runCostLinesOf`, from the parts it already holds), or `false` to
   * leave them out (the editor until 04c feeds them from its `runPartsFor` selector). Omitted: computed here.
   */
  options: {
    runLines?: RunCostLine[] | false;
    /**
     * CV3-05a5 §5.3: a rate card; only then the summary carries an `estimate`. The API does not pass one (saves, shares
     * and inquiries stay estimate-free); the web passes the Renoda reference card. With `runLines: false` the estimate
     * has no worktop, plinth or cornice lines.
     */
    estimate?: RateCardV1;
    /** CV3-09j: the storage card, with `estimate`; without it the estimate has no storage lines. The API passes neither. */
    estimateStorage?: StorageRateCardV1;
    /** CV3-11: with `estimate`, the stairs the room shows, so their step lights are priced (the room document holds no stairs). */
    stairs?: readonly LightStair[];
    /** PRO-V1-8: the owner's off-platform products by `external:` id. Omitted: their items are left out without a trace. */
    external?: ReadonlyMap<string, PricedExternalProduct>;
  } = {},
): CostSummary {
  // LV-8 ADR-1 §3.4: the surface areas are those of the room as designed (a new wall or lining takes floor and ceiling area). With no
  // layer this is `roomInput` itself. LV-8e: floor and ceiling zone finishes are priced as surface references (net area), and the base finish area is reduced by the zones.
  const room = roomInput ? effectiveRoom(roomInput, scene) : roomInput;
  const lines: CostLine[] = [];
  const configuredLines: ConfiguredCostLine[] = [];
  const grouped = new Map<string, SurfaceCostLine>();
  const unpriced: string[] = [];
  let currency = 'TRY';
  const external = options.external ? externalCostOf(scene, options.external) : null;
  for (const item of scene.items) {
    if (isExternalItem(item)) continue;
    // CV3-01a/01b §7: a configured module is never priced by its product's list price or vendor; it is listed for a
    // quote when both the snapshot and the template catalogue have its product, otherwise it is unpriced.
    if (item.config) {
      const p = products.get(item.productId);
      const template = templates?.get(item.productId);
      if (!p || !template) unpriced.push(item.id);
      else
        configuredLines.push({
          itemId: item.id,
          productId: item.productId,
          name: p.name,
          lineId: template.lineId,
          moduleType: template.moduleType,
          width: item.config.width,
          height: item.config.height,
          depth: item.config.depth,
          templateRev: item.config.templateRev,
          ...(item.runId !== undefined ? { runId: item.runId } : {}),
        });
      continue;
    }
    const p = products.get(item.productId);
    // CV3-01b §6.2: a template product without a config never enters `lines` or `vendors` (its 0 price and the
    // platform owner must not reach the summary, inquiry flags or snapshots).
    if (!p || p.configTemplate || templates?.has(item.productId)) {
      unpriced.push(item.id);
      continue;
    }
    currency = p.currency;
    const variant = item.variantId ? p.variants.find((v) => v.id === item.variantId) : undefined;
    lines.push({
      itemId: item.id,
      productId: p.productId,
      name: p.name,
      variantName: variant?.name ?? null,
      unitPrice: round2(p.price + (variant?.priceDelta ?? 0)),
      vendorId: p.vendor.id,
    });
  }
  // Task 50-A: a door/window product fitted into an opening is priced like one placed item.
  if (room) {
    const types = new Map(roomOpenings(room).map((o) => [o.id, o.type]));
    for (const ref of openingProductRefs(scene, room)) {
      const p = products.get(ref.productId);
      if (!p?.opening || p.opening.openingType !== types.get(ref.openingId)) {
        unpriced.push(`opening:${ref.openingId}`);
        continue;
      }
      currency = p.currency;
      const variant = ref.variantId ? p.variants.find((v) => v.id === ref.variantId) : undefined;
      lines.push({
        itemId: `opening:${ref.openingId}`,
        productId: p.productId,
        name: p.name,
        variantName: variant?.name ?? null,
        unitPrice: openingLinePrice(p, variant).unitPrice,
        vendorId: p.vendor.id,
      });
    }
  }
  const byVendor = new Map<string, VendorSubtotal>();
  for (const line of lines) {
    const p = products.get(line.productId)!;
    const v = byVendor.get(line.vendorId) ?? { vendorId: p.vendor.id, vendorSlug: p.vendor.slug, companyName: p.vendor.companyName, itemCount: 0, subtotal: 0 };
    v.itemCount += 1;
    v.subtotal = round2(v.subtotal + line.unitPrice);
    byVendor.set(line.vendorId, v);
  }
  const coverage = room ? zoneCoverage(room) : { floor: 0, ceiling: 0 };
  if (room)
    for (const ref of surfaceReferences(scene, room)) {
      if (!ref.material.productId) continue;
      const p = products.get(ref.material.productId);
      if (!p?.surface) {
        // LV-8e §2.4(5): an unpublished or missing zone product is unpriced as `surface:zone:<id>` (it still renders its fallback key colour).
        unpriced.push(
          ref.zoneId !== undefined
            ? `surface:zone:${ref.zoneId}`
            : `surface:${ref.target}${ref.wallIndex === undefined ? '' : `:${ref.wallIndex}`}${ref.structureId === undefined ? '' : `:${ref.structureId}`}`,
        );
        continue;
      }
      // LV-8e: a zone reference carries its own net area; the base floor and ceiling lose what the zones cover (clamped at 0).
      const area =
        ref.area !== undefined
          ? ref.area
          : ref.structureId !== undefined
            ? structureArea(room, ref.structureId)
            : ref.target === 'FLOOR'
              ? Math.max(0, floorArea(room) - coverage.floor)
              : ref.target === 'CEILING'
                ? Math.max(0, ceilingArea(room) - coverage.ceiling)
                : Math.max(0, wallArea(room, ref.wallIndex!) - wallZoneCoverage(room, ref.wallIndex!));
      // A base finish the zones cover completely has nothing left to buy: no empty line (LV-8f: walls too, per wall index).
      if (
        ref.area === undefined && area <= 1e-5 &&
        ((ref.target === 'FLOOR' && coverage.floor > 0) || (ref.target === 'CEILING' && coverage.ceiling > 0) ||
          (ref.target === 'WALL' && ref.structureId === undefined && wallZoneCoverage(room, ref.wallIndex!) > 0))
      ) continue;
      currency = p.currency;
      const variant = p.variants.find((v) => v.id === ref.material.variantId);
      const key = `${p.productId}:${variant?.id ?? ''}:${ref.target}`;
      const line = grouped.get(key) ?? {
        target: ref.target,
        wallIndexes: [],
        productId: p.productId,
        name: p.name,
        variantName: variant?.name ?? null,
        area: 0,
        quantity: 0,
        unit: p.surface.priceUnit,
        unitPrice: round2(p.price + (variant?.priceDelta ?? 0)),
        total: 0,
        vendorId: p.vendor.id,
        wastePct: 0,
      };
      line.area += area;
      if (ref.wallIndex !== undefined && !line.wallIndexes.includes(ref.wallIndex)) line.wallIndexes.push(ref.wallIndex);
      if (ref.structureId !== undefined) (line.structureIds ??= []).push(ref.structureId);
      if (ref.zoneId !== undefined) (line.zoneIds ??= []).push(ref.zoneId);
      grouped.set(key, line);
    }
  const surfaceLines = [...grouped.values()];
  for (const line of surfaceLines) {
    const p = products.get(line.productId)!;
    const spec = p.surface!;
    const q = surfaceLineQuantity(line.area, spec);
    line.wastePct = q.wastePct;
    if (q.wasteSource !== undefined) line.wasteSource = q.wasteSource;
    if (q.packs !== undefined) {
      line.packs = q.packs;
      line.packM2 = q.packM2!;
    }
    line.quantity = q.quantity;
    line.total = round2(line.quantity * line.unitPrice);
    const v = byVendor.get(line.vendorId) ?? {
      vendorId: p.vendor.id,
      vendorSlug: p.vendor.slug,
      companyName: p.vendor.companyName,
      itemCount: 0,
      subtotal: 0,
    };
    v.subtotal = round2(v.subtotal + line.total);
    byVendor.set(line.vendorId, v);
  }
  const vendors = [...byVendor.values()].sort((a, b) => b.subtotal - a.subtotal);
  // A run line never reaches the total, the vendors or an inquiry (§7, M4).
  const runLines =
    options.runLines === false || !room || !templates ? [] : (options.runLines ?? runCostLines(room, scene, templates, dims));
  // CV3-10: the wall treatments' band rides the estimate (never the total, vendors or an inquiry); absent when the design has none.
  // CV3-11: the light lines are lines of the same group (`lightLine`, told apart by `lightType`).
  const design = options.estimate && room ? designOf(room) : undefined;
  const walls = design ? wallPriceOf([...wallTreatmentPrice(design).lines, ...lightLinePrice(design).lines, ...stairLightPrice(resolveStairLights(scene.designZones ?? [], options.stairs ?? []).lights).lines]) : undefined;
  return {
    currency,
    surfaceLines,
    lines,
    configuredLines,
    runLines,
    ...(options.estimate
      ? {
          estimate: {
            ...referencePrice(scene, templates ?? new Map(), runLines, options.estimate, options.estimateStorage),
            ...(walls?.lines.length ? { walls } : {}),
          },
        }
      : {}),
    vendors,
    total: round2(vendors.reduce((s, v) => s + v.subtotal, 0)),
    itemCount: lines.length,
    unpriced,
    ...(external ? { external } : {}),
  };
}

function externalCostOf(scene: SceneDocument, products: ReadonlyMap<string, PricedExternalProduct>): ExternalCostGroup | null {
  const counts = new Map<string, number>();
  for (const item of scene.items) if (isExternalItem(item)) counts.set(item.productId, (counts.get(item.productId) ?? 0) + 1);
  if (!counts.size) return null;
  const lines = [...counts].map(([productId, quantity]): ExternalCostLine => {
    const row = products.get(productId);
    const price = row?.price ?? null;
    return { productId, name: row?.name ?? null, quantity, unitPrice: price, total: price === null ? null : round2(price * quantity) };
  });
  return {
    lines,
    subtotal: round2(lines.reduce((s, l) => s + (l.total ?? 0), 0)),
    unpricedCount: lines.reduce((n, l) => n + (l.total === null ? l.quantity : 0), 0),
  };
}

/**
 * CV2-18 §2.4 (extracted, same arithmetic): the quantity a surface line bills for a net `area`: M2 = waste on the summed net area, then whole
 * packs when the product has a pack size; LITRE = coats / coverage, rounded up to 0.1 l. Also the paint estimate of LV-8e zones.
 */
export function surfaceLineQuantity(
  area: number,
  spec: PricedSurface,
): { quantity: number; wastePct: number; wasteSource?: 'vendor' | 'category'; packs?: number; packM2?: number } {
  if (spec.priceUnit === 'M2') {
    const wastePct = effectiveWastePct(spec);
    const gross = area * (1 + wastePct / 100);
    const pack = spec.packM2 != null && spec.packM2 > 0 ? spec.packM2 : null;
    const out: { quantity: number; wastePct: number; wasteSource?: 'vendor' | 'category'; packs?: number; packM2?: number } = { quantity: 0, wastePct };
    if (wastePct > 0) out.wasteSource = wasteSource(spec);
    if (pack) {
      out.packs = Math.ceil(gross / pack - 1e-9);
      out.packM2 = pack;
      out.quantity = round2(out.packs * pack);
    } else out.quantity = Math.ceil(gross * 100 - 1e-9) / 100;
    return out;
  }
  return { quantity: Math.ceil(((area * (spec.coats ?? 2)) / (spec.coverageM2PerLitre ?? 10)) * 10 - 1e-9) / 10, wastePct: 0 };
}

const round2 = (n: number): number => Math.round(n * 100) / 100;
