/**
 * CV3-09j (spec §5) — the reference price lines of a storage module, from its Part list. Pure; `referencePrice` calls it
 * for the modules whose type `isStorageModuleType`, with the storage card; the kitchen lines and card are not touched.
 *
 * Quantities come from `carcassParts` of the module's own plan (`moduleCarcassPlan`: the pinned revision, the resolved
 * interior), in the Part list's 0.1 mm units; each line is one `Math.round(rateKurus · quantity)` of integer quantities
 * (areas in 0.1 mm squared, lengths in 0.1 mm), so every line and every total is an integer kuruş. A module the plan
 * refuses (the proxy box) has no Part list and is not priced, like a kitchen module without a catalogue entry.
 *
 * Lines (`parts` keys): `base`, `carcass` (elevation W × H × `shallowFactorBp` at D ≤ 0.45 m), `fronts` (DOOR /
 * DRAWER_FRONT / SLIDING_PANEL fronts by motion group, the outer rectangle of each, at the front finish tier and
 * `frontStyleBp`; an internal drawer front behind a door or panel is not front area, the drawer line covers it), `glass` and `mirror` (the glass and mirror fronts, at their own rate instead of the finish rate),
 * `sliding` (per panel) and `track` (metres of track), `shelves`, `rails`, `drawers`, `handles`, `filler`, `endPanel`.
 * `led` (CV3-09r-6, only when the module has the LED option): metres of LED strip at `LED_STRIP_PER_M_KURUS` (alias `STORAGE_LED_PER_M_KURUS`).
 * The decorative fill, the metal colour and the glass tint are not priced (§5).
 */
import { isStorageModuleType, tierRate, type ConfigLineOptions, type PlacedItem, type StorageRateCardV1 } from '@keyif/scene-schema';
import { carcassOptionsOf } from '../carcass/options';
import { PART_LENGTH_AXIS, PART_UNITS_PER_METRE, PART_WIDTH_AXIS, carcassParts, type Part } from '../carcass/parts';
import { moduleCarcassPlan } from '../carcass/plan';
import type { TemplateCatalogEntry } from '../templateCatalog';
import type { ReferencePriceLine } from './referencePrice';

/**
 * CV3-09r-6 / CV3-10 §4.2: one built-in LED strip per metre (profile, diffuser, LED tape and its share of the driver), in kuruş, shared by
 * storage modules, wall panels and recesses so every strip costs the same per metre. An engine constant, not a rate card field, until the
 * owner sets the price (a card field would need a card revision).
 */
// TODO(owner Q1): price — placeholder 450 TL per metre of strip.
export const LED_STRIP_PER_M_KURUS = 45_000;
/** CV3-09r-6 name of `LED_STRIP_PER_M_KURUS`, kept as an alias (same value, so every storage price is unchanged). */
export const STORAGE_LED_PER_M_KURUS = LED_STRIP_PER_M_KURUS;

/** 0.1 mm units per square metre. */
const UNITS2_PER_M2 = PART_UNITS_PER_METRE * PART_UNITS_PER_METRE;
/** A module at most this deep (0.1 mm units) takes `shallowFactorBp` (spec §5: D ≤ 0.45 m). */
const SHALLOW_MAX = 4500;

const FRONT_ROLES: ReadonlySet<Part['role']> = new Set(['DOOR', 'DRAWER_FRONT', 'SLIDING_PANEL', 'GLASS_PANE', 'MIRROR']);

const tierOf = (options: ConfigLineOptions, kind: 'frontFinish' | 'handle' | 'carcass', id: string | undefined): number | undefined =>
  id === undefined ? undefined : options[kind].find((o) => o.id === id)?.tier;

/** The module-axis extent of a Part in 0.1 mm units. */
function extentOf(part: Part, axis: 'x' | 'y' | 'z'): number {
  if (part.thicknessAxis === axis) return part.sizeMm[2];
  if (PART_LENGTH_AXIS[part.thicknessAxis] === axis) return part.sizeMm[0];
  return PART_WIDTH_AXIS[part.thicknessAxis] === axis ? part.sizeMm[1] : 0;
}
const AXIS_INDEX = { x: 0, y: 1, z: 2 } as const;

interface FrontGroup {
  x: [number, number];
  y: [number, number];
  glass: boolean;
  mirror: boolean;
  sliding: boolean;
  drawer: boolean;
  /** The front face (module Z, 0.1 mm units): the largest Z over the group's parts. */
  zFace: number;
}

/** The fronts of a Part list by motion group (a part without a group is its own front): the outer rectangle of each. */
function frontGroups(parts: readonly Part[]): FrontGroup[] {
  const groups = new Map<string, FrontGroup>();
  for (const part of parts) {
    if (!FRONT_ROLES.has(part.role)) continue;
    const id = part.group ?? part.key;
    const x0 = part.positionMm[AXIS_INDEX.x] - extentOf(part, 'x') / 2;
    const x1 = part.positionMm[AXIS_INDEX.x] + extentOf(part, 'x') / 2;
    const y0 = part.positionMm[AXIS_INDEX.y] - extentOf(part, 'y') / 2;
    const y1 = part.positionMm[AXIS_INDEX.y] + extentOf(part, 'y') / 2;
    const z1 = part.positionMm[AXIS_INDEX.z] + extentOf(part, 'z') / 2;
    const group = groups.get(id) ?? { x: [x0, x1], y: [y0, y1], glass: false, mirror: false, sliding: false, drawer: false, zFace: z1 };
    group.zFace = Math.max(group.zFace, z1);
    group.x = [Math.min(group.x[0], x0), Math.max(group.x[1], x1)];
    group.y = [Math.min(group.y[0], y0), Math.max(group.y[1], y1)];
    if (part.role === 'GLASS_PANE') group.glass = true;
    if (part.role === 'MIRROR') group.mirror = true;
    if (part.role === 'SLIDING_PANEL') group.sliding = true;
    if (part.role === 'DRAWER_FRONT') group.drawer = true;
    groups.set(id, group);
  }
  return [...groups.values()];
}

/**
 * The length of a shelf or hanging rail: along X, except in the second bay of a corner module (leg B), whose bay runs along Z
 * (`Part.zone` is `b<bay>z<zone>`).
 */
function runLength(part: Part, moduleType: string): number {
  const legB = moduleType === 'STORAGE_CORNER' && /^b2z/.test(part.zone ?? '');
  return extentOf(part, legB ? 'z' : 'x');
}

const kurusOfArea = (rate: number, areaUnits2: number) => Math.round((rate * areaUnits2) / UNITS2_PER_M2);
const kurusOfLength = (rate: number, lengthUnits: number) => Math.round((rate * lengthUnits) / PART_UNITS_PER_METRE);
const toUnits = (metres: number) => Math.round(metres * PART_UNITS_PER_METRE);

/** The price line of one placed storage module, or null when it has no catalogue entry or Part list (not priced). */
export function storageModuleLine(item: PlacedItem, entry: TemplateCatalogEntry, card: StorageRateCardV1): ReferencePriceLine | null {
  const config = item.config;
  if (!config || !isStorageModuleType(entry.moduleType)) return null;
  const plan = moduleCarcassPlan(entry, item.productId, config);
  if (!plan) return null;
  const type = entry.moduleType;
  const resolved = plan.config;
  const parts = carcassParts(plan.input);
  const options = carcassOptionsOf(resolved.options);
  const wU = toUnits(resolved.width);
  const hU = toUnits(resolved.height);
  const dU = toUnits(resolved.depth);
  const out: Record<string, number> = {};

  if (type === 'STORAGE_FILLER') out.filler = kurusOfLength(card.fillerPerMKurus, hU);
  else if (type === 'STORAGE_END_PANEL') {
    const area = parts.filter((p) => p.role === 'END_PANEL').reduce((sum, p) => sum + p.sizeMm[0] * p.sizeMm[1], 0);
    out.endPanel = kurusOfArea(card.endPanelPerM2Kurus, area);
  } else {
    const rate = card.modules[type as 'STORAGE' | 'STORAGE_SLIDING' | 'STORAGE_CORNER'];
    out.base = rate.baseKurus;
    const carcass = kurusOfArea(tierRate(card.carcassPerM2Kurus, tierOf(entry.lineOptions, 'carcass', resolved.carcass)), wU * hU);
    out.carcass = dU <= SHALLOW_MAX ? Math.round((carcass * card.shallowFactorBp) / 10_000) : carcass;

    const finish = tierRate(card.tiers.frontFinish, tierOf(entry.lineOptions, 'frontFinish', resolved.frontFinish)).perM2Kurus;
    const style = Math.round((finish * card.frontStyleBp[options.frontStyle]) / 10_000);
    let finished = 0;
    let glass = 0;
    let mirror = 0;
    let drawers = 0;
    let panels = 0;
    let handled = 0;
    const fronts = frontGroups(parts);
    const faceZ = fronts.reduce((face, front) => Math.max(face, front.zFace), 0);
    for (const front of fronts) {
      // A drawer front set back behind a door or a sliding panel is part of the drawer (its own line), not front area.
      if (front.drawer && front.zFace < faceZ) {
        drawers += 1;
        continue;
      }
      if (!front.sliding) handled += 1;
      const area = (front.x[1] - front.x[0]) * (front.y[1] - front.y[0]);
      if (front.mirror) mirror += area;
      else if (front.glass) glass += area;
      else finished += area;
      if (front.drawer) drawers += 1;
      if (front.sliding) panels += 1;
    }
    out.fronts = kurusOfArea(style, finished);
    out.glass = kurusOfArea(card.glassPerM2Kurus, glass);
    out.mirror = kurusOfArea(card.mirrorPerM2Kurus, mirror);
    out.sliding = card.slidingPerPanelKurus * panels;
    out.track = kurusOfLength(
      card.slidingTrackPerMKurus,
      parts.filter((p) => p.role === 'TRACK').reduce((longest, p) => Math.max(longest, p.sizeMm[0]), 0),
    );
    out.shelves = kurusOfLength(card.shelfPerMKurus, parts.filter((p) => p.role === 'SHELF').reduce((sum, p) => sum + runLength(p, type), 0));
    out.rails = kurusOfLength(card.railPerMKurus, parts.filter((p) => p.role === 'HANGING_RAIL').reduce((sum, p) => sum + runLength(p, type), 0));
    out.drawers = card.drawerKurus * drawers;
    const ledLength = parts.filter((p) => p.role === 'LED_STRIP').reduce((sum, p) => sum + runLength(p, type), 0);
    if (ledLength > 0) out.led = kurusOfLength(LED_STRIP_PER_M_KURUS, ledLength);
    // A sliding panel's edge grip is part of the panel (it is drawn whatever handle the line offers).
    const handles = parts.filter((p) => p.role === 'HANDLE' && !p.key.startsWith('grip-')).length;
    const handle = tierRate(card.tiers.handle, tierOf(entry.lineOptions, 'handle', resolved.handle));
    // A per-metre handle (a gola or handleless rail) has no HANDLE part: it is charged per metre of width when the module has hinged or drawer fronts.
    out.handles = handle.unit === 'metre' ? (handled === 0 ? 0 : kurusOfLength(handle.rateKurus, wU)) : handle.rateKurus * handles;
  }
  return {
    kind: 'module',
    itemId: item.id,
    moduleType: type,
    storage: true,
    kurus: Object.values(out).reduce((sum, v) => sum + v, 0),
    parts: out,
  };
}

/** The plinth of a storage run, priced with the storage card (a storage run has no worktop and no cornice). */
export const storagePlinthKurus = (card: StorageRateCardV1, lengthMm: number): number => Math.round((card.plinthPerMKurus * lengthMm) / 1000);
