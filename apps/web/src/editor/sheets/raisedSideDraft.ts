import { deriveSplitRegion, openingsBelowRaisedFloor, validateRaisedAreas, type RaisedAreaIssue } from '@keyif/scene-engine';
import type { RaisedArea, RoomDocument, RoomOpening, Vec2 } from '@keyif/scene-schema';
import type { StepDraft } from './CeilingStepPicker';

/**
 * LV-4m-3: the draft of a floor's raised area, kept apart from DimensionsTab so that file only carries small hooks. It is
 * a rectangle (today's fields) or a "raised side": the same line picker as the ceiling step, where the side the user
 * picks is the HIGH one and the number is the height in cm. One raised area per room, so it is one draft with a `mode`.
 */
export type RectDraft = {
  id: string;
  x: string;
  z: string;
  width: string;
  depth: string;
  elevation: string;
  /** The stored area this draft was loaded from: while its texts are untouched the stored values are sent back as they are. */
  stored?: RaisedArea;
};
export type RaisedDraft =
  | { mode: 'rect'; area: RectDraft }
  | {
      mode: 'side';
      step: StepDraft;
      /** The stored area this line was loaded from (kept while line, side and height are untouched). */
      stored?: RaisedArea;
      /** The rectangle the user had before switching to a side, restored when switching back. */
      rect?: RectDraft;
    };

const RECT_KEYS = ['x', 'z', 'width', 'depth', 'elevation'] as const;
export const cmText = (metres: number) => String(Math.round(metres * 100));
/**
 * PRO-V2-14: the metres a cm text stands for. A text that is still the one shown for `stored` means nobody changed the field: the
 * stored value comes back with its millimetres. NaN for an empty text or one that is not a number.
 */
export const metresOf = (text: string, stored?: number): number => {
  if (stored !== undefined && text === cmText(stored)) return stored;
  return text.trim() === '' ? NaN : Number(text) / 100;
};
/** LV-8d-3: a slab thickness in cm to one decimal (3.5 stays 3.5; 3 stays 3), so a stored 35 mm survives an edit of a neighbour field. */
export const cmText1 = (metres: number) => String(Math.round(metres * 1000) / 10);

export const rectDraftFromArea = (area: RaisedArea): RectDraft => ({
  id: area.id,
  x: cmText(area.x),
  z: cmText(area.z),
  width: cmText(area.width),
  depth: cmText(area.depth),
  elevation: cmText(area.elevation),
  stored: area,
});

/** A new rectangle of at most 1 m x 1 m in the room's corner. */
export function defaultRectDraft(polygon: readonly Vec2[], elevation = '15'): RectDraft {
  const xs = polygon.map((p) => p[0]);
  const zs = polygon.map((p) => p[1]);
  return {
    id: crypto.randomUUID(),
    x: '0',
    z: '0',
    width: cmText(Math.min(1, (Math.max(...xs) - Math.min(...xs)) / 2)),
    depth: cmText(Math.min(1, (Math.max(...zs) - Math.min(...zs)) / 2)),
    elevation,
  };
}

export const defaultRaisedSideDraft = (elevation = '15'): StepDraft => ({
  id: crypto.randomUUID(),
  a: null,
  b: null,
  side: null,
  elevation,
});

/** The draft of a stored raised area: a stored `split` opens as a side with its line kept exactly, else as a rectangle. */
export function toRaisedDraft(area: RaisedArea): RaisedDraft {
  const { split } = area;
  if (!split) return { mode: 'rect', area: rectDraftFromArea(area) };
  return {
    mode: 'side',
    stored: area,
    step: { id: area.id, a: { p: split.a }, b: { p: split.b }, side: split.side, elevation: cmText(area.elevation) },
  };
}

function parseRect(draft: RectDraft): RaisedArea | null {
  const { stored } = draft;
  if (stored && RECT_KEYS.every((key) => draft[key] === cmText(stored[key]))) return stored;
  const values = RECT_KEYS.map((key) => metresOf(draft[key], stored?.[key]));
  if (
    values.some((value) => !Number.isFinite(value)) ||
    values[2]! <= 0 ||
    values[3]! <= 0 ||
    values[4]! <= 0
  )
    return null;
  return { id: draft.id, x: values[0]!, z: values[1]!, width: values[2]!, depth: values[3]!, elevation: values[4]! };
}

const samePoint = (p: Vec2, q: Vec2) => p[0] === q[0] && p[1] === q[1];
const sameOutline = (p: readonly Vec2[], q: readonly Vec2[]) =>
  p.length === q.length && p.every((v, i) => Math.abs(v[0] - q[i]![0]) < 1e-4 && Math.abs(v[1] - q[i]![1]) < 1e-4);

/**
 * The raised area a side draft stands for on `floorPolygon`: the region and bounding rectangle the server derives from the
 * same line (a split area MUST carry the polygon equal to the region). `null` while the draft is incomplete or its height
 * is not a positive number; `'split'` when the line does not cut the room into two pieces. A draft that still equals its
 * stored area (same line, side and height, same region) gives the stored object itself: no float noise, no re-rounded height.
 */
export function parseRaisedSide(
  draft: StepDraft,
  floorPolygon: readonly Vec2[],
  stored?: RaisedArea,
): RaisedArea | null | 'split' {
  if (!draft.a || !draft.b) return null;
  const region = deriveSplitRegion(floorPolygon, { a: draft.a.p, b: draft.b.p, side: draft.side ?? 1 });
  if (!region.ok) return 'split';
  if (!draft.side) return null;
  const keepHeight = Boolean(stored) && draft.elevation === cmText(stored!.elevation);
  const elevation = keepHeight ? stored!.elevation : Number(draft.elevation) / 100;
  if (!keepHeight && (draft.elevation.trim() === '' || !Number.isFinite(elevation) || elevation <= 0)) return null;
  const same =
    stored?.split &&
    stored.id === draft.id &&
    stored.polygon &&
    samePoint(stored.split.a, draft.a.p) &&
    samePoint(stored.split.b, draft.b.p) &&
    stored.split.side === draft.side;
  if (same && keepHeight && sameOutline(stored!.polygon!, region.polygon)) return stored!;
  const xs = region.polygon.map((p) => p[0]);
  const zs = region.polygon.map((p) => p[1]);
  return {
    id: draft.id,
    x: Math.min(...xs),
    z: Math.min(...zs),
    width: Math.max(...xs) - Math.min(...xs),
    depth: Math.max(...zs) - Math.min(...zs),
    elevation,
    polygon: region.polygon,
    split: { a: draft.a.p, b: draft.b.p, side: draft.side },
  };
}

/** The area a raised draft stands for; `null` when it is not (yet) valid or its line does not cut the room. */
export function parseRaised(draft: RaisedDraft, floorPolygon: readonly Vec2[]): RaisedArea | null {
  if (draft.mode === 'rect') return parseRect(draft.area);
  const side = parseRaisedSide(draft.step, floorPolygon, draft.stored);
  return side === 'split' ? null : side;
}

/**
 * Doors and windows that start below the raised floor, moved up to it: `sillHeight` becomes the floor height there and the
 * height shrinks so the top stays under the ceiling. Only outer-wall openings: interior-wall (structure) openings are out
 * of scope here. `changed` is false when nothing needed moving.
 */
export function liftOpeningsToRaisedFloor(
  room: Pick<RoomDocument, 'floorPolygon' | 'raisedAreas' | 'ceilingHeight'> & { openings: RoomOpening[] },
): { openings: RoomOpening[]; changed: boolean } {
  const below = new Map(openingsBelowRaisedFloor(room).map((o) => [o.openingId, o.floorHeight]));
  if (below.size === 0) return { openings: room.openings, changed: false };
  return {
    changed: true,
    openings: room.openings.map((o) => {
      const floor = below.get(o.id);
      return floor === undefined ? o : { ...o, sillHeight: floor, height: Math.min(o.height, room.ceilingHeight - floor) };
    }),
  };
}

export interface RaisedState {
  /** The area the draft stands for on the current outline; `null` when none or not valid. */
  parsed: RaisedArea | null;
  /** The client precheck (`validateRaisedAreas`) of `parsed`. */
  precheck: RaisedAreaIssue[];
  /** What to show: precheck and server issues; a gone side's split code is the gone alert instead. */
  issues: { code: string }[];
  /** The saved line no longer cuts the room (or the server says so): move it or remove it. */
  gone: boolean;
  /** A NEW line that does not cut the room into two sensible pieces: plain error text, no gone alert. */
  noFit: boolean;
  isSaved: boolean;
  /** Outer-wall openings (of the save payload) that start below the raised floor. */
  doorsBelow: ReturnType<typeof openingsBelowRaisedFloor>;
}

/** Everything the raised-floor section shows or blocks on, worked out in one place. */
export function deriveRaisedState(args: {
  room: RoomDocument;
  draft: RaisedDraft | null;
  polygon: Vec2[];
  ceilingHeight: number;
  /** The saved openings as the save would send them (an unconfirmed draft opening is not among them). */
  openings: RoomOpening[];
  serverIssues: { code: string }[];
}): RaisedState {
  const { room, draft, polygon, ceilingHeight, openings, serverIssues } = args;
  const parsed = draft ? parseRaised(draft, polygon) : null;
  const precheck =
    parsed && Number.isFinite(ceilingHeight)
      ? validateRaisedAreas({ floorPolygon: polygon, ceilingHeight, raisedAreas: [parsed] })
      : [];
  const side = draft?.mode === 'side' ? parseRaisedSide(draft.step, polygon, draft.stored) : null;
  const isSaved = draft?.mode === 'side' && draft.step.id === room.raisedAreas[0]?.id && Boolean(room.raisedAreas[0]?.split);
  const all: { code: string }[] = [...precheck, ...serverIssues];
  const gone = draft?.mode === 'side' && ((side === 'split' && isSaved) || all.some((i) => i.code === 'RAISED_SPLIT_INVALID'));
  const noFit = draft?.mode === 'side' && side === 'split' && !isSaved;
  const issues = gone ? all.filter((i) => i.code !== 'RAISED_SPLIT_INVALID') : noFit ? [...all, { code: 'RAISED_SPLIT_INVALID' }] : all;
  const doorsBelow = openingsBelowRaisedFloor({ ...room, floorPolygon: polygon, openings, raisedAreas: parsed ? [parsed] : [] });
  return { parsed, precheck, issues, gone: Boolean(gone), noFit: Boolean(noFit), isSaved, doorsBelow };
}
