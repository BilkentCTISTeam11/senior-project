import { type ModularSystemRevPayload } from '@keyif/scene-schema';
import { Prisma } from '../generated/prisma/client';
import { activeRevisionPayloads } from '../modular-systems/active-revision';
import { type PrismaService } from '../prisma/prisma.service';
import { PUBLIC_WHERE } from './public-where';

/** MOD-8 §2.2: at most this many finish dots on a series card (the family swatch limit); `finishCount` carries the rest as "+N". */
export const SERIES_FINISH_LIMIT = 6;

/** One finish of a series card: both labels (the catalogue API has no request locale; the web picks with `labelOf`, §6.9). */
export interface ProductModularSeriesFinish {
  key: string;
  labelTr: string;
  labelEn: string;
  colourHex: string | null;
}

/** MOD-8 §2.2 + §6: the block a series card renders (`modular.series`). */
export interface ProductModularSeries {
  /** Module keys of the current revision with at least one visible mapped product. */
  moduleCount: number;
  /** Revision order, only finishes that build at least one preset, at most `SERIES_FINISH_LIMIT`. */
  finishes: ProductModularSeriesFinish[];
  /** All finishes that build at least one preset (the "+N" base). */
  finishCount: number;
  /** Lowest price over the visible mapped products that match the list predicate (§6.3). */
  priceMin: number;
  currency: string;
}

/** One visible mapping row of a system, with whether its product matches the current list predicate. */
export interface SeriesMappingRow {
  moduleKey: string;
  finishKey: string;
  price: number;
  currency: string;
  matches: boolean;
}

/**
 * The series block of one ACTIVE system from its current revision and its VISIBLE mapping rows (pure). A finish is listed when
 * at least one preset builds in it: every module of the preset's chain has a visible product mapped in exactly that finish
 * (§6.8, the configurator's `?finish=` rule, so a dot never opens a sofa in another colour). The price spans the matching rows
 * only (§6.3), so it agrees with a price filter and with `price_asc`. When no row of a current module key matches (a stale
 * mapping: the matching card is a module the revision no longer lists) the card's own representative price is used, never a
 * non-matching row. `price` is the product's own price also for a variant-mapped row (the variant `priceDelta` is ignored),
 * consistent with the listing's price filter and sort. Null when the system has no visible row of a current module key.
 */
export function seriesBlockOf(
  payload: ModularSystemRevPayload,
  rows: readonly SeriesMappingRow[],
  representative: { price: number; currency: string },
): ProductModularSeries | null {
  const moduleKeys = new Set(payload.modules.map((m) => m.key));
  const relevant = rows.filter((r) => moduleKeys.has(r.moduleKey));
  if (relevant.length === 0) return null;
  const mapped = new Set(relevant.map((r) => `${r.moduleKey}\u0000${r.finishKey}`));
  const builds = (finishKey: string) =>
    payload.presets.some((preset) => preset.chain.every((moduleKey) => mapped.has(`${moduleKey}\u0000${finishKey}`)));
  const buildable = payload.finishes.filter((f) => builds(f.key));
  const priced = relevant.filter((r) => r.matches);
  const cheapest = priced.length ? priced.reduce((min, r) => (r.price < min.price ? r : min)) : representative;
  return {
    moduleCount: new Set(relevant.map((r) => r.moduleKey)).size,
    finishes: buildable.slice(0, SERIES_FINISH_LIMIT).map((f) => ({ key: f.key, labelTr: f.labelTr, labelEn: f.labelEn, colourHex: f.colourHex ?? null })),
    finishCount: buildable.length,
    priceMin: cheapest.price,
    currency: cheapest.currency,
  };
}

/**
 * The series blocks of a page's systems in TWO queries for the whole page, never per card (MOD-8 §2.2): the ACTIVE systems'
 * current revisions (the shared public reader) and every visible mapping row of those systems with a `matches` flag for the
 * list predicate `where` (over `p` and `v`, PUBLIC_WHERE included). `visible` is the listing's visibility (PUBLIC_WHERE, plus
 * `NOT CEILING_RECESS_SQL` while RECESS_ENABLED is off), so a module the listing hides never counts as a module, a finish or a
 * price. `representatives` holds each system's card (its price is the stale-mapping fallback of `seriesBlockOf`). Systems
 * without a parsable ACTIVE revision, a visible row or a representative are absent. The caller only asks while the series
 * collapse is on (flag and parameter).
 */
export async function seriesForSystems(
  db: Pick<PrismaService, 'modularSystem' | '$queryRaw'>,
  representatives: ReadonlyMap<string, { price: number; currency: string }>,
  where: Prisma.Sql,
  visible: Prisma.Sql = PUBLIC_WHERE,
): Promise<Map<string, ProductModularSeries>> {
  const out = new Map<string, ProductModularSeries>();
  if (representatives.size === 0) return out;
  const ids = [...representatives.keys()];
  const [payloads, rows] = await Promise.all([
    activeRevisionPayloads(db, ids),
    db.$queryRaw<{ systemId: string; moduleKey: string; finishKey: string; price: Prisma.Decimal | number | string; currency: string; matches: boolean }[]>(Prisma.sql`
      SELECT ms.system_id AS "systemId", ms.module_key AS "moduleKey", ms.finish_key AS "finishKey", p.price, p.currency,
             coalesce((${where}), false) AS matches
        FROM modular_system_products ms
        JOIN products p ON p.id = ms.product_id JOIN vendor_profiles v ON v.id = p.vendor_id
       WHERE ms.system_id = ANY(${ids}::text[]) AND ${visible}`),
  ]);
  const bySystem = new Map<string, SeriesMappingRow[]>();
  for (const r of rows) {
    const list = bySystem.get(r.systemId) ?? [];
    list.push({ moduleKey: r.moduleKey, finishKey: r.finishKey, price: Number(r.price), currency: r.currency, matches: r.matches });
    bySystem.set(r.systemId, list);
  }
  for (const [systemId, payload] of payloads) {
    const representative = representatives.get(systemId);
    const block = representative ? seriesBlockOf(payload, bySystem.get(systemId) ?? [], representative) : null;
    if (block) out.set(systemId, block);
  }
  return out;
}
