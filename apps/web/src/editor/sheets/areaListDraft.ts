import {
  CEILING_MAX,
  RAISED_MAX,
  addStep,
  relativeRise,
  startLevel,
  type AddStepResult,
  type AreaCaps,
  type StepKind,
} from '@keyif/scene-engine';
import type { CeilingArea, CeilingFrame, CeilingTransition, FrameStep, RaisedArea, RoomDocument, Vec2 } from '@keyif/scene-schema';
import type { StepDraft } from './CeilingStepPicker';
import {
  draftFromTransition,
  NO_TRANSITION,
  parseTransition,
  withTransitionKey,
  type TransitionDraft,
} from './ceilingTransitionDraft';
import { cmText, cmText1, parseRaisedSide } from './raisedSideDraft';
import { fieldsFromProfile, frameFromSection, sameProfileCm, type ProfileFields } from './frameProfileDraft';

/**
 * LV-8a step 3: the draft of the raised-floor and ceiling LISTS of the Ölçüler tab, kept apart from DimensionsTab. Pure (no
 * React) so every behaviour is unit-tested: rows from a room, parsing back to areas, the "Basamak ekle" operation
 * (`addStep` of the engine), group detach and the draft undo stack.
 *
 * A row keeps `base`, the area it was loaded or created from. While a row's texts are untouched the parse returns `base`
 * ITSELF, so unknown keys, polygons, holes, bands, groups and presets are sent back exactly as stored (byte-identical).
 */
export type AreaKind = StepKind;
export type AnyArea = RaisedArea | CeilingArea;
/** `rect`, a `split` line, a `band` of two lines, or `stored`: a free polygon / ring / scanned shape (height and delete only). */
export type RowShape = 'rect' | 'split' | 'band' | 'stored';
export type RectTexts = Record<'x' | 'z' | 'width' | 'depth', string>;

export interface AreaRow {
  /** The area id (stable across edits). */
  key: string;
  kind: AreaKind;
  shape: RowShape;
  base: AnyArea;
  /** The height in cm, as typed (raised: absolute level above the floor; ceiling: absolute drop). */
  elevation: string;
  rect?: RectTexts;
  step?: StepDraft;
  /** Ceiling rows with a rectangle, step or band: the "Geçiş" choice. */
  transition?: TransitionDraft;
  /**
   * LV-8d-3: the slab thickness of a ceiling area in cm, as typed (empty = solid). Present only while the area has one or the person
   * typed one (flag `VITE_AREA_SLABS`); an untouched row keeps the stored value exactly, whatever the flag.
   */
  thickness?: string;
  /** LV-8d-3: the thickness was removed by the last edit (a hole, a step line or a slope: those shapes cannot be a thin slab); shows one line. */
  slabCleared?: true;
}

/**
 * LV-8d: a frame row also carries the "Kesit" option and its texts (`ProfileFields`, see `frameProfileDraft.ts`). A row of a frame
 * without a profile has none of those keys (it is a plain frame, exactly as before).
 */
export interface FrameRow extends ProfileFields {
  width: string;
  elevation: string;
  transition: TransitionDraft;
  stored?: CeilingFrame;
}

export interface ListDraft {
  raised: AreaRow[];
  ceiling: AreaRow[];
  frame: FrameRow | null;
}

/** The caps every web caller passes explicitly (the engine's doc comments still say 1/1). */
export const LIST_CAPS: AreaCaps = { raisedMax: RAISED_MAX, ceilingMax: CEILING_MAX };

/** The i18n key of an area issue's text under `prefix` (`editor.ceilingArea`): a slab rule has one text per `reason`, every other code one text. */
export const areaIssueKey = (prefix: string, issue: { code: string; reason?: string }): string =>
  issue.code === 'CEILING_SLAB_INVALID' && issue.reason ? `${prefix}.errors.CEILING_SLAB_INVALID.${issue.reason}` : `${prefix}.errors.${issue.code}`;

export const shapeOf = (area: AnyArea): RowShape =>
  area.bandSplit ? 'band' : area.split ? 'split' : area.polygon || (area.holes?.length ?? 0) > 0 ? 'stored' : 'rect';

export function rowFromArea(kind: AreaKind, area: AnyArea): AreaRow {
  const shape = shapeOf(area);
  const row: AreaRow = { key: area.id, kind, shape, base: area, elevation: cmText(area.elevation) };
  if (shape === 'rect') {
    row.rect = { x: cmText(area.x), z: cmText(area.z), width: cmText(area.width), depth: cmText(area.depth) };
  }
  if (shape === 'split') {
    row.step = {
      id: area.id,
      a: { p: area.split!.a },
      b: { p: area.split!.b },
      side: area.split!.side,
      elevation: cmText(area.elevation),
    };
  }
  if (kind === 'ceiling' && shape !== 'stored') row.transition = draftFromTransition((area as CeilingArea).transition);
  if (kind === 'ceiling' && typeof (area as CeilingArea).thickness === 'number') row.thickness = cmText1((area as CeilingArea).thickness!);
  return row;
}

/**
 * LV-3s §6: the quiet provenance line of a row. Only for a depth extractor (`analysis` starts with "lv"): an M8-11 area comes from
 * a RoomPlan box and must not read as measured. `cm` is what the scan measured (`scanElevation`), `edited` after a person changed it.
 */
export function scanNote(area: AnyArea): { edited: boolean; cm: number } | null {
  const origin = area.origin;
  if (!origin || !origin.analysis?.startsWith('lv') || origin.scanElevation === undefined) return null;
  return { edited: origin.source === 'USER', cm: Math.round(origin.scanElevation * 100) };
}

export function frameRowFromFrame(frame: CeilingFrame): FrameRow {
  const row: FrameRow = {
    width: cmText(frame.width),
    elevation: cmText(frame.elevation),
    transition: draftFromTransition(frame.transition),
    stored: frame,
  };
  if (!Array.isArray(frame.profile)) return row;
  // LV-8d: a stored profile opens as the option it matches, else as Özel. LV-8d-3: a cove over a plain tray opens as Düz çerçeve with its own
  // width and drop (the stored `width` includes the lip).
  const { plain, ...fields } = fieldsFromProfile(frame.profile);
  return { ...row, ...fields, ...(plain ? { width: plain.width, elevation: plain.drop } : {}) };
}

export function listDraftFromRoom(room: Pick<RoomDocument, 'raisedAreas' | 'ceilingAreas' | 'ceilingFrame'> | null | undefined): ListDraft {
  return {
    raised: (room?.raisedAreas ?? []).map((a) => rowFromArea('raised', a)),
    ceiling: (room?.ceilingAreas ?? []).map((a) => rowFromArea('ceiling', a)),
    frame: room?.ceilingFrame ? frameRowFromFrame(room.ceilingFrame) : null,
  };
}

/** LV-8d-3: `lipSlope` (a cove lip on a frame with a slope) and `lipDrop` (a lip needs a drop of at least 15 cm) are frame row errors. */
export type RowError = 'numbers' | 'split' | 'run' | 'lipSlope' | 'lipDrop';

const RECT_KEYS = ['x', 'z', 'width', 'depth'] as const;
const sameTransition = (a: CeilingTransition | undefined, b: CeilingTransition | undefined) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * The area a row stands for on `floorPolygon`: `base` itself while nothing was edited, `RowError` when a text is not a valid
 * number / the line no longer cuts the room / the slope run is not a number.
 */
export function parseRow(row: AreaRow, floorPolygon: readonly Vec2[]): AnyArea | RowError {
  const { base } = row;
  const keepHeight = row.elevation === cmText(base.elevation);
  const elevation = keepHeight ? base.elevation : Number(row.elevation) / 100;
  if (!keepHeight && (row.elevation.trim() === '' || !Number.isFinite(elevation) || elevation <= 0)) return 'numbers';
  let area: AnyArea;
  if (row.shape === 'rect') {
    const texts = row.rect!;
    const same = RECT_KEYS.every((k) => texts[k] === cmText(base[k]));
    if (same) {
      area = keepHeight ? base : { ...base, elevation };
    } else {
      const v = RECT_KEYS.map((k) => Number(texts[k]) / 100);
      if (RECT_KEYS.some((k) => texts[k].trim() === '') || v.some((n) => !Number.isFinite(n)) || v[2]! <= 0 || v[3]! <= 0) return 'numbers';
      area = { id: base.id, x: v[0]!, z: v[1]!, width: v[2]!, depth: v[3]!, elevation };
      if (base.groupId !== undefined) area.groupId = base.groupId;
      if (base.preset) area.preset = base.preset;
    }
  } else if (row.shape === 'split') {
    const parsed = parseRaisedSide({ ...row.step!, elevation: row.elevation }, floorPolygon, base as RaisedArea);
    if (parsed === 'split') return 'split';
    if (!parsed) return 'numbers';
    area = parsed;
  } else {
    area = keepHeight ? base : { ...base, elevation };
  }
  if (row.kind === 'ceiling' && row.transition) {
    const parsed = parseTransition(row.transition);
    if (parsed === 'invalid') return 'run';
    const current = (area as CeilingArea).transition;
    if (!sameTransition(current, parsed ?? undefined)) {
      const next = { ...area } as CeilingArea;
      delete next.transition;
      if (parsed) next.transition = parsed;
      area = next;
    }
  }
  // LV-8d-3: the slab thickness. A row that never had one and was never typed into sends nothing; an untouched text keeps the stored
  // value exactly (no rounding); an empty text makes the area solid again; any other text is centimetres.
  if (row.kind === 'ceiling' && row.thickness !== undefined) {
    const stored = (base as CeilingArea).thickness;
    const text = row.thickness.trim();
    let wanted: number | undefined;
    if (stored !== undefined && row.thickness === cmText1(stored)) wanted = stored;
    else if (text === '') wanted = undefined;
    else {
      const n = Number(text) / 100;
      if (!Number.isFinite(n) || n <= 0) return 'numbers';
      wanted = n;
    }
    if (wanted !== (area as CeilingArea).thickness) {
      const next = { ...area } as CeilingArea;
      delete next.thickness;
      if (wanted !== undefined) next.thickness = wanted;
      area = next;
    }
  }
  return area;
}

export function parseFrameRow(frame: FrameRow): CeilingFrame | RowError {
  // LV-8d: a profile option parses from its own texts; width and elevation are derived (the server derives them again).
  const profiled = frameFromSection(frame);
  if (typeof profiled === 'string') return profiled;
  if (profiled) {
    const { stored } = frame;
    if (stored?.profile && sameProfileCm(profiled.profile!, stored.profile)) return stored;
    return profiled;
  }
  const width = Number(frame.width) / 100;
  const elevation = Number(frame.elevation) / 100;
  if (frame.width.trim() === '' || frame.elevation.trim() === '') return 'numbers';
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(elevation) || elevation <= 0) return 'numbers';
  const transition = parseTransition(frame.transition);
  if (transition === 'invalid') return 'run';
  const { stored } = frame;
  const same = stored && !stored.profile && frame.width === cmText(stored.width) && frame.elevation === cmText(stored.elevation) && sameTransition(stored.transition, transition ?? undefined);
  if (same) return stored;
  return { width, elevation, ...(transition ? { transition } : {}) };
}

export interface ParsedLists {
  /** Every row parsed. */
  ok: boolean;
  raised: RaisedArea[];
  ceiling: CeilingArea[];
  /** The rows that parsed, aligned with `raised` / `ceiling`. */
  raisedRows: AreaRow[];
  ceilingRows: AreaRow[];
  frame: CeilingFrame | null;
  errors: Record<string, RowError>;
  frameError?: RowError;
}

/** All rows parsed against `floorPolygon`; a row that fails is left out of the lists and named in `errors`. */
export function parseLists(draft: ListDraft, floorPolygon: readonly Vec2[]): ParsedLists {
  const errors: Record<string, RowError> = {};
  const take = (rows: AreaRow[]) => {
    const areas: AnyArea[] = [];
    const ok: AreaRow[] = [];
    for (const row of rows) {
      const parsed = parseRow(row, floorPolygon);
      if (typeof parsed === 'string') errors[row.key] = parsed;
      else {
        areas.push(parsed);
        ok.push(row);
      }
    }
    return { areas, ok };
  };
  const raised = take(draft.raised);
  const ceiling = take(draft.ceiling);
  let frame: CeilingFrame | null = null;
  let frameError: RowError | undefined;
  if (draft.frame) {
    const parsed = parseFrameRow(draft.frame);
    if (typeof parsed === 'string') frameError = parsed;
    else frame = parsed;
  }
  return {
    ok: Object.keys(errors).length === 0 && !frameError,
    raised: raised.areas as RaisedArea[],
    ceiling: ceiling.areas as CeilingArea[],
    raisedRows: raised.ok,
    ceilingRows: ceiling.ok,
    frame,
    errors,
    ...(frameError ? { frameError } : {}),
  };
}

/**
 * The lists as they go on the wire. An untouched row is the stored object itself (no key added). Only a plain rectangle
 * (no polygon, split or band) gets `split: null` on the floor, exactly as the single-area editor always sent it; a ceiling
 * rectangle / step carries its `transition` key (the value or `null`); stored free shapes and untouched bands are never
 * normalised. `hadFrame`: the room stores a frame, so removing it sends `ceilingFrame: null`.
 */
export function toWire(
  parsed: ParsedLists,
  hadFrame: boolean,
  hadProfile = false,
  /** LV-8d-3: what the room stores: the ids of the ceiling areas with a thickness, and the stored profile (to send `thickness: null` where one is removed). */
  stored?: { thickAreaIds?: ReadonlySet<string>; profile?: readonly FrameStep[] },
) {
  const raisedAreas = parsed.raised.map((r) => (!r.polygon && !r.split && !r.bandSplit && r.groupId === undefined ? { ...r, split: null } : r));
  const ceilingAreas = parsed.ceiling.map((a, i) => {
    const row = parsed.ceilingRows[i]!;
    const out = row.shape === 'stored' || (row.shape === 'band' && a === row.base) ? a : withTransitionKey(a);
    // LV-8d-3: a thickness the person removed goes as `null` (the marker is 5 then, where an omitted key already means solid; null is explicit).
    return a.thickness === undefined && stored?.thickAreaIds?.has(a.id) ? { ...out, thickness: null } : out;
  });
  const wireFrame = <F extends { profile?: readonly FrameStep[] }>(frame: F) => {
    const storedProfile = stored?.profile;
    if (!frame.profile || !storedProfile) return frame;
    return { ...frame, profile: frame.profile.map((e, i) => (e.thickness === undefined && typeof storedProfile[i]?.thickness === 'number' ? { ...e, thickness: null } : e)) };
  };
  // LV-8d: a plain frame over a stored profile (back to "Düz çerçeve") sends `profile: null`, else the server keeps the stored profile.
  const ceilingFrame = parsed.frame
    ? hadProfile && !parsed.frame.profile
      ? { ...withTransitionKey(parsed.frame), profile: null }
      : wireFrame(withTransitionKey(parsed.frame))
    : hadFrame
      ? null
      : undefined;
  return { raisedAreas, ceilingAreas, ceilingFrame };
}

/**
 * LV-8d: the `shapes` marker of a list save. `4` ("knows the frame profile") when the profile editor is on and the stored or the
 * saved frame carries a profile (so a frame sent without the key never loses it, and `profile: null` clears it); else `base` (3 with
 * the ring rules, else 2), exactly as before. LV-8d-3: `5` ("knows the slab thickness") when the stored or the saved lists carry a
 * thickness on an area or a profile entry, whatever the flags: the marker is never lowered under a stored thickness, and an omitted key
 * then means solid (the draft re-sends every thickness it keeps).
 */
export function wireShapes(
  base: 2 | 3,
  profileEditor: boolean,
  stored: CeilingFrame | undefined,
  saved: CeilingFrame | null | undefined,
  areas?: { stored: readonly CeilingArea[]; saved: readonly CeilingArea[] },
): number {
  const slabFrame = (f: CeilingFrame | null | undefined) => Array.isArray(f?.profile) && f!.profile!.some((e) => typeof e.thickness === 'number');
  const slabAreas = (list: readonly CeilingArea[] | undefined) => Boolean(list?.some((a) => typeof a.thickness === 'number'));
  if (slabFrame(stored) || slabFrame(saved) || slabAreas(areas?.stored) || slabAreas(areas?.saved)) return 5;
  return profileEditor && (Array.isArray(stored?.profile) || Array.isArray(saved?.profile)) ? 4 : base;
}

// ---------------------------------------------------------------- list operations (pure)

export const uid = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `a-${Math.random().toString(36).slice(2)}`);
const listOf = (draft: ListDraft, kind: AreaKind) => (kind === 'raised' ? draft.raised : draft.ceiling);
const withList = (draft: ListDraft, kind: AreaKind, rows: AreaRow[]): ListDraft => (kind === 'raised' ? { ...draft, raised: rows } : { ...draft, ceiling: rows });

/** A new rectangle of at most 1 m x 1 m in the room's corner (15 cm). */
export function addRect(draft: ListDraft, kind: AreaKind, floorPolygon: readonly Vec2[]): ListDraft {
  const xs = floorPolygon.map((p) => p[0]);
  const zs = floorPolygon.map((p) => p[1]);
  const area: RaisedArea = {
    id: uid(),
    x: Math.min(...xs),
    z: Math.min(...zs),
    width: Math.min(1, (Math.max(...xs) - Math.min(...xs)) / 2),
    depth: Math.min(1, (Math.max(...zs) - Math.min(...zs)) / 2),
    elevation: 0.15,
  };
  const row = rowFromArea(kind, area);
  row.rect = { x: cmText(area.x), z: cmText(area.z), width: cmText(area.width), depth: cmText(area.depth) };
  return withList(draft, kind, [...listOf(draft, kind), row]);
}

/** A new, still unplaced step line (the existing picker draws it); it is a `split` row until a line is drawn. */
export function addSplitRow(draft: ListDraft, kind: AreaKind): ListDraft {
  const id = uid();
  const base = { id, x: 0, z: 0, width: 1, depth: 1, elevation: 0.15 } as AnyArea;
  const row: AreaRow = {
    key: id,
    kind,
    shape: 'split',
    base,
    elevation: '15',
    step: { id, a: null, b: null, side: null, elevation: '15' },
    ...(kind === 'ceiling' ? { transition: NO_TRANSITION } : {}),
  };
  return withList(draft, kind, [...listOf(draft, kind), row]);
}

/** LV-8d (8d-2): the areas a preset generated join the ceiling list as ordinary rows (they keep `groupId` and `preset`). */
export const addPresetRows = (draft: ListDraft, areas: readonly CeilingArea[]): ListDraft =>
  withList(draft, 'ceiling', [...draft.ceiling, ...areas.map((a) => rowFromArea('ceiling', a))]);

/**
 * LV-8d (8d-2): a regenerated preset replaces the rows of its group, at the position of the first member (new rows, so any manual
 * edit of a member is overwritten). One call is one draft step. No member of `groupId`: the areas are appended.
 */
export function replaceGroupRows(draft: ListDraft, kind: AreaKind, groupId: string, areas: readonly AnyArea[]): ListDraft {
  const rows = listOf(draft, kind);
  const at = rows.findIndex((r) => r.base.groupId === groupId);
  const fresh = areas.map((a) => rowFromArea(kind, a));
  const kept = rows.filter((r) => r.base.groupId !== groupId);
  const next = at < 0 ? [...kept, ...fresh] : [...kept.slice(0, at), ...fresh, ...kept.slice(at)];
  return withList(draft, kind, next);
}

export const addFrameRow = (draft: ListDraft): ListDraft =>
  draft.frame ? draft : { ...draft, frame: { width: '30', elevation: '15', transition: NO_TRANSITION } };

export const removeFrameRow = (draft: ListDraft): ListDraft => ({ ...draft, frame: null });

/** Removes one row (the others keep their levels); a group row is removed through `removeGroup`. */
export const removeRow = (draft: ListDraft, kind: AreaKind, key: string): ListDraft =>
  withList(draft, kind, listOf(draft, kind).filter((r) => r.key !== key));

export const removeGroup = (draft: ListDraft, kind: AreaKind, groupId: string): ListDraft =>
  withList(draft, kind, listOf(draft, kind).filter((r) => r.base.groupId !== groupId));

export function updateRow(draft: ListDraft, kind: AreaKind, key: string, patch: Partial<AreaRow>): ListDraft {
  return withList(
    draft,
    kind,
    listOf(draft, kind).map((r) => {
      if (r.key !== key) return r;
      const next: AreaRow = { ...r, ...patch };
      delete next.slabCleared; // a later edit of the row drops the one-line notice
      // LV-8d-3: a slope cannot be a thin slab: choosing one clears the thickness in the same step.
      if (patch.transition && patch.transition.kind !== 'NONE' && (next.thickness ?? '').trim() !== '') {
        next.thickness = '';
        next.slabCleared = true;
      }
      return next;
    }),
  );
}

/** The height of every member of a group (the group row's stepper). */
export function setGroupElevation(draft: ListDraft, kind: AreaKind, groupId: string, elevation: string): ListDraft {
  return withList(draft, kind, listOf(draft, kind).map((r) => (r.base.groupId === groupId ? { ...r, elevation } : r)));
}

/**
 * "Ayır": every member of the group loses `groupId` and `preset` and becomes an ordinary row. The marked save path keeps
 * no keys by itself, so simply dropping both keys is the detach (no `null` goes on the wire).
 */
export function detachGroup(draft: ListDraft, kind: AreaKind, groupId: string): ListDraft {
  return withList(
    draft,
    kind,
    listOf(draft, kind).map((r) => {
      if (r.base.groupId !== groupId) return r;
      const base = { ...r.base } as AnyArea;
      delete base.groupId;
      delete base.preset;
      return { ...r, base };
    }),
  );
}

export interface GroupItem {
  type: 'group';
  groupId: string;
  rows: AreaRow[];
  preset?: { kind: string };
}
export interface RowItem {
  type: 'row';
  row: AreaRow;
}
/** The visible list: one item per `groupId` at the position of its first member, every other row on its own. */
export function listItems(rows: readonly AreaRow[]): (GroupItem | RowItem)[] {
  const items: (GroupItem | RowItem)[] = [];
  const groups = new Map<string, GroupItem>();
  for (const row of rows) {
    const id = row.base.groupId;
    if (id === undefined) {
      items.push({ type: 'row', row });
      continue;
    }
    let group = groups.get(id);
    if (!group) {
      group = { type: 'group', groupId: id, rows: [] };
      groups.set(id, group);
      items.push(group);
    }
    group.rows.push(row);
    if (row.base.preset && !group.preset) group.preset = row.base.preset;
  }
  return items;
}

/** Whether the "add" buttons stay available: the caps of the engine (32 raised, 64 ceiling areas). */
export const atCap = (draft: ListDraft, kind: AreaKind) => listOf(draft, kind).length >= (kind === 'raised' ? RAISED_MAX : CEILING_MAX);

// ---------------------------------------------------------------- "Basamak ekle"

export type StepRoomInput = {
  floorPolygon: Vec2[];
  ceilingHeight: number;
  raisedAreas: RaisedArea[];
  ceilingAreas: CeilingArea[];
  ceilingFrame?: CeilingFrame;
};

export interface StepPreview {
  result: AddStepResult;
  /** The resulting absolute levels (cm), per touched area, in list order. */
  levels: number[];
  /** The rise the user typed relative to the host's level, for the note. */
  host?: 'base' | 'split' | 'band';
}

/** Runs the engine's `addStep` on the parsed lists; `null` while the line, side or rise is not complete. */
export function previewStep(room: StepRoomInput, kind: AreaKind, step: StepDraft): StepPreview | null {
  if (!step.a || !step.b || !step.side) return null;
  const rise = Number(step.elevation) / 100;
  if (step.elevation.trim() === '' || !Number.isFinite(rise)) return null;
  const result = addStep(room, kind, { a: step.a.p, b: step.b.p, side: step.side, rise }, undefined, LIST_CAPS);
  if (!result.ok) return { result, levels: [] };
  const touched = new Set([...result.added, ...result.changed]);
  const levels = result.areas.filter((a) => touched.has(a.id)).map((a) => Math.round(a.elevation * 100));
  return { result, levels, host: result.host };
}

/**
 * Applies a successful `addStep` to the draft: rows whose area object is unchanged (`parsedByRow`) keep their row, new and
 * changed areas become fresh rows. The result's order is the list order.
 */
export function applyStepResult(draft: ListDraft, kind: AreaKind, parsedRows: Map<AnyArea, AreaRow>, result: Extract<AddStepResult, { ok: true }>): ListDraft {
  const rows = result.areas.map((area) => parsedRows.get(area) ?? rowFromArea(kind, area));
  return withList(draft, kind, rows);
}

/** `parsed` area object -> its row, for `applyStepResult`. */
export function rowsByParsed(rows: AreaRow[], parsed: AnyArea[]): Map<AnyArea, AreaRow> {
  return new Map(parsed.map((a, i) => [a, rows[i]!] as const));
}

/** The level an area starts from and its rise, for the list name "Basamak 2 · +15 cm · seviye 30 cm". */
export function stepNote(room: StepRoomInput, kind: AreaKind, area: AnyArea): { rise: number; level: number } | null {
  const start = startLevel(room, kind, area);
  if (start === undefined) return null;
  return { rise: Math.round(relativeRise(start, area.elevation) * 100), level: Math.round(area.elevation * 100) };
}

// ---------------------------------------------------------------- draft undo (20 snapshots)

export const HISTORY_LIMIT = 20;
export interface History {
  draft: ListDraft;
  past: ListDraft[];
  /** The key of the last coalescing edit (typing in one field is one undo step). */
  lastKey: string | null;
}
export const newHistory = (draft: ListDraft): History => ({ draft, past: [], lastKey: null });

/** Commits `next`; an edit with the same non-null `coalesce` key as the last one does not add a snapshot. */
export function commit(history: History, next: ListDraft, coalesce: string | null = null): History {
  if (next === history.draft) return history;
  if (coalesce !== null && coalesce === history.lastKey) return { ...history, draft: next };
  return { draft: next, past: [...history.past, history.draft].slice(-HISTORY_LIMIT), lastKey: coalesce };
}
export function undo(history: History): History {
  const previous = history.past[history.past.length - 1];
  if (!previous) return history;
  return { draft: previous, past: history.past.slice(0, -1), lastKey: null };
}
/** A fresh start (after a save or a conflict): no undo across it. */
export const resetHistory = (draft: ListDraft): History => newHistory(draft);
