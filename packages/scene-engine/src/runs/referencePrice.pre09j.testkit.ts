/** CV3-09j review: a frozen copy of referencePrice.ts as of feature/cv3-09i (before storage pricing), for the kitchen differential test only. Do not edit. */
/**
 * CV3-05a5a — the indicative reference price of a kitchen ("tahmini"), pure and shared by the web and the API.
 *
 * Contract (spec CV3-05a5 §5.1, review M4): lengths convert once to integer millimetres (`Math.round(m · 1000)`), every
 * line is `Math.round(rateKurus · quantity)` with the unit conversion inside, so a total is a sum of integer kuruş and
 * never of floats. The band is `mid ± Math.round(mid · spreadBp / 10000)`. Display rounding (₺100 totals, ₺50 deltas)
 * belongs to the UI layer and never enters a sum. An option without a `tier` prices at tier 0; a tier absent from the
 * card's table prices at the highest tier that table defines (never at 0). The card is an argument: deltas and totals
 * must always come from the same card. Joints, cutouts, appliances, installation and delivery are not priced.
 */
import { isKitchenModuleType, tierRate, type ConfigFinishKind, type ConfigLineOptions, type RateCardV1, type SceneDocument } from '@keyif/scene-schema';
import type { TemplateCatalog, TemplateCatalogEntry } from '../templateCatalog';
import type { RunCostLine } from './runCost';

export interface ReferencePriceLine {
  kind: 'module' | 'worktop' | 'plinth' | 'cornice';
  /** The placed module (kind `module`). */
  itemId?: string;
  /** The run (kinds `worktop`, `plinth`, `cornice`). */
  runId?: string;
  moduleType?: string;
  /** Integer kuruş, excluding KDV. */
  kurus: number;
  /** A module's components (`base`, `width`, `drawers`, `shelves`, `slot`, `front`, `handle`, `carcass`), each an integer. */
  parts?: Record<string, number>;
}

export interface ReferencePrice {
  lines: ReferencePriceLine[];
  low: number;
  mid: number;
  high: number;
  cardVersion: string;
}

/** The change of the three figures between two prices of one card (integer kuruş; after − before). */
export interface ReferencePriceDelta {
  low: number;
  mid: number;
  high: number;
  cardVersion: string;
}

/** Metres to integer millimetres (the one conversion of the contract). */
export const toMm = (metres: number): number => Math.round(metres * 1000);

export { tierRate };

/** The tier of a finish option id on a line catalogue (an unknown or unset id prices as tier 0, like it renders as the slot default). */
export function optionTier(options: ConfigLineOptions, kind: ConfigFinishKind, id: string | undefined): number | undefined {
  return id === undefined ? undefined : options[kind].find((o) => o.id === id)?.tier;
}

/** Fillers and end panels are priced by width only. */
const WIDTH_ONLY = new Set(['FILLER', 'END_PANEL']);
const BASE_FAMILY = new Set(['BASE', 'BASE_SINK', 'BASE_DRAWER', 'BASE_CORNER_L', 'BASE_CORNER_BLIND']);
const WALL_FAMILY = new Set(['WALL', 'WALL_CORNER']);
const MODULE_KINDS: readonly ConfigFinishKind[] = ['frontFinish', 'handle', 'carcass'];

/**
 * Height of the fronts, mm. Measured on the carcass geometry (CV3-02 `frameOf`): a base module's fronts run from the
 * plinth top to the worktop zone (`height − plinthH − worktopT`, 0.72 m for the 0.86 m template), a wall module's fronts
 * its whole height, a tall module's fronts from the plinth top.
 */
export function frontHeightMm(moduleType: string, heightM: number, entry: Pick<TemplateCatalogEntry, 'lineCarcass'>): number {
  const h = toMm(heightM);
  const plinth = toMm(entry.lineCarcass.plinthH);
  const worktop = toMm(entry.lineCarcass.worktopT);
  if (BASE_FAMILY.has(moduleType)) return Math.max(0, h - plinth - worktop);
  if (WALL_FAMILY.has(moduleType)) return h;
  return Math.max(0, h - plinth);
}

/** Counts (doors, drawers, shelves) are bounded: anything but a whole number 0..100 counts as 0 (defence in depth). */
export const MAX_COUNT = 100;
const numberOption = (options: Readonly<Record<string, string | number | boolean>>, key: string): number | undefined => {
  const value = options[key];
  return typeof value === 'number' ? (Number.isSafeInteger(value) && value >= 0 && value <= MAX_COUNT ? value : 0) : undefined;
};

/** Fronts that carry a handle: `doors + drawers` when the module declares either, else one per 0.6 m of width (min 1). */
function handlePieces(options: Readonly<Record<string, string | number | boolean>>, widthMm: number): number {
  const doors = numberOption(options, 'doors');
  const drawers = numberOption(options, 'drawers');
  if (doors !== undefined || drawers !== undefined) return Math.max(0, (doors ?? 0) + (drawers ?? 0));
  return Math.max(1, Math.round(widthMm / 600));
}

function moduleLines(scene: Pick<SceneDocument, 'items'>, templates: TemplateCatalog, card: RateCardV1): ReferencePriceLine[] {
  const guests = new Map<string, number>();
  for (const item of scene.items) if (item.slot) guests.set(item.slot.hostItemId, (guests.get(item.slot.hostItemId) ?? 0) + 1);
  const lines: ReferencePriceLine[] = [];
  for (const item of scene.items) {
    const config = item.config;
    const entry = templates.get(item.productId);
    if (!config || !entry) continue;
    // CV3-09a (review R1): the kitchen card is keyed by kitchen types; storage lines are priced from 09j on.
    const rate = isKitchenModuleType(entry.moduleType) ? card.modules[entry.moduleType] : undefined;
    if (!rate) continue;
    const revision = entry.revisions.get(config.templateRev);
    const kinds = revision?.finishKinds ?? MODULE_KINDS;
    const options: Record<string, string | number | boolean> = {};
    for (const [key, declared] of Object.entries(revision?.options ?? {}))
      if (declared.default !== undefined) options[key] = declared.default;
    Object.assign(options, config.options);
    const wMm = toMm(config.width);
    const parts: Record<string, number> = {
      base: rate.baseKurus,
      width: Math.round((rate.perMetreWidthKurus * wMm) / 1000),
      drawers: rate.perDrawerKurus * (numberOption(options, 'drawers') ?? 0),
      shelves: rate.perShelfKurus * (numberOption(options, 'shelves') ?? 0),
      slot: rate.slotFeeKurus * (guests.get(item.id) ?? 0),
    };
    if (!WIDTH_ONLY.has(entry.moduleType)) {
      if (kinds.includes('frontFinish')) {
        const tier = optionTier(entry.lineOptions, 'frontFinish', config.frontFinish);
        const areaMm2 = wMm * frontHeightMm(entry.moduleType, config.height, entry);
        parts.front = Math.round((tierRate(card.tiers.frontFinish, tier).perM2Kurus * areaMm2) / 1_000_000);
      }
      if (kinds.includes('handle')) {
        const pieces = handlePieces(options, wMm);
        const handle = tierRate(card.tiers.handle, optionTier(entry.lineOptions, 'handle', config.handle));
        parts.handle = pieces === 0 ? 0 : handle.unit === 'metre' ? Math.round((handle.rateKurus * wMm) / 1000) : handle.rateKurus * pieces;
      }
      if (kinds.includes('carcass')) {
        const tier = optionTier(entry.lineOptions, 'carcass', config.carcass);
        parts.carcass = Math.round((tierRate(card.tiers.carcass, tier).perMetreKurus * wMm) / 1000);
      }
    }
    lines.push({
      kind: 'module',
      itemId: item.id,
      moduleType: entry.moduleType,
      kurus: Object.values(parts).reduce((sum, v) => sum + v, 0),
      parts,
    });
  }
  return lines;
}

function runPriceLines(runLines: readonly RunCostLine[], templates: TemplateCatalog, card: RateCardV1): ReferencePriceLine[] {
  const optionsOfLine = new Map<string, ConfigLineOptions>();
  for (const entry of templates.values()) if (!optionsOfLine.has(entry.lineId)) optionsOfLine.set(entry.lineId, entry.lineOptions);
  const lines: ReferencePriceLine[] = [];
  for (const run of runLines) {
    if (run.worktop) {
      const options = optionsOfLine.get(run.lineId);
      const tier = options && run.worktop.finish ? optionTier(options, 'worktop', run.worktop.finish) : undefined;
      lines.push({
        kind: 'worktop',
        runId: run.runId,
        kurus: Math.round((tierRate(card.tiers.worktop, tier).perMetreKurus * toMm(run.worktop.lengthM)) / 1000),
      });
    }
    if (run.plinth)
      lines.push({
        kind: 'plinth',
        runId: run.runId,
        kurus: Math.round((card.plinthPerMKurus * toMm(run.plinth.lengthM + (run.plinth.returnsLengthM ?? 0))) / 1000),
      });
    if (run.cornice)
      lines.push({
        kind: 'cornice',
        runId: run.runId,
        kurus: Math.round((card.cornicePerMKurus * toMm(run.cornice.lengthM + (run.cornice.returnsLengthM ?? 0))) / 1000),
      });
  }
  return lines;
}

/**
 * The reference price of the configured modules of `scene` and of the run lines (worktop, plinth, cornice). Only items
 * with a `config` whose product is a template of `templates` are priced; `runLines` come from `runCostLines`.
 */
export function referencePrice(
  scene: Pick<SceneDocument, 'items'>,
  templates: TemplateCatalog,
  runLines: readonly RunCostLine[],
  card: RateCardV1,
): ReferencePrice {
  const lines = [...moduleLines(scene, templates, card), ...runPriceLines(runLines, templates, card)];
  const mid = lines.reduce((sum, line) => sum + line.kurus, 0);
  // A NaN or infinite size must not reach the UI as "₺NaN".
  if (!Number.isFinite(mid)) throw new RangeError('referencePrice: non-finite input (size or length)');
  const spread = Math.round((mid * card.spreadBp) / 10_000);
  return { lines, low: mid - spread, mid, high: mid + spread, cardVersion: card.cardVersion };
}

/**
 * `price(after) − price(before)` for one card (all three figures). The caller passes the scenes as they really are
 * before and after, so the delta is exactly the change of the totals the user sees.
 */
export function priceDelta(
  before: Pick<SceneDocument, 'items'>,
  after: Pick<SceneDocument, 'items'>,
  templates: TemplateCatalog,
  runLines: readonly RunCostLine[],
  card: RateCardV1,
  /** The run lines after the change, when it moves them (a worktop finish); default: the same as before. */
  runLinesAfter: readonly RunCostLine[] = runLines,
): ReferencePriceDelta {
  const a = referencePrice(before, templates, runLines, card);
  const b = referencePrice(after, templates, runLinesAfter, card);
  return { low: b.low - a.low, mid: b.mid - a.mid, high: b.high - a.high, cardVersion: card.cardVersion };
}
