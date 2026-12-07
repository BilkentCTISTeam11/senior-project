/**
 * CV3-02a — carcass constants: the line carcass defaults (six keys, metres), the engine's own constants, the module
 * envelope rules (§3) and the cabinet material keys (§7). Pure; no three.js.
 */
import { ConfigLineCarcassDefaultsSchema, type ConfigContentIssue, type ConfigLineCarcassDefaults } from '@keyif/scene-schema';

/** A line's carcass defaults with every key present (CV3-02 §4), in metres. */
export interface LineCarcass {
  panelT: number;
  backT: number;
  plinthH: number;
  worktopT: number;
  toeRecess: number;
  wallUnitBottom: number;
}

/** The six carcass keys a line must carry before it leaves DRAFT (CV3-02 §4, §8). */
export const LINE_CARCASS_KEYS = ['panelT', 'backT', 'plinthH', 'worktopT', 'toeRecess', 'wallUnitBottom'] as const satisfies readonly (keyof LineCarcass)[];

/**
 * The engine's values for a key a DRAFT line has not set yet. A line that left DRAFT carries all six keys and they are
 * frozen (CV3-02 §8), so these never re-shape a published line; golden snapshots pin them.
 */
export const CARCASS_DEFAULTS: Readonly<LineCarcass> = {
  panelT: 0.018,
  backT: 0.008,
  plinthH: 0.1,
  worktopT: 0.04,
  toeRecess: 0.05,
  wallUnitBottom: 1.45,
};

/** The keys of the six a stored carcass object lacks (empty when complete). */
export function missingCarcassKeys(defaults: ConfigLineCarcassDefaults): (keyof LineCarcass)[] {
  return LINE_CARCASS_KEYS.filter((key) => defaults[key] === undefined);
}

/**
 * A line's carcass with every key: the stored values, gaps filled from `CARCASS_DEFAULTS`. A stored object that does
 * not parse (never written by the admin API) reads as the defaults, so a renderer or a check never sees a partial one.
 */
export function lineCarcassOf(raw: unknown): LineCarcass {
  const parsed = ConfigLineCarcassDefaultsSchema.safeParse(raw ?? {});
  return { ...CARCASS_DEFAULTS, ...(parsed.success ? parsed.data : {}) };
}

/** Line carcass values are geometry in even 0.1 mm units (0.0002 m); anything finer is refused, never rounded. */
const CARCASS_UNIT = 0.0002;
const representable = (metres: number) => Math.abs(metres / CARCASS_UNIT - Math.round(metres / CARCASS_UNIT)) <= 1e-6;

/**
 * CV3-02a review 9: write-time sanity of (possibly partial) carcass defaults on top of the schema: every value an even
 * number of 0.1 mm (`not-representable`), panel and back thickness above zero, and a toe recess that leaves the plinth
 * inside a base module (`toeRecess < BASE_LEG_DEPTH − panelT`). The generators refuse such a line too (`carcass-defaults`).
 */
export function lineCarcassIssues(defaults: ConfigLineCarcassDefaults): ConfigContentIssue[] {
  const issues: ConfigContentIssue[] = [];
  for (const key of LINE_CARCASS_KEYS) {
    const value = defaults[key];
    if (value !== undefined && !representable(value)) issues.push({ path: key, code: 'not-representable' });
  }
  for (const key of ['panelT', 'backT'] as const) if (defaults[key] !== undefined && defaults[key] <= 0) issues.push({ path: key, code: 'too-small' });
  if (defaults.toeRecess !== undefined && defaults.toeRecess >= BASE_LEG_DEPTH - (defaults.panelT ?? CARCASS_DEFAULTS.panelT))
    issues.push({ path: 'toeRecess', code: 'too-large' });
  return issues;
}

/**
 * §3: a kitchen run's plinth height is the line's `plinthH`. 03 validates `KitchenRun.plinth.height` against this and
 * treats the field as the line's value for runs of that line; 02a only records the rule.
 */
export const runPlinthHeightOf = (line: LineCarcass): number => line.plinthH;

// ───────────────────────────── engine constants (metres) ─────────────────────────────

/** Front (door, drawer front, filler strip) thickness. */
export const FRONT_T = 0.018;
/** Gap between the carcass front and the back of the fronts. */
export const FRONT_GAP = 0.002;
/** Gap around and between fronts. */
export const EDGE_GAP = 0.0015;
/** Bar handle: length × width × projection. */
export const HANDLE_BAR = { length: 0.128, width: 0.012, projection: 0.03 } as const;
/** Knob handle: a cube of this side. */
export const HANDLE_KNOB = 0.03;
/** How far a handle stands proud of the envelope front at most (hardware, outside the envelope). */
export const HANDLE_OVERHANG_MAX = 0.035;
/** Handle inset from the front's edge. */
export const HANDLE_INSET = 0.04;
/** Gola: the recessed rail height; fronts below it are this much lower. */
export const GOLA_H = 0.03;
/** Depth of a base unit's top rails. */
export const RAIL_W = 0.1;
/** Shelves stand back from the carcass front. */
export const SHELF_SETBACK = 0.02;
/** Glass door frame width and pane thickness. */
export const GLASS_FRAME_W = 0.06;
export const GLASS_T = 0.004;

/**
 * Envelope depth of each leg of a corner module (base and wall), as the straight modules of the line. Engine constants
 * (the line has no depth key): a line with other module depths needs a new carcass key or a single-value declared option
 * (`legDepth`) before it is seeded (CV3-02 §4).
 */
export const BASE_LEG_DEPTH = 0.6;
export const WALL_LEG_DEPTH = 0.35;

/** Built-in oven niche height (BASE + OVEN_UNDER, TALL_APPLIANCE + OVEN_TALL) and its minimum clear width. */
export const OVEN_NICHE_H = 0.595;
export const APPLIANCE_NICHE_MIN_W = 0.56;
/** TALL_APPLIANCE + OVEN_TALL: carcass height below the oven shelf (the base carcass height of the line family). */
export const TALL_OVEN_BELOW = 0.72;
/** Integrated fridge niche height (TALL_APPLIANCE + FRIDGE_INT). */
export const FRIDGE_NICHE_H = 1.78;
/** Default fridge front split from the floor, mm (`fridgeSplit` when undeclared). */
export const FRIDGE_SPLIT_DEFAULT_MM = 820;
/** Integrated dishwasher niche minimum (BASE + DISHWASHER): width, height under the worktop. */
export const DISHWASHER_NICHE_MIN = { width: 0.45, height: 0.815 } as const;

/**
 * Blind corner: the blind part's width, the run depth (review 8), so the perpendicular run's carcass covers it; the door
 * takes the rest. 03 `resolveCorner` must still pull the module out from the corner far enough for the door to clear the
 * neighbour's fronts and handles (CV3-02 §4 note).
 */
export const BLIND_PART_W = BASE_LEG_DEPTH;
/** BASE_DRAWER `drawerSplit: 'top-small'`: the top drawer's pitch. */
export const TOP_SMALL_DRAWER_PITCH = 0.14;

/** Feasibility limits (CV3-02 §5). */
export const DOOR_LEAF = { min: 0.25, max: 0.6 } as const;
export const FRONT_MIN_H = 0.1;
/** Tallest front (door, drawer front): taller 18 mm fronts warp (review 2). */
export const FRONT_MAX_H = 1.4;
export const SHELF_PITCH_MIN = 0.12;
/** One door up to this width when `doors` is not declared; two beyond it. */
export const AUTO_SINGLE_DOOR_MAX = 0.6;

/**
 * A floor FILLER or END_PANEL taller than this is a tall-run part (no worktop zone); at or below it, a base-run part
 * whose top `worktopT` is the reserved worktop zone (§3).
 */
export const FLOOR_TALL_MIN_HEIGHT = 1.2;

// ───────────────────────────── materials (§7) ─────────────────────────────

/**
 * `metal` (CV3-09 §4.4: hanging rails, tracks, glass-door frames) is used by storage parts only; kitchen modules never
 * emit a metal part, so their meshes, budgets and goldens are unchanged. `MATERIAL_SLOTS` has five entries.
 */
export type MaterialSlot = 'carcass' | 'front' | 'handle' | 'glass' | 'metal';
export const MATERIAL_SLOTS: readonly MaterialSlot[] = ['carcass', 'front', 'handle', 'glass', 'metal'];

/**
 * The renderer material keys (CV3-02 §7). Line option entries name one in `materialKey`; `glass.clear` is selected by
 * the `glass` option for GLASS_PANE parts and is never a front choice.
 */
export const CABINET_MATERIAL_KEYS = {
  // CV3-05a5a: the entries after the first six / three / four are the add-only options of the owner-approved market list
  // (flat colours; wood keys share the procedural grain); the order is the line data's order.
  front: [
    'front.white-matt',
    'front.white-gloss',
    'front.grey-light',
    'front.anthracite-matt',
    'front.oak-light',
    'front.walnut',
    'front.cream-matt',
    'front.greige-matt',
    'front.oak-grey',
    'front.oak-dark',
    'front.sage-matt',
    'front.navy-matt',
    'front.lake-white-silk',
    'front.lake-black-matt',
    'front.lake-green-deep',
    'front.lake-navy-deep',
    // CV3-09f: the add-only keys of the Renoda Dolap storage line (flat colours, no new textures; the kitchen line keeps its sixteen).
    'front.sand-matt',
    'front.mink-matt',
    'front.cashmere-matt',
    'front.lake-cream-matt',
    'front.lake-cashmere-matt',
    'front.lake-gloss-anthracite',
  ],
  carcass: [
    'carcass.white',
    'carcass.anthracite',
    'carcass.oak-light',
    'carcass.grey-light',
    'carcass.black-matt',
    // CV3-09f (storage line).
    'carcass.cream-gloss',
    'carcass.sand-beige',
    'carcass.walnut',
    'carcass.mink',
    'carcass.cashmere',
  ],
  handle: [
    'handle.bar-steel',
    'handle.bar-black',
    'handle.knob-steel',
    'handle.gola',
    'handle.knob-black',
    'handle.bar-gold',
    'handle.bar-bronze',
    'handle.profile-black',
    'handle.push-open',
    // CV3-09f (storage line).
    'handle.knob-bronze',
    'handle.profile-bronze',
  ],
  glass: ['glass.clear'],
  // CV3-09 §3.3: the declared `metal` option values map to `metal.<value>` (chrome, black, bronze).
  metal: ['metal.chrome', 'metal.black', 'metal.bronze'],
} as const satisfies Record<MaterialSlot, readonly string[]>;
export type CabinetMaterialKey = (typeof CABINET_MATERIAL_KEYS)[MaterialSlot][number];

/**
 * CV3-04 §5: the worktop material keys of the run worktop (`worktop` line options name one). Kept apart from
 * `CABINET_MATERIAL_KEYS`: a module has no worktop slot (`MaterialSlot` is unchanged, so module budgets are too).
 */
export const WORKTOP_MATERIAL_KEYS = [
  'worktop.white-stone',
  'worktop.grey-concrete',
  'worktop.oak',
  'worktop.black-compact',
  'worktop.white-quartz',
  'worktop.dark-stone-lam',
  'worktop.oak-solid',
  'worktop.granite-grey',
  'worktop.quartz-anthracite',
  'worktop.porcelain-marble',
] as const;
export type WorktopMaterialKey = (typeof WORKTOP_MATERIAL_KEYS)[number];
/** CV3-04 §3: the worktop key drawn when the run's line offers no visible worktop option. */
export const WORKTOP_DEFAULT_MATERIAL_KEY: WorktopMaterialKey = 'worktop.white-stone';
/** CV3-04 §3: what a plinth or cornice shows when no finish names anything (the front slot's default look). */
export const FRONT_DEFAULT_MATERIAL_KEY = 'front.white-matt';
/** The material keys drawn with wood grain (their UVs follow the part's length). */
export const GRAIN_MATERIAL_KEYS: ReadonlySet<string> = new Set([
  'front.oak-light',
  'front.walnut',
  'front.oak-grey',
  'front.oak-dark',
  'carcass.oak-light',
  'worktop.oak',
  'worktop.oak-solid',
]);

/** Handle geometry: a bar, a knob, or gola (no handle part; a recessed rail on the carcass). */
export type HandleStyle = 'bar' | 'knob' | 'gola';

/** The handle geometry of a handle material key; anything else (or none) draws a bar. */
export function handleStyleOf(materialKey: string | undefined): HandleStyle {
  if (materialKey === 'handle.gola') return 'gola';
  if (materialKey?.startsWith('handle.knob-')) return 'knob';
  return 'bar';
}
