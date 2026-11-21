import {
  isRadialStairType,
  normalizeStairParams,
  RADIAL_MIN_WALKWAY,
  spaceToHome,
  StairGuardSchema,
  StairParamsSchema,
  StairRailingSchema,
  StairRailingsSchema,
  type NormalizedStairParams,
  type StairParams,
  type StairRadial,
  type StairRailing,
  type StairStep,
  type StairWell,
  type Vec2,
} from '@keyif/scene-schema';
import type { HomePlanInput, HomePlanSpace } from './homePlan';
import {
  STAIR_MAX_RISERS,
  STAIR_MIN_RISERS,
  defaultStairParams,
  flipTurn,
  nudgeStair,
  pointInOrNearPolygon,
  rotateStair,
  stairFits,
  stairWithCentre,
  withRadialDerived,
  type StairType,
} from './stairDefaults';
import { stairCompliance, type StairComplianceContext, type StairComplianceItem } from './stairCompliance';
import { stairFloorMismatches } from './levelFloor';
import { homeStairs } from './homeStairs';
import { STAIR_OVERLAP_MIN_AREA, stairOverlapEntry, stairPairOverlapArea } from './stairOverlap';
import { stairLayout, stairWarnings, type StairWarning } from './stairs';
import { stairRoomEligible } from './stairRoom';
import { findFreeStairPose } from './stairFreeSpot';
import { fitStairBest } from './stairFitBest';
import { fitStairOrShrink } from './stairShrinkToFit';
import { createStairSolidChecker, type StairSolidCheck } from './stairSolidCheck';
import { stairPresetDraft, type StairPresetId } from './stairPresets';
import { hasStairScanObjects, stairSuggestionForSpace, type StairScanSuggestion } from './stairFromScan';

/** P3-6g R6: how many preset applications `undo` can walk back. */
export const STAIR_EDITOR_HISTORY_MAX = 10;

/**
 * P3-6c c1: the shared stair-editor state machine (pure; mobile and web both use it). The reducer takes the home
 * (levels, spaces, connections; structural types) as its context, because fit / rise depend on it. Nothing is saved
 * here: the draft lives in the state and `stored` is the row it came from (null for a new stair).
 */
export interface StairEditorStored {
  /** The row's params as stored; null for a STAIR capture row without params (the editor then opens on defaults). */
  params: unknown | null;
  lowerSpaceId: string;
  upperSpaceId: string | null;
}
export interface StairEditorState {
  draft: StairParams;
  lowerSpaceId: string | null;
  upperSpaceId: string | null;
  /** The connection being edited; null for a new stair. */
  connectionId: string | null;
  stored: StairEditorStored | null;
  /**
   * Set when the stored params exist but this reader cannot parse them (P3-6e R4): the draft is then only a
   * placeholder, every edit is ignored and nothing can be saved, so the stored row is never overwritten.
   */
  readOnly?: true;
  /** Why `readOnly`: params of a newer schema version, or params that are invalid. */
  readOnlyReason?: StairEditorReadOnlyReason;
  /** P3-6g R6: drafts from before each applied preset and before each drag (P3-6h), oldest first (max 10). Other edits are not recorded. */
  history?: StairParams[];
  /**
   * P3-6h: the draft as it was when a drag began (`dragStart`), waiting to become an undo entry. It is recorded in `history`
   * lazily, by the first `moveCentreTo` that really changes the draft, so a click that moves nothing leaves no entry;
   * `dragEnd` drops it. Not part of the stored or saved data.
   */
  dragStartDraft?: StairParams;
  /** P3-6l: the draft came from `applyScan` and has not been edited since (the UI shows "Taramadan önerildi, kontrol edin"). Not saved. */
  scanApplied?: true;
  /** Transient result of the last Fit attempt. */
  fitFailed?: true;
  /** With `fitFailed`: at least one pose that fits the room was refused because the stair would run into a wall, column or other solid. */
  fitBlockedBySolid?: true;
}
export type StairEditorReadOnlyReason = 'NEWER_VERSION' | 'INVALID';
export type StairEditorContext = HomePlanInput;

export type StairStepPatch = { rise?: number; going?: number | null; flatAfter?: number | null };
export type StairEditorAction =
  | { type: 'setType'; value: StairType }
  | { type: 'setWidth'; value: number }
  | { type: 'setRiserCount'; value: number }
  | { type: 'setTreadDepth'; value: number }
  | { type: 'setFlightSplit'; value: number }
  | { type: 'setLandingDepth'; value: number }
  | { type: 'setTurn'; value: 'LEFT' | 'RIGHT' }
  | { type: 'setRadial'; outerRadius?: number; innerRadius?: number; totalAngle?: number; rotation?: 'CW' | 'CCW' }
  | { type: 'toggleSteps'; value: boolean }
  | { type: 'addStep' }
  | { type: 'removeStep'; index: number }
  | { type: 'editStep'; index: number; patch: StairStepPatch }
  | { type: 'setLanding'; kind: 'LANDING' | 'WINDERS' }
  | { type: 'setWinderCount'; value: number }
  | { type: 'setInnerRadius'; value: number }
  | { type: 'setFlightGap'; value: number }
  | { type: 'setWellMode'; mode: 'OPEN' | 'COLUMN' | 'INFILL' }
  | { type: 'setColumn'; shape?: 'SQUARE' | 'ROUND'; size?: number }
  | { type: 'setInfill'; kind?: 'LOW_WALL' | 'FULL'; height?: number; handrailOnTop?: boolean }
  | { type: 'setRailingSide'; side: 'inner' | 'outer'; kind?: StairRailing['kind']; height?: number; spacing?: number }
  /** P3-6h: baluster style of one side (SQUARE or TURNED); the side's other values are kept. */
  | { type: 'setBalusterStyle'; side: 'inner' | 'outer'; style: 'SQUARE' | 'TURNED' }
  /** P3-6h: baluster style of the stairwell guard. */
  | { type: 'setGuardStyle'; style: 'SQUARE' | 'TURNED' }
  | { type: 'setEdgeHeight'; value: number }
  | { type: 'setWallHandrail'; value: 'NONE' | 'LEFT' | 'RIGHT' | 'BOTH' }
  | { type: 'setNewel'; at?: 'NONE' | 'START' | 'TURNS' | 'START_TURNS'; finial?: 'FLAT' | 'BALL' }
  | { type: 'setStairwellGuard'; value: boolean }
  | { type: 'setSpaces'; lowerSpaceId: string | null; upperSpaceId: string | null }
  | { type: 'fit' }
  | { type: 'nudge'; dx: number; dz: number }
  | { type: 'rotate'; quarterTurns: number }
  | { type: 'flip' }
  | { type: 'moveCentreTo'; point: Vec2 }
  /**
   * P3-6h: a drag begins. Records nothing yet: the draft is kept as a pending snapshot (`state.dragStartDraft`) and the first
   * `moveCentreTo` that changes the draft pushes it as ONE undo entry (the later moves push none), so a click that moves
   * nothing leaves no entry. Clients send `dragStart` on pointer down, `moveCentreTo` on each move and `dragEnd` on pointer up.
   */
  | { type: 'dragStart' }
  /** P3-6h: the drag is over (pointer up or cancel): drops a pending snapshot that no move claimed. Harmless without a drag. */
  | { type: 'dragEnd' }
  | { type: 'replaceWithDefaults' } // leaves read-only INVALID params for fresh defaults (never for NEWER_VERSION)
  | { type: 'applyPreset'; id: StairPresetId }
  /** P3-6h: drops `wallSide` and `railings.wallHandrail` so the auto wall detection decides the wall sides (one undo entry). No-op when neither is set. */
  | { type: 'useAutoWall' }
  /** P3-6l: replaces the draft with the stair suggested from the scanned stairs boxes of the lower room (one undo entry). No-op without a usable suggestion. */
  | { type: 'applyScan' }
  | { type: 'undo' }
  | { type: 'reset' };

const V2_KEYS = ['landing', 'well', 'railings'] as const;
/** P3-6e: params with any v2 field are version 2 (a stair with none keeps the version it has). */
function withV2(p: StairParams): StairParams {
  if (isRadialStairType(p.type)) return p.version === 3 ? p : { ...p, version: 3 }; // P3-6f: radial types are always version 3
  return V2_KEYS.some((k) => p[k] !== undefined) ? { ...p, version: 2 } : p;
}
/** Carries the v2 fields of `from` onto fresh params of another type: railings always, landing on L/U, well only on U with a gap. */
function carryV2(from: StairParams, to: StairParams): StairParams {
  const out: StairParams = { ...to };
  if (from.railings !== undefined) out.railings = from.railings;
  if (isRadialStairType(to.type)) {
    // P3-6f R13: only the railings cross between linear and radial types; a curved stair has no wall handrail and no turn newels.
    if (out.railings) {
      const newel = out.railings.newel;
      out.railings = {
        ...out.railings,
        wallHandrail: 'NONE',
        ...(newel && (newel.at === 'TURNS' || newel.at === 'START_TURNS') ? { newel: { ...newel, at: 'START' as const } } : {}),
      };
    }
    return withV2(out);
  }
  if (from.landing !== undefined && to.type !== 'STRAIGHT') {
    out.landing = from.landing;
    if (from.landing.kind === 'WINDERS' && to.type === 'U' && (to.flightGap ?? 0) < 0.2) out.flightGap = 0.3; // U winders need a well of >= 0.20 m; 0.30 default gives narrow end 0.115 m with 2 winders per quarter
  }
  if (from.well !== undefined && to.type === 'U' && (to.flightGap ?? 0) > 0) out.well = from.well;
  return withV2(out);
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const num = (v: number, fallback: number) => (Number.isFinite(v) ? v : fallback);
const mm = (v: number) => Math.round(v * 1000) / 1000;
/** Rounds to mm, then clamps (the schema ranges are mm values). */
const clampMm = (v: number, lo: number, hi: number) => clamp(mm(v), lo, hi);

/** Winder defaults (committed engine values): U winders need a well of at least 0.20 m; 0.30 is the default. */
const U_WINDER_MIN_GAP = 0.2;
const U_WINDER_DEFAULT_GAP = 0.3;
const COLUMN_MIN = 0.1;
const COLUMN_DEFAULT = 0.2;

/** Draft with the well repaired after a gap change: no well without a gap, a column always smaller than the gap. */
function repairWell(p: StairParams): StairParams {
  const w = p.well;
  if (!w) return p;
  const gap = p.flightGap ?? 0;
  if (p.type !== 'U' || gap <= 0) {
    const { well: _w, ...rest } = p;
    return rest;
  }
  if (w.mode === 'COLUMN' && w.column && w.column.size >= gap - 1e-9) {
    if (gap - 0.001 < COLUMN_MIN - 1e-9) return { ...p, well: { mode: 'OPEN' } };
    return { ...p, well: { ...w, column: { ...w.column, size: mm(gap - 0.001) } } };
  }
  return p;
}

// ---- context lookups -----------------------------------------------------------------------------------------------

function spaceById(ctx: StairEditorContext, id: string | null): HomePlanSpace | undefined {
  return id === null ? undefined : ctx.spaces.find((s) => s.id === id);
}
/** Floor height in the home frame: level.elevation + space.elevation; null when unknown or not finite. */
export function stairSpaceFloorY(ctx: StairEditorContext, id: string | null): number | null {
  const s = spaceById(ctx, id);
  const l = s && ctx.levels.find((x) => x.id === s.levelId);
  if (!s || !l) return null;
  const y = l.elevation + s.elevation;
  return Number.isFinite(y) ? y : null;
}
/** The space's room polygon in the home frame (spaceToHome); null when the space is unknown or has no polygon. */
export function stairSpacePolygon(ctx: StairEditorContext, id: string | null): Vec2[] | null {
  const s = spaceById(ctx, id);
  const l = s && ctx.levels.find((x) => x.id === s.levelId);
  if (!s || !l || s.room.floorPolygon.length < 3) return null;
  return s.room.floorPolygon.map((p) => {
    const h = spaceToHome(s, l.elevation, [p[0], p[1]]);
    return [h.x, h.z] as Vec2;
  });
}

export interface StairEditorRise {
  lowerY: number;
  upperY: number;
  rise: number;
}
/** The level difference of the chosen spaces; null when a space or level is missing. */
export function stairEditorRise(state: StairEditorState, ctx: StairEditorContext): StairEditorRise | null {
  const lowerY = stairSpaceFloorY(ctx, state.lowerSpaceId);
  const upperY = stairSpaceFloorY(ctx, state.upperSpaceId);
  if (lowerY === null || upperY === null) return null;
  return { lowerY, upperY, rise: upperY - lowerY };
}
const heights = (state: StairEditorState, ctx: StairEditorContext): { lowerY: number; upperY: number } => {
  const r = stairEditorRise(state, ctx);
  return r ? { lowerY: r.lowerY, upperY: r.upperY } : { lowerY: 0, upperY: 1 };
};
const validRise = (r: StairEditorRise | null) => r !== null && r.rise >= 0.1;

// ---- init ----------------------------------------------------------------------------------------------------------

export interface StairEditorInit {
  /** The STAIR connection to edit; omit for a new stair. */
  connection?: { id: string; spaceAId: string; spaceBId: string | null; params?: unknown };
  /** New stair: the spaces to start with. */
  lowerSpaceId?: string | null;
  upperSpaceId?: string | null;
}

function placeDefault(state: StairEditorState, ctx: StairEditorContext): StairEditorState {
  const rise = stairEditorRise(state, ctx);
  let draft = state.draft;
  const poly = stairSpacePolygon(ctx, state.lowerSpaceId);
  if (rise && validRise(rise) && poly) {
    const hits = (candidate: StairParams) => stairEditorOverlapOther({ ...state, draft: candidate }, ctx) !== null || stairEditorSolid({ ...state, draft: candidate }, ctx)?.status === 'CONFIRMED_MODEL_INTERSECTION';
    const f = fitStairBest(draft, poly, rise.lowerY, rise.upperY, hits);
    draft = { ...draft, origin: f.origin, direction: f.direction };
    // P3-6k: a new stair does not start on top of another one: the fitted pose, else the nearest free one that fits the room
    // (none: the fitted pose stays and the editor shows the overlap error).
    if (ctx.connections.some((c) => c.kind === 'STAIR' && c.id !== state.connectionId)) {
      const free = findFreeStairPose(draft, poly, rise.lowerY, rise.upperY, hits);
      if (free) draft = free;
    }
  }
  return { ...state, draft: withRadialDerived(withV2(draft)) };
}

/**
 * Opens the editor. New stair, or a row without (valid) params: defaults for the level difference, placed with
 * `fitStair` in the lower space. A row with valid params starts on them (no automatic fit).
 */
export function createStairEditorState(ctx: StairEditorContext, init: StairEditorInit = {}): StairEditorState {
  const c = init.connection;
  const lowerSpaceId = c ? c.spaceAId : (init.lowerSpaceId ?? null);
  const upperSpaceId = c ? c.spaceBId : (init.upperSpaceId ?? null);
  const base = { lowerSpaceId, upperSpaceId, connectionId: c?.id ?? null };
  const stored: StairEditorStored | null = c ? { params: c.params ?? null, lowerSpaceId: c.spaceAId, upperSpaceId: c.spaceBId } : null;
  const parsed = c ? StairParamsSchema.safeParse(c.params) : null;
  if (parsed?.success) return { ...base, draft: parsed.data, stored };
  const rise = stairEditorRise({ ...base, draft: defaultStairParams('STRAIGHT', 0), stored }, ctx);
  const draft = defaultStairParams('STRAIGHT', rise ? rise.rise : 2.8);
  const placed = placeDefault({ ...base, draft, stored }, ctx);
  // Stored params that do not parse are kept as they are: read-only, never replaced by defaults (null params still get defaults).
  if (c && c.params !== null && c.params !== undefined) return { ...placed, readOnly: true, readOnlyReason: newerVersion(c.params) ? 'NEWER_VERSION' : 'INVALID' };
  return placed;
}

/**
 * Params of a newer writer: a plain object whose `version` is a value this reader does not know (not 1, 2 or 3), or a
 * v1/v2/v3 object with keys unknown to v2, or (P3-6h) with a key unknown to `railings`, `railings.inner`, `railings.outer`,
 * `railings.newel` or `railings.guard`. Anything else that fails to parse (no version, wrong types, out of range) is INVALID.
 */
const KNOWN_STAIR_KEYS = new Set(Object.keys(StairParamsSchema.shape));
const KNOWN_RAILINGS_KEYS = new Set(Object.keys(StairRailingsSchema.shape));
const KNOWN_RAILING_SIDE_KEYS = new Set(Object.keys(StairRailingSchema.shape));
const KNOWN_GUARD_KEYS = new Set(Object.keys(StairGuardSchema.shape));
const KNOWN_NEWEL_KEYS = new Set(['at', 'finial']);
const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
function unknownKeyIn(v: unknown, known: ReadonlySet<string>): boolean {
  return isPlainObject(v) && Object.keys(v).some((k) => !known.has(k));
}
function newerVersion(params: unknown): boolean {
  if (!isPlainObject(params)) return false;
  const o = params;
  if (o.version === undefined) return false;
  if (o.version !== 1 && o.version !== 2 && o.version !== 3) return true;
  if (Object.keys(o).some((k) => !KNOWN_STAIR_KEYS.has(k))) return true;
  const r = o.railings;
  if (!isPlainObject(r)) return false;
  return (
    unknownKeyIn(r, KNOWN_RAILINGS_KEYS) ||
    unknownKeyIn(r.inner, KNOWN_RAILING_SIDE_KEYS) ||
    unknownKeyIn(r.outer, KNOWN_RAILING_SIDE_KEYS) ||
    unknownKeyIn(r.newel, KNOWN_NEWEL_KEYS) ||
    unknownKeyIn(r.guard, KNOWN_GUARD_KEYS)
  );
}

/** P3-6f: clamped radial edit. The walkway (outer - inner) keeps at least RADIAL_MIN_WALKWAY: an inner edit gives way first, an outer edit raises the outer radius. */
function setRadialValues(
  type: 'SPIRAL' | 'HELICAL',
  cur: StairRadial,
  a: { outerRadius?: number; innerRadius?: number; totalAngle?: number; rotation?: 'CW' | 'CCW' },
): StairRadial {
  const [lo, hi] = type === 'SPIRAL' ? [0.04, 0.15] : [0.15, 1];
  let outer = a.outerRadius === undefined ? cur.outerRadius : clampMm(num(a.outerRadius, cur.outerRadius), 0.6, 1.5);
  let inner = a.innerRadius === undefined ? cur.innerRadius : clampMm(num(a.innerRadius, cur.innerRadius), lo, hi);
  inner = clamp(inner, lo, hi);
  if (outer - inner < RADIAL_MIN_WALKWAY) {
    if (a.innerRadius !== undefined && a.outerRadius === undefined) inner = clamp(mm(outer - RADIAL_MIN_WALKWAY), lo, hi);
    else outer = mm(inner + RADIAL_MIN_WALKWAY);
  }
  return {
    outerRadius: clamp(outer, 0.6, 1.5),
    innerRadius: inner,
    totalAngle: a.totalAngle === undefined ? cur.totalAngle : clampMm(num(a.totalAngle, cur.totalAngle), 90, 450),
    rotation: a.rotation ?? cur.rotation,
  };
}

// ---- reducer -------------------------------------------------------------------------------------------------------

const clampStep = (s: StairStep): StairStep => {
  const out: StairStep = { rise: clamp(s.rise, 0.05, 0.4) };
  if (s.going !== undefined) out.going = clamp(s.going, 0.15, 0.6);
  if (s.flatAfter !== undefined && s.flatAfter > 0) out.flatAfter = clamp(s.flatAfter, 0, 10);
  return out;
};

/** `scanApplied` survives only the actions that do not edit the draft (the scan itself and drags in progress). */
export function stairEditorReducer(state: StairEditorState, action: StairEditorAction, ctx: StairEditorContext): StairEditorState {
  const base = action.type !== 'fit' && state.fitFailed ? (({ fitFailed: _f, fitBlockedBySolid: _b, ...rest }) => rest)(state) : state;
  const next = reduceStairEditor(base, action, ctx);
  if (next.scanApplied && next !== state && action.type !== 'applyScan' && action.type !== 'dragStart' && action.type !== 'dragEnd') {
    const { scanApplied: _s, ...rest } = next;
    return rest;
  }
  return next;
}

function reduceStairEditor(state: StairEditorState, action: StairEditorAction, ctx: StairEditorContext): StairEditorState {
  if (state.readOnly) {
    // Params this reader cannot parse: no edit (not even reset) may replace them. INVALID params may be replaced on purpose.
    if (action.type !== 'replaceWithDefaults' || state.readOnlyReason !== 'INVALID') return state;
    const { readOnly: _r, readOnlyReason: _w, ...rest } = state;
    return placeDefault({ ...rest, draft: defaultStairParams('STRAIGHT', stairEditorRise(state, ctx)?.rise ?? 2.8) }, ctx);
  }
  const d = state.draft;
  const { lowerY, upperY } = heights(state, ctx);
  const withDraft = (draft: StairParams): StairEditorState => ({ ...state, draft: withRadialDerived(withV2(draft)) });
  const linearLU = d.type === 'L' || d.type === 'U';
  const hasSteps = d.steps !== undefined;
  switch (action.type) {
    case 'replaceWithDefaults':
      return state;
    case 'applyPreset': {
      const next = applyStairPreset(state, action.id, ctx);
      if (next === state) return state;
      return { ...next, history: [...(state.history ?? []), state.draft].slice(-STAIR_EDITOR_HISTORY_MAX) };
    }
    case 'applyScan': {
      const suggestion = stairEditorScan(state, ctx);
      if (!suggestion?.homeParams) return state;
      return {
        ...state,
        draft: withRadialDerived(withV2(suggestion.homeParams)),
        scanApplied: true,
        history: [...(state.history ?? []), state.draft].slice(-STAIR_EDITOR_HISTORY_MAX),
      };
    }
    case 'useAutoWall': {
      if (!stairEditorCanUseAutoWall(state)) return state;
      // The auto wall applies only while the params set neither `wallSide` nor `railings.wallHandrail` (NONE included; see
      // stairRailings). It cuts an explicit inner / outer railing where it stands against a wall, so those stay as they are.
      const { wallSide: _w, ...rest } = d;
      let next: StairParams = rest;
      if (d.railings && d.railings.wallHandrail !== undefined) {
        const { wallHandrail: _h, ...railings } = d.railings;
        next = { ...rest, railings };
      }
      return { ...state, draft: withRadialDerived(withV2(next)), history: [...(state.history ?? []), state.draft].slice(-STAIR_EDITOR_HISTORY_MAX) };
    }
    case 'dragStart':
      return { ...state, dragStartDraft: state.draft };
    case 'dragEnd': {
      if (state.dragStartDraft === undefined) return state;
      const { dragStartDraft: _p, ...rest } = state;
      return rest;
    }
    case 'undo': {
      const h = state.history;
      if (!h || h.length === 0) return state;
      const { history: _h, dragStartDraft: _p, ...rest } = state;
      const left = h.slice(0, -1);
      return { ...rest, draft: h[h.length - 1]!, ...(left.length > 0 ? { history: left } : {}) };
    }
    case 'reset': // back to the stored row (or to fresh defaults for a new stair), so undo-to-stored needs no history
      return createStairEditorState(ctx, {
        connection: state.stored
          ? { id: state.connectionId ?? '', spaceAId: state.stored.lowerSpaceId, spaceBId: state.stored.upperSpaceId, params: state.stored.params }
          : undefined,
        lowerSpaceId: state.stored ? undefined : state.lowerSpaceId,
        upperSpaceId: state.stored ? undefined : state.upperSpaceId,
      });
    case 'setType': {
      if (action.value === d.type) return state;
      const rise = stairEditorRise(state, ctx);
      const keep: Partial<StairParams> = { ...d };
      delete keep.steps; // switching type drops the per-step list (STRAIGHT -> L/U by schema; L/U -> STRAIGHT starts uniform)
      if (d.steps) keep.riserCount = clamp(d.steps.length, STAIR_MIN_RISERS, STAIR_MAX_RISERS);
      const next = carryV2(d, defaultStairParams(action.value, rise ? rise.rise : 2.8, keep));
      return placeDefault({ ...state, draft: next }, ctx);
    }
    case 'setWidth': {
      if (isRadialStairType(d.type)) return state; // derived from the radii
      const width = clamp(num(action.value, d.width), 0.5, 3);
      return withDraft({ ...d, width });
    }
    case 'setRiserCount': {
      if (hasSteps) return state;
      const n = clamp(Math.round(num(action.value, d.riserCount)), STAIR_MIN_RISERS, STAIR_MAX_RISERS);
      const next: StairParams = { ...d, riserCount: n };
      if (linearLU) next.flightSplit = clamp(d.flightSplit ?? Math.round(n / 2), 1, n - 1);
      return withDraft(next);
    }
    case 'setTreadDepth':
      return hasSteps || isRadialStairType(d.type) ? state : withDraft({ ...d, treadDepth: clamp(num(action.value, d.treadDepth), 0.15, 0.5) });
    case 'setFlightSplit':
      return !linearLU ? state : withDraft({ ...d, flightSplit: clamp(Math.round(num(action.value, d.flightSplit ?? 1)), 1, d.riserCount - 1) });
    case 'setLandingDepth':
      return !linearLU ? state : withDraft({ ...d, landingDepth: clamp(num(action.value, d.landingDepth ?? d.width), 0.5, 3) });
    case 'setTurn':
      return !linearLU ? state : withDraft({ ...d, turn: action.value });
    case 'setRadial': {
      if (!isRadialStairType(d.type) || !d.radial) return state;
      const r = setRadialValues(d.type, d.radial, action);
      return withDraft({ ...d, radial: r });
    }
    case 'toggleSteps': {
      if (d.type !== 'STRAIGHT') return state;
      if (action.value) {
        if (hasSteps) return state;
        const r = stairEditorRise(state, ctx);
        const each = r && validRise(r) ? r.rise / d.riserCount : 0.175;
        const steps: StairStep[] = Array.from({ length: d.riserCount }, (_, i) =>
          clampStep(i < d.riserCount - 1 ? { rise: each, going: d.treadDepth } : { rise: each }),
        );
        return withDraft({ ...d, steps, riserCount: clamp(steps.length, STAIR_MIN_RISERS, STAIR_MAX_RISERS) });
      }
      if (!d.steps) return state;
      const goings = d.steps.slice(0, -1).map((s) => s.going ?? d.treadDepth);
      const next: StairParams = { ...d, riserCount: clamp(d.steps.length, STAIR_MIN_RISERS, STAIR_MAX_RISERS) };
      if (goings.length > 0) next.treadDepth = clamp(goings.reduce((a, b) => a + b, 0) / goings.length, 0.15, 0.5);
      delete next.steps;
      return withDraft(next);
    }
    case 'addStep': {
      if (!d.steps || d.steps.length >= 40) return state;
      const steps = d.steps.map((s) => ({ ...s }));
      const last = steps[steps.length - 1]!;
      if (last.going === undefined) last.going = d.treadDepth;
      steps.push({ rise: last.rise });
      return withDraft({ ...d, steps, riserCount: clamp(steps.length, STAIR_MIN_RISERS, STAIR_MAX_RISERS) });
    }
    case 'removeStep': {
      if (!d.steps || d.steps.length <= 1 || action.index < 0 || action.index >= d.steps.length) return state;
      const steps = d.steps.filter((_, i) => i !== action.index);
      return withDraft({ ...d, steps, riserCount: clamp(steps.length, STAIR_MIN_RISERS, STAIR_MAX_RISERS) });
    }
    case 'editStep': {
      if (!d.steps || action.index < 0 || action.index >= d.steps.length) return state;
      const isLast = action.index === d.steps.length - 1;
      const cur = d.steps[action.index]!;
      const next: StairStep = { ...cur };
      const p = action.patch;
      if (p.rise !== undefined && Number.isFinite(p.rise)) next.rise = p.rise;
      if (p.going === null) {
        if (isLast) delete next.going; // only the last step may have no going
      } else if (p.going !== undefined && Number.isFinite(p.going)) next.going = p.going;
      if (p.flatAfter === null) delete next.flatAfter;
      else if (p.flatAfter !== undefined && Number.isFinite(p.flatAfter) && !isLast) next.flatAfter = p.flatAfter; // the last riser lands on the floor: no flat after it
      const steps = d.steps.map((s, i) => (i === action.index ? clampStep(next) : s));
      return withDraft({ ...d, steps });
    }
    case 'setLanding': {
      if (!linearLU) return state;
      const next: StairParams = { ...d, landing: { ...d.landing, kind: action.kind } };
      if (action.kind === 'WINDERS' && d.type === 'U' && (d.flightGap ?? 0) < U_WINDER_MIN_GAP - 1e-9) next.flightGap = U_WINDER_DEFAULT_GAP;
      return withDraft(next);
    }
    case 'setWinderCount': {
      if (!linearLU) return state;
      const n = clamp(Math.round(num(action.value, normalizeStairParams(d).landing.winderCount)), 2, 4);
      return withDraft({ ...d, landing: { kind: 'LANDING', ...d.landing, winderCount: n } });
    }
    case 'setInnerRadius': {
      if (!linearLU) return state;
      const r = clampMm(num(action.value, normalizeStairParams(d).landing.innerRadius), 0.1, 0.4);
      return withDraft({ ...d, landing: { kind: 'LANDING', ...d.landing, innerRadius: r } });
    }
    case 'setFlightGap': {
      if (!linearLU) return state;
      let gap = clampMm(num(action.value, d.flightGap ?? 0), 0, 0.5);
      if (d.type === 'U' && d.landing?.kind === 'WINDERS') gap = Math.max(gap, U_WINDER_MIN_GAP);
      return withDraft(repairWell({ ...d, flightGap: gap }));
    }
    case 'setWellMode': {
      if (d.type !== 'U' || (d.flightGap ?? 0) <= 0) return state;
      const { well: _old, ...rest } = d;
      if (action.mode === 'OPEN') return withDraft(rest);
      let well: StairWell;
      if (action.mode === 'COLUMN') {
        const size = mm(Math.min(COLUMN_DEFAULT, (d.flightGap ?? 0) - 0.001));
        if (size < COLUMN_MIN - 1e-9) return state; // gap too small for the thinnest column
        well = { mode: 'COLUMN', column: { shape: d.well?.column?.shape ?? 'SQUARE', size: d.well?.column ? Math.min(d.well.column.size, size) : size } };
      } else {
        well = { mode: 'INFILL', infill: d.well?.infill ?? { kind: 'LOW_WALL', height: 0.9, handrailOnTop: true } };
      }
      return withDraft({ ...rest, well });
    }
    case 'setColumn': {
      const w = d.well;
      if (d.type !== 'U' || w?.mode !== 'COLUMN' || !w.column) return state;
      const gap = d.flightGap ?? 0;
      const hi = Math.min(0.4, mm(gap - 0.001));
      if (hi < COLUMN_MIN - 1e-9) return state;
      const size = action.size === undefined ? w.column.size : clampMm(num(action.size, w.column.size), COLUMN_MIN, hi);
      return withDraft({ ...d, well: { mode: 'COLUMN', column: { shape: action.shape ?? w.column.shape, size } } });
    }
    case 'setInfill': {
      const w = d.well;
      if (d.type !== 'U' || w?.mode !== 'INFILL' || !w.infill) return state;
      const kind = action.kind ?? w.infill.kind;
      const infill: NonNullable<StairWell['infill']> = { kind };
      if (kind === 'LOW_WALL') infill.height = clampMm(num(action.height ?? w.infill.height ?? 0.9, 0.9), 0.3, 1.2);
      const hr = action.handrailOnTop ?? w.infill.handrailOnTop;
      if (hr !== undefined) infill.handrailOnTop = hr;
      return withDraft({ ...d, well: { mode: 'INFILL', infill } });
    }
    case 'setRailingSide': {
      const n = normalizeStairParams(d).railings[action.side];
      const style = d.railings?.[action.side]?.style; // kept as stored (absent stays absent)
      const side: StairRailing = {
        kind: action.kind ?? n.kind,
        height: action.height === undefined ? n.height : clampMm(num(action.height, n.height), 0.9, 1.3),
        spacing: action.spacing === undefined ? n.spacing : clampMm(num(action.spacing, n.spacing), 0.08, 0.15),
        ...(style !== undefined ? { style } : {}),
      };
      return withDraft({ ...d, railings: { ...d.railings, [action.side]: side } });
    }
    case 'setBalusterStyle': {
      if (action.style !== 'SQUARE' && action.style !== 'TURNED') return state;
      const n = normalizeStairParams(d).railings[action.side];
      const side: StairRailing = { kind: n.kind, height: n.height, spacing: n.spacing, style: action.style };
      return withDraft({ ...d, railings: { ...d.railings, [action.side]: side } });
    }
    case 'setGuardStyle':
      if (action.style !== 'SQUARE' && action.style !== 'TURNED') return state;
      return withDraft({ ...d, railings: { ...d.railings, guard: { style: action.style } } });
    case 'setEdgeHeight': {
      const h = clampMm(num(action.value, normalizeStairParams(d).railings.edgeHeight), 1.1, 1.3);
      return withDraft({ ...d, railings: { ...d.railings, edgeHeight: h } });
    }
    case 'setWallHandrail':
      return withDraft({ ...d, railings: { ...d.railings, wallHandrail: action.value } });
    case 'setNewel': {
      const n = normalizeStairParams(d).railings.newel;
      return withDraft({ ...d, railings: { ...d.railings, newel: { at: action.at ?? n.at, finial: action.finial ?? n.finial } } });
    }
    case 'setStairwellGuard':
      return withDraft({ ...d, railings: { ...d.railings, stairwellGuard: action.value } });
    case 'setSpaces': {
      const next: StairEditorState = { ...state, lowerSpaceId: action.lowerSpaceId, upperSpaceId: action.upperSpaceId };
      // A new stair (or a row without params) follows the new level difference: defaults for it, kept type/width/tread/turn, refitted.
      if (state.stored === null || state.stored.params === null) {
        const rise = stairEditorRise(next, ctx);
        if (rise && validRise(rise)) {
          // Keep the riser count (and steps) while the new rise still gives a riser <= 0.25 m; otherwise re-default it.
          const stillOk = d.steps !== undefined || rise.rise / d.riserCount <= 0.25 + 1e-9;
          if (stillOk) return placeDefault({ ...next }, ctx);
          const keep: Partial<StairParams> = { ...d };
          delete keep.steps;
          delete keep.riserCount;
          delete keep.flightSplit;
          return placeDefault({ ...next, draft: carryV2(d, defaultStairParams(d.type, rise.rise, keep)) }, ctx);
        }
      }
      return next;
    }
    case 'fit': {
      const poly = stairSpacePolygon(ctx, state.lowerSpaceId);
      if (!poly) return { ...state, fitFailed: true };
      let solidRefused = false;
      const refuses = (candidate: StairParams): boolean => {
        if (stairEditorOverlapOther({ ...state, draft: candidate }, ctx) !== null) return true;
        const solid = stairEditorSolid({ ...state, draft: candidate }, ctx);
        if (solid?.status === 'CONFIRMED_MODEL_INTERSECTION') { solidRefused = true; return true; }
        return false;
      };
      // P3-6l: the scan's own placement first, when the lower room has stairs boxes, the stair is of the suggested type, it fits there
      // and the seated pose is clear of other stairs and of every wall, column and shared wall.
      const scan = stairEditorScan(state, ctx)?.homeParams;
      const scanSeat: StairParams | null = scan && scan.type === d.type ? { ...d, origin: scan.origin, direction: scan.direction } : null;
      const seatedOnScan = scanSeat !== null && stairFits(scanSeat, poly, lowerY, upperY) && !refuses(scanSeat);
      if (!seatedOnScan) solidRefused = false;
      // Moving first, then the least-cut shrink (split / winders, tread, width) when the stair as drawn cannot be moved into the hall.
      const fitted = seatedOnScan ? null : fitStairOrShrink(d, poly, lowerY, upperY, refuses);
      const f = seatedOnScan ? { origin: scanSeat!.origin, direction: scanSeat!.direction, fits: true, params: null as StairParams | null } : { origin: fitted!.params.origin, direction: fitted!.params.direction, fits: fitted!.fits, params: fitted!.params as StairParams | null };
      if (!f.fits) {
        const { fitBlockedBySolid: _old, ...kept } = state;
        return { ...kept, fitFailed: true, ...(solidRefused ? { fitBlockedBySolid: true as const } : {}) };
      }
      const { fitFailed: _failure, fitBlockedBySolid: _blocked, ...rest } = state;
      const draft = f.params ?? { ...d, origin: f.origin, direction: f.direction };
      if (JSON.stringify(draft) === JSON.stringify(d)) return rest;
      return { ...rest, draft, history: [...(state.history ?? []), d].slice(-STAIR_EDITOR_HISTORY_MAX) };
    }
    case 'nudge':
      return withDraft(nudgeStair(d, num(action.dx, 0), num(action.dz, 0)));
    case 'rotate':
      return withDraft(rotateStair(d, Math.round(num(action.quarterTurns, 0)), lowerY, upperY));
    case 'flip':
      return withDraft(flipTurn(d, lowerY, upperY));
    case 'moveCentreTo': {
      if (!Number.isFinite(action.point[0]) || !Number.isFinite(action.point[1])) return state;
      const moved = withDraft(stairWithCentre(d, action.point, lowerY, upperY));
      const pending = state.dragStartDraft;
      // The first move of a drag that really changes the draft claims the pending snapshot as the drag's one undo entry.
      if (pending !== undefined && JSON.stringify(moved.draft) !== JSON.stringify(pending)) {
        const { dragStartDraft: _p, ...rest } = moved;
        return { ...rest, history: [...(state.history ?? []), pending].slice(-STAIR_EDITOR_HISTORY_MAX) };
      }
      return moved;
    }
  }
}

/**
 * P3-6g G3: the state with the preset's draft (spaces, width, riser count while valid, placement kept, fitted into the
 * lower space). The same state object when the preset is unknown or disabled, or the editor is read-only. No history here.
 */
export function applyStairPreset(state: StairEditorState, presetId: string, ctx: StairEditorContext): StairEditorState {
  if (state.readOnly) return state;
  const rise = stairEditorRise(state, ctx);
  const draft = stairPresetDraft(presetId, state.draft, {
    rise: rise ? rise.rise : null,
    lowerY: rise ? rise.lowerY : 0,
    upperY: rise ? rise.upperY : 1,
    lowerPolygon: stairSpacePolygon(ctx, state.lowerSpaceId),
  });
  return draft ? { ...state, draft } : state;
}

/** True when the lower room has scanned stairs boxes (the editor then offers "Taramadaki merdivene oturt"). Cheap: no geometry. */
export function stairEditorHasScan(state: StairEditorState, ctx: StairEditorContext): boolean {
  return !state.readOnly && hasStairScanObjects(spaceById(ctx, state.lowerSpaceId));
}

/**
 * P3-6l: the stair the scanned boxes of a lower space suggest (home frame in `homeParams`; null `homeParams` = not
 * recognised, `reasons` say why), or null when the room has no stairs boxes. `base` (the current draft) keeps its style fields.
 * Pure. The UI memoises it on the context and the two space ids; the reducer calls it fresh.
 */
export function stairScanFor(ctx: StairEditorContext, lowerSpaceId: string | null, upperSpaceId: string | null, base?: StairParams): StairScanSuggestion | null {
  const space = spaceById(ctx, lowerSpaceId);
  const level = space && ctx.levels.find((l) => l.id === space.levelId);
  if (!space || !level) return null;
  const lowerY = stairSpaceFloorY(ctx, lowerSpaceId);
  const upperY = stairSpaceFloorY(ctx, upperSpaceId);
  const rise = lowerY !== null && upperY !== null && upperY - lowerY >= 0.1 ? upperY - lowerY : null;
  return stairSuggestionForSpace(space, level.elevation, rise, base);
}

/**
 * The suggestion as the editor's panel shows it before the press (button on or off, notes, the guessed-tread warning): read with
 * the draft's riser count, because the reading keeps the person's count and the same boxes read differently at another count (a
 * winder turn that is a U at 15 risers is refused at the 19 a 3.26 m rise would default to). The draft's style is left out, so
 * the UI memoises on the context, the two ids and the count; the press itself (`applyScan`) reads with the whole draft.
 */
export function stairScanPreview(ctx: StairEditorContext, lowerSpaceId: string | null, upperSpaceId: string | null, riserCount: number): StairScanSuggestion | null {
  const lowerY = stairSpaceFloorY(ctx, lowerSpaceId);
  const upperY = stairSpaceFloorY(ctx, upperSpaceId);
  const rise = lowerY !== null && upperY !== null && upperY - lowerY >= 0.1 ? upperY - lowerY : NaN;
  return stairScanFor(ctx, lowerSpaceId, upperSpaceId, { ...defaultStairParams('STRAIGHT', rise), riserCount });
}

/** `stairScanFor` for the editor's spaces and draft; null when the editor is read-only. */
export function stairEditorScan(state: StairEditorState, ctx: StairEditorContext): StairScanSuggestion | null {
  return state.readOnly ? null : stairScanFor(ctx, state.lowerSpaceId, state.upperSpaceId, state.draft);
}

/** True when `useAutoWall` would change the draft (never for radial stairs, which have no wall detection): an explicit `wallSide` or `railings.wallHandrail` is set (so the wall detection is off). */
export function stairEditorCanUseAutoWall(state: StairEditorState): boolean {
  return !state.readOnly && !isRadialStairType(state.draft.type) && (state.draft.wallSide !== undefined || state.draft.railings?.wallHandrail !== undefined);
}

/** True when `undo` has a preset to walk back. */
export function stairEditorCanUndo(state: StairEditorState): boolean {
  return !state.readOnly && (state.history?.length ?? 0) > 0;
}

// ---- selectors -----------------------------------------------------------------------------------------------------

function stable(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) => {
    if (typeof x === 'number') return Math.round(x * 1e6) / 1e6 + 0; // 1e-6 tolerance; + 0 turns -0 into 0
    if (x && typeof x === 'object' && !Array.isArray(x)) {
      return Object.fromEntries(Object.entries(x as Record<string, unknown>).filter(([, y]) => y !== undefined).sort(([a], [b]) => a.localeCompare(b)));
    }
    return x;
  });
}

/**
 * True when Save has something to send: always for a new stair or a row without params; otherwise when the draft or
 * the spaces differ from the stored row (changing a value and changing it back is not dirty).
 */
export function stairEditorDirty(state: StairEditorState): boolean {
  if (state.readOnly) return false;
  const s = state.stored;
  if (s === null || s.params === null) return true;
  if (s.lowerSpaceId !== state.lowerSpaceId || s.upperSpaceId !== state.upperSpaceId) return true;
  const parsed = StairParamsSchema.safeParse(s.params);
  return !parsed.success || stable(parsed.data) !== stable(state.draft);
}

/** Null when editable; otherwise why the stored params are shown read-only (P3-6e R4). */
export function stairEditorReadOnly(state: StairEditorState): { reason: StairEditorReadOnlyReason } | null {
  return state.readOnly ? { reason: state.readOnlyReason ?? 'INVALID' } : null;
}

/**
 * P3-6k: `STAIR_OVERLAP` (the draft hits another stair of the home) and `STAIR_ROOM_NOT_ELIGIBLE` (the lower space is not a
 * stair room) are errors like the rest: the server answers 409 / 422 with the same codes, and Save stays off.
 */
export type StairEditorErrorCode = 'SCHEMA' | 'SPACES_MISSING' | 'FLOOR_HEIGHT' | 'RISER_LIMIT' | 'STAIR_OVERLAP' | 'STAIR_ROOM_NOT_ELIGIBLE' | 'STAIR_FOOTPRINT_OUTSIDE_ROOM' | 'STAIR_SOLID_CONFLICT' | 'STAIR_GEOMETRY_UNRESOLVED';

/** Footprint vertices closer than this (metres) count as the same footprint (`stairFootprintChanged`). */
export const STAIR_FOOTPRINT_SAME_TOLERANCE = 0.001;

/**
 * P3-6n: the stair footprint is NOT inside the lower space's polygon (home frame) within the `stairFits` tolerance (2 cm). False
 * while the polygon is unknown (fewer than 3 points). The API reuses this for `STAIR_FOOTPRINT_OUTSIDE_ROOM`.
 */
export function stairFootprintOutsideRoom(params: StairParams, lowerPolygon: readonly Vec2[], lowerY: number, upperY: number): boolean {
  if (lowerPolygon.length < 3) return false;
  return !stairFits(params, lowerPolygon, lowerY, upperY);
}

/**
 * P3-6n: did the footprint (origin, direction, type, width, flight split, winders, tread, landing, gap... everything that shapes
 * `stairLayout(...).footprint`) change between the stored and the draft params? Compared vertex by vertex within 1 mm.
 * A footprint that cannot be built counts as changed.
 */
export function stairFootprintChanged(stored: StairParams, draft: StairParams, lowerY: number, upperY: number): boolean {
  try {
    const a = stairLayout(stored, lowerY, upperY).footprint;
    const b = stairLayout(draft, lowerY, upperY).footprint;
    if (a.length !== b.length) return true;
    return a.some((p, i) => Math.abs(p[0] - b[i]![0]) > STAIR_FOOTPRINT_SAME_TOLERANCE || Math.abs(p[1] - b[i]![1]) > STAIR_FOOTPRINT_SAME_TOLERANCE);
  } catch {
    return true;
  }
}

/** P3-6n: the footprint rule applies to this draft: it is outside the lower room AND (new stair, other lower space or changed footprint). */
function footprintViolation(state: StairEditorState, ctx: StairEditorContext, r: StairEditorRise): boolean {
  const poly = stairSpacePolygon(ctx, state.lowerSpaceId);
  if (!poly || !stairFootprintOutsideRoom(state.draft, poly, r.lowerY, r.upperY)) return false;
  const stored = state.stored;
  if (!stored || stored.params === null || stored.lowerSpaceId !== state.lowerSpaceId) return true;
  const old = StairParamsSchema.safeParse(stored.params);
  return !old.success || stairFootprintChanged(old.data, state.draft, r.lowerY, r.upperY);
}

export interface StairEditorIssue {
  code: StairEditorErrorCode;
  /** STAIR_SOLID_CONFLICT: what the stair runs into (a wall `wall:<i>`, an interior wall or column by structure id, a shared wall `shared:<id>`) and which room holds it. */
  conflict?: { spaceId: string; obstacleId: string; obstaclePart: string };
  /** Field path into the params for SCHEMA issues (as StairParamsSchema reports it), else []. */
  path: (string | number)[];
  message: string;
}

export function stairEditorValidation(state: StairEditorState, ctx: StairEditorContext): { ok: boolean; issues: StairEditorIssue[] } {
  const issues: StairEditorIssue[] = [];
  const parsed = StairParamsSchema.safeParse(state.draft);
  if (!parsed.success) for (const i of parsed.error.issues) issues.push({ code: 'SCHEMA', path: i.path.map((p) => (typeof p === 'symbol' ? String(p) : p)), message: i.message });
  const r = stairEditorRise(state, ctx);
  if (r === null) issues.push({ code: 'SPACES_MISSING', path: [], message: 'Choose both spaces' });
  else if (r.rise < 0.1) issues.push({ code: 'FLOOR_HEIGHT', path: [], message: 'The upper floor must be at least 0.10 m above the lower one' });
  else if (state.draft.steps === undefined && state.draft.riserCount >= STAIR_MAX_RISERS && r.rise / state.draft.riserCount > 0.25 + 1e-9)
    issues.push({ code: 'RISER_LIMIT', path: ['riserCount'], message: 'Even 40 risers leave a riser above 0.25 m' });
  // P3-6k: placement rules (a read-only draft is only a placeholder and cannot be saved anyway).
  if (!state.readOnly) {
    const lower = spaceById(ctx, state.lowerSpaceId);
    if (lower && !stairRoomEligible(lower)) issues.push({ code: 'STAIR_ROOM_NOT_ELIGIBLE', path: [], message: 'The lower space is not a stair room' });
    if (parsed.success && r !== null && r.rise >= 0.1 && stairEditorOverlapOther(state, ctx)) issues.push({ code: 'STAIR_OVERLAP', path: [], message: 'The stair overlaps another stair' });
    if (parsed.success && r !== null && r.rise >= 0.1 && footprintViolation(state, ctx, r)) issues.push({ code: 'STAIR_FOOTPRINT_OUTSIDE_ROOM', path: [], message: 'The stair is not inside its room' });
    // E22d: any confirmed collision of the stair's own solids (steps, rails, well) with a wall, column or shared wall is an error;
    // geometry that cannot be evaluated also blocks (never silently passes). Context without room heights is not evaluated here.
    const solid = parsed.success && r !== null && r.rise >= 0.1 ? stairEditorSolid(state, ctx) : null;
    if (solid?.status === 'CONFIRMED_MODEL_INTERSECTION') {
      const seen = new Set<string>();
      for (const c of solid.conflicts) {
        const key = `${c.spaceId}/${c.obstacleId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (seen.size > 3) break;
        issues.push({ code: 'STAIR_SOLID_CONFLICT', path: [], message: `The stair runs into a ${c.obstaclePart}`, conflict: { spaceId: c.spaceId, obstacleId: c.obstacleId, obstaclePart: c.obstaclePart } });
      }
    } else if (solid?.status === 'UNRESOLVED_EVIDENCE') issues.push({ code: 'STAIR_GEOMETRY_UNRESOLVED', path: [], message: 'The geometry could not be verified' });
  }
  return { ok: issues.length === 0, issues };
}

const solidCheckers = new WeakMap<object, { levels: unknown; connections: unknown; check: ReturnType<typeof createStairSolidChecker> }>();
const solidResults = new WeakMap<object, { ctx: StairEditorContext; lower: string; upper: string; id: string; result: StairSolidCheck | null }>();
/**
 * E22d: the solid-conflict result of the draft (null: not evaluated: unusable draft/spaces or a context without room heights).
 * The checker (shared walls, room solids) is cached per context and the result per draft object, so a render is cheap.
 */
export function stairEditorSolid(state: StairEditorState, ctx: StairEditorContext): StairSolidCheck | null {
  if (state.readOnly || state.lowerSpaceId === null || state.upperSpaceId === null) return null;
  if (!StairParamsSchema.safeParse(state.draft).success) return null;
  const id = state.connectionId ?? '__draft__';
  const memo = solidResults.get(state.draft);
  if (memo && memo.ctx === ctx && memo.lower === state.lowerSpaceId && memo.upper === state.upperSpaceId && memo.id === id) return memo.result;
  let cached = solidCheckers.get(ctx.spaces);
  if (!cached || cached.levels !== ctx.levels || cached.connections !== ctx.connections) {
    cached = { levels: ctx.levels, connections: ctx.connections, check: createStairSolidChecker(ctx) };
    solidCheckers.set(ctx.spaces, cached);
  }
  let result: StairSolidCheck | null;
  try { result = cached.check({ id, spaceAId: state.lowerSpaceId, spaceBId: state.upperSpaceId, params: state.draft }); }
  catch { result = { status: 'UNRESOLVED_EVIDENCE', conflicts: [], unresolvedSpaceIds: [] }; }
  solidResults.set(state.draft, { ctx, lower: state.lowerSpaceId, upper: state.upperSpaceId, id, result });
  return result;
}

/** Comfort warnings for the draft (empty while the spaces or the rise are not usable). */
export function stairEditorWarnings(state: StairEditorState, ctx: StairEditorContext): StairWarning[] {
  const r = stairEditorRise(state, ctx);
  if (!r) return [];
  if (!StairParamsSchema.safeParse(state.draft).success) return [];
  const out = stairWarnings(state.draft, r.lowerY, r.upperY);
  // P3-6h h1.8: info notes for a space recorded off the floor of its level (the payload names the space).
  const lower = spaceById(ctx, state.lowerSpaceId);
  const upper = spaceById(ctx, state.upperSpaceId);
  if (lower && upper) out.push(...stairFloorMismatches(ctx, lower, upper));
  // P3-6h: a side railing, baluster or newel in or behind a wall of the lower level (the draft run through homeStairs on its own).
  if (state.lowerSpaceId !== null && state.upperSpaceId !== null && r.rise >= 0.1) {
    try {
      const [st] = homeStairs({
        levels: ctx.levels,
        spaces: ctx.spaces,
        connections: [{ id: state.connectionId ?? '__draft__', kind: 'STAIR', spaceAId: state.lowerSpaceId, spaceBId: state.upperSpaceId, openingAId: null, openingBId: null, stale: false, params: state.draft }],
      });
      const hit = st?.warnings.find((x) => x.code === 'RAILING_IN_WALL');
      if (hit) out.push(hit);
    } catch {
      /* the check is advisory */
    }
  }
  return out;
}

export interface StairEditorPlacement {
  /** Footprint inside the lower space's polygon; null when that polygon is unknown. */
  fitsLower: boolean | null;
  /** The top edge (vertices and midpoint) inside the upper space's polygon; null when unknown. */
  topEdgeInUpper: boolean | null;
  /** P3-6h: the draft overlaps another STAIR connection (footprints, or its foot in the other's stairwell opening). False while unknown. */
  overlapsOther: boolean;
  /** P3-6k: the connection id of the stair it overlaps most (so the UI can name it); null when none. */
  overlapOtherId: string | null;
}
export function stairEditorPlacement(state: StairEditorState, ctx: StairEditorContext): StairEditorPlacement {
  const r = stairEditorRise(state, ctx);
  const lowerPoly = stairSpacePolygon(ctx, state.lowerSpaceId);
  const upperPoly = stairSpacePolygon(ctx, state.upperSpaceId);
  const { lowerY, upperY } = heights(state, ctx);
  const fitsLower = lowerPoly ? stairFits(state.draft, lowerPoly, lowerY, upperY) : null;
  let topEdgeInUpper: boolean | null = null;
  if (upperPoly && r && validRise(r)) {
    const e = stairLayout(state.draft, lowerY, upperY).topEdge;
    topEdgeInUpper = e
      ? [e[0], e[1], [(e[0][0] + e[1][0]) / 2, (e[0][1] + e[1][1]) / 2] as Vec2].every((p) => pointInOrNearPolygon(p, upperPoly))
      : null;
  }
  const other = stairEditorOverlapOther(state, ctx);
  return { fitsLower, topEdgeInUpper, overlapsOther: other !== null, overlapOtherId: other?.id ?? null };
}

/** The other STAIR connection the draft overlaps most (id and m²), or null. Unknown spaces, params or heights give null. */
function stairEditorOverlapOther(state: StairEditorState, ctx: StairEditorContext): { id: string; area: number } | null {
  if (!ctx.connections.some((c) => c.kind === 'STAIR' && c.id !== state.connectionId)) return null;
  const draft = stairOverlapEntry(ctx, { id: state.connectionId ?? '__draft__', spaceAId: state.lowerSpaceId, spaceBId: state.upperSpaceId, params: state.draft });
  if (!draft) return null;
  let best: { id: string; area: number } | null = null;
  for (const c of ctx.connections) {
    if (c.kind !== 'STAIR' || c.id === state.connectionId) continue;
    const other = stairOverlapEntry(ctx, c);
    if (!other) continue;
    const area = stairPairOverlapArea(draft, other);
    if (area > STAIR_OVERLAP_MIN_AREA && (!best || area > best.area)) best = { id: c.id, area };
  }
  return best;
}

/** Another STAIR connection already links the same two spaces (either order): a warning, never blocking. */
export function stairEditorDuplicatePair(state: StairEditorState, ctx: StairEditorContext): boolean {
  if (state.lowerSpaceId === null || state.upperSpaceId === null) return false;
  const a = state.lowerSpaceId;
  const b = state.upperSpaceId;
  return ctx.connections.some(
    (c) =>
      c.kind === 'STAIR' &&
      c.id !== state.connectionId &&
      ((c.spaceAId === a && c.spaceBId === b) || (c.spaceAId === b && c.spaceBId === a)),
  );
}

/** Sum of the steps' rises vs the level difference (steps mode); null outside steps mode or without spaces. */
export function stairEditorStepsSum(state: StairEditorState, ctx: StairEditorContext): { sum: number; rise: number } | null {
  const r = stairEditorRise(state, ctx);
  if (!state.draft.steps || !r) return null;
  return { sum: state.draft.steps.reduce((a, s) => a + s.rise, 0), rise: r.rise };
}

/**
 * The request body for save (params + spaces only: clients add `kind` and `baseUpdatedAt`), or null while the draft is invalid or unchanged.
 * P3-6n: with `acknowledgeConflicts` a draft whose ONLY blocking issues are solid conflicts also gives a payload (`acknowledgeConflicts: true`
 * for the request body); every other blocking issue still gives null.
 */
export function stairEditorSavePayload(
  state: StairEditorState,
  ctx: StairEditorContext,
  opts: { acknowledgeConflicts?: boolean } = {},
): { params: StairParams; spaceAId: string; spaceBId: string; acknowledgeConflicts?: true } | null {
  if (!stairEditorDirty(state)) return null;
  const ok = stairEditorValidation(state, ctx).ok;
  if (ok) return { params: state.draft, spaceAId: state.lowerSpaceId!, spaceBId: state.upperSpaceId! };
  if (opts.acknowledgeConflicts && stairEditorOnlySolidConflicts(state, ctx)) {
    return { params: state.draft, spaceAId: state.lowerSpaceId!, spaceBId: state.upperSpaceId!, acknowledgeConflicts: true };
  }
  return null;
}

/**
 * P3-6n: true when the draft's ONLY blocking issues are `STAIR_SOLID_CONFLICT` (the editors then offer "N çakışma var, yine de kaydet?").
 * Overlap with another stair, a non-eligible room, a footprint outside the room, unresolved geometry and schema errors stay hard.
 */
export function stairEditorOnlySolidConflicts(state: StairEditorState, ctx: StairEditorContext): boolean {
  const { issues } = stairEditorValidation(state, ctx);
  return issues.length > 0 && issues.every((i) => i.code === 'STAIR_SOLID_CONFLICT');
}

/**
 * P3-6n: the solid conflicts for the confirm dialog, one per room and obstacle: the room's name, the wall when the obstacle is a wall
 * (`wall:<i>` or `shared:<id>`) and what the stair runs into (`part`: wall, column, ...). Empty while the draft is not evaluated.
 */
export function stairEditorSolidConflictList(state: StairEditorState, ctx: StairEditorContext): { room: string; wall?: string; part: string }[] {
  const solid = stairEditorSolid(state, ctx);
  if (solid?.status !== 'CONFIRMED_MODEL_INTERSECTION') return [];
  const seen = new Set<string>();
  const out: { room: string; wall?: string; part: string }[] = [];
  for (const c of solid.conflicts) {
    const key = `${c.spaceId}/${c.obstacleId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const room = spaceById(ctx, c.spaceId)?.room.name ?? c.spaceId;
    const isWall = c.obstacleId.startsWith('wall:') || c.obstacleId.startsWith('shared:');
    out.push(isWall ? { room, wall: c.obstacleId, part: c.obstaclePart } : { room, part: c.obstaclePart });
  }
  return out;
}

// ---- P3-6e selectors -----------------------------------------------------------------------------------------------

/** The draft with every v2 field present (defaults filled in), for the UI to read current values. */
export function stairEditorV2View(state: StairEditorState): NormalizedStairParams {
  return normalizeStairParams(state.draft);
}

/** The regulation items for the draft (empty while the spaces or the rise are unusable or the draft is read-only/invalid). */
export function stairEditorCompliance(
  state: StairEditorState,
  ctx: StairEditorContext,
  opts: StairComplianceContext = {},
): StairComplianceItem[] {
  const r = stairEditorRise(state, ctx);
  if (state.readOnly || !r || !validRise(r)) return [];
  if (!StairParamsSchema.safeParse(state.draft).success) return [];
  return stairCompliance(state.draft, r.lowerY, r.upperY, { hasLift: opts.hasLift, dwelling: opts.dwelling });
}
