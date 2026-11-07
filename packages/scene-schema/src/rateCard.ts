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
import { ConfigModuleTypeSchema } from './configTemplates';

const Kurus = z.number().int().min(0).max(1_000_000_000);
/** A tier key of a table: "0".."9" (an option's `tier` is 0..9). */
const TierKey = z.string().regex(/^[0-9]$/);
const tierTable = <T extends z.ZodType>(row: T) => z.record(TierKey, row).refine((table) => Object.keys(table).length >= 1, 'at least one tier');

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

/** A handle is priced per piece, or per metre of module width (gola, handleless rail). */
export const RateHandleSchema = z.object({ unit: z.enum(['piece', 'metre']), rateKurus: Kurus }).strict();
export type RateHandle = z.infer<typeof RateHandleSchema>;

export const RateCardV1Schema = z
  .object({
    /** Identity shown with every estimate ("Fiyatlar Kasım 2026 tahminidir"). */
    cardVersion: z.string().min(1).max(64),
    /** ISO date the numbers were approved. */
    effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    source: z.enum(['renoda', 'vendor-median', 'vendor']),
    /** Half-width of the displayed band in basis points (1500 = ±15 %). */
    spreadBp: z.number().int().min(0).max(10_000),
    modules: z.record(ConfigModuleTypeSchema, RateModuleSchema),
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
  .refine((card) => ConfigModuleTypeSchema.options.every((type) => card.modules[type] !== undefined), {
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
