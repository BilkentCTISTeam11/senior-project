import {
  clampFootprintToPolygon,
  DEFAULT_COLUMN_SIZE,
  DEFAULT_INTERIOR_WALL_LENGTH,
  DEFAULT_INTERIOR_WALL_THICKNESS,
  ensureCounterClockwise,
  interiorWallFromAttachment,
  structureFootprint,
  wallAttachmentOf,
  wallsOf,
} from '@keyif/scene-engine';
import {
  type RoomStructure,
  type StructureKind,
  type StructureShape,
  type Vec2,
} from '@keyif/scene-schema';

/**
 * Task 40: what the structures panel edits for one column / interior wall — every number as the
 * cm (or degree) string typed into its field. An interior wall is edited either as "from wall N,
 * this far along it, this long into the room" (`attached`) or by its centre and angle (`free`).
 */
export interface StructureDraft {
  id: string;
  kind: StructureKind;
  shape: StructureShape;
  placement: 'attached' | 'free';
  wallIndex: number;
  /** cm along the room wall to the interior wall's centre line (attached walls). */
  offset: string;
  /**
   * P3-2g §5.0: an attached wall that meets its room wall with its local +X end. Kept so a rebuild keeps the
   * orientation its doors' offsets are measured in (`WallAttachment.flipped`).
   */
  flipped?: true;
  /** cm: a column's width / diameter, an interior wall's length. */
  width: string;
  /** cm: a column's depth, an interior wall's thickness. */
  depth: string;
  /** cm, centre (columns and free walls). */
  x: string;
  z: string;
  /** degrees (rectangular columns and free walls). */
  angle: string;
  /**
   * PRO-V2-14: the exact value (metres, radians) behind each text the form filled in. While a text is still the one shown, nobody
   * changed that field and the exact value counts, not the rounded text.
   */
  exact?: Partial<Record<NumberField, { text: string; value: number }>>;
}
export type NumberField = 'offset' | 'width' | 'depth' | 'x' | 'z' | 'angle';

const cm = (m: number) => String(Math.round(m * 100));
const degrees = (radians: number) => {
  const d = Math.round((radians * 180) / Math.PI) % 360;
  return String(d < 0 ? d + 360 : d);
};

/** The value of one field: the exact one while its text is as shown, else what was typed (cm or degrees); null when not a number. */
export function valueOf(draft: StructureDraft, field: NumberField): number | null {
  const text = draft[field];
  const exact = draft.exact?.[field];
  if (exact && exact.text === text) return exact.value;
  if (text.trim() === '') return field === 'angle' ? 0 : null;
  const n = field === 'angle' ? (Number(text) * Math.PI) / 180 : Number(text) / 100;
  return Number.isFinite(n) ? n : null;
}

/** A field of `LengthField`: the typed metres, exact, or null while the text is no good length (then the draft is no structure). */
export function withLength(draft: StructureDraft, field: Exclude<NumberField, 'angle'>, metres: number | null): Partial<StructureDraft> {
  // Without a good length the last one stays behind the empty text (`lastGood`).
  const value = metres ?? valueOf(draft, field);
  if (value === null) return { [field]: '' };
  const text = cm(value);
  return { [field]: metres === null ? '' : text, exact: { ...draft.exact, [field]: { text, value } } };
}

/** The draft with the last good length in each field whose text is refused at the moment. */
export function lastGood(draft: StructureDraft): StructureDraft {
  const fields = Object.entries(draft.exact ?? {}).filter(([field]) => draft[field as NumberField] === '');
  return { ...draft, ...Object.fromEntries(fields.map(([field, { text }]) => [field, text])) };
}

/** The texts of these fields for exact values, with the values kept behind them. */
function shown<K extends NumberField>(values: Record<K, number>): Record<K, string> & { exact: NonNullable<StructureDraft['exact']> } {
  const fields = (Object.entries(values) as [K, number][]).map(
    ([key, value]) => [key, { text: key === 'angle' ? degrees(value) : cm(value), value }] as const,
  );
  return {
    ...(Object.fromEntries(fields.map(([key, { text }]) => [key, text])) as Record<K, string>),
    exact: Object.fromEntries(fields),
  };
}

export function draftOf(s: RoomStructure, polygon: readonly Vec2[]): StructureDraft {
  const attachment = s.kind === 'WALL' ? wallAttachmentOf(s, polygon) : null;
  return {
    id: s.id,
    kind: s.kind,
    shape: s.shape,
    placement: attachment ? 'attached' : 'free',
    wallIndex: attachment?.wallIndex ?? 0,
    ...(attachment?.flipped ? { flipped: true as const } : {}),
    ...shown({
      offset: attachment?.offset ?? 0,
      width: s.width,
      depth: s.shape === 'ROUND' ? s.width : s.depth,
      x: s.x,
      z: s.z,
      angle: s.rotationY,
    }),
  };
}

/**
 * The structure a draft describes, or null while any field is not a usable number. P3-2g-i R3/I4: `base` is the stored
 * structure being edited; its fields the form does not own (e.g. a hanging wall's `drop`) are kept, never rebuilt from a whitelist.
 */
export function structureOf(
  draft: StructureDraft,
  polygon: readonly Vec2[],
  base?: RoomStructure,
): RoomStructure | null {
  const kept = base && base.id === draft.id ? base : undefined;
  const width = valueOf(draft, 'width');
  const depth = draft.shape === 'ROUND' ? width : valueOf(draft, 'depth');
  if (width === null || depth === null || width <= 0 || depth <= 0) return null;
  if (draft.kind === 'WALL' && draft.placement === 'attached') {
    const offset = valueOf(draft, 'offset');
    if (offset === null) return null;
    // Neither the place nor the length was changed: the centre and the angle stay as stored too (only the thickness may differ).
    const at = kept && wallAttachmentOf(kept, polygon);
    if (at && at.wallIndex === draft.wallIndex && at.flipped === draft.flipped && at.offset === offset && kept.width === width)
      return { ...kept, depth };
    return interiorWallFromAttachment(
      polygon,
      { wallIndex: draft.wallIndex, offset, ...(draft.flipped ? { flipped: true as const } : {}) },
      { length: width, thickness: depth },
      draft.id,
      kept,
    );
  }
  const x = valueOf(draft, 'x');
  const z = valueOf(draft, 'z');
  const rotationY = valueOf(draft, 'angle');
  if (x === null || z === null || rotationY === null) return null;
  return {
    ...kept,
    id: draft.id,
    kind: draft.kind,
    shape: draft.kind === 'WALL' ? 'RECT' : draft.shape,
    x,
    z,
    width,
    depth,
    rotationY: draft.shape === 'ROUND' ? 0 : rotationY,
  };
}

/**
 * True when the draft describes a different structure from the saved one (so the save button has
 * something to do). A field nobody changed gives the stored number back (`StructureDraft.exact`), so any
 * difference is a change somebody made, however small; switching an interior wall between "from a
 * wall" and free placement moves nothing. An unparsable draft counts as changed.
 */
export function draftChanged(
  draft: StructureDraft,
  saved: RoomStructure,
  polygon: readonly Vec2[],
): boolean {
  const next = structureOf(draft, polygon, saved);
  if (!next) return true;
  const same = (a: number, b: number) => Math.abs(a - b) < 1e-9; // arithmetic noise only
  return !(
    next.shape === saved.shape &&
    same(next.x, saved.x) &&
    same(next.z, saved.z) &&
    same(next.width, saved.width) &&
    same(next.depth, saved.shape === 'ROUND' ? saved.width : saved.depth) &&
    (next.shape === 'ROUND' || same(next.rotationY, saved.rotationY))
  );
}

/** Area-weighted centroid: the middle of the room for a new column (a vertex average drifts). */
function centroid(polygon: readonly Vec2[]): Vec2 {
  const poly = ensureCounterClockwise(polygon);
  let a = 0;
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, z1] = poly[i]!;
    const [x2, z2] = poly[(i + 1) % poly.length]!;
    const cross = x1 * z2 - x2 * z1;
    a += cross;
    cx += (x1 + x2) * cross;
    cz += (z1 + z2) * cross;
  }
  return Math.abs(a) < 1e-9 ? poly[0]! : [cx / (3 * a), cz / (3 * a)];
}

export function newColumnDraft(id: string, polygon: readonly Vec2[]): StructureDraft {
  const [x, z] = centroid(polygon);
  return {
    id,
    kind: 'COLUMN',
    shape: 'RECT',
    placement: 'free',
    wallIndex: 0,
    offset: '0',
    width: cm(DEFAULT_COLUMN_SIZE),
    depth: cm(DEFAULT_COLUMN_SIZE),
    x: cm(x),
    z: cm(z),
    angle: '0',
  };
}

/** A wall from the middle of the room's longest wall, reaching at most 40 % across the room. */
export function newInteriorWallDraft(id: string, polygon: readonly Vec2[]): StructureDraft {
  const walls = wallsOf(ensureCounterClockwise(polygon));
  const wall = walls.reduce((best, w) => (w.length > best.length ? w : best), walls[0]!);
  const xs = polygon.map(([x]) => x);
  const zs = polygon.map(([, z]) => z);
  const across =
    Math.abs(wall.inwardNormal[0]) > 0.5
      ? Math.max(...xs) - Math.min(...xs)
      : Math.max(...zs) - Math.min(...zs);
  const length = Math.max(0.2, Math.min(DEFAULT_INTERIOR_WALL_LENGTH, across * 0.4));
  return {
    id,
    kind: 'WALL',
    shape: 'RECT',
    placement: 'attached',
    wallIndex: wall.index,
    offset: cm(wall.length / 2),
    width: cm(length),
    depth: cm(DEFAULT_INTERIOR_WALL_THICKNESS),
    x: '0',
    z: '0',
    angle: '0',
  };
}

/**
 * Switches an interior wall between "from a wall" and free placement without moving it: the free
 * fields take the current centre/angle; going back to attached snaps it to the first room wall it
 * touches, or the middle of wall 1. `saved`: the stored structure being edited, so that a wall nobody
 * moved keeps its stored centre instead of the one worked out from the room wall.
 */
export function withPlacement(
  draft: StructureDraft,
  placement: StructureDraft['placement'],
  polygon: readonly Vec2[],
  saved?: RoomStructure,
): StructureDraft {
  if (draft.placement === placement) return draft;
  const current = structureOf(draft, polygon, saved);
  if (placement === 'free') {
    if (!current) return { ...draft, placement };
    const { exact, ...texts } = shown({ x: current.x, z: current.z, angle: current.rotationY });
    return { ...draft, ...texts, placement, exact: { ...draft.exact, ...exact } };
  }
  const attachment = current ? wallAttachmentOf(current, polygon) : null;
  const wall = wallsOf(ensureCounterClockwise(polygon))[attachment?.wallIndex ?? 0]!;
  const { flipped: _flipped, ...rest } = draft;
  const { exact, offset } = shown({ offset: attachment?.offset ?? wall.length / 2 });
  return {
    ...rest,
    placement,
    wallIndex: wall.index,
    offset,
    exact: { ...draft.exact, ...exact },
    ...(attachment?.flipped ? { flipped: true as const } : {}),
  };
}

/**
 * 53-A: where a column or interior wall goes when dragged so its centre would be at `centre`. An
 * interior wall attached to a room wall stays attached: it slides along that wall only, kept a
 * half thickness inside its ends. Anything else moves freely, clamped into the room (the same
 * nearest-valid-centre clamp items use). Rotation and size never change.
 */
export function draggedStructure(
  s: RoomStructure,
  polygon: readonly Vec2[],
  centre: Vec2,
): RoomStructure {
  const attachment = s.kind === 'WALL' ? wallAttachmentOf(s, polygon) : null;
  if (attachment) {
    const wall = wallsOf(ensureCounterClockwise(polygon))[attachment.wallIndex]!;
    const along = (centre[0] - wall.start[0]) * wall.dir[0] + (centre[1] - wall.start[1]) * wall.dir[1];
    const half = s.depth / 2;
    const offset = Math.max(half, Math.min(wall.length - half, along));
    return (
      interiorWallFromAttachment(
        polygon,
        // P3-2g: `flipped` keeps the orientation; slide only, the length is unchanged.
        { wallIndex: attachment.wallIndex, offset, ...(attachment.flipped ? { flipped: true as const } : {}) },
        { length: s.width, thickness: s.depth },
        s.id,
        s,
      ) ?? s
    );
  }
  const clamped = clampFootprintToPolygon(
    structureFootprint({ ...s, x: centre[0], z: centre[1] }),
    polygon,
  );
  return { ...s, x: clamped.cx, z: clamped.cz };
}
