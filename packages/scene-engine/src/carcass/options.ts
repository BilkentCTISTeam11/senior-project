/**
 * CV3-02a §5 — the well-known option keys the carcass generators read, which generator a template uses, and the
 * write-time registry check. Layout lives in options (no payload v2): a key declared on a revision with the wrong shape,
 * type or values, or on a template whose generator does not read it, is refused when the revision is written. Unknown
 * keys stay allowed and are ignored by the geometry.
 */
import {
  type ConfigContentIssue,
  type ConfigModuleType,
  type ConfigOptionDeclaration,
  type ConfigRevisionPayload,
  type SlotKind,
} from '@keyif/scene-schema';
import { FRIDGE_SPLIT_DEFAULT_MM } from './constants';

type OptionValue = string | number | boolean;

export type WellKnownOptionKey =
  | 'doors'
  | 'hinge'
  | 'drawers'
  | 'drawerSplit'
  | 'shelves'
  | 'glass'
  | 'blindSide'
  | 'fridgeSplit'
  | 'panelOnly'
  // CV3-09 §3.3 (storage modules)
  | 'frontStyle'
  | 'glassTint'
  | 'metal'
  | 'topBox'
  | 'panels'
  | 'panelMix'
  | 'legDepth'
  | 'decor';

export interface WellKnownOption {
  type: 'integer' | 'enum' | 'boolean' | 'mm';
  /** The allowed values (declared with `values`). */
  values?: readonly OptionValue[];
  /** The allowed range (declared with `min`/`max`). */
  range?: { min: number; max: number };
  /** The declaration shape the revision must use. */
  declaredAs: 'values' | 'range';
  moduleTypes: readonly ConfigModuleType[];
}

/** CV3-02 §5 registry. Each entry: its type, the module types that read it and the shape it is declared with. */
export const WELL_KNOWN_OPTIONS: Readonly<Record<WellKnownOptionKey, WellKnownOption>> = {
  doors: { type: 'integer', values: [0, 1, 2], declaredAs: 'values', moduleTypes: ['BASE', 'BASE_SINK', 'WALL', 'TALL'] },
  hinge: { type: 'enum', values: ['L', 'R'], declaredAs: 'values', moduleTypes: ['BASE', 'BASE_SINK', 'BASE_CORNER_BLIND', 'WALL', 'TALL', 'TALL_APPLIANCE'] },
  drawers: { type: 'integer', values: [0, 1, 2, 3, 4], declaredAs: 'values', moduleTypes: ['BASE', 'BASE_DRAWER', 'TALL_APPLIANCE'] },
  drawerSplit: { type: 'enum', values: ['equal', 'top-small'], declaredAs: 'values', moduleTypes: ['BASE_DRAWER', 'TALL_APPLIANCE'] },
  shelves: { type: 'integer', values: [0, 1, 2, 3, 4, 5], declaredAs: 'values', moduleTypes: ['BASE', 'BASE_CORNER_BLIND', 'WALL', 'TALL'] },
  glass: { type: 'boolean', values: [false, true], declaredAs: 'values', moduleTypes: ['WALL', 'TALL'] },
  blindSide: { type: 'enum', values: ['L', 'R'], declaredAs: 'values', moduleTypes: ['BASE_CORNER_BLIND'] },
  fridgeSplit: { type: 'mm', range: { min: 500, max: 1300 }, declaredAs: 'range', moduleTypes: ['TALL_APPLIANCE'] },
  panelOnly: { type: 'boolean', values: [false, true], declaredAs: 'values', moduleTypes: ['WALL'] },
  // CV3-09 §3.3. Storage templates must not declare the kitchen `hinge` or `glass` (review R14): per-bay `hinge` in the
  // interior and `GLASS` fronts replace them; `moduleTypes` of those two entries lists kitchen types only.
  frontStyle: { type: 'enum', values: ['flat', 'shaker', 'fluted', 'cane', 'arched'], declaredAs: 'values', moduleTypes: ['STORAGE', 'STORAGE_SLIDING', 'STORAGE_CORNER'] },
  glassTint: { type: 'enum', values: ['clear', 'bronze', 'fume'], declaredAs: 'values', moduleTypes: ['STORAGE', 'STORAGE_SLIDING'] },
  metal: { type: 'enum', values: ['chrome', 'black', 'bronze'], declaredAs: 'values', moduleTypes: ['STORAGE', 'STORAGE_SLIDING', 'STORAGE_CORNER'] },
  topBox: { type: 'integer', values: [0, 300, 350, 400, 450, 500, 550, 600], declaredAs: 'values', moduleTypes: ['STORAGE', 'STORAGE_SLIDING', 'STORAGE_CORNER'] },
  panels: { type: 'integer', values: [2, 3, 4], declaredAs: 'values', moduleTypes: ['STORAGE_SLIDING'] },
  panelMix: { type: 'enum', values: ['same', 'alt-mirror', 'alt-glass'], declaredAs: 'values', moduleTypes: ['STORAGE_SLIDING'] },
  // One declared value (a leg depth in whole millimetres); the range bounds only what a template may declare.
  legDepth: { type: 'integer', range: { min: 300, max: 1200 }, declaredAs: 'values', moduleTypes: ['STORAGE_CORNER'] },
  decor: { type: 'enum', values: ['auto', 'none'], declaredAs: 'values', moduleTypes: ['STORAGE', 'STORAGE_SLIDING', 'STORAGE_CORNER'] },
};

export const isWellKnownOption = (key: string): key is WellKnownOptionKey => Object.hasOwn(WELL_KNOWN_OPTIONS, key);

/** The generator a template uses, chosen by module type plus the first slot kind (§4). */
export type CarcassVariant =
  | 'base'
  | 'base-oven'
  | 'base-dishwasher'
  | 'base-sink'
  | 'base-drawer'
  | 'base-corner-l'
  | 'base-corner-blind'
  | 'wall'
  | 'wall-corner'
  | 'tall'
  | 'tall-oven'
  | 'tall-fridge'
  | 'filler'
  | 'end-panel'
  // CV3-09 §4.3: no generator yet (09b2 draws storage, filler and end panel; 09c sliding and corner).
  | 'storage'
  | 'storage-sliding'
  | 'storage-corner'
  | 'storage-filler'
  | 'storage-end-panel';

/** Variants that are registered (their options are checked) but that no generator draws yet; a template of one is refused at write time. */
export const CARCASS_VARIANTS_WITHOUT_GENERATOR: ReadonlySet<CarcassVariant> = new Set<CarcassVariant>([
  'storage',
  'storage-sliding',
  'storage-corner',
  'storage-filler',
  'storage-end-panel',
]);

/**
 * The generator of `(moduleType, first slot kind)`, or null when no generator draws it (TALL_APPLIANCE needs an
 * OVEN_TALL or FRIDGE_INT first slot). Other slot kinds do not change the carcass (SINK and HOB guests sit in the
 * worktop; 06 places appliances).
 */
export function carcassVariantOf(moduleType: ConfigModuleType, firstSlotKind: SlotKind | undefined): CarcassVariant | null {
  switch (moduleType) {
    case 'BASE':
      return firstSlotKind === 'OVEN_UNDER' ? 'base-oven' : firstSlotKind === 'DISHWASHER' ? 'base-dishwasher' : 'base';
    case 'BASE_SINK':
      return 'base-sink';
    case 'BASE_DRAWER':
      return 'base-drawer';
    case 'BASE_CORNER_L':
      return 'base-corner-l';
    case 'BASE_CORNER_BLIND':
      return 'base-corner-blind';
    case 'WALL':
      return 'wall';
    case 'WALL_CORNER':
      return 'wall-corner';
    case 'TALL':
      return 'tall';
    case 'TALL_APPLIANCE':
      return firstSlotKind === 'OVEN_TALL' ? 'tall-oven' : firstSlotKind === 'FRIDGE_INT' ? 'tall-fridge' : null;
    case 'FILLER':
      return 'filler';
    case 'END_PANEL':
      return 'end-panel';
    case 'STORAGE':
      return 'storage';
    case 'STORAGE_SLIDING':
      return 'storage-sliding';
    case 'STORAGE_CORNER':
      return 'storage-corner';
    case 'STORAGE_FILLER':
      return 'storage-filler';
    case 'STORAGE_END_PANEL':
      return 'storage-end-panel';
  }
}

/** The well-known keys each generator reads; any other well-known key declared on its template is refused. */
export const CARCASS_VARIANT_OPTIONS: Readonly<Record<CarcassVariant, readonly WellKnownOptionKey[]>> = {
  base: ['doors', 'hinge', 'shelves'],
  'base-oven': ['drawers'],
  'base-dishwasher': [],
  'base-sink': ['doors', 'hinge'],
  'base-drawer': ['drawers', 'drawerSplit'],
  'base-corner-l': [],
  'base-corner-blind': ['blindSide', 'hinge', 'shelves'],
  wall: ['doors', 'hinge', 'shelves', 'glass', 'panelOnly'],
  'wall-corner': [],
  tall: ['doors', 'hinge', 'shelves', 'glass'],
  'tall-oven': ['drawers', 'drawerSplit', 'hinge'],
  'tall-fridge': ['fridgeSplit', 'hinge'],
  filler: [],
  'end-panel': [],
  // CV3-09 §4.3 / R14: neither lists `hinge` nor `glass`.
  storage: ['frontStyle', 'glassTint', 'metal', 'topBox', 'decor'],
  'storage-sliding': ['frontStyle', 'glassTint', 'metal', 'topBox', 'panels', 'panelMix', 'decor'],
  'storage-corner': ['frontStyle', 'metal', 'topBox', 'legDepth', 'decor'],
  'storage-filler': [],
  'storage-end-panel': [],
};

const typeOk = (entry: WellKnownOption, value: unknown): boolean => {
  switch (entry.type) {
    case 'integer':
    case 'mm':
      return typeof value === 'number' && Number.isFinite(value) && (entry.type === 'mm' || Number.isInteger(value));
    case 'enum':
      return typeof value === 'string';
    case 'boolean':
      return typeof value === 'boolean';
  }
};

const valueOk = (entry: WellKnownOption, value: unknown): boolean =>
  typeOk(entry, value) &&
  (entry.values ? entry.values.includes(value as OptionValue) : true) &&
  (entry.range ? (value as number) >= entry.range.min && (value as number) <= entry.range.max : true);

/**
 * §5 write-time registry check of a revision's declared options for its module type: every well-known key is declared
 * with its shape, its values (default and range bounds included) are of its type and allowed, and the template's
 * generator reads it. A TALL_APPLIANCE without a drawable first slot is refused too (`carcass-unsupported`).
 */
export function wellKnownOptionIssues(moduleType: ConfigModuleType, payload: ConfigRevisionPayload): ConfigContentIssue[] {
  const issues: ConfigContentIssue[] = [];
  const variant = carcassVariantOf(moduleType, payload.slots?.[0]?.kind);
  if (!variant || CARCASS_VARIANTS_WITHOUT_GENERATOR.has(variant)) issues.push({ path: 'slots', code: 'carcass-unsupported' });
  for (const [key, declared] of Object.entries(payload.options) as [string, ConfigOptionDeclaration][]) {
    if (!isWellKnownOption(key)) continue;
    const entry = WELL_KNOWN_OPTIONS[key];
    const path = `options.${key}`;
    if (!entry.moduleTypes.includes(moduleType) || (variant && !CARCASS_VARIANT_OPTIONS[variant].includes(key))) {
      issues.push({ path, code: 'option-not-applicable' });
      continue;
    }
    const shape = 'values' in declared ? 'values' : 'range';
    if (shape !== entry.declaredAs) {
      issues.push({ path, code: 'option-shape' });
      continue;
    }
    const values: unknown[] =
      'values' in declared ? [...declared.values, ...(declared.default === undefined ? [] : [declared.default])] : [declared.min, declared.max, ...(declared.default === undefined ? [] : [declared.default])];
    if (!values.every((value) => valueOk(entry, value))) issues.push({ path, code: 'option-value' });
  }
  return issues;
}

/** The well-known options a generator reads, resolved from a config's options (declared defaults already filled). */
export interface CarcassOptions {
  /** Doors side by side; undefined = by width (one up to `AUTO_SINGLE_DOOR_MAX`, two beyond). */
  doors: number | undefined;
  hinge: 'L' | 'R';
  drawers: number | undefined;
  drawerSplit: 'equal' | 'top-small';
  shelves: number;
  glass: boolean;
  blindSide: 'L' | 'R';
  /** mm from the floor. */
  fridgeSplit: number;
  panelOnly: boolean;
  // CV3-09 §3.3 (storage modules; kitchen generators never read these)
  frontStyle: 'flat' | 'shaker' | 'fluted' | 'cane' | 'arched';
  glassTint: 'clear' | 'bronze' | 'fume';
  metal: 'chrome' | 'black' | 'bronze';
  /** mm; 0 = no top box. */
  topBox: number;
  panels: 2 | 3 | 4;
  panelMix: 'same' | 'alt-mirror' | 'alt-glass';
  /** mm; undefined = the corner's own depth. */
  legDepth: number | undefined;
  decor: 'auto' | 'none';
}

const pick = <T extends OptionValue>(value: unknown, entry: WellKnownOption, fallback: T): T => (valueOk(entry, value) ? (value as T) : fallback);

/** Reads the well-known keys; a missing or ill-typed value takes the generator default. */
export function carcassOptionsOf(options: Readonly<Record<string, OptionValue>>): CarcassOptions {
  const get = (key: WellKnownOptionKey) => (Object.hasOwn(options, key) ? options[key] : undefined);
  const W = WELL_KNOWN_OPTIONS;
  return {
    doors: valueOk(W.doors, get('doors')) ? (get('doors') as number) : undefined,
    hinge: pick(get('hinge'), W.hinge, 'L'),
    drawers: valueOk(W.drawers, get('drawers')) ? (get('drawers') as number) : undefined,
    drawerSplit: pick(get('drawerSplit'), W.drawerSplit, 'equal'),
    shelves: pick(get('shelves'), W.shelves, 0),
    glass: pick(get('glass'), W.glass, false),
    blindSide: pick(get('blindSide'), W.blindSide, 'L'),
    fridgeSplit: pick(get('fridgeSplit'), W.fridgeSplit, FRIDGE_SPLIT_DEFAULT_MM),
    panelOnly: pick(get('panelOnly'), W.panelOnly, false),
    frontStyle: pick(get('frontStyle'), W.frontStyle, 'flat'),
    glassTint: pick(get('glassTint'), W.glassTint, 'clear'),
    metal: pick(get('metal'), W.metal, 'chrome'),
    topBox: pick(get('topBox'), W.topBox, 0),
    panels: pick(get('panels'), W.panels, 2) as 2 | 3 | 4,
    panelMix: pick(get('panelMix'), W.panelMix, 'same'),
    legDepth: valueOk(W.legDepth, get('legDepth')) ? (get('legDepth') as number) : undefined,
    decor: pick(get('decor'), W.decor, 'auto'),
  };
}
