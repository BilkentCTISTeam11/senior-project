/**
 * CV3-05a5c (spec §3.1) — the data side of the module picker: the cards (grouped Alt / Üst / Boy / Köşe / Dolgu ve
 * panel), the look a new module would take, ONE reference-price evaluation for all cards (a synthetic scene of one
 * configured module per card, priced with the run's current look), and why a card is unavailable.
 */
import { DEFAULT_KITCHEN_LOOK, newModuleConfig, referencePrice, runKindAccepts, type KitchenRoleEntry, type TemplateCatalog } from '@keyif/scene-engine';
import { RENODA_REFERENCE_CARD_V1, type ConfigModuleType, type PlacedItem, type RateCardV1, type SceneDocument } from '@keyif/scene-schema';
import type { EditorProduct } from './editor.api';
import { defaultOptions, glyphModelOf, type GlyphModel } from './kitchenCardGlyph';
import { LOOK_KINDS, lookOfItems, modeOf, neighbourHeight } from './kitchenLook';
import type { InsertPoint } from './kitchenTargetUi';
import { pickerStats } from './kitchenPickerData';

export const MODULE_GROUPS: { key: string; types: ConfigModuleType[]; panelOnly?: boolean }[] = [
  { key: 'base', types: ['BASE', 'BASE_SINK', 'BASE_DRAWER'] },
  { key: 'wall', types: ['WALL'], panelOnly: false },
  { key: 'tall', types: ['TALL', 'TALL_APPLIANCE'] },
  { key: 'corner', types: ['BASE_CORNER_L', 'BASE_CORNER_BLIND', 'WALL_CORNER'] },
  { key: 'filler', types: ['FILLER', 'END_PANEL', 'WALL'], panelOnly: true },
];

/** CV3-09h: the storage line's groups (Gardırop / Köşe / Dolgu ve panel); a picker takes the groups of the line it lists. */
export const STORAGE_MODULE_GROUPS: { key: string; types: ConfigModuleType[]; panelOnly?: boolean }[] = [
  { key: 'storage', types: ['STORAGE', 'STORAGE_SLIDING'] },
  { key: 'storageCorner', types: ['STORAGE_CORNER'] },
  { key: 'storageFiller', types: ['STORAGE_FILLER', 'STORAGE_END_PANEL'] },
];

export type CardReason = 'noRun' | 'config' | 'noPlace' | 'refused';

export interface ModuleCardData {
  id: string;
  name: string;
  group: string;
  moduleType: ConfigModuleType;
  /** Centimetres, width × depth × height. */
  cm: { w: number; d: number; h: number };
  glyph: GlyphModel;
  /** Why the card cannot be used (kept focusable and described), or null. */
  reason: CardReason | null;
  /** The mid price in kuruş excluding KDV (display rounding and KDV happen in the UI), or null when it cannot be priced. */
  priceKurus: number | null;
  /** True when the price is that of the real insert (a known insert point: the neighbour's look and height), else the run's mode look ("~"). */
  atInsertPoint: boolean;
  /** The front colour the glyph is filled with (the look the module would take). */
  colourHex?: string;
}

export type ModuleLook = Partial<Record<(typeof LOOK_KINDS)[number], string>>;

/** The look a new module takes: the most common value of the run's members (else the whole kitchen's), else the defaults. */
export function lookForInsert(scene: SceneDocument, runId?: string): ModuleLook {
  const members = scene.items.filter((i) => i.runId !== undefined && i.slot === undefined && i.config && (!runId || i.runId === runId));
  const pool = members.length ? members : scene.items.filter((i) => i.runId !== undefined && i.slot === undefined && i.config);
  const out: ModuleLook = { ...DEFAULT_KITCHEN_LOOK };
  for (const kind of LOOK_KINDS) {
    const v = modeOf(pool.map((i) => i.config![kind]));
    if (v !== undefined) out[kind] = v;
  }
  return out;
}

const cmOf = (m: number) => Math.round(m * 100);

/** The cards of `lineId` (active, available templates), sorted by name inside each group; priced in one evaluation. */
export function moduleCards(
  templates: TemplateCatalog,
  products: Readonly<Record<string, EditorProduct | undefined>>,
  lineId: string | null,
  scene: SceneDocument | null,
  runId?: string,
  card: RateCardV1 = RENODA_REFERENCE_CARD_V1,
  /** A known insert point (a selected member): modules its run accepts are priced as inserted there (review web M1). */
  point: InsertPoint | null = null,
  groups: typeof MODULE_GROUPS = MODULE_GROUPS,
): ModuleCardData[] {
  const entries = [...templates.entries()].filter(([, e]) => e.lineId === lineId && e.lineStatus === 'ACTIVE' && e.available && e.revisions.has(e.currentRev));
  const runs = scene?.kitchenRuns ?? [];
  const look = scene ? lookForInsert(scene, runId) : {};
  const priced: PlacedItem[] = [];
  const out: ModuleCardData[] = [];
  for (const group of groups) {
    const list = entries
      .filter(([, e]) => {
        if (!group.types.includes(e.moduleType)) return false;
        if (e.moduleType !== 'WALL' || group.panelOnly === undefined) return true;
        return Object.hasOwn(e.revisions.get(e.currentRev)!.options, 'panelOnly') === group.panelOnly;
      })
      .map(([id, e]) => ({ id, e, name: products[id]?.name ?? id }))
      .sort((a, b) => a.name.localeCompare(b.name, 'tr'));
    for (const { id, e, name } of list) {
      const payload = e.revisions.get(e.currentRev)!;
      const product = products[id];
      const width = product?.width ?? payload.params.width.min;
      const exact = !!point && runKindAccepts(point.runKind, e.moduleType);
      const cardLook = exact && point.neighbour ? lookOfItems([point.neighbour.item]) : look;
      const height = (exact && point.neighbour ? neighbourHeight(point.runKind, point.neighbour.height, payload.params.height) : undefined) ?? payload.params.height.min;
      const depth = payload.params.depth.min;
      const options = defaultOptions(payload.options);
      const role: KitchenRoleEntry = { productId: id, entry: e, payload };
      let reason: CardReason | null = scene && !runs.some((r) => runKindAccepts(r.kind, e.moduleType)) ? 'noRun' : null;
      if (scene && reason === null) {
        const made = newModuleConfig(role, { width, height }, cardLook);
        if (!made.ok) reason = 'config';
        else priced.push({ id: `card:${id}`, productId: id, config: made.config } as unknown as PlacedItem);
      }
      out.push({
        id,
        name,
        group: group.key,
        moduleType: e.moduleType,
        cm: { w: cmOf(width), d: cmOf(depth), h: cmOf(height) },
        glyph: glyphModelOf(e.moduleType, width, height, options, (payload.slots ?? []).map((s) => s.kind)),
        reason,
        priceKurus: null,
        atInsertPoint: exact,
        colourHex: e.lineOptions.frontFinish.find((o) => o.id === cardLook.frontFinish)?.colourHex,
      });
    }
  }
  if (priced.length) {
    pickerStats.evaluations++;
    const price = referencePrice({ items: priced }, templates, [], card);
    const byItem = new Map(price.lines.filter((l) => l.itemId).map((l) => [l.itemId!, l.kurus]));
    for (const c of out) c.priceKurus = byItem.get(`card:${c.id}`) ?? null;
  }
  return out;
}
