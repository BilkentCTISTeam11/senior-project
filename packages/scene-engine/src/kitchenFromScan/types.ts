/**
 * M9-1e-A — scan to CV3 kitchen adapter: public types (docs/tasks/mobile/M9-1e-A-kitchen-adapter-spec.md §4, §5).
 */
import type { CapturedEdit, CapturedObject, CurtainRail, KitchenRun, PlacedItem, RoomDocument } from '@keyif/scene-schema';
import type { TemplateCatalog } from '../templateCatalog';
import type { PlacementIssue, ProductDims } from '../validation';

/** The 17 templates of the frozen Renoda standard line (`renoda-standard-line.v1.json`). */
export const SEED_KEYS = [
  'alt-dolap',
  'evye-alti',
  'cekmeceli-alt',
  'firin-alti',
  'bulasik-makinesi-kapagi',
  'l-kose-alt',
  'kor-kose-alt',
  'ust-dolap',
  'ust-dolap-kisa',
  'kose-ust',
  'acik-raf',
  'ust-dolgu',
  'boy-dolap',
  'firin-boy',
  'buzdolabi-boy',
  'alt-dolgu',
  'yan-panel',
] as const;
export type SeedKey = (typeof SEED_KEYS)[number];

/** What the adapter needs to place one template product: its id and the revision and asset version to pin. */
export interface TemplateRef {
  productId: string;
  templateRev: number;
  assetVersion: number;
}

export type BoxStatus = 'matched' | 'partial' | 'unmatched';

/** Informational and warning reasons of a box (spec §4). Unmatched reasons say why a box was not consumed. */
export type ReasonCode =
  // informational (do not by themselves make a box partial)
  | 'HEIGHT_CLAMPED'
  | 'SLOT_PENDING'
  | 'CORNER_TRIMMED'
  | 'SINK_AS_HOST'
  /** A wall cabinet box was split around a range hood (the gap is left free). */
  | 'HOOD_GAP'
  /** A range hood box that duplicates another hood box on the same wall (its span carved no gap). */
  | 'DUPLICATE_HOOD'
  // partial (an inferred, assumed or approximated element)
  | 'SINK_INFERRED'
  | 'OVEN_TYPE_ASSUMED'
  | 'DRAWER_CONVENTION'
  | 'WALL_BOTTOM_FIXED'
  | 'WIDTH_EXCEEDS_TEMPLATE'
  | 'COLOUR_LOW_CONFIDENCE'
  | 'SINK_TOO_NARROW'
  | 'WORKTOP_FROM_COUNTERTOP'
  // unmatched
  | 'ISLAND_NOT_IN_V1'
  | 'NOT_WALL_ATTACHED'
  | 'OFF_WALL_END'
  | 'TOO_SHALLOW'
  | 'TOO_NARROW'
  | 'YAW_MISMATCH'
  | 'BAND_AMBIGUOUS'
  | 'NO_TEMPLATE'
  | 'NOT_KITCHEN'
  | 'RUN_OVERFLOW'
  | 'WALL_OCCUPIED'
  | 'LIMIT_REACHED'
  | 'EDIT_CAP'
  | 'ALREADY_REPLACED'
  | 'REMOVED_BY_REPAIR';

/** Kitchen-level notes (not tied to one box). */
export type FinishNote = 'WORKTOP_DEFAULTED' | 'HANDLE_DEFAULT' | 'COLOUR_DEFAULTED' | 'COLOUR_LOW_CONFIDENCE';

export interface BoxReport {
  objectId: string;
  category: string;
  status: BoxStatus;
  runId?: string;
  moduleIds: string[];
  /** Signed centimetres, snapped minus scanned. */
  errCm: { widthSpan: number; position: number; height: number; depth: number; wallBottom?: number };
  reasons: ReasonCode[];
  hidden: boolean;
}

export interface RunReport {
  id: string;
  wallIndex: number;
  kind: 'BASE' | 'WALL';
  members: number;
  /** Free wall length beyond the last member at the free end, in centimetres. */
  slackCm: number;
}

export interface KitchenScanFinishes {
  frontFinish: string;
  carcass: string;
  handle: string;
  worktop: string;
  notes: FinishNote[];
}

export interface KitchenScanReport {
  boxes: BoxReport[];
  runs: RunReport[];
  finishes: KitchenScanFinishes;
  summary: { matched: number; partial: number; unmatched: number; maxAbsErrCm: number };
  options: KitchenScanOptions;
}

/** Owner label for a captured id: a category to use in place of the scanned one, or `NOT_KITCHEN` to keep it out. */
export type KitchenLabel = string;

/** Thresholds of spec sections 1 to 3. All metres unless noted. */
export interface KitchenScanOptions {
  /** `standard`: module widths from the template `standard` list; `stepped`: any width on the template grid. */
  widthPolicy: 'standard' | 'stepped';
  /** Allowed back gap between a box and its wall. */
  wallBackTol: number;
  /** Allowed yaw difference to the wall's inward normal (radians). */
  yawTolRad: number;
  /** A box centre may lie this far beyond the wall ends. */
  alongEndTol: number;
  /** Cabinets shallower than this are not wall attached. */
  minDepth: number;
  baseBottomMax: number;
  baseHeightMax: number;
  tallHeightMin: number;
  wallBottomMin: number;
  ceilingTol: number;
  /** A storage cabinet joins a run when it touches a kitchen member within this gap. */
  joinerGap: number;
  /** A gap between consecutive boxes below this is closed by sliding the next box. */
  slideMax: number;
  /** A fixed-end inset below this is 0. */
  insetMin: number;
  /** A box reaches a vertex when its back corner is this close. */
  cornerReach: number;
  cornerAngleTolDeg: number;
  /** A joiner starting this close to the owner module depth is a plain butt joint and the corner is linked. */
  cornerButtTol: number;
  /** CIE76 distance above which a colour match is low confidence. */
  colourMaxDe: number;
  /** Upper bounds of the engine (8 runs, 60 run modules per design). */
  maxRuns: number;
  maxModules: number;
}

export interface KitchenFromScanInput {
  /** Walls[] ids required; the stored polygon must be counter-clockwise. */
  room: RoomDocument;
  /** Default `room.capturedObjects`. */
  boxes?: readonly CapturedObject[];
  catalog: {
    /** `templateCatalogOf(...)` of the line, with the live revisions. */
    templates: TemplateCatalog;
    bySeedKey: Readonly<Record<SeedKey, TemplateRef>>;
    /** The template products (the `validateScene` input). */
    products: ReadonlyMap<string, ProductDims>;
  };
  /** Captured id to `#rrggbb` (crop colours), over `colorHex`. */
  colorHints?: ReadonlyMap<string, string>;
  /** Owner labels by captured id (see `KitchenLabel`). */
  labels?: ReadonlyMap<string, KitchenLabel>;
  options?: Partial<KitchenScanOptions>;
  /** Default `kit`. */
  idPrefix?: string;
  /** Ids and edits to respect. */
  existing?: {
    items?: readonly PlacedItem[];
    kitchenRuns?: readonly KitchenRun[];
    capturedEdits?: readonly CapturedEdit[];
    /** Curtain rails of the scene: validation needs them, or every hung curtain reads as CURTAIN_NOT_ON_RAIL. */
    curtainRails?: readonly CurtainRail[];
  };
}

export type KitchenFromScanFailure = 'NO_WALL_IDS' | 'POLYGON_NOT_CCW' | 'CV3_BLOCKS_REMAIN' | 'OTHER_BLOCKS_REMAIN' | 'CATALOG_INCOMPLETE' | 'CATALOG_STALE';

export interface KitchenFromScanResult {
  ok: boolean;
  /** Why `ok` is false. */
  reason?: KitchenFromScanFailure;
  /** The runs the adapter created. Only the new ones: existing runs are not repeated (add them to the scene yourself). */
  kitchenRuns: KitchenRun[];
  /** The items the adapter created, with final poses. Only the new ones, like `kitchenRuns`. */
  items: PlacedItem[];
  /**
   * The FULL merged list for the scene (unlike `items` and `kitchenRuns`): the existing edits in their order, each with
   * `hidden: true` added where a consumed box was hidden, then the new edits. Replace the scene's `capturedEdits` with it.
   */
  capturedEdits: CapturedEdit[];
  report: KitchenScanReport;
  validation: { cv3Blocks: PlacementIssue[]; otherBlocks: PlacementIssue[]; warnings: PlacementIssue[] };
}

export const DEFAULT_KITCHEN_SCAN_OPTIONS: KitchenScanOptions = {
  widthPolicy: 'standard',
  wallBackTol: 0.05,
  yawTolRad: 0.17,
  alongEndTol: 0.05,
  minDepth: 0.25,
  baseBottomMax: 0.15,
  baseHeightMax: 1.45,
  tallHeightMin: 1.8,
  wallBottomMin: 1.0,
  ceilingTol: 0.05,
  joinerGap: 0.1,
  slideMax: 0.03,
  insetMin: 0.03,
  cornerReach: 0.05,
  cornerAngleTolDeg: 5,
  cornerButtTol: 0.04,
  colourMaxDe: 15,
  maxRuns: 8,
  maxModules: 60,
};
