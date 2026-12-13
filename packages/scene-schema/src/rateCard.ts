/**
 * CV3-05a5a — the reference rate card: one shared Zod `RateCardV1` (web and API read the same shape) and the Renoda
 * reference card `RENODA_REFERENCE_CARD_V1`. Integer kuruş, excluding KDV (VAT); percentages in basis points. The
 * card is data, not option JSON: line option rows are add-or-hide only (`configLineOptionsChangeIssues`), so a tier
 * number on an option plus a tier table here is what makes prices editable without freezing them.
 *
 * Spec: docs/tasks/catalog/CV3-05a5-catalog-picker.md §5; numbers: CV3-05a5-market-options.md §3 (owner approved
 * 2026-11-07, stored excl. KDV, spread 1500 bp). New tier numbers are a card change plus a deploy.
 */
import { z } from 'zod';
import { KitchenModuleTypeSchema, type ConfigContentIssue, type ConfigLineOptions } from './configTemplates';

const Kurus = z.number().int().min(0).max(1_000_000_000);
/** A tier key of a table: "0".."9" (an option's `tier` is 0..9). */
const TierKey = z.string().regex(/^[0-9]$/);
/** Tier "0" is required: an option without a tier prices as tier 0 (review M4/M-2), so it must never fall to a dearer tier. */
const tierTable = <T extends z.ZodType>(row: T) => z.record(TierKey, row).refine((table) => Object.hasOwn(table, '0'), 'tier "0" is required');

export const RateModuleSchema = z
  .object({
    baseKurus: Kurus,
    perMetreWidthKurus: Kurus,
    perDrawerKurus: Kurus,
    perShelfKurus: Kurus,
    slotFeeKurus: Kurus,
  })
  .strict();
export type RateModule = z.infer<typeof RateModuleSchema>;

/**
 * The rate of a tier table: an undefined (or non-finite) tier is tier 0; a tier the table lacks is its highest defined
 * tier, never 0. A parsed card always has tier "0"; an unparsed hand-built table without any tier throws a clear error.
 */
export function tierRate<T>(table: Readonly<Record<string, T>>, tier: number | undefined): T {
  const wanted = tier === undefined || !Number.isFinite(tier) ? 0 : tier;
  const exact = table[String(wanted)];
  if (exact !== undefined) return exact;
  const keys = Object.keys(table);
  if (keys.length === 0) throw new RangeError('rate card tier table is empty (parse the card with RateCardV1Schema)');
  return table[keys.reduce((best, key) => (Number(key) > Number(best) ? key : best))]!;
}

/** A handle is priced per piece, or per metre of module width (gola, handleless rail). */
export const RateHandleSchema = z.object({ unit: z.enum(['piece', 'metre']), rateKurus: Kurus }).strict();
export type RateHandle = z.infer<typeof RateHandleSchema>;

export const RateCardV1Schema = z
  .object({
    /** Identity shown with every estimate ("Fiyatlar Kasım 2026 tahminidir"). */
    cardVersion: z.string().min(1).max(64),
    /** ISO date the numbers were approved. */
    effectiveFrom: z.iso.date(),
    source: z.enum(['renoda', 'vendor-median', 'vendor']),
    /** Half-width of the displayed band in basis points (1500 = ±15 %). */
    spreadBp: z.number().int().min(0).max(10_000),
    /** CV3-09a R1: keyed by the kitchen subset; the storage types have their own card, `StorageRateCardV1` (CV3-09j, below). */
    modules: z.record(KitchenModuleTypeSchema, RateModuleSchema),
    tiers: z
      .object({
        /** Per m² of front (door or drawer front). */
        frontFinish: tierTable(z.object({ perM2Kurus: Kurus }).strict()),
        handle: tierTable(RateHandleSchema),
        /** Per metre of module width. */
        carcass: tierTable(z.object({ perMetreKurus: Kurus }).strict()),
        /** Per metre of run worktop. */
        worktop: tierTable(z.object({ perMetreKurus: Kurus }).strict()),
      })
      .strict(),
    plinthPerMKurus: Kurus,
    cornicePerMKurus: Kurus,
  })
  .strict()
  .refine((card) => KitchenModuleTypeSchema.options.every((type) => card.modules[type] !== undefined), {
    message: 'every module type needs a rate',
    path: ['modules'],
  });
export type RateCardV1 = z.infer<typeof RateCardV1Schema>;

const tl = (lira: number) => lira * 100;
const module_ = (baseLira: number, perMetreLira: number): RateModule => ({
  baseKurus: tl(baseLira),
  perMetreWidthKurus: tl(perMetreLira),
  perDrawerKurus: 0,
  perShelfKurus: 0,
  slotFeeKurus: 0,
});

/**
 * The Renoda reference card (line `renoda-standart`), owner-approved 2026-11-07. TRY excluding KDV. Joints, cutouts,
 * sink, tap, appliances, installation and delivery are not priced ("dahil değil"). Carcass has no tier 3 (it prices at
 * tier 2); handle tier 1 is the per-metre gola rate, so piece-priced premium handles start at tier 2.
 */
export const RENODA_REFERENCE_CARD_V1: RateCardV1 = RateCardV1Schema.parse({
  cardVersion: 'renoda-ref-2026-11-07',
  effectiveFrom: '2026-11-07',
  source: 'renoda',
  spreadBp: 1500,
  modules: {
    BASE: module_(400, 1900),
    BASE_SINK: module_(450, 1900),
    BASE_DRAWER: module_(900, 2300),
    BASE_CORNER_L: module_(1500, 1900),
    BASE_CORNER_BLIND: module_(1200, 1900),
    WALL: module_(300, 1300),
    WALL_CORNER: module_(1000, 1300),
    TALL: module_(700, 3200),
    TALL_APPLIANCE: module_(800, 3200),
    FILLER: module_(0, 700),
    END_PANEL: module_(0, 800),
  },
  tiers: {
    frontFinish: {
      0: { perM2Kurus: tl(1400) },
      1: { perM2Kurus: tl(2600) },
      2: { perM2Kurus: tl(4800) },
      3: { perM2Kurus: tl(8000) },
    },
    handle: {
      0: { unit: 'piece', rateKurus: tl(150) },
      1: { unit: 'metre', rateKurus: tl(1100) },
      2: { unit: 'piece', rateKurus: tl(350) },
      3: { unit: 'piece', rateKurus: tl(650) },
    },
    carcass: {
      0: { perMetreKurus: tl(600) },
      1: { perMetreKurus: tl(1100) },
      2: { perMetreKurus: tl(1800) },
    },
    worktop: {
      0: { perMetreKurus: tl(2400) },
      1: { perMetreKurus: tl(4500) },
      2: { perMetreKurus: tl(9000) },
      3: { perMetreKurus: tl(13000) },
    },
  },
  plinthPerMKurus: tl(350),
  cornicePerMKurus: tl(450),
});

/**
 * Price-shape rules a line's option catalogue must meet against a card (write time of an option add, the seed, and, in
 * CV3-07, the check of a vendor card against the lines it prices). The handle table prices a tier either per piece or
 * per metre of width; the per-metre rate is only meaningful for a handleless rail, so a handle whose tier resolves to
 * `metre` must be `handle.gola`, and gola must resolve to `metre` (else a knob at tier 1 would cost 1.100 TL per metre
 * of width, and options are frozen once stored). CV3-07 note: a vendor card calls this with its own handle table.
 */
export function lineOptionsPriceIssues(options: ConfigLineOptions, card: Pick<RateCardV1, 'tiers'>): ConfigContentIssue[] {
  const issues: ConfigContentIssue[] = [];
  for (const o of options.handle) {
    const metre = tierRate(card.tiers.handle, o.tier).unit === 'metre';
    const gola = o.materialKey === 'handle.gola';
    if (metre && !gola) issues.push({ path: `handle.${o.id}`, code: 'metre-tier-not-gola' });
    else if (gola && !metre) issues.push({ path: `handle.${o.id}`, code: 'gola-not-metre' });
  }
  return issues;
}

/* ---------------------------------------------------------------------------------------------------------------------
 * CV3-09j (spec §5, §7.7) — the storage rate card. A separate shape next to the kitchen card (`RateCardV1` and its parsing
 * are untouched): storage is priced from areas and metres of the Part list, not per module width. Integer kuruş excluding
 * KDV, percentages in basis points, like V1.
 * ------------------------------------------------------------------------------------------------------------------ */

/** The module types that carry a base fee. Fillers and end panels are priced by `fillerPerMKurus` / `endPanelPerM2Kurus`. */
export const StorageRateModuleTypeSchema = z.enum(['STORAGE', 'STORAGE_SLIDING', 'STORAGE_CORNER']);
export type StorageRateModuleType = z.infer<typeof StorageRateModuleTypeSchema>;

/** The `frontStyle` option values (CV3-09 §3.3), the keys of `frontStyleBp`. A Zod 4 record over this enum is exhaustive. */
export const StorageFrontStyleSchema = z.enum(['flat', 'shaker', 'fluted', 'cane', 'arched']);
export type StorageFrontStyle = z.infer<typeof StorageFrontStyleSchema>;

const Bp = z.number().int().min(0).max(100_000);

export const StorageRateCardV1Schema = z
  .object({
    /** Identity shown with every estimate. A version ending in `-draft` is pending the owner's approval (spec §13 Q1). */
    cardVersion: z.string().min(1).max(64),
    effectiveFrom: z.iso.date(),
    source: z.enum(['renoda', 'vendor-median', 'vendor']),
    /** Half-width of the displayed band in basis points (2000 = ±20 %). */
    spreadBp: z.number().int().min(0).max(10_000),
    modules: z.record(StorageRateModuleTypeSchema, z.object({ baseKurus: Kurus }).strict()),
    /** Per m² of elevation (width × height), by the carcass tier of the module. */
    carcassPerM2Kurus: tierTable(Kurus),
    /** Multiplies the carcass rate when the depth is at most 0.45 m (a bookcase or TV unit is shallower, so cheaper). */
    shallowFactorBp: Bp,
    tiers: z
      .object({
        /** Per m² of door, drawer front or sliding panel (kitchen table shape, by the module's front finish tier). */
        frontFinish: tierTable(z.object({ perM2Kurus: Kurus }).strict()),
        handle: tierTable(RateHandleSchema),
      })
      .strict(),
    /** Multiplies the front rate by `frontStyle`. */
    frontStyleBp: z.record(StorageFrontStyleSchema, Bp),
    /** Per m² of a glass front (glass door, glass sliding panel) and of a mirror panel; they replace the front finish rate. */
    glassPerM2Kurus: Kurus,
    mirrorPerM2Kurus: Kurus,
    slidingPerPanelKurus: Kurus,
    slidingTrackPerMKurus: Kurus,
    /** Per metre of shelf (summed shelf lengths), per metre of hanging rail, per drawer. */
    shelfPerMKurus: Kurus,
    railPerMKurus: Kurus,
    drawerKurus: Kurus,
    plinthPerMKurus: Kurus,
    /** Per metre of filler height. */
    fillerPerMKurus: Kurus,
    /** Per m² of end panel. */
    endPanelPerM2Kurus: Kurus,
  })
  .strict();
export type StorageRateCardV1 = z.infer<typeof StorageRateCardV1Schema>;

/** True while the numbers are the architect's proposal and not the owner's approval (spec §13 Q1). */
export const isDraftStorageCard = (card: Pick<StorageRateCardV1, 'cardVersion'>): boolean => card.cardVersion.endsWith('-draft');

/**
 * The proposed storage reference card (spec §7.7), PENDING owner question Q1: every number is a guess until the owner approves
 * it, so `cardVersion` ends in `-draft`. TRY excluding KDV. The front finish and handle tiers are the kitchen's (a front is a
 * front); handles and the carcass tier come from the module's own finishes. The decorative fill, the metal colour and the glass
 * tint do not change the price (§5).
 */
export const RENODA_STORAGE_REFERENCE_CARD_V1: StorageRateCardV1 = StorageRateCardV1Schema.parse({
  cardVersion: 'renoda-storage-ref-2026-11-23-draft',
  effectiveFrom: '2026-11-23',
  source: 'renoda',
  spreadBp: 2000,
  modules: { STORAGE: { baseKurus: tl(1000) }, STORAGE_SLIDING: { baseKurus: tl(1500) }, STORAGE_CORNER: { baseKurus: tl(2500) } },
  carcassPerM2Kurus: { 0: tl(2800), 1: tl(3400), 2: tl(4200) },
  shallowFactorBp: 8500,
  tiers: {
    frontFinish: RENODA_REFERENCE_CARD_V1.tiers.frontFinish,
    handle: RENODA_REFERENCE_CARD_V1.tiers.handle,
  },
  frontStyleBp: { flat: 10_000, shaker: 11_500, fluted: 13_000, cane: 14_000, arched: 14_000 },
  glassPerM2Kurus: tl(5500),
  mirrorPerM2Kurus: tl(3800),
  slidingPerPanelKurus: tl(3500),
  slidingTrackPerMKurus: tl(900),
  shelfPerMKurus: tl(300),
  railPerMKurus: tl(350),
  drawerKurus: tl(1200),
  plinthPerMKurus: tl(350),
  fillerPerMKurus: tl(500),
  endPanelPerM2Kurus: tl(1800),
});
