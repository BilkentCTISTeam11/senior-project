import {
  applyDrag,
  chordInfo,
  createDragContext,
  createWallIndex,
  handlesOf,
  labelsFor,
  releaseDrag,
  type DragContext,
  type DragOptions,
  type EditableArea,
  type Handle,
  type HandleSpec,
  type WallIndex,
} from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import { useAreaEdit, type DragView } from '../areaEdit.store';
import type { AreaKind } from '../sheets/areaListDraft';
import { areaOf, type PlanRoom } from './areaEditDraft';
import { finishRelease, handleKey } from './areaEditActions';

/**
 * LV-8b step 4 (LV-8efg spec §5): the handles of the selected zone and the drag they start, as ONE abstraction the plan layer
 * and the 3D layer can share. This step has one implementation, over the ROOM LISTS (raised floor / ceiling areas of the draft);
 * the zone adapter (floor / ceiling zones, skylights) is added later by 8e-3 as a second source with no change to the 3D layer.
 *
 * Contract: nothing here runs `extrudeRoom`, `ceilingFaces` or a validator per pointer move. `move` is the cheap preview
 * (`applyDrag` against a `DragContext` built once at `begin`, plus the labels) and writes `areaEdit.store.drag` only; `release`
 * is the ONE commit (`releaseDrag` = rounding + the 8a validators once, then one history entry through the same store action
 * the plan uses); `cancel` leaves no history entry (second finger, Esc).
 */
export interface SourceHandle {
  /** Stable key of the handle (`corner:0`, `vertex:o:2`, `end:split:P` ...). */
  key: string;
  handle: Handle;
  /** Plan metres [x, z]. A chord end: the DERIVED end. */
  point: Vec2;
  /** World y of the horizontal plane the handle is dragged on (floor top of a raised area, soffit of a ceiling area). */
  elevation: number;
  /** `point` = a vertex / corner / chord end (a dot); `mid` = an edge mid or "+" (grey, insert / resize). */
  role: 'point' | 'mid';
}

export interface SourceDragOptions {
  snap: boolean;
  /** Metres per screen pixel at the handle (camera + viewport); required when `snap`. */
  metresPerPx: number;
}

export type ReleaseOutcome = 'committed' | 'reverted' | 'unchanged';

export interface HandleDragSession {
  /** The gesture key (unique per drag: two drags of one zone are two undo steps). */
  key: string;
  /** The plane the pointer is mapped onto. */
  elevation: number;
  /** Per animation frame: the lightweight preview (outline, snap, labels). Never validates the room. */
  move: (point: Vec2, opts: SourceDragOptions) => DragView;
  /** Pointer up: round, validate once, commit once (or revert with a notice). */
  release: (point: Vec2, opts: SourceDragOptions) => ReleaseOutcome;
  /** A second finger / Esc / a lost pointer: back to where the gesture began, no history entry, no notice. */
  cancel: () => void;
  /** The 'wall index' the label text is derived from (cached once per gesture). */
  index: WallIndex;
  room: PlanRoom;
}

export interface HandleSource {
  id: string;
  /** The handles of the selected zone now (empty: nothing selected, a grouped zone, or no draft). */
  handles: () => SourceHandle[];
  /** Starts a drag of one handle; `null` when it cannot start (no draft, the zone vanished). */
  begin: (handle: SourceHandle) => HandleDragSession | null;
}

export const slotOf = (h: Handle): number | null => (h.type === 'end' || h.type === 'line' ? (h.line === 'second' ? 1 : 0) : null);

const toOptions = (o: SourceDragOptions, context: DragContext): DragOptions => (o.snap ? { snap: true, metresPerPx: o.metresPerPx, context } : { snap: false, context });

/** The inputs of one drag step that do not change during a gesture. */
export interface DragFrame {
  room: PlanRoom;
  kind: AreaKind;
  areaId: string;
  handle: Handle;
  ctx: DragContext;
  index: WallIndex;
}

/** One cheap drag step as the store's `DragView`: the SAME computation the plan layer runs per animation frame. */
export function computeDragView(f: DragFrame, point: Vec2, opts: DragOptions): DragView {
  const r = applyDrag(f.room, f.kind, f.areaId, f.handle, point, opts);
  const slot = slotOf(f.handle);
  const chord = slot !== null ? r.preview.chords[slot] : null;
  return {
    ok: r.ok,
    issues: r.issues,
    point: r.point,
    snapKind: r.snap.kind,
    ...(r.snap.angleDeg !== undefined ? { angleDeg: r.snap.angleDeg } : {}),
    preview: r.preview,
    labels: f.handle.type === 'body' || f.handle.type === 'line' ? null : labelsFor(f.index, r.point),
    chord: chord ? { lengthM: chordInfo(f.index, chord).lengthM, angleDeg: chordInfo(f.index, chord).angleDeg } : null,
  };
}

/** World y of the plane a zone's handles live on: a raised floor's top, a ceiling area's lowest soffit. */
export function planeElevation(room: Pick<PlanRoom, 'ceilingHeight'>, kind: AreaKind, area: EditableArea): number {
  return kind === 'raised' ? area.elevation : room.ceilingHeight - area.elevation;
}

const spec2handle = (spec: HandleSpec, elevation: number): SourceHandle => ({
  key: handleKey(spec.handle),
  handle: spec.handle,
  point: spec.point,
  elevation,
  role: spec.handle.type === 'edge' || spec.handle.type === 'newVertex' ? 'mid' : 'point',
});

/**
 * The room-lists source: the selected zone of `areaEdit.store` (raised or ceiling area of the DRAFT room). Handles of a zone that
 * belongs to a group are not offered (as in the plan). It reads the store when called, so one object serves every render.
 */
export const roomListsSource: HandleSource = {
  id: 'room-lists',
  handles() {
    const { draftRoom, selected } = useAreaEdit.getState();
    if (!draftRoom || !selected) return [];
    const area = areaOf(draftRoom, selected.kind, selected.id);
    if (!area || area.groupId !== undefined) return [];
    const y = planeElevation(draftRoom, selected.kind, area);
    return handlesOf(draftRoom, area).map((s) => spec2handle(s, y));
  },
  begin(h) {
    const s = useAreaEdit.getState();
    if (!s.draftRoom || !s.selected) return null;
    const { kind, id } = s.selected;
    const room = s.draftRoom;
    const area = areaOf(room, kind, id);
    const ctx = createDragContext(room, kind, id);
    if (!area || !ctx) return null;
    const g = s.beginGesture({ kind, areaId: id, handle: h.handle });
    const frame: DragFrame = { room, kind, areaId: id, handle: h.handle, ctx, index: createWallIndex(room) };
    const live = () => useAreaEdit.getState().gesture?.key === g.key;
    return {
      key: g.key,
      elevation: planeElevation(room, kind, area),
      index: frame.index,
      room,
      move(point, opts) {
        const view = computeDragView(frame, point, toOptions(opts, ctx));
        if (live()) useAreaEdit.getState().setDrag(view);
        return view;
      },
      release(point, opts) {
        // A second finger / Esc already cancelled this gesture: nothing to commit.
        if (!live()) return 'unchanged';
        useAreaEdit.getState().endGesture();
        const rel = releaseDrag(room, kind, id, h.handle, point, toOptions(opts, ctx));
        if (!rel.ok) {
          finishRelease(rel, kind, id, g.key);
          return 'reverted';
        }
        return finishRelease(rel, kind, id, g.key) ? 'committed' : 'unchanged';
      },
      cancel() {
        if (live()) useAreaEdit.getState().cancelGesture();
      },
    };
  },
};
